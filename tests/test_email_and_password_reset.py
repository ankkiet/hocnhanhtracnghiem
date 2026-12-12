"""
Bộ kiểm thử cho hệ thống gửi email tự động (EmailService),
luồng quên mật khẩu OTP và thông báo báo cáo/khiếu nại qua email.
Toàn bộ HTTP request và Firestore được mock cục bộ, không gọi mạng thật.
"""

import asyncio
import copy
import os
import sys
import time
from typing import Any, Dict, List, Optional
from unittest.mock import AsyncMock, patch

import httpx
import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from app.services.email_service import EmailService
from app.services.email_templates import (
    render_password_reset_otp_email,
    render_report_admin_notification_email,
    render_report_confirmation_email,
)
from core.rate_limiter import clear_rate_limits
from core.security import ADMIN_EMAILS, check_and_assign_admin, hash_password, verify_password
from core.state import AUDIT_LOGS, USER_CACHE
from main import app


class FakeDocSnapshot:
    def __init__(self, doc_id: str, data: Optional[Dict[str, Any]]):
        self.id = doc_id
        self._data = copy.deepcopy(data) if data is not None else None
        self.exists = data is not None

    def to_dict(self) -> Optional[Dict[str, Any]]:
        return copy.deepcopy(self._data) if self._data is not None else None


class FakeDocumentRef:
    def __init__(self, store: Dict[str, Dict[str, Any]], doc_id: str):
        self._store = store
        self.id = doc_id

    def get(self) -> FakeDocSnapshot:
        return FakeDocSnapshot(self.id, self._store.get(self.id))

    def set(self, data: Dict[str, Any]) -> None:
        self._store[self.id] = copy.deepcopy(data)

    def update(self, updates: Dict[str, Any]) -> None:
        if self.id not in self._store:
            raise KeyError(f"Document {self.id} does not exist")
        self._store[self.id].update(copy.deepcopy(updates))

    def delete(self) -> None:
        self._store.pop(self.id, None)


class FakeQuery:
    def __init__(
        self,
        store: Dict[str, Dict[str, Any]],
        field: str,
        value: Any,
        limit_n: Optional[int] = None,
    ):
        self._store = store
        self._field = field
        self._value = value
        self._limit_n = limit_n

    def limit(self, n: int) -> "FakeQuery":
        return FakeQuery(self._store, self._field, self._value, n)

    def get(self) -> List[FakeDocSnapshot]:
        results = [
            FakeDocSnapshot(doc_id, data)
            for doc_id, data in self._store.items()
            if data.get(self._field) == self._value
        ]
        if self._limit_n is not None:
            return results[: self._limit_n]
        return results


class FakeCollection:
    def __init__(self, store: Dict[str, Dict[str, Any]]):
        self._store = store
        self._counter = 0

    def document(self, doc_id: str) -> FakeDocumentRef:
        return FakeDocumentRef(self._store, doc_id)

    def add(self, data: Dict[str, Any]):
        self._counter += 1
        doc_id = f"auto_{self._counter}"
        self._store[doc_id] = copy.deepcopy(data)
        return None, FakeDocumentRef(self._store, doc_id)

    def where(self, field: Optional[str] = None, op: Optional[str] = None, value: Any = None, **kwargs):
        if "filter" in kwargs and kwargs["filter"] is not None:
            flt = kwargs["filter"]
            field = flt.field_path
            value = flt.value
        return FakeQuery(self._store, field or "", value)


class FakeFirestoreDB:
    def __init__(self):
        self.collections: Dict[str, Dict[str, Dict[str, Any]]] = {}

    def collection(self, name: str) -> FakeCollection:
        if name not in self.collections:
            self.collections[name] = {}
        return FakeCollection(self.collections[name])


class DummyResponse:
    def __init__(self, status_code: int, json_data: Optional[Dict[str, Any]] = None, text: str = ""):
        self.status_code = status_code
        self._json_data = json_data or {}
        self.text = text

    def json(self) -> Dict[str, Any]:
        return self._json_data


