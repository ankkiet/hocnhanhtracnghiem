import os
import sys
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

from datetime import timedelta

from fastapi.testclient import TestClient

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from app.config.settings import settings
from core.security import (
    ACCESS_TOKEN_EXPIRE_DAYS,
    REFRESH_TOKEN_EXPIRE_DAYS,
    create_access_token,
    get_user_from_token,
)
from core.state import QUIZ_CACHE, USER_CACHE
from main import app


class TestAuthAndExamLoginFixes(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        QUIZ_CACHE.clear()
        USER_CACHE.clear()

    def tearDown(self):
        QUIZ_CACHE.clear()
        USER_CACHE.clear()

    @patch("app.services.auth_service._get_db")
    @patch("app.services.auth_service.get_user_from_token")
    def test_auth_me_accepts_query_token_and_bearer_header(self, mock_get_user, mock_get_db):
        """GET /api/auth/me phải hỗ trợ cả query param ?token= và header Authorization: Bearer."""
        mock_get_db.return_value = MagicMock()
        mock_get_user.return_value = {
            "id": "stu_001",
            "username": "student01@example.com",
            "email": "student01@example.com",
            "role": "student",
            "status": "approved",
            "role_selected_at": "2026-12-01T00:00:00+00:00",
            "full_name": "Nguyễn Văn An",
            "class_name": "12A1",
            "school": "THPT Chu Văn An",
            "phone": "0912345678",
        }

        # 1. Qua Authorization: Bearer <token>
        res_hdr = self.client.get(
            "/api/auth/me",
            headers={"Authorization": "Bearer valid_header_token"},
        )
        self.assertEqual(res_hdr.status_code, 200)
        data_hdr = res_hdr.json()
        self.assertEqual(data_hdr["status"], "success")
        self.assertEqual(data_hdr["full_name"], "Nguyễn Văn An")
        self.assertEqual(data_hdr["class_name"], "12A1")
        mock_get_user.assert_called_with("valid_header_token", mock_get_db.return_value)

        # 2. Qua query ?token=<token>
        res_q = self.client.get("/api/auth/me?token=valid_query_token")
        self.assertEqual(res_q.status_code, 200)
        self.assertEqual(res_q.json()["school"], "THPT Chu Văn An")
        mock_get_user.assert_called_with("valid_query_token", mock_get_db.return_value)

        # 3. Không có token -> 401
        res_empty = self.client.get("/api/auth/me")
        self.assertEqual(res_empty.status_code, 401)

    @patch("app.services.auth_service._get_db")
    def test_google_login_returns_refresh_token(self, mock_get_db):
        """POST /api/auth/google trả về đầy đủ token, access_token và refresh_token."""
        mock_db = MagicMock()
        mock_get_db.return_value = mock_db

        existing_doc = MagicMock()
        existing_doc.id = "u_google_1"
        existing_doc.to_dict.return_value = {
            "email": "hs@example.com",
            "username": "hs@example.com",
            "full_name": "Học Sinh Google",
            "role": "student",
            "status": "approved",
            "role_selected_at": "2026-12-01T00:00:00Z",
            "class_name": "11A2",
            "school": "THPT A",
        }
        mock_db.collection.return_value.where.return_value.limit.return_value.get.return_value = [existing_doc]

        with patch(
            "app.services.auth_service.AuthService.verify_google_payload",
            new=AsyncMock(return_value={
                "email": "hs@example.com",
                "name": "Học Sinh Google",
                "picture": "https://example.com/av.png",
                "sub": "g_sub_1",
            }),
        ):
            res = self.client.post("/api/auth/google", json={"credential": "fake_id_token"})

        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(data["status"], "success")
        self.assertTrue(data.get("token"))
        self.assertEqual(data.get("access_token"), data.get("token"))
        self.assertTrue(data.get("refresh_token"))

    @patch("app.services.auth_service._get_db")
    @patch("app.services.auth_service.get_user_from_token")
    def test_delete_my_account_passes_db_and_succeeds(self, mock_get_user, mock_get_db):
        """POST /api/auth/delete_my_account gọi get_user_from_token(token, db) không bị thiếu tham số db."""
        mock_db = MagicMock()
        mock_get_db.return_value = mock_db
        mock_get_user.return_value = {
            "id": "u_del_1",
            "username": "deluser@example.com",
            "email": "deluser@example.com",
            "role": "student",
        }
        mock_db.collection.return_value.where.return_value.get.return_value = []

        res = self.client.post(
            "/api/auth/delete_my_account",
            json={"token": "valid_student_token", "reason": "Không còn nhu cầu"},
        )
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json().get("status"), "success")
        mock_get_user.assert_called_once_with("valid_student_token", mock_db)
        mock_db.collection.return_value.document.assert_any_call("u_del_1")

    def test_require_login_enforced_on_start_and_submit_exam(self):
        """Khi đề thi bật require_login, start_exam và submit_exam phải từ chối khách chưa đăng nhập (401)."""
        mock_db = MagicMock()
        quiz_id = "QUIZ_REQ_LOGIN_1"
        quiz_doc = MagicMock()
        quiz_doc.exists = True
        quiz_doc.to_dict.return_value = {
            "title": "Đề thi yêu cầu đăng nhập",
            "status": "published",
            "mode": "exam",
            "time_limit": 15,
            "settings": {"require_login": True},
            "data": [
                {
                    "question": "1 + 1 = ?",
                    "options": ["A. 1", "B. 2", "C. 3", "D. 4"],
                    "correct_answer": "B. 2",
                    "type": "mcq",
                }
            ],
        }
        sub_doc = MagicMock()
        sub_doc.id = "sub_123"
        quiz_ref = MagicMock()
        quiz_ref.get.return_value = quiz_doc
        quiz_ref.collection.return_value.document.return_value = sub_doc
        mock_db.collection.return_value.document.return_value = quiz_ref

        valid_token = create_access_token({
            "sub": "stu_verified_1",
            "username": "hs@example.com",
            "role": "student",
            "full_name": "Trần Văn B",
        })

        with patch("app.services.student_service._get_db", return_value=mock_db), \
             patch("app.services.student_service._get_user_from_token", side_effect=lambda tok, db: {"id": "stu_verified_1", "role": "student"} if tok == valid_token else None):
            # 1. Start exam không có token -> 401
            r_start_anon = self.client.post("/api/student/start_exam", json={
                "quiz_id": quiz_id,
                "student_name": "Khách",
                "student_token": "",
            })
            self.assertEqual(r_start_anon.status_code, 401)

            # 2. Submit exam không có token -> 401
            r_sub_anon = self.client.post("/api/student/submit_exam", json={
                "quiz_id": quiz_id,
                "student_name": "Khách",
                "student_token": "",
                "answers": {"0": "B. 2"},
                "time_elapsed": 10,
                "mode": "exam",
            })
            self.assertEqual(r_sub_anon.status_code, 401)

            # 3. Start exam với token hợp lệ -> 200
            r_start_ok = self.client.post("/api/student/start_exam", json={
                "quiz_id": quiz_id,
                "student_name": "Trần Văn B",
                "student_token": valid_token,
            })
            self.assertEqual(r_start_ok.status_code, 200)
            self.assertEqual(r_start_ok.json()["status"], "success")

    def test_refresh_token_lifetime_exceeds_access_token(self):
        """Refresh Token phải có thời hạn mặc định dài hơn hoặc bằng Access Token."""
        self.assertGreaterEqual(REFRESH_TOKEN_EXPIRE_DAYS, ACCESS_TOKEN_EXPIRE_DAYS)
        self.assertGreaterEqual(settings.REFRESH_TOKEN_EXPIRE_DAYS, ACCESS_TOKEN_EXPIRE_DAYS)

    def test_get_user_from_token_skips_firestore_for_invalid_jwt(self):
        """JWT hết hạn hoặc sai chữ ký phải trả về None ngay mà không tốn lượt đọc Firestore."""
        mock_db = MagicMock()
        expired_jwt = create_access_token(
            {"sub": "stu_exp_1", "role": "student"},
            expires_delta=timedelta(seconds=-10),
        )
        self.assertIsNone(get_user_from_token(expired_jwt, mock_db))
        self.assertIsNone(get_user_from_token("invalid.jwt.signature", mock_db))
        mock_db.collection.assert_not_called()

    def test_get_user_from_token_preserves_legacy_doc_id_lookup(self):
        """Token cũ dạng Firestore document ID (không phải JWT) vẫn tra cứu được trong users."""
        mock_db = MagicMock()
        legacy_doc = MagicMock()
        legacy_doc.exists = True
        legacy_doc.id = "legacy_uid_123"
        legacy_doc.to_dict.return_value = {
            "username": "legacy@example.com",
            "role": "student",
            "status": "approved",
        }
        mock_db.collection.return_value.document.return_value.get.return_value = legacy_doc

        user = get_user_from_token("legacy_uid_123", mock_db)
        self.assertIsNotNone(user)
        self.assertEqual(user["id"], "legacy_uid_123")
        mock_db.collection.assert_called_with("users")
        mock_db.collection.return_value.document.assert_called_with("legacy_uid_123")

    @patch("app.services.auth_service._get_db")
    def test_check_approval_and_update_profile_return_refresh_token(self, mock_get_db):
        """check_approval_status và update_user_profile đều phải trả về refresh_token."""
        mock_db = MagicMock()
        mock_get_db.return_value = mock_db

        user_doc = MagicMock()
        user_doc.exists = True
        user_doc.id = "u_prof_1"
        user_doc.to_dict.return_value = {
            "email": "prof@example.com",
            "username": "prof@example.com",
            "role": "student",
            "status": "approved",
            "full_name": "Nguyễn Thị C",
            "class_name": "12A2",
            "school": "THPT B",
            "phone": "0900000001",
        }
        mock_db.collection.return_value.document.return_value.get.return_value = user_doc

        res_approval = self.client.get("/api/auth/check_approval_status?user_id=u_prof_1")
        self.assertEqual(res_approval.status_code, 200)
        approval_data = res_approval.json()
        self.assertTrue(approval_data.get("token"))
        self.assertEqual(approval_data.get("access_token"), approval_data.get("token"))
        self.assertTrue(approval_data.get("refresh_token"))

        valid_token = create_access_token({
            "sub": "u_prof_1",
            "username": "prof@example.com",
            "role": "student",
            "full_name": "Nguyễn Thị C",
        })
        res_upd = self.client.post(
            "/api/auth/update_profile",
            json={
                "token": valid_token,
                "full_name": "Nguyễn Thị C",
                "class_name": "12A3",
                "school": "THPT B",
                "phone": "0900000001",
            },
        )
        self.assertEqual(res_upd.status_code, 200)
        upd_data = res_upd.json()
        self.assertTrue(upd_data.get("token"))
        self.assertTrue(upd_data.get("refresh_token"))

    def test_frontend_auth_modal_css_and_js_fixes_synced(self):
        """Kiểm tra CSS modal tab, cache-buster và các hàm xử lý đăng nhập trong script đã đồng bộ."""
        index_html = Path("templates/index.html").read_text(encoding="utf-8")
        self.assertIn("/script.js?v=20261218_unslop_missing_ui_v1", index_html)

        # .auth-mobile-tab phải nằm ngoài @media (max-width: 991px) để desktop modal hiển thị đúng
        media_991_pos = index_html.index("@media (max-width: 991px)")
        tab_rule_pos = index_html.index(".auth-mobile-tab {")
        self.assertLess(tab_rule_pos, media_991_pos)

        src = Path("static/js/script.source.js").read_text(encoding="utf-8")
        tpl_src = Path("templates/script.source.js").read_text(encoding="utf-8")
        js_min = Path("static/js/script.js").read_text(encoding="utf-8")
        tpl_min = Path("templates/script.js").read_text(encoding="utf-8")
        self.assertEqual(src, tpl_src)
        self.assertEqual(js_min, tpl_min)

        for required_symbol in (
            "function persistAuthSession(",
            "function syncAuthVarsFromStorage(",
            "function getLatestAuthToken(",
            "function isJwtTokenExpired(",
            "async function tryRefreshAuthToken(",
            "async function ensureFreshAuthToken(",
            "async function syncExamUserProfileFromServer(",
            "async function refreshExamStateAfterLogin(",
            "isExamAuthModalOpen",
            "keepExamAuthModal",
            "_examAuthPopupInProgress",
            "_pendingExamSubmitAfterLogin",
        ):
            self.assertIn(required_symbol, src)

        for min_symbol in (
            "persistAuthSession",
            "syncAuthVarsFromStorage",
            "getLatestAuthToken",
            "isJwtTokenExpired",
            "tryRefreshAuthToken",
            "ensureFreshAuthToken",
            "syncExamUserProfileFromServer",
            "refreshExamStateAfterLogin",
            "_examAuthPopupInProgress",
            "_pendingExamSubmitAfterLogin",
        ):
            self.assertIn(min_symbol, js_min)
