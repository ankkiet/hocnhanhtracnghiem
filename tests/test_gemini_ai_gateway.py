"""
Kiểm thử đơn vị cho tích hợp Cloudflare AI Gateway trên luồng Gemini (Bước 2/4).
"""

from __future__ import annotations

import asyncio
import os
import sys
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from app.config.settings import settings
from services.ai_service import (
    _client_pool,
    call_gemini_with_fallback,
    clear_gemini_client_pool,
    get_gemini_client,
    get_gemini_gateway_status,
    sanitize_error_text,
)
from services.cloudflare_ai_service import get_gemini_gateway_options


@pytest.fixture(autouse=True)
def reset_gateway_state(monkeypatch: pytest.MonkeyPatch):
    from core.state import SETTINGS_CACHE

    SETTINGS_CACHE.pop("cloudflare_ai", None)
    clear_gemini_client_pool()
    for var in (
        "CLOUDFLARE_ACCOUNT_ID",
        "R2_ACCOUNT_ID",
        "CLOUDFLARE_API_TOKEN",
        "CLOUDFLARE_WORKERS_AI_TOKEN",
        "CLOUDFLARE_AI_GATEWAY_ID",
        "CLOUDFLARE_AI_GATEWAY_TOKEN",
        "CLOUDFLARE_AI_ENABLED",
        "CLOUDFLARE_GEMINI_GATEWAY_ENABLED",
    ):
        monkeypatch.delenv(var, raising=False)
    yield
    SETTINGS_CACHE.pop("cloudflare_ai", None)
    clear_gemini_client_pool()


def test_get_gemini_gateway_options_and_flags(monkeypatch: pytest.MonkeyPatch):
    # Thiếu gateway_id -> None
    monkeypatch.setenv("CLOUDFLARE_ACCOUNT_ID", "acc-gw-01")
    assert get_gemini_gateway_options() is None

    # Đủ account_id + gateway_id + gateway_token -> bật Gateway đầy đủ header
    monkeypatch.setenv("CLOUDFLARE_AI_GATEWAY_ID", "hocnhanhtn-gw")
    monkeypatch.setenv("CLOUDFLARE_AI_GATEWAY_TOKEN", "gw-secret-tok-123")
    opts = get_gemini_gateway_options()
    assert opts is not None
    assert opts["base_url"] == "https://gateway.ai.cloudflare.com/v1/acc-gw-01/hocnhanhtn-gw/google-ai-studio"
    assert opts["gateway_id"] == "hocnhanhtn-gw"
    assert opts["headers"] == {"cf-aig-authorization": "Bearer gw-secret-tok-123"}
    assert opts["has_gateway_token"] is True

    # Không có gateway_token -> vẫn bật Gateway nhưng không thêm header auth
    monkeypatch.delenv("CLOUDFLARE_AI_GATEWAY_TOKEN", raising=False)
    opts_no_tok = get_gemini_gateway_options()
    assert opts_no_tok is not None
    assert opts_no_tok["headers"] == {}
    assert opts_no_tok["has_gateway_token"] is False

    # Tắt bằng CLOUDFLARE_GEMINI_GATEWAY_ENABLED=false -> None
    monkeypatch.setenv("CLOUDFLARE_GEMINI_GATEWAY_ENABLED", "false")
    assert settings.CLOUDFLARE_GEMINI_GATEWAY_ENABLED is False
    assert get_gemini_gateway_options() is None

    # Bật lại Gemini gateway nhưng tắt CLOUDFLARE_AI_ENABLED=0 -> None
    monkeypatch.setenv("CLOUDFLARE_GEMINI_GATEWAY_ENABLED", "true")
    monkeypatch.setenv("CLOUDFLARE_AI_ENABLED", "0")
    assert get_gemini_gateway_options() is None


def test_get_gemini_client_direct_vs_gateway_and_pool_isolation(monkeypatch: pytest.MonkeyPatch):
    created_calls: list[dict] = []

    def fake_client_ctor(**kwargs):
        created_calls.append(kwargs)
        return SimpleNamespace(**kwargs)

    with patch("google.genai.Client", side_effect=fake_client_ctor):
        # 1. Chưa cấu hình Gateway -> direct, không truyền http_options
        c1 = get_gemini_client("AIzaSyTestKeyDirect123456789012345")
        assert len(created_calls) == 1
        assert "http_options" not in created_calls[0]
        assert get_gemini_client("AIzaSyTestKeyDirect123456789012345") is c1

        # 2. Bật Gateway -> tạo client mới với HttpOptions(base_url, headers)
        monkeypatch.setenv("CLOUDFLARE_ACCOUNT_ID", "acc-pool")
        monkeypatch.setenv("CLOUDFLARE_AI_GATEWAY_ID", "gw-alpha")
        monkeypatch.setenv("CLOUDFLARE_AI_GATEWAY_TOKEN", "raw-gateway-secret-token")

        c2 = get_gemini_client("AIzaSyTestKeyDirect123456789012345")
        assert c2 is not c1
        assert len(created_calls) == 2
        http_opt = created_calls[1]["http_options"]
        assert http_opt.base_url == "https://gateway.ai.cloudflare.com/v1/acc-pool/gw-alpha/google-ai-studio"
        assert http_opt.headers == {"cf-aig-authorization": "Bearer raw-gateway-secret-token"}

        # Kiểm tra pool key không bao giờ lưu thô raw token
        for pool_k in _client_pool:
            assert "raw-gateway-secret-token" not in pool_k

        # 3. Đổi gateway_id ở runtime -> tạo client mới cho gateway mới
        monkeypatch.setenv("CLOUDFLARE_AI_GATEWAY_ID", "gw-beta")
        c3 = get_gemini_client("AIzaSyTestKeyDirect123456789012345")
        assert c3 is not c2
        assert len(created_calls) == 3
        assert created_calls[2]["http_options"].base_url.endswith("/gw-beta/google-ai-studio")

        # 4. use_gateway=False -> quay về direct client đã pool trước đó
        c_direct_again = get_gemini_client("AIzaSyTestKeyDirect123456789012345", use_gateway=False)
        assert c_direct_again is c1