class MockAsyncClientFactory:
    """Helper tạo mock httpx.AsyncClient ghi lại toàn bộ request."""

    def __init__(self, outcomes: List[Any]):
        self.outcomes = list(outcomes)
        self.calls: List[Dict[str, Any]] = []

    def __call__(self, *args, **kwargs):
        factory = self

        class _Client:
            async def __aenter__(self_inner):
                return self_inner

            async def __aexit__(self_inner, exc_type, exc, tb):
                return False

            async def post(self_inner, url: str, headers=None, json=None):
                factory.calls.append({"url": url, "headers": headers or {}, "json": json or {}})
                outcome = factory.outcomes.pop(0)
                if isinstance(outcome, Exception):
                    raise outcome
                return outcome

        return _Client()


@pytest.fixture(autouse=True)
def reset_state():
    USER_CACHE.clear()
    AUDIT_LOGS.clear()
    clear_rate_limits()
    yield
    USER_CACHE.clear()
    AUDIT_LOGS.clear()
    clear_rate_limits()


@pytest.fixture
def fake_db():
    db = FakeFirestoreDB()
    db.collection("users").document("u_pwd_1").set(
        {
            "username": "giaovien@example.com",
            "email": "giaovien@example.com",
            "password_hash": hash_password("OldPass123"),
            "full_name": "Nguyễn Thị Minh",
            "role": "teacher",
            "status": "approved",
            "auth_provider": "password",
        }
    )
    db.collection("users").document("u_google_1").set(
        {
            "username": "googleuser@example.com",
            "email": "googleuser@example.com",
            "full_name": "Trần Văn Google",
            "role": "student",
            "status": "approved",
            "auth_provider": "google",
        }
    )
    return db


# =========================================================================
# 1. KIỂM THỬ EMAIL SERVICE & TEMPLATES
# =========================================================================


def test_email_service_resend_send_success(monkeypatch):
    monkeypatch.setenv("EMAIL_PROVIDER", "resend")
    monkeypatch.setenv("EMAIL_API_KEY", "re_test_key_123")
    monkeypatch.setenv("EMAIL_FROM", "HocNhanhTN <no-reply@mail.hocnhanhtn.online>")
    monkeypatch.setenv("EMAIL_REPLY_TO", "hotro@hocnhanhtn.online")

    mock_factory = MockAsyncClientFactory([DummyResponse(200, {"id": "msg_resend_001"})])
    svc = EmailService()

    with patch("app.services.email_service.httpx.AsyncClient", mock_factory):
        result = asyncio.run(
            svc.send_email(
                to="user@example.com",
                subject="Kiểm tra email",
                html="<p>Xin chào</p>",
                text="Xin chào",
            )
        )

    assert result.sent is True
    assert result.skipped is False
    assert result.provider == "resend"
    assert result.message_id == "msg_resend_001"
    assert result.attempts == 1
    assert len(mock_factory.calls) == 1
    call = mock_factory.calls[0]
    assert call["url"] == "https://api.resend.com/emails"
    assert call["headers"]["Authorization"] == "Bearer re_test_key_123"
    assert call["json"]["from"] == "HocNhanhTN <no-reply@mail.hocnhanhtn.online>"
    assert call["json"]["to"] == ["user@example.com"]
    assert call["json"]["reply_to"] == "hotro@hocnhanhtn.online"
    assert call["json"]["html"] == "<p>Xin chào</p>"
    assert call["json"]["text"] == "Xin chào"


