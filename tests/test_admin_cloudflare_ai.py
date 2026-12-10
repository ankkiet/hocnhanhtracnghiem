"""
Kiểm thử cho Admin API & giao diện quản trị Cloudflare AI (Bước 4/4).
"""

from __future__ import annotations

import hashlib
import os
import sys
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from app.api.routes.admin import router as admin_router
from core.state import SETTINGS_CACHE
from services.ai_orchestrator import ai_orchestrator_stats, get_cross_check_mode
from services.ai_service import clear_gemini_client_pool
from services.cloudflare_ai_service import cloudflare_quota_guard, load_cloudflare_ai_config


class _InMemorySettingsDoc:
    def __init__(self, store: dict, doc_id: str) -> None:
        self._store = store
        self._doc_id = doc_id

    @property
    def exists(self) -> bool:
        return self._doc_id in self._store

    def to_dict(self):
        return dict(self._store[self._doc_id]) if self._doc_id in self._store else {}

    def get(self):
        return self

    def set(self, payload: dict, merge: bool = False):
        if merge and self._doc_id in self._store:
            self._store[self._doc_id].update(dict(payload))
        else:
            self._store[self._doc_id] = dict(payload)


def _make_fake_db(initial_docs: dict | None = None):
    store = dict(initial_docs or {})
    mock_db = MagicMock()

    def collection_side_effect(name: str):
        coll = MagicMock()
        if name == "settings":
            coll.document.side_effect = lambda doc_id: _InMemorySettingsDoc(store, doc_id)
        return coll

    mock_db.collection.side_effect = collection_side_effect
    return mock_db, store


@pytest.fixture(autouse=True)
def reset_admin_cf_state(monkeypatch: pytest.MonkeyPatch):
    SETTINGS_CACHE.pop("cloudflare_ai", None)
    clear_gemini_client_pool()
    cloudflare_quota_guard.reset()
    ai_orchestrator_stats.reset()
    for var in (
        "CLOUDFLARE_ACCOUNT_ID",
        "R2_ACCOUNT_ID",
        "CLOUDFLARE_API_TOKEN",
        "CLOUDFLARE_WORKERS_AI_TOKEN",
        "CLOUDFLARE_AI_GATEWAY_ID",
        "CLOUDFLARE_AI_GATEWAY_TOKEN",
        "CLOUDFLARE_AI_MODELS",
        "CLOUDFLARE_AI_ENABLED",
        "CLOUDFLARE_GEMINI_GATEWAY_ENABLED",
        "AI_CROSS_CHECK_MODE",
    ):
        monkeypatch.delenv(var, raising=False)
    yield
    SETTINGS_CACHE.pop("cloudflare_ai", None)
    clear_gemini_client_pool()
    cloudflare_quota_guard.reset()
    ai_orchestrator_stats.reset()


def test_get_cloudflare_ai_config_masks_tokens():
    app = FastAPI()
    app.include_router(admin_router)
    client = TestClient(app)

    fake_db, _ = _make_fake_db(
        {
            "cloudflare_ai": {
                "account_id": "acc-admin-01",
                "api_token": "cf_raw_secret_token_999888",
                "gateway_id": "gw-admin-01",
                "gateway_token": "gw_raw_secret_token_111222",
                "models": ["@cf/qwen/qwen3.8-27b"],
                "enabled": True,
                "gemini_gateway_enabled": True,
                "cross_check_mode": "dual",
            }
        }
    )

    with patch("app.api.routes.admin._get_db", return_value=fake_db), patch(
        "app.api.routes.admin.verify_admin_access",
        return_value=({"role": "admin"}, "admin-uid"),
    ):
        resp = client.get("/api/admin/cloudflare_ai_config?admin_token=valid-admin")

    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "success"
    assert data["account_id"] == "acc-admin-01"
    assert data["has_api_token"] is True
    assert data["api_token_masked"] == "cf_r...9888"
    assert data["gateway_id"] == "gw-admin-01"
    assert data["has_gateway_token"] is True
    assert data["gateway_token_masked"] == "gw_r...1222"
    assert data["models"] == ["@cf/qwen/qwen3.8-27b"]
    assert data["cross_check_mode"] == "dual"
    assert data["is_configured"] is True
    assert "cf_raw_secret_token_999888" not in resp.text
    assert "gw_raw_secret_token_111222" not in resp.text