def test_call_gemini_with_fallback_uses_gateway_normally(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("CLOUDFLARE_ACCOUNT_ID", "acc-ok")
    monkeypatch.setenv("CLOUDFLARE_AI_GATEWAY_ID", "gw-ok")

    gw_client = MagicMock()
    gw_client.aio.models.generate_content = MagicMock()

    async def ok_generate_content(**_kwargs):
        return SimpleNamespace(text='[{"ok": true}]')

    gw_client.aio.models.generate_content.side_effect = ok_generate_content

    seen_use_gateway: list[object] = []

    def fake_get_client(api_key: str, *, use_gateway=None, gateway_config=None):
        seen_use_gateway.append(use_gateway)
        return gw_client

    with patch("services.ai_service.get_gemini_client", side_effect=fake_get_client):
        res = asyncio.run(
            call_gemini_with_fallback(
                prompt="Test gateway",
                api_keys=["AIzaSyKeyGatewayOK12345678901234567"],
            )
        )

    assert res.text == '[{"ok": true}]'
    assert seen_use_gateway == [None]


def test_call_gemini_with_fallback_falls_back_to_direct_on_gateway_error(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("CLOUDFLARE_ACCOUNT_ID", "acc-fb")
    monkeypatch.setenv("CLOUDFLARE_AI_GATEWAY_ID", "gw-fb")

    gw_client = MagicMock()
    direct_client = MagicMock()

    async def fail_gateway(**_kwargs):
        raise RuntimeError("502 Bad Gateway from gateway.ai.cloudflare.com")

    async def ok_direct(**_kwargs):
        return SimpleNamespace(text='{"fallback": "direct"}')

    gw_client.aio.models.generate_content.side_effect = fail_gateway
    direct_client.aio.models.generate_content.side_effect = ok_direct

    call_modes: list[object] = []

    def fake_get_client(_api_key: str, *, use_gateway=None, gateway_config=None):
        call_modes.append(use_gateway)
        return direct_client if use_gateway is False else gw_client

    with patch("services.ai_service.get_gemini_client", side_effect=fake_get_client):
        res = asyncio.run(
            call_gemini_with_fallback(
                prompt="Test gateway fallback",
                api_keys=["AIzaSyKeyGatewayFB12345678901234567"],
            )
        )

    assert res.text == '{"fallback": "direct"}'
    assert None in call_modes
    assert False in call_modes


def test_call_gemini_quota_429_rotates_key_without_direct_fallback(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("CLOUDFLARE_ACCOUNT_ID", "acc-429")
    monkeypatch.setenv("CLOUDFLARE_AI_GATEWAY_ID", "gw-429")

    client_k1 = MagicMock()
    client_k2 = MagicMock()

    async def fail_429(**_kwargs):
        raise RuntimeError("429 RESOURCE_EXHAUSTED quota exceeded")

    async def ok_k2(**_kwargs):
        return SimpleNamespace(text='{"key": 2}')

    client_k1.aio.models.generate_content.side_effect = fail_429
    client_k2.aio.models.generate_content.side_effect = ok_k2

    seen_calls: list[tuple[str, object]] = []

    def fake_get_client(api_key: str, *, use_gateway=None, gateway_config=None):
        seen_calls.append((api_key, use_gateway))
        return client_k1 if "KeyOne" in api_key else client_k2

    with patch("services.ai_service.get_gemini_client", side_effect=fake_get_client):
        res = asyncio.run(
            call_gemini_with_fallback(
                prompt="Test 429 rotate",
                api_keys=[
                    "AIzaSyKeyOneQuota123456789012345678",
                    "AIzaSyKeyTwoValid123456789012345678",
                ],
            )
        )

    assert res.text == '{"key": 2}'
    assert all(mode is None for _, mode in seen_calls)
    assert len(seen_calls) == 2


def test_sanitize_error_text_and_gateway_status(monkeypatch: pytest.MonkeyPatch):
    raw = "Error with AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz1234567 and Authorization: Bearer cf_gateway_secret_987654"
    cleaned = sanitize_error_text(raw)
    assert "AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz1234567" not in cleaned
    assert "cf_gateway_secret_987654" not in cleaned
    assert "AIzaSyA..." in cleaned
    assert "cf_g...7654" in cleaned

    status_off = get_gemini_gateway_status()
    assert status_off["enabled"] is False

    monkeypatch.setenv("CLOUDFLARE_ACCOUNT_ID", "acc-st")
    monkeypatch.setenv("CLOUDFLARE_AI_GATEWAY_ID", "gw-st")
    monkeypatch.setenv("CLOUDFLARE_AI_GATEWAY_TOKEN", "gw-tok-st")
    status_on = get_gemini_gateway_status()
    assert status_on["enabled"] is True
    assert status_on["gateway_id"] == "gw-st"
    assert status_on["has_gateway_token"] is True
    assert status_on["base_url"] == "https://gateway.ai.cloudflare.com/v1/acc-st/gw-st/google-ai-studio"