def test_email_service_brevo_provider_switch(monkeypatch):
    monkeypatch.setenv("EMAIL_PROVIDER", "brevo")
    monkeypatch.setenv("EMAIL_API_KEY", "xkeysib-test-brevo")
    monkeypatch.setenv("EMAIL_FROM", "HocNhanhTN <no-reply@mail.hocnhanhtn.online>")
    monkeypatch.setenv("EMAIL_REPLY_TO", "khieunai@hocnhanhtn.online")

    mock_factory = MockAsyncClientFactory([DummyResponse(201, {"messageId": "<brevo-123@relay>"})])
    svc = EmailService()

    with patch("app.services.email_service.httpx.AsyncClient", mock_factory):
        result = asyncio.run(
            svc.send_email(
                to="user@example.com",
                subject="Thông báo",
                html="<p>Nội dung</p>",
                text="Nội dung",
            )
        )

    assert result.sent is True
    assert result.provider == "brevo"
    assert result.message_id == "<brevo-123@relay>"
    call = mock_factory.calls[0]
    assert call["url"] == "https://api.brevo.com/v3/smtp/email"
    assert call["headers"]["api-key"] == "xkeysib-test-brevo"
    assert call["json"]["sender"] == {"email": "no-reply@mail.hocnhanhtn.online", "name": "HocNhanhTN"}
    assert call["json"]["to"] == [{"email": "user@example.com"}]
    assert call["json"]["replyTo"] == {"email": "khieunai@hocnhanhtn.online"}
    assert call["json"]["htmlContent"] == "<p>Nội dung</p>"
    assert call["json"]["textContent"] == "Nội dung"


def test_email_service_missing_api_key_fallback(monkeypatch):
    monkeypatch.delenv("EMAIL_API_KEY", raising=False)
    monkeypatch.delenv("RESEND_API_KEY", raising=False)
    monkeypatch.delenv("BREVO_API_KEY", raising=False)
    monkeypatch.setenv("EMAIL_PROVIDER", "resend")

    mock_factory = MockAsyncClientFactory([])
    svc = EmailService()

    with patch("app.services.email_service.httpx.AsyncClient", mock_factory):
        result = asyncio.run(
            svc.send_email(
                to="user@example.com",
                subject="Test fallback",
                html="<p>Test</p>",
                text="Test",
            )
        )

    assert result.sent is False
    assert result.skipped is True
    assert result.error == "missing_api_key"
    assert len(mock_factory.calls) == 0


def test_email_service_retry_transient_and_no_retry_on_429(monkeypatch):
    monkeypatch.setenv("EMAIL_PROVIDER", "resend")
    monkeypatch.setenv("EMAIL_API_KEY", "re_test_retry")
    monkeypatch.setenv("EMAIL_MAX_RETRIES", "2")

    svc = EmailService()

    # 1. Lỗi timeout + 503 tạm thời -> retry và thành công ở lần thứ 3
    transient_factory = MockAsyncClientFactory(
        [
            httpx.TimeoutException("timeout"),
            DummyResponse(503, text="service unavailable"),
            DummyResponse(200, {"id": "msg_after_retry"}),
        ]
    )
    with patch("app.services.email_service.httpx.AsyncClient", transient_factory), patch(
        "app.services.email_service.asyncio.sleep", new=AsyncMock()
    ):
        res_ok = asyncio.run(svc.send_email("u@example.com", "Sub", "<p>H</p>", "T"))

    assert res_ok.sent is True
    assert res_ok.attempts == 3
    assert len(transient_factory.calls) == 3

    # 2. Vượt quota 429 -> KHÔNG retry
    quota_factory = MockAsyncClientFactory([DummyResponse(429, text="rate limit exceeded")])
    with patch("app.services.email_service.httpx.AsyncClient", quota_factory), patch(
        "app.services.email_service.asyncio.sleep", new=AsyncMock()
    ):
        res_429 = asyncio.run(svc.send_email("u@example.com", "Sub", "<p>H</p>", "T"))

    assert res_429.sent is False
    assert res_429.status_code == 429
    assert res_429.attempts == 1
    assert len(quota_factory.calls) == 1


