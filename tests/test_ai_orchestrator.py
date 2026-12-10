"""
Kiểm thử đơn vị cho bộ điều phối đa AI (Bước 3/4):
- Chia việc giữa Cloudflare Workers AI và Google Gemini
- Fallback 2 chiều khi một bên hết hạn mức hoặc lỗi
- Chế độ kiểm tra chéo đáp án song song (dual) và độc lập (independent)
- Giữ nguyên OCR chỉ dùng Gemini
"""

from __future__ import annotations

import asyncio
import json
import os
import sys
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from app.config.settings import settings
from services.ai_orchestrator import (
    ai_orchestrator_stats,
    call_ai_for_task,
    get_cross_check_mode,
)
from services.ai_service import (
    GeminiAPIException,
    cross_check_answers,
    generate_mcq_with_gemini,
    generate_similar_questions,
)
from services.cloudflare_ai_service import (
    CloudflareAIException,
    CloudflareAIResponse,
    cloudflare_quota_guard,
)


@pytest.fixture(autouse=True)
def clean_orchestrator_state(monkeypatch: pytest.MonkeyPatch):
    ai_orchestrator_stats.reset()
    cloudflare_quota_guard.reset()
    for var in (
        "CLOUDFLARE_ACCOUNT_ID",
        "R2_ACCOUNT_ID",
        "CLOUDFLARE_API_TOKEN",
        "CLOUDFLARE_WORKERS_AI_TOKEN",
        "CLOUDFLARE_AI_GATEWAY_ID",
        "CLOUDFLARE_AI_GATEWAY_TOKEN",
        "CLOUDFLARE_AI_ENABLED",
        "CLOUDFLARE_GEMINI_GATEWAY_ENABLED",
        "AI_CROSS_CHECK_MODE",
        "GEMINI_API_KEY",
        "GEMINI_API_KEYS",
    ):
        monkeypatch.delenv(var, raising=False)
    yield
    ai_orchestrator_stats.reset()
    cloudflare_quota_guard.reset()


