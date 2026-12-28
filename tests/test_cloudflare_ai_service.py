"""
Kiểm thử đơn vị cho services/cloudflare_ai_service.py (Bước 1/4).
Sử dụng httpx.MockTransport để cô lập hoàn toàn khỏi mạng thực tế.
"""

from __future__ import annotations

import asyncio
import json
import os
import sys
import time

import httpx
import pytest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from app.config.settings import settings
from services.cloudflare_ai_service import (
    DEFAULT_CLOUDFLARE_MODELS,
    CloudflareAIConfig,
    CloudflareAIException,
    CloudflareQuotaGuard,
    call_cloudflare_ai,
    cloudflare_quota_guard,
    load_cloudflare_ai_config,
    mask_cf_token,
    ping_cloudflare_ai,
    sanitize_cf_error_text,
)


@pytest.fixture(autouse=True)
def reset_guard():
    from core.state import SETTINGS_CACHE

    SETTINGS_CACHE.pop("cloudflare_ai", None)
    cloudflare_quota_guard.reset()
    yield
    SETTINGS_CACHE.pop("cloudflare_ai", None)
    cloudflare_quota_guard.reset()


def _clear_cf_env(monkeypatch: pytest.MonkeyPatch) -> None:
    for var in (
        "CLOUDFLARE_ACCOUNT_ID",
        "R2_ACCOUNT_ID",
        "CLOUDFLARE_API_TOKEN",
        "CLOUDFLARE_WORKERS_AI_TOKEN",
        "CLOUDFLARE_AI_GATEWAY_ID",
        "CLOUDFLARE_AI_GATEWAY_TOKEN",
        "CLOUDFLARE_AI_MODELS",
        "CLOUDFLARE_AI_ENABLED",
        "CLOUDFLARE_AI_TIMEOUT",
    ):
        monkeypatch.delenv(var, raising=False)


def test_load_config_from_env_and_r2_fallback(monkeypatch: pytest.MonkeyPatch):
    _clear_cf_env(monkeypatch)
    monkeypatch.setenv("R2_ACCOUNT_ID", "acc-from-r2")
    monkeypatch.setenv("CLOUDFLARE_WORKERS_AI_TOKEN", "tok-secret-123456")
    monkeypatch.setenv("CLOUDFLARE_AI_MODELS", "model-a, model-b")

    cfg = load_cloudflare_ai_config()
    assert cfg.account_id == "acc-from-r2"
    assert cfg.api_token == "tok-secret-123456"
    assert cfg.models == ["model-a", "model-b"]
    assert cfg.enabled is True
    assert cfg.is_configured is True


def test_load_config_override_and_disabled(monkeypatch: pytest.MonkeyPatch):
    _clear_cf_env(monkeypatch)
    monkeypatch.setenv("CLOUDFLARE_ACCOUNT_ID", "acc-env")
    monkeypatch.setenv("CLOUDFLARE_API_TOKEN", "tok-env")
    monkeypatch.setenv("CLOUDFLARE_AI_ENABLED", "false")

    cfg_disabled = load_cloudflare_ai_config()
    assert cfg_disabled.enabled is False
    assert cfg_disabled.is_configured is False
    assert cfg_disabled.models == DEFAULT_CLOUDFLARE_MODELS

    cfg_override = load_cloudflare_ai_config(
        override={"enabled": True, "gateway_id": "gw-main", "models": ["@cf/qwen/qwen3.8-27b"]}
    )
    assert cfg_override.is_configured is True
    assert cfg_override.gateway_id == "gw-main"
    assert cfg_override.models == ["@cf/qwen/qwen3.8-27b"]