def test_email_templates_html_text_and_escaping():
    subj, html_body, text_body = render_password_reset_otp_email(
        otp_code="482910",
        full_name="<script>alert(1)</script> Minh",
        expires_minutes=15,
    )
    assert "Mã xác nhận đặt lại mật khẩu HocNhanhTN" == subj
    assert "482910" in html_body
    assert "482910" in text_body
    assert "<script>" not in html_body
    assert "&lt;script&gt;" in html_body
    assert "15 phút" in html_body and "15 phút" in text_body

    record = {
        "ticket_code": "HNTN-999",
        "report_type": "copyright",
        "quiz_id": "quiz_123",
        "reporter_name": "<b>Cô Lan</b>",
        "reporter_email": "lan@example.com",
        "reporter_role": "teacher",
        "description": "Đề thi trùng tài liệu <img src=x onerror=alert(1)>",
        "created_at": "2026-12-12T00:00:00Z",
    }
    adm_subj, adm_html, adm_text = render_report_admin_notification_email(record, "khieunai@hocnhanhtn.online")
    assert "#HNTN-999" in adm_subj
    assert "<img" not in adm_html
    assert "&lt;img" in adm_html
    assert "HNTN-999" in adm_text

    conf_subj, conf_html, conf_text = render_report_confirmation_email(record, "khieunai@hocnhanhtn.online")
    assert "#HNTN-999" in conf_subj
    assert "24 - 48 giờ làm việc" in conf_html
    assert "khieunai@hocnhanhtn.online" in conf_text


# =========================================================================
# 2. KIỂM THỬ QUÊN MẬT KHẨU OTP & BẢO MẬT
# =========================================================================


def test_forgot_and_reset_password_full_lifecycle(fake_db, monkeypatch):
    monkeypatch.setenv("EMAIL_PROVIDER", "resend")
    monkeypatch.setenv("EMAIL_API_KEY", "re_test_pwd")

    sent_emails: List[Dict[str, Any]] = []

    async def fake_send_otp(to_email: str, otp_code: str, full_name: str = "", expires_minutes=None):
        sent_emails.append({"to": to_email, "otp": otp_code, "full_name": full_name})

    client = TestClient(app)

    with patch("app.services.auth_service._get_db", return_value=fake_db), patch(
        "app.services.auth_service.email_service.send_password_reset_otp", side_effect=fake_send_otp
    ):
        # 1. Yêu cầu OTP cho email hợp lệ dùng mật khẩu
        res = client.post("/api/auth/forgot-password", json={"email": "giaovien@example.com"})
        assert res.status_code == 200
        assert res.json()["status"] == "success"
        assert len(sent_emails) == 1
        otp_code = sent_emails[0]["otp"]
        assert len(otp_code) == 6 and otp_code.isdigit()

        # Kiểm tra Firestore chỉ lưu hash, KHÔNG lưu plaintext OTP
        token_docs = list(fake_db.collections.get("password_reset_tokens", {}).values())
        assert len(token_docs) == 1
        stored_token = token_docs[0]
        assert stored_token["otp_hash"]
        assert stored_token["otp_hash"] != otp_code
        assert otp_code not in str(stored_token)

        # 2. Nhập sai OTP bị từ chối
        bad_res = client.post(
            "/api/auth/reset-password",
            json={"email": "giaovien@example.com", "otp": "000000", "new_password": "NewPass456"},
        )
        assert bad_res.status_code == 400

        # 3. Nhập đúng OTP -> đổi mật khẩu thành công
        ok_res = client.post(
            "/api/auth/reset-password",
            json={"email": "giaovien@example.com", "otp": otp_code, "new_password": "NewPass456"},
        )
        assert ok_res.status_code == 200
        assert ok_res.json()["status"] == "success"

        updated_user = fake_db.collection("users").document("u_pwd_1").get().to_dict()
        assert verify_password("NewPass456", updated_user["password_hash"])
        assert not verify_password("OldPass123", updated_user["password_hash"])

        # 4. Dùng lại OTP đã sử dụng -> bị từ chối
        reuse_res = client.post(
            "/api/auth/reset-password",
            json={"email": "giaovien@example.com", "otp": otp_code, "new_password": "AnotherPass789"},
        )
        assert reuse_res.status_code == 400


