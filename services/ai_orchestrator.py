"""
Bộ điều phối đa AI (Multi-AI Orchestrator) cho HocNhanhTN.

Phân công tác vụ thông minh giữa Google Gemini và Cloudflare Workers AI dựa trên
sở trường của từng nền tảng, hỗ trợ chuyển đổi dự phòng 2 chiều (fallback) khi
một bên hết hạn mức hoặc gặp sự cố, đồng thời ghi nhận thống kê sử dụng theo
nhà cung cấp và loại tác vụ.
"""

from __future__ import annotations

import logging
import os
import threading
from dataclasses import dataclass
from typing import Any, Callable, Dict, List, Optional

from services.cloudflare_ai_service import (
    CloudflareAIConfig,
    CloudflareAIException,
    cloudflare_quota_guard,
    load_cloudflare_ai_config,
    sanitize_cf_error_text,
)

logger = logging.getLogger(__name__)

TASK_ROUTING_POLICY: Dict[str, Dict[str, Optional[str]]] = {
    "similar_questions": {"primary": "cloudflare", "fallback": "gemini"},
    "cross_check": {"primary": "cloudflare", "fallback": "gemini"},
    "mcq_extract": {"primary": "gemini", "fallback": "cloudflare"},
    "ocr": {"primary": "gemini", "fallback": None},
}


@dataclass
class OrchestratedAIResult:
    """Kết quả thống nhất trả về từ bộ điều phối đa AI (tương thích thuộc tính .text)."""

    text: str
    provider: str
    model: str = ""
    fallback_used: bool = False
    task_type: str = ""
    raw_response: Any = None