def test_urls_direct_vs_gateway():
    direct = CloudflareAIConfig(account_id="acc123", api_token="tok123")
    assert direct.chat_completions_url == "https://api.cloudflare.com/client/v4/accounts/acc123/ai/v1/chat/completions"
    assert direct.gemini_gateway_base_url == ""

    gw = CloudflareAIConfig(account_id="acc123", api_token="tok123", gateway_id="hocnhanhtn-gw")
    assert gw.chat_completions_url == "https://gateway.ai.cloudflare.com/v1/acc123/hocnhanhtn-gw/workers-ai/v1/chat/completions"
    assert gw.gemini_gateway_base_url == "https://gateway.ai.cloudflare.com/v1/acc123/hocnhanhtn-gw/google-ai-studio"


def test_settings_properties_read_env_dynamically(monkeypatch: pytest.MonkeyPatch):
    _clear_cf_env(monkeypatch)
    monkeypatch.setenv("R2_ACCOUNT_ID", "r2-acc-999")
    monkeypatch.setenv("CLOUDFLARE_API_TOKEN", "cf-tok-999")
    monkeypatch.setenv("CLOUDFLARE_AI_GATEWAY_ID", "gw-999")
    monkeypatch.setenv("CLOUDFLARE_AI_GATEWAY_TOKEN", "gw-tok-999")
    monkeypatch.setenv("CLOUDFLARE_AI_MODELS", "@cf/qwen/qwen3.8-27b")
    monkeypatch.setenv("CLOUDFLARE_AI_ENABLED", "0")

    assert settings.CLOUDFLARE_ACCOUNT_ID == "r2-acc-999"
    assert settings.CLOUDFLARE_API_TOKEN == "cf-tok-999"
    assert settings.CLOUDFLARE_AI_GATEWAY_ID == "gw-999"
    assert settings.CLOUDFLARE_AI_GATEWAY_TOKEN == "gw-tok-999"
    assert settings.CLOUDFLARE_AI_MODELS == "@cf/qwen/qwen3.8-27b"
    assert settings.CLOUDFLARE_AI_ENABLED is False


def test_call_success_openai_string_and_gateway_headers():
    captured: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        captured["auth"] = request.headers.get("authorization")
        captured["aig"] = request.headers.get("cf-aig-authorization")
        captured["body"] = json.loads(request.content.decode("utf-8"))
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"role": "assistant", "content": "  Đáp án đúng là A.  "}}],
                "usage": {"prompt_tokens": 120, "completion_tokens": 45, "total_tokens": 165},
            },
        )

    cfg = CloudflareAIConfig(
        account_id="acc01",
        api_token="cf-token-super-secret",
        gateway_id="gw01",
        gateway_token="gw-token-super-secret",
        models=["@cf/qwen/qwen3.8-27b"],
    )

    async def _run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await call_cloudflare_ai(
                prompt="Giải câu 1",
                system_instruction="Bạn là giáo viên Toán.",
                config=cfg,
                json_mode=True,
                max_tokens=512,
                http_client=client,
            )

    res = asyncio.run(_run())
    assert captured["url"] == "https://gateway.ai.cloudflare.com/v1/acc01/gw01/workers-ai/v1/chat/completions"
    assert captured["auth"] == "Bearer cf-token-super-secret"
    assert captured["aig"] == "Bearer gw-token-super-secret"
    assert captured["body"]["response_format"] == {"type": "json_object"}
    assert captured["body"]["max_tokens"] == 512
    assert captured["body"]["messages"][0] == {"role": "system", "content": "Bạn là giáo viên Toán."}
    assert res.text == "Đáp án đúng là A."
    assert res.via_gateway is True
    assert res.prompt_tokens == 120
    assert res.completion_tokens == 45
    assert res.total_tokens == 165

    status = cloudflare_quota_guard.get_status(cfg)
    assert status["today_utc"]["success_calls"] == 1
    assert status["today_utc"]["estimated_prompt_tokens"] == 120