def test_forgot_password_nonexistent_and_google_account_no_leak(fake_db):
    client = TestClient(app)
    send_mock = AsyncMock()

    with patch("app.services.auth_service._get_db", return_value=fake_db), patch(
        "app.services.auth_service.email_service.send_password_reset_otp", send_mock
    ):
        res_existing = client.post("/api/auth/forgot-password", json={"email": "giaovien@example.com"})
        clear_rate_limits()
        res_unknown = client.post("/api/auth/forgot-password", json={"email": "khongtontai@example.com"})
        clear_rate_limits()
        res_google = client.post("/api/auth/forgot-password", json={"email": "googleuser@example.com"})

    assert res_existing.status_code == res_unknown.status_code == res_google.status_code == 200
    assert res_existing.json()["message"] == res_unknown.json()["message"] == res_google.json()["message"]
    # Chỉ gửi email cho tài khoản đăng nhập bằng mật khẩu (1 lần)
    assert send_mock.call_count == 1
    assert send_mock.call_args[0][0] == "giaovien@example.com"


def test_reset_password_expired_otp_and_brute_force_lockout(fake_db):
    client = TestClient(app)
    sent_emails: List[Dict[str, Any]] = []

    async def fake_send_otp(to_email: str, otp_code: str, full_name: str = "", expires_minutes=None):
        sent_emails.append({"to": to_email, "otp": otp_code})

    with patch("app.services.auth_service._get_db", return_value=fake_db), patch(
        "app.services.auth_service.email_service.send_password_reset_otp", side_effect=fake_send_otp
    ):
        # 1. Hết hạn OTP
        client.post("/api/auth/forgot-password", json={"email": "giaovien@example.com"})
        otp_1 = sent_emails[-1]["otp"]
        doc_id = next(iter(fake_db.collections["password_reset_tokens"].keys()))
        fake_db.collections["password_reset_tokens"][doc_id]["expires_at"] = time.time() - 10

        exp_res = client.post(
            "/api/auth/reset-password",
            json={"email": "giaovien@example.com", "otp": otp_1, "new_password": "NewPass456"},
        )
        assert exp_res.status_code == 400

        # 2. Thử sai quá 5 lần -> khóa mã OTP dù nhập đúng ở lần thứ 6
        clear_rate_limits()
        client.post("/api/auth/forgot-password", json={"email": "giaovien@example.com"})
        otp_2 = sent_emails[-1]["otp"]
        wrong_otp = "999999" if otp_2 != "999999" else "888888"

        for _ in range(5):
            r = client.post(
                "/api/auth/reset-password",
                json={"email": "giaovien@example.com", "otp": wrong_otp, "new_password": "NewPass456"},
            )
            assert r.status_code == 400

        locked_res = client.post(
            "/api/auth/reset-password",
            json={"email": "giaovien@example.com", "otp": otp_2, "new_password": "NewPass456"},
        )
        assert locked_res.status_code == 400
        assert fake_db.collections["password_reset_tokens"][doc_id]["used"] is True


def test_forgot_password_rate_limit_by_email_and_ip(fake_db):
    client = TestClient(app)

    with patch("app.services.auth_service._get_db", return_value=fake_db), patch(
        "app.services.auth_service.email_service.send_password_reset_otp", AsyncMock()
    ):
        # Cùng email: tối đa 3 lần / 15 phút -> lần 4 trả 429
        for _ in range(3):
            ok = client.post("/api/auth/forgot-password", json={"email": "giaovien@example.com"})
            assert ok.status_code == 200

        limited_email = client.post("/api/auth/forgot-password", json={"email": "giaovien@example.com"})
        assert limited_email.status_code == 429
        assert "Retry-After" in limited_email.headers

        # Cùng IP với các email khác nhau: tối đa 10 lần / 15 phút -> lần 11 trả 429
        clear_rate_limits()
        for idx in range(10):
            ok_ip = client.post("/api/auth/forgot-password", json={"email": f"user{idx}@example.com"})
            assert ok_ip.status_code == 200

        limited_ip = client.post("/api/auth/forgot-password", json={"email": "user10@example.com"})
        assert limited_ip.status_code == 429