class AIOrchestratorStats:
    """Theo dõi thống kê định tuyến đa AI theo nhà cung cấp và tác vụ (thread-safe)."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.reset()

    def reset(self) -> None:
        """Đặt lại toàn bộ bộ đếm thống kê điều phối."""
        with self._lock:
            self._total_calls: int = 0
            self._fallback_count: int = 0
            self._by_provider: Dict[str, int] = {"gemini": 0, "cloudflare": 0}
            self._by_task: Dict[str, int] = {}
            self._last_route: Dict[str, Any] = {}

    def record(
        self,
        task_type: str,
        provider: str,
        model: str = "",
        fallback_used: bool = False,
    ) -> None:
        """Ghi nhận một lượt điều phối thành công."""
        with self._lock:
            self._total_calls += 1
            if fallback_used:
                self._fallback_count += 1
            self._by_provider[provider] = self._by_provider.get(provider, 0) + 1
            self._by_task[task_type] = self._by_task.get(task_type, 0) + 1
            self._last_route = {
                "task_type": task_type,
                "provider": provider,
                "model": model,
                "fallback_used": fallback_used,
            }

    def get_summary(self) -> Dict[str, Any]:
        """Trả về bản tóm tắt thống kê sử dụng đa AI."""
        with self._lock:
            return {
                "total_calls": self._total_calls,
                "fallback_count": self._fallback_count,
                "by_provider": dict(self._by_provider),
                "by_task": dict(self._by_task),
                "last_route": dict(self._last_route),
                "routing_policy": {k: dict(v) for k, v in TASK_ROUTING_POLICY.items()},
                "cross_check_mode": get_cross_check_mode(),
            }


ai_orchestrator_stats = AIOrchestratorStats()


def get_cross_check_mode(mode_override: Optional[str] = None) -> str:
    """Chuẩn hóa chế độ kiểm tra chéo đáp án: 'independent' (mặc định) hoặc 'dual'."""
    raw = mode_override
    if raw is None:
        try:
            from core.state import SETTINGS_CACHE

            cf_entry = SETTINGS_CACHE.get("cloudflare_ai")
            if isinstance(cf_entry, dict) and isinstance(cf_entry.get("data"), dict):
                cached_mode = cf_entry["data"].get("cross_check_mode")
                if cached_mode is not None and str(cached_mode).strip():
                    raw = str(cached_mode)
        except Exception:
            pass
    if raw is None:
        raw = os.getenv("AI_CROSS_CHECK_MODE", "independent")
    val = str(raw or "independent").strip().lower()
    if val in ("dual", "parallel"):
        return "dual"
    return "independent"


def _clean_gemini_keys(api_keys: Optional[List[str]]) -> List[str]:
    """Lọc danh sách Gemini API key hợp lệ, loại bỏ phần tử rỗng và trùng lặp."""
    cleaned: List[str] = []
    seen = set()
    for k in (api_keys or []):
        if isinstance(k, str):
            val = k.strip()
            if val and val not in seen:
                seen.add(val)
                cleaned.append(val)
    return cleaned


async def call_ai_for_task(
    task_type: str,
    prompt: Any,
    api_keys: Optional[List[str]] = None,
    system_instruction: Optional[str] = None,
    thinking_budget: Optional[int] = 0,
    timeout: Optional[float] = None,
    cloudflare_config: Optional[CloudflareAIConfig] = None,
    json_mode: bool = False,
    gemini_caller: Optional[Callable[..., Any]] = None,
    cloudflare_caller: Optional[Callable[..., Any]] = None,
) -> OrchestratedAIResult:
    """
    Điều phối gọi AI theo loại tác vụ và tự động chuyển dự phòng 2 chiều khi cần.
    """
    import services.ai_service as ai_service_mod
    import services.cloudflare_ai_service as cf_service_mod

    policy = TASK_ROUTING_POLICY.get(task_type, {"primary": "gemini", "fallback": None})
    primary = policy.get("primary") or "gemini"
    fallback = policy.get("fallback")

    valid_gemini_keys = _clean_gemini_keys(api_keys)
    cf_cfg = cloudflare_config if cloudflare_config is not None else load_cloudflare_ai_config()
    cf_blocked, _ = cloudflare_quota_guard.is_blocked()
    cf_can_run = cf_cfg.is_configured and (not cf_blocked) and isinstance(prompt, str)

    provider_order: List[str] = []
    if primary == "cloudflare":
        if cf_can_run:
            provider_order.append("cloudflare")
        if valid_gemini_keys:
            provider_order.append("gemini")
        if not provider_order and cf_cfg.is_configured and isinstance(prompt, str):
            # Giữ Cloudflare trong danh sách để trả về mã lỗi CF_QUOTA_COOLDOWN rõ ràng khi không có Gemini key
            provider_order.append("cloudflare")
    else:
        if valid_gemini_keys:
            provider_order.append("gemini")
        if fallback == "cloudflare" and cf_can_run:
            provider_order.append("cloudflare")

    if not provider_order:
        diag = ai_service_mod.diagnose_gemini_error(Exception("Chưa cấu hình API Key"), keys_tried=[])
        raise ai_service_mod.GeminiAPIException(diag)

    gemini_fn = gemini_caller or ai_service_mod.call_gemini_with_fallback
    cf_fn = cloudflare_caller or cf_service_mod.call_cloudflare_ai

    errors_by_provider: Dict[str, Exception] = {}

    for idx, provider in enumerate(provider_order):
        is_fallback_attempt = idx > 0
        try:
            if provider == "cloudflare":
                cf_kwargs: Dict[str, Any] = {
                    "prompt": prompt,
                    "system_instruction": system_instruction,
                    "config": cf_cfg,
                    "json_mode": json_mode,
                }
                if timeout is not None:
                    cf_kwargs["timeout_seconds"] = timeout
                raw_resp = await cf_fn(**cf_kwargs)
                resp_text = getattr(raw_resp, "text", "") or ""
                resp_model = getattr(raw_resp, "model", "") or (cf_cfg.models[0] if cf_cfg.models else "")
            else:
                gemini_kwargs: Dict[str, Any] = {
                    "prompt": prompt,
                    "api_keys": valid_gemini_keys,
                    "system_instruction": system_instruction,
                    "thinking_budget": thinking_budget,
                }
                if timeout is not None:
                    gemini_kwargs["timeout"] = timeout
                raw_resp = await gemini_fn(**gemini_kwargs)
                resp_text = getattr(raw_resp, "text", "") or ""
                resp_model = getattr(raw_resp, "model", "") or "gemini"

            ai_orchestrator_stats.record(
                task_type=task_type,
                provider=provider,
                model=resp_model,
                fallback_used=is_fallback_attempt,
            )
            return OrchestratedAIResult(
                text=resp_text,
                provider=provider,
                model=resp_model,
                fallback_used=is_fallback_attempt,
                task_type=task_type,
                raw_response=raw_resp,
            )
        except Exception as exc:
            errors_by_provider[provider] = exc
            safe_msg = sanitize_cf_error_text(ai_service_mod.sanitize_error_text(str(exc)))
            if idx < len(provider_order) - 1:
                next_provider = provider_order[idx + 1]
                logger.warning(
                    "[AI ORCHESTRATOR] Tác vụ '%s' trên %s thất bại (%s). Tự động chuyển sang %s.",
                    task_type,
                    provider,
                    safe_msg,
                    next_provider,
                )
                continue

    # Ưu tiên giữ lại GeminiAPIException để bảo toàn thông tin chẩn đoán chuẩn nếu có
    if "gemini" in errors_by_provider and isinstance(errors_by_provider["gemini"], ai_service_mod.GeminiAPIException):
        raise errors_by_provider["gemini"]
    primary_used = provider_order[0]
    if primary_used in errors_by_provider:
        raise errors_by_provider[primary_used]
    last_exc = list(errors_by_provider.values())[-1]
    if isinstance(last_exc, CloudflareAIException):
        raise last_exc
    raise last_exc