def test_call_success_list_parts_and_native_result_response():
    responses = [
        httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "content": [
                                {"type": "text", "text": "Phần 1"},
                                {"type": "text", "text": "Phần 2"},
                            ]
                        }
                    }
                ]
            },
        ),
        httpx.Response(200, json={"result": {"response": "Kết quả dạng native"}}),
    ]

    def handler(_request: httpx.Request) -> httpx.Response:
        return responses.pop(0)

    cfg = CloudflareAIConfig(account_id="acc02", api_token="tok02", models=["m1"])

    async def _run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            r1 = await call_cloudflare_ai(prompt="p1", config=cfg, http_client=client)
            r2 = await call_cloudflare_ai(prompt="p2", config=cfg, http_client=client)
            return r1, r2

    r1, r2 = asyncio.run(_run())
    assert r1.text == "Phần 1\nPhần 2"
    assert r2.text == "Kết quả dạng native"


def test_fallback_across_retryable_failures():
    attempts: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        model = body["model"]
        attempts.append(model)
        if model == "m-404":
            return httpx.Response(404, json={"error": {"message": "Model not found"}})
        if model == "m-503":
            return httpx.Response(503, json={"error": {"message": "Upstream overloaded"}})
        if model == "m-timeout":
            raise httpx.ReadTimeout("timed out", request=request)
        if model == "m-empty":
            return httpx.Response(200, json={"choices": [{"message": {"content": "   "}}]})
        return httpx.Response(200, json={"choices": [{"message": {"content": "Thành công từ model cuối"}}]})

    cfg = CloudflareAIConfig(
        account_id="acc03",
        api_token="tok03",
        models=["m-404", "m-503", "m-timeout", "m-empty", "m-ok"],
    )

    async def _run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await call_cloudflare_ai(prompt="test fallback", config=cfg, http_client=client)

    res = asyncio.run(_run())
    assert attempts == ["m-404", "m-503", "m-timeout", "m-empty", "m-ok"]
    assert res.model == "m-ok"
    assert res.text == "Thành công từ model cuối"


def test_fail_fast_on_auth_error_without_trying_second_model():
    attempts: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        attempts.append(body["model"])
        return httpx.Response(
            401,
            json={"errors": [{"message": "Invalid Bearer cf-secret-token-xyz-987654"}]},
        )

    cfg = CloudflareAIConfig(
        account_id="acc04",
        api_token="cf-secret-token-xyz-987654",
        models=["m1", "m2"],
    )

    async def _run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            await call_cloudflare_ai(prompt="test auth", config=cfg, http_client=client)

    with pytest.raises(CloudflareAIException) as exc_info:
        asyncio.run(_run())

    err = exc_info.value
    assert attempts == ["m1"]
    assert err.error_code == "CF_AUTH_ERROR"
    assert err.is_auth_error is True
    assert err.is_retryable is False
    assert "cf-secret-token-xyz-987654" not in err.diagnostic["technical_detail"]