def test_set_cloudflare_ai_persists_preserves_and_clears_tokens_and_audits():
    app = FastAPI()
    app.include_router(admin_router)
    client = TestClient(app)

    fake_db, store = _make_fake_db()

    with patch("app.api.routes.admin._get_db", return_value=fake_db), patch(
        "app.api.routes.admin.verify_admin_access",
        return_value=({"role": "admin"}, "admin-uid"),
    ), patch("app.api.routes.admin.audit_service.record_event") as mock_audit, patch(
        "services.ai_service.clear_gemini_client_pool"
    ) as mock_clear_pool:
        # 1. Lưu cấu hình mới đầy đủ
        r1 = client.post(
            "/api/admin/set_cloudflare_ai",
            json={
                "admin_token": "valid-admin",
                "account_id": "acc-save-01",
                "api_token": "cf_saved_secret_123456",
                "gateway_id": "gw-save-01",
                "gateway_token": "gw_saved_secret_654321",
                "models": ["@cf/qwen/qwen3.8-27b", "@cf/google/gemma-4-26b-a4b-it"],
                "enabled": True,
                "gemini_gateway_enabled": True,
                "cross_check_mode": "dual",
            },
        )
        assert r1.status_code == 200
        assert store["cloudflare_ai"]["api_token"] == "cf_saved_secret_123456"
        assert mock_clear_pool.call_count == 1

        # Kiểm tra runtime helpers đọc được ngay từ SETTINGS_CACHE
        cfg_now = load_cloudflare_ai_config()
        assert cfg_now.account_id == "acc-save-01"
        assert cfg_now.api_token == "cf_saved_secret_123456"
        assert cfg_now.gateway_id == "gw-save-01"
        assert get_cross_check_mode() == "dual"

        # Kiểm tra audit log không chứa raw token
        audit_kwargs = mock_audit.call_args.kwargs
        assert audit_kwargs["action"] == "ADMIN_SET_CLOUDFLARE_AI"
        audit_str = str(audit_kwargs["details"])
        assert "cf_saved_secret_123456" not in audit_str
        assert "gw_saved_secret_654321" not in audit_str

        # 2. Cập nhật từng phần (partial update: chỉ đổi enabled & cross_check_mode) -> giữ nguyên toàn bộ token, ID, models đã lưu
        r_partial = client.post(
            "/api/admin/set_cloudflare_ai",
            json={
                "admin_token": "valid-admin",
                "enabled": False,
                "cross_check_mode": "independent",
            },
        )
        assert r_partial.status_code == 200
        assert store["cloudflare_ai"]["account_id"] == "acc-save-01"
        assert store["cloudflare_ai"]["api_token"] == "cf_saved_secret_123456"
        assert store["cloudflare_ai"]["gateway_id"] == "gw-save-01"
        assert store["cloudflare_ai"]["gateway_token"] == "gw_saved_secret_654321"
        assert store["cloudflare_ai"]["models"] == ["@cf/qwen/qwen3.8-27b", "@cf/google/gemma-4-26b-a4b-it"]
        assert store["cloudflare_ai"]["gemini_gateway_enabled"] is True
        assert store["cloudflare_ai"]["enabled"] is False
        assert get_cross_check_mode() == "independent"

        # 3. Lưu lại với api_token="" và gateway_token="" -> giữ nguyên token cũ
        r2 = client.post(
            "/api/admin/set_cloudflare_ai",
            json={
                "admin_token": "valid-admin",
                "account_id": "acc-save-01",
                "api_token": "",
                "gateway_id": "gw-save-02",
                "gateway_token": "",
                "models": ["@cf/qwen/qwen3.8-27b"],
                "enabled": True,
                "gemini_gateway_enabled": False,
                "cross_check_mode": "independent",
            },
        )
        assert r2.status_code == 200
        assert store["cloudflare_ai"]["api_token"] == "cf_saved_secret_123456"
        assert store["cloudflare_ai"]["gateway_token"] == "gw_saved_secret_654321"
        assert store["cloudflare_ai"]["gateway_id"] == "gw-save-02"
        assert get_cross_check_mode() == "independent"

        # 4. Xóa token khi clear_api_token=True, clear_gateway_token=True
        r3 = client.post(
            "/api/admin/set_cloudflare_ai",
            json={
                "admin_token": "valid-admin",
                "account_id": "acc-save-01",
                "clear_api_token": True,
                "clear_gateway_token": True,
            },
        )
        assert r3.status_code == 200
        assert store["cloudflare_ai"]["api_token"] == ""
        assert store["cloudflare_ai"]["gateway_token"] == ""
        assert load_cloudflare_ai_config().is_configured is False