def test_admin_emails_and_google_login_preserved():
    assert "admin@hocnhanhtn.online" in ADMIN_EMAILS
    assert "kiet0905478167@gmail.com" in ADMIN_EMAILS
    admin_user = check_and_assign_admin({"email": "admin@hocnhanhtn.online", "role": "student"})
    assert admin_user["role"] == "admin"
    assert admin_user["status"] == "approved"


# =========================================================================
# 3. KIỂM THỬ THÔNG BÁO BÁO CÁO / KHIẾU NẠI QUA EMAIL
# =========================================================================


def test_legal_report_sends_complaint_and_support_emails(fake_db, monkeypatch):
    monkeypatch.setenv("EMAIL_PROVIDER", "resend")
    monkeypatch.setenv("EMAIL_API_KEY", "re_test_report")

    mock_factory = MockAsyncClientFactory(
        [
            DummyResponse(200, {"id": "msg_adm_1"}),
            DummyResponse(200, {"id": "msg_rep_1"}),
            DummyResponse(200, {"id": "msg_adm_2"}),
            DummyResponse(200, {"id": "msg_rep_2"}),
            DummyResponse(200, {"id": "msg_adm_3"}),
        ]
    )
    client = TestClient(app)

    with patch("app.services.auth_service._get_db", return_value=fake_db), patch(
        "app.services.email_service.httpx.AsyncClient", mock_factory
    ):
        # 1. Khiếu nại bản quyền -> gửi về khieunai@hocnhanhtn.online + xác nhận cho người gửi
        r1 = client.post(
            "/api/auth/legal_report",
            json={
                "report_type": "copyright",
                "quiz_id": "quiz_001",
                "reporter_name": "Thầy Hùng",
                "reporter_email": "hung@example.com",
                "reporter_role": "teacher",
                "description": "Đề thi này sao chép nguyên văn bộ đề của tôi.",
                "consent_pdpd": True,
            },
        )
        assert r1.status_code == 200

        # 2. Báo lỗi kỹ thuật -> gửi về hotro@hocnhanhtn.online + xác nhận cho người gửi
        r2 = client.post(
            "/api/auth/legal_report",
            json={
                "report_type": "tech_issue",
                "reporter_name": "Cô Mai",
                "reporter_email": "mai@example.com",
                "reporter_role": "teacher",
                "description": "Tải file Word lên bị thiếu hình ảnh câu 5.",
                "consent_pdpd": True,
            },
        )
        assert r2.status_code == 200

        # 3. Người dùng để SĐT thay vì email -> chỉ gửi về hộp thư quản trị, không lỗi
        r3 = client.post(
            "/api/auth/legal_report",
            json={
                "report_type": "wrong_answer",
                "quiz_id": "quiz_002",
                "reporter_email": "0901234567",
                "description": "Đáp án câu 10 bị nhầm giữa B và C.",
                "consent_pdpd": True,
            },
        )
        assert r3.status_code == 200

    assert len(mock_factory.calls) == 5
    # Call 0 & 1: copyright
    assert mock_factory.calls[0]["json"]["to"] == ["khieunai@hocnhanhtn.online"]
    assert mock_factory.calls[0]["json"]["reply_to"] == "hung@example.com"
    assert mock_factory.calls[1]["json"]["to"] == ["hung@example.com"]
    assert mock_factory.calls[1]["json"]["reply_to"] == "khieunai@hocnhanhtn.online"

    # Call 2 & 3: tech_issue
    assert mock_factory.calls[2]["json"]["to"] == ["hotro@hocnhanhtn.online"]
    assert mock_factory.calls[2]["json"]["reply_to"] == "mai@example.com"
    assert mock_factory.calls[3]["json"]["to"] == ["mai@example.com"]
    assert mock_factory.calls[3]["json"]["reply_to"] == "hotro@hocnhanhtn.online"

    # Call 4: phone number only -> admin only
    assert mock_factory.calls[4]["json"]["to"] == ["hotro@hocnhanhtn.online"]
    assert mock_factory.calls[4]["json"]["reply_to"] == "hotro@hocnhanhtn.online"