def test_daily_quota_429_triggers_fail_fast_until_next_utc_day_or_bypass():
    http_calls = 0

    def handler(_request: httpx.Request) -> httpx.Response:
        nonlocal http_calls
        http_calls += 1
        if http_calls == 1:
            return httpx.Response(
                429,
                json={"error": {"message": "Daily free allocation of 10,000 neurons exceeded"}},
            )
        return httpx.Response(200, json={"choices": [{"message": {"content": "Bypass OK"}}]})

    cfg = CloudflareAIConfig(account_id="acc05", api_token="tok05", models=["m1", "m2"])

    async def _run_first():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            await call_cloudflare_ai(prompt="q1", config=cfg, http_client=client)

    with pytest.raises(CloudflareAIException) as exc1:
        asyncio.run(_run_first())

    assert exc1.value.error_code == "CF_DAILY_QUOTA_EXHAUSTED"
    assert exc1.value.is_daily_quota_exhausted is True
    assert http_calls == 1

    # Lần gọi thứ 2 trong cùng ngày UTC phải fail-fast ngay không bắn HTTP request
    async def _run_second():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            await call_cloudflare_ai(prompt="q2", config=cfg, http_client=client)

    with pytest.raises(CloudflareAIException) as exc2:
        asyncio.run(_run_second())

    assert exc2.value.error_code == "CF_QUOTA_COOLDOWN"
    assert http_calls == 1

    # Khi bypass_quota_guard=True (ví dụ Admin ping) vẫn gọi bình thường
    async def _run_bypass():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await call_cloudflare_ai(prompt="q3", config=cfg, bypass_quota_guard=True, http_client=client)

    res_bypass = asyncio.run(_run_bypass())
    assert res_bypass.text == "Bypass OK"
    assert http_calls == 2

    # Kiểm tra CloudflareQuotaGuard tự mở khi sang ngày UTC mới
    guard = CloudflareQuotaGuard()
    guard.record_failure(
        model="m1",
        error_code="CF_DAILY_QUOTA_EXHAUSTED",
        error_message="10,000 neurons exceeded",
        is_quota_exceeded=True,
        is_daily_quota_exhausted=True,
        now=1700000000.0,
    )
    blocked_same_day, _ = guard.is_blocked(now=1700000010.0, today_utc="2023-11-14")
    blocked_next_day, _ = guard.is_blocked(now=1700090000.0, today_utc="2023-11-15")
    assert blocked_same_day is True
    assert blocked_next_day is False


def test_transient_429_cooldown_and_recovery():
    guard = CloudflareQuotaGuard()
    base_ts = time.time()
    guard.record_failure(
        model="m1",
        error_code="CF_RATE_LIMIT_429",
        error_message="Too many requests",
        is_quota_exceeded=True,
        is_daily_quota_exhausted=False,
        cooldown_seconds=30,
        now=base_ts,
    )
    blocked_now, _ = guard.is_blocked(now=base_ts + 10)
    blocked_after, _ = guard.is_blocked(now=base_ts + 35)
    assert blocked_now is True
    assert blocked_after is False


def test_sanitize_and_mask_tokens():
    tok = "cf_live_token_abcdef123456"
    gw_tok = "gw_live_token_999888777"
    raw = f"Header Authorization: Bearer {tok} failed, gateway={gw_tok}"
    cleaned = sanitize_cf_error_text(raw, known_tokens=[tok, gw_tok])
    assert tok not in cleaned
    assert gw_tok not in cleaned
    assert mask_cf_token(tok) in cleaned
    assert mask_cf_token("short") == "cf_***"
    assert mask_cf_token("") == "UNKNOWN_TOKEN"


def test_ping_cloudflare_ai_scenarios():
    not_cfg = CloudflareAIConfig(account_id="", api_token="")
    res_unconfigured = asyncio.run(ping_cloudflare_ai(config=not_cfg))
    assert res_unconfigured["status"] == "error"
    assert res_unconfigured["error_code"] == "CF_NOT_CONFIGURED"

    def ok_handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"choices": [{"message": {"content": "OK"}}]})

    ok_cfg = CloudflareAIConfig(account_id="acc-ping", api_token="tok-ping-123456", models=["m-ping"])

    async def _run_ping_ok():
        async with httpx.AsyncClient(transport=httpx.MockTransport(ok_handler)) as client:
            return await ping_cloudflare_ai(config=ok_cfg, http_client=client)

    res_ok = asyncio.run(_run_ping_ok())
    assert res_ok["status"] == "success"
    assert res_ok["reply"] == "OK"
    assert res_ok["model"] == "m-ping"
    assert res_ok["token_masked"] == "tok-...3456"

    def err_handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(403, json={"error": {"message": "Forbidden"}})

    async def _run_ping_err():
        async with httpx.AsyncClient(transport=httpx.MockTransport(err_handler)) as client:
            return await ping_cloudflare_ai(config=ok_cfg, http_client=client)

    res_err = asyncio.run(_run_ping_err())
    assert res_err["status"] == "error"
    assert res_err["error_code"] == "CF_AUTH_ERROR"