def test_ping_cloudflare_ai_and_stats_endpoints():
    app = FastAPI()
    app.include_router(admin_router)
    client = TestClient(app)

    fake_db, _ = _make_fake_db(
        {
            "cloudflare_ai": {
                "account_id": "acc-stat-01",
                "api_token": "cf_stat_token_123456",
                "gateway_id": "gw-stat-01",
                "enabled": True,
                "gemini_gateway_enabled": True,
                "cross_check_mode": "dual",
            }
        }
    )

    cloudflare_quota_guard.record_success(model="@cf/qwen/qwen3.8-27b", prompt_tokens=100, completion_tokens=50)
    ai_orchestrator_stats.record(task_type="similar_questions", provider="cloudflare", model="@cf/qwen/qwen3.8-27b")

    with patch("app.api.routes.admin._get_db", return_value=fake_db), patch(
        "app.api.routes.admin.verify_admin_access",
        return_value=({"role": "admin"}, "admin-uid"),
    ):
        # 1. Ping thành công với token override từ form
        with patch(
            "services.cloudflare_ai_service.ping_cloudflare_ai",
            new=AsyncMock(
                return_value={
                    "status": "success",
                    "provider": "cloudflare",
                    "model": "@cf/qwen/qwen3.8-27b",
                    "via_gateway": True,
                    "duration_ms": 120.5,
                    "reply": "OK",
                    "token_masked": "cf_f...9999",
                }
            ),
        ) as mock_ping:
            r_ping = client.post(
                "/api/admin/ping_cloudflare_ai",
                json={
                    "admin_token": "valid-admin",
                    "account_id": "acc-form-01",
                    "api_token": "cf_form_override_9999",
                    "gateway_id": "gw-form-01",
                },
            )
        assert r_ping.status_code == 200
        assert r_ping.json()["status"] == "success"
        called_cfg = mock_ping.call_args.kwargs["config"]
        assert called_cfg.account_id == "acc-form-01"
        assert called_cfg.api_token == "cf_form_override_9999"

        # 2. Ping thất bại
        with patch(
            "services.cloudflare_ai_service.ping_cloudflare_ai",
            new=AsyncMock(
                return_value={
                    "status": "error",
                    "provider": "cloudflare",
                    "error_code": "CF_AUTH_ERROR",
                    "message": "Lỗi xác thực Cloudflare API Token",
                }
            ),
        ):
            r_ping_err = client.post(
                "/api/admin/ping_cloudflare_ai",
                json={"admin_token": "valid-admin"},
            )
        assert r_ping_err.status_code == 200
        assert r_ping_err.json()["status"] == "error"
        assert r_ping_err.json()["error_code"] == "CF_AUTH_ERROR"

        # 3. Endpoint thống kê cloudflare_ai_stats
        r_stats = client.get("/api/admin/cloudflare_ai_stats?admin_token=valid-admin")
        assert r_stats.status_code == 200
        stats_json = r_stats.json()
        assert stats_json["status"] == "success"
        assert stats_json["cloudflare"]["today_utc"]["success_calls"] == 1
        assert stats_json["gemini_gateway"]["enabled"] is True
        assert stats_json["gemini_gateway"]["gateway_id"] == "gw-stat-01"
        assert stats_json["orchestrator"]["by_provider"]["cloudflare"] == 1
        assert stats_json["orchestrator"]["cross_check_mode"] == "dual"


def test_admin_ui_elements_and_js_sync():
    root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
    with open(os.path.join(root, "templates", "index.html"), "r", encoding="utf-8") as f:
        html = f.read()

    for element_id in (
        "adminCloudflareAICard",
        "cfStatStatus",
        "cfStatCallsToday",
        "cfStatGatewayStatus",
        "cfStatOrchestratorTotal",
        "cfCrossCheckModeSelect",
        "cfEnabledCheckbox",
        "saveAdminCloudflareAI()",
        "pingAdminCloudflareAI(this)",
        "loadAdminCloudflareAIStats()",
    ):
        assert element_id in html

    for removed_id in (
        "cfAccountIdInput",
        "cfApiTokenInput",
        "cfGatewayIdInput",
        "cfGatewayTokenInput",
        "cfModelsInput",
        "cfApiTokenHint",
        "cfGatewayTokenHint",
        "cfGeminiGatewayCheckbox",
        "clearAdminCloudflareTokens()",
    ):
        assert removed_id not in html

    def _sha256(rel_path: str) -> str:
        with open(os.path.join(root, rel_path), "rb") as f:
            return hashlib.sha256(f.read()).hexdigest()

    assert _sha256(os.path.join("static", "js", "script.source.js")) == _sha256(
        os.path.join("templates", "script.source.js")
    )
    assert _sha256(os.path.join("static", "js", "script.js")) == _sha256(
        os.path.join("templates", "script.js")
    )