def _enable_cloudflare(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("CLOUDFLARE_ACCOUNT_ID", "acc-orch-01")
    monkeypatch.setenv("CLOUDFLARE_API_TOKEN", "cf-tok-orch-123456")


def test_similar_questions_prefers_cloudflare_and_falls_back_to_gemini(monkeypatch: pytest.MonkeyPatch):
    _enable_cloudflare(monkeypatch)

    base_q = {
        "type": "mcq",
        "question": "Tính 2 + 3 = ?",
        "options": ["A. 4", "B. 5", "C. 6", "D. 7"],
        "correct_answer": "B. 5",
    }

    cf_calls = 0
    gem_calls = 0

    async def fake_cf(**_kwargs):
        nonlocal cf_calls
        cf_calls += 1
        return CloudflareAIResponse(
            text=json.dumps([
                {
                    "type": "mcq",
                    "question": "Tính 4 + 5 = ?",
                    "options": ["A. 8", "B. 9", "C. 10", "D. 11"],
                    "correct_answer": "B. 9",
                    "explain": "4 + 5 = 9",
                }
            ]),
            model="@cf/qwen/qwen3.8-27b",
        )

    async def fake_gem(**_kwargs):
        nonlocal gem_calls
        gem_calls += 1
        return SimpleNamespace(text="[]")

    with patch("services.cloudflare_ai_service.call_cloudflare_ai", side_effect=fake_cf), patch(
        "services.ai_service.call_gemini_with_fallback", side_effect=fake_gem
    ):
        res1 = asyncio.run(
            generate_similar_questions(base_q, count=1, api_keys=["AIzaSyFakeKey123456789012345678901"])
        )

    assert cf_calls == 1
    assert gem_calls == 0
    assert len(res1) == 1
    assert "4 + 5" in res1[0]["question"]

    # Khi Cloudflare hết hạn mức ngày 429 -> tự động rơi về Gemini
    async def fail_cf_quota(**_kwargs):
        raise CloudflareAIException(
            error_code="CF_DAILY_QUOTA_EXHAUSTED",
            error_name="Hết hạn mức ngày",
            cause="Hết 10.000 Neurons",
            solution="Fallback sang Gemini",
            status_code=429,
            is_quota_exceeded=True,
            is_daily_quota_exhausted=True,
        )

    async def ok_gem_fallback(**_kwargs):
        nonlocal gem_calls
        gem_calls += 1
        return SimpleNamespace(
            text=json.dumps([
                {
                    "type": "mcq",
                    "question": "Tính 6 + 7 = ?",
                    "options": ["A. 12", "B. 13", "C. 14", "D. 15"],
                    "correct_answer": "B. 13",
                    "explain": "6 + 7 = 13",
                }
            ])
        )

    with patch("services.cloudflare_ai_service.call_cloudflare_ai", side_effect=fail_cf_quota), patch(
        "services.ai_service.call_gemini_with_fallback", side_effect=ok_gem_fallback
    ):
        res2 = asyncio.run(
            generate_similar_questions(base_q, count=1, api_keys=["AIzaSyFakeKey123456789012345678901"])
        )

    assert gem_calls == 1
    assert len(res2) == 1
    assert "6 + 7" in res2[0]["question"]
    summary = ai_orchestrator_stats.get_summary()
    assert summary["fallback_count"] == 1
    assert summary["by_provider"]["cloudflare"] == 1
    assert summary["by_provider"]["gemini"] == 1


def test_similar_questions_cloudflare_only_and_endpoint(monkeypatch: pytest.MonkeyPatch):
    _enable_cloudflare(monkeypatch)
    from app.api.routes.teacher import SETTINGS_CACHE, router as teacher_router

    SETTINGS_CACHE["gemini"] = {"time": 9999999999.0, "data": []}

    async def fake_cf(**_kwargs):
        return CloudflareAIResponse(
            text=json.dumps([
                {
                    "type": "mcq",
                    "question": "Tính 10 + 10 = ?",
                    "options": ["A. 10", "B. 20", "C. 30", "D. 40"],
                    "correct_answer": "B. 20",
                    "explain": "10 + 10 = 20",
                }
            ]),
            model="@cf/qwen/qwen3.8-27b",
        )

    app = FastAPI()
    app.include_router(teacher_router)
    client = TestClient(app)

    with patch("services.cloudflare_ai_service.call_cloudflare_ai", side_effect=fake_cf):
        # Gọi trực tiếp hàm service với 0 Gemini key
        direct_res = asyncio.run(
            generate_similar_questions(
                {"type": "mcq", "question": "1 + 1 = ?", "options": ["A. 1", "B. 2"], "correct_answer": "B. 2"},
                count=1,
                api_keys=[],
            )
        )
        assert len(direct_res) == 1

        # Gọi qua API endpoint /api/teacher/generate_similar_questions khi không có Gemini key
        with patch("app.api.routes.teacher._get_db", return_value=None):
            resp = client.post(
                "/api/teacher/generate_similar_questions",
                json={
                    "question": {
                        "type": "mcq",
                        "question": "1 + 1 = ?",
                        "options": ["A. 1", "B. 2"],
                        "correct_answer": "B. 2",
                    },
                    "count": 1,
                },
            )
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "success"
    assert body["count"] == 1
    SETTINGS_CACHE.pop("gemini", None)


def test_cross_check_independent_cloudflare_and_fallback(monkeypatch: pytest.MonkeyPatch):
    _enable_cloudflare(monkeypatch)
    quiz = [
        {
            "type": "mcq",
            "question": "2 + 2 = ?",
            "options": ["A. 3", "B. 4", "C. 5", "D. 6"],
            "correct_answer": "A. 3",
        }
    ]

    async def fake_cf(**_kwargs):
        return CloudflareAIResponse(
            text=json.dumps([{"index": 0, "ai_solved_answer": "B. 4", "explain": "2 + 2 = 4"}]),
            model="@cf/qwen/qwen3.8-27b",
        )

    with patch("services.cloudflare_ai_service.call_cloudflare_ai", side_effect=fake_cf):
        res = asyncio.run(cross_check_answers(quiz, api_keys=[]))

    assert res["status"] == "success"
    assert res["mismatch_count"] == 1
    assert res["ai_providers_used"] == ["cloudflare"]
    assert res["cross_check_mode"] == "independent"

    # Khi Cloudflare lỗi -> tự động rơi sang Gemini
    async def fail_cf(**_kwargs):
        raise RuntimeError("Cloudflare transient error")

    async def ok_gem(**_kwargs):
        return SimpleNamespace(
            text=json.dumps([{"index": 0, "ai_solved_answer": "B. 4", "explain": "Gemini: 2+2=4"}])
        )

    with patch("services.cloudflare_ai_service.call_cloudflare_ai", side_effect=fail_cf), patch(
        "services.ai_service.call_gemini_with_fallback", side_effect=ok_gem
    ):
        res_fb = asyncio.run(cross_check_answers(quiz, api_keys=["AIzaSyKey1234567890123456789012345"]))

    assert res_fb["status"] == "success"
    assert res_fb["mismatch_count"] == 1
    assert res_fb["ai_providers_used"] == ["gemini"]


def test_cross_check_dual_mode_parallel_consensus_and_partial_failure(monkeypatch: pytest.MonkeyPatch):
    _enable_cloudflare(monkeypatch)
    monkeypatch.setenv("AI_CROSS_CHECK_MODE", "dual")
    assert settings.AI_CROSS_CHECK_MODE == "dual"
    assert get_cross_check_mode() == "dual"

    quiz = [
        {
            "type": "mcq",
            "question": "Câu 1: 2 + 2 = ?",
            "options": ["A. 3", "B. 4", "C. 5", "D. 6"],
            "correct_answer": "A. 3",  # Giáo viên chọn sai -> cả 2 AI đều ra B
        },
        {
            "type": "mcq",
            "question": "Câu 2: 3 + 3 = ?",
            "options": ["A. 5", "B. 6", "C. 7", "D. 8"],
            "correct_answer": "B. 6",  # Giáo viên chọn đúng B, chỉ Cloudflare lệch -> single_mismatch
        },
    ]

    async def fake_cf(**_kwargs):
        return CloudflareAIResponse(
            text=json.dumps([
                {"index": 0, "ai_solved_answer": "B. 4", "explain": "CF: 2+2=4"},
                {"index": 1, "ai_solved_answer": "C. 7", "explain": "CF nhầm"},
            ]),
            model="@cf/qwen/qwen3.8-27b",
        )

    async def fake_gem(**_kwargs):
        return SimpleNamespace(
            text=json.dumps([
                {"index": 0, "ai_solved_answer": "B. 4", "explain": "Gemini: 2+2=4"},
                {"index": 1, "ai_solved_answer": "B. 6", "explain": "Gemini: 3+3=6"},
            ])
        )

    with patch("services.cloudflare_ai_service.call_cloudflare_ai", side_effect=fake_cf), patch(
        "services.ai_service.call_gemini_with_fallback", side_effect=fake_gem
    ):
        res_dual = asyncio.run(
            cross_check_answers(quiz, api_keys=["AIzaSyKeyDual1234567890123456789012"])
        )

    assert res_dual["cross_check_mode"] == "dual"
    assert res_dual["ai_providers_used"] == ["cloudflare", "gemini"]
    assert res_dual["mismatch_count"] == 2
    q0_info = res_dual["data"][0]["cross_check_info"]
    q1_info = res_dual["data"][1]["cross_check_info"]
    assert q0_info["ai_consensus"] == "both_mismatch"
    assert "cloudflare" in q0_info["ai_details"] and "gemini" in q0_info["ai_details"]
    assert q1_info["ai_consensus"] == "single_mismatch"

    # Nếu 1 AI lỗi trong lúc chạy dual -> vẫn hoàn tất bằng AI còn lại
    async def fail_cf(**_kwargs):
        raise RuntimeError("CF down")

    with patch("services.cloudflare_ai_service.call_cloudflare_ai", side_effect=fail_cf), patch(
        "services.ai_service.call_gemini_with_fallback", side_effect=fake_gem
    ):
        res_partial = asyncio.run(
            cross_check_answers(quiz, api_keys=["AIzaSyKeyDual1234567890123456789012"])
        )

    assert res_partial["ai_providers_used"] == ["gemini"]
    assert res_partial["mismatch_count"] == 1
    assert res_partial["data"][0]["cross_check_info"]["ai_consensus"] == "single_mismatch"


def test_mcq_extract_prefers_gemini_and_rescues_with_cloudflare(monkeypatch: pytest.MonkeyPatch):
    _enable_cloudflare(monkeypatch)
    sample_text = "Câu 1. Thủ đô Việt Nam là?\nA. Hà Nội\nB. Huế\nC. Đà Nẵng\nD. Cần Thơ\nĐáp án: A"

    cf_calls = 0

    async def fake_cf(**_kwargs):
        nonlocal cf_calls
        cf_calls += 1
        return CloudflareAIResponse(
            text=json.dumps([
                {
                    "question_number": 1,
                    "type": "mcq",
                    "question": "Thủ đô Việt Nam là?",
                    "options": ["A. Hà Nội", "B. Huế", "C. Đà Nẵng", "D. Cần Thơ"],
                    "correct_answer": "A. Hà Nội",
                    "explain": "CF cứu hộ bóc tách",
                }
            ]),
            model="@cf/qwen/qwen3.8-27b",
        )

    async def ok_gem(**_kwargs):
        return SimpleNamespace(
            text=json.dumps([
                {
                    "question_number": 1,
                    "type": "mcq",
                    "question": "Thủ đô Việt Nam là?",
                    "options": ["A. Hà Nội", "B. Huế", "C. Đà Nẵng", "D. Cần Thơ"],
                    "correct_answer": "A. Hà Nội",
                    "explain": "Gemini chính",
                }
            ])
        )

    # 1. Gemini thành công -> không động vào Cloudflare
    with patch("services.ai_service.call_gemini_with_fallback", side_effect=ok_gem), patch(
        "services.cloudflare_ai_service.call_cloudflare_ai", side_effect=fake_cf
    ):
        extracted_gem = asyncio.run(
            generate_mcq_with_gemini(sample_text, api_keys=["AIzaSyKeyMain123456789012345678901"])
        )
    assert cf_calls == 0
    assert extracted_gem[0]["explain"] == "Gemini chính"

    # 2. Gemini hết sạch quota -> Cloudflare tự cứu hộ
    async def fail_gem_429(**_kwargs):
        raise GeminiAPIException({"error_code": "QUOTA_EXCEEDED_429", "error_name": "429", "cause": "Hết quota", "solution": ""})

    with patch("services.ai_service.call_gemini_with_fallback", side_effect=fail_gem_429), patch(
        "services.cloudflare_ai_service.call_cloudflare_ai", side_effect=fake_cf
    ):
        extracted_cf = asyncio.run(
            generate_mcq_with_gemini(sample_text, api_keys=["AIzaSyKeyMain123456789012345678901"])
        )
    assert cf_calls == 1
    assert extracted_cf[0]["explain"] == "CF cứu hộ bóc tách"


def test_ocr_never_falls_back_to_cloudflare(monkeypatch: pytest.MonkeyPatch):
    _enable_cloudflare(monkeypatch)
    cf_calls = 0

    async def fake_cf(**_kwargs):
        nonlocal cf_calls
        cf_calls += 1
        return CloudflareAIResponse(text="[]", model="cf")

    async def fail_gem(**_kwargs):
        raise RuntimeError("Gemini OCR error")

    with pytest.raises(RuntimeError, match="Gemini OCR error"):
        asyncio.run(
            call_ai_for_task(
                task_type="ocr",
                prompt=["image-bytes-prompt"],
                api_keys=["AIzaSyKeyOCR1234567890123456789012"],
                gemini_caller=fail_gem,
                cloudflare_caller=fake_cf,
            )
        )
    assert cf_calls == 0


def test_no_ai_configured_raises_standard_errors():
    with pytest.raises(GeminiAPIException) as exc_info:
        asyncio.run(call_ai_for_task(task_type="similar_questions", prompt="hello", api_keys=[]))
    assert exc_info.value.diagnostic["error_code"] == "NO_API_KEYS"

    res_cc = asyncio.run(cross_check_answers([{"question": "1+1?", "type": "mcq"}], api_keys=[]))
    assert res_cc["status"] == "error"

    with pytest.raises(Exception, match="Chưa cấu hình API Key"):
        asyncio.run(generate_similar_questions({"question": "1+1?", "type": "mcq"}, api_keys=[]))
