"""
Cloudflare Workers AI & AI Gateway Service cho HocNhanhTN.

Cung cấp lớp giao tiếp bất đồng bộ qua endpoint tương thích OpenAI của Cloudflare
Workers AI, hỗ trợ định tuyến qua Cloudflare AI Gateway, cơ chế tự động chuyển
model dự phòng (fallback), bảo vệ hạn mức 10.000 Neurons/ngày theo UTC và ẩn toàn
bộ token nhạy cảm khỏi thông báo lỗi.
"""

from __future__ import annotations

import logging
import os
import re
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

import httpx

logger = logging.getLogger(__name__)

DEFAULT_CLOUDFLARE_MODELS: List[str] = [
    "@cf/qwen/qwen3.8-27b",
    "@cf/google/gemma-4-26b-a4b-it",
    "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    "@cf/meta/llama-3.1-8b-instruct-fast",
]

DEFAULT_TIMEOUT_SECONDS: float = 45.0
TRANSIENT_COOLDOWN_SECONDS: int = 60

_FALSE_VALUES = {"false", "0", "no", "off"}


def _get_utc_date(ts: Optional[float] = None) -> str:
    """Trả về ngày hiện tại theo múi giờ UTC (YYYY-MM-DD)."""
    dt = datetime.fromtimestamp(ts, tz=timezone.utc) if ts is not None else datetime.now(timezone.utc)
    return dt.strftime("%Y-%m-%d")


def _parse_bool_flag(raw_value: Any, default: bool = True) -> bool:
    """Chuyển giá trị cấu hình sang bool một cách an toàn."""
    if raw_value is None:
        return default
    if isinstance(raw_value, bool):
        return raw_value
    val = str(raw_value).strip().lower()
    if not val:
        return default
    return val not in _FALSE_VALUES


def _parse_models_list(raw_models: Any) -> List[str]:
    """Chuẩn hóa danh sách model từ chuỗi phân tách dấu phẩy hoặc list."""
    if isinstance(raw_models, list):
        cleaned = [str(m).strip() for m in raw_models if m is not None and str(m).strip()]
        return cleaned if cleaned else list(DEFAULT_CLOUDFLARE_MODELS)
    if isinstance(raw_models, str) and raw_models.strip():
        cleaned = [m.strip() for m in raw_models.split(",") if m.strip()]
        return cleaned if cleaned else list(DEFAULT_CLOUDFLARE_MODELS)
    return list(DEFAULT_CLOUDFLARE_MODELS)


def mask_cf_token(token: str) -> str:
    """Ẩn bớt token Cloudflare để hiển thị an toàn trong log và chẩn đoán."""
    clean = (token or "").strip()
    if not clean:
        return "UNKNOWN_TOKEN"
    if len(clean) < 10:
        return "cf_***"
    return f"{clean[:4]}...{clean[-4:]}"


def sanitize_cf_error_text(text: str, known_tokens: Optional[List[str]] = None) -> str:
    """Làm sạch chuỗi lỗi, ẩn toàn bộ Bearer token và các token đã biết."""
    if not text:
        return ""
    sanitized = str(text)
    if known_tokens:
        for tok in known_tokens:
            if tok and isinstance(tok, str):
                clean_tok = tok.strip()
                if clean_tok:
                    sanitized = sanitized.replace(clean_tok, mask_cf_token(clean_tok))
    sanitized = re.sub(
        r"(?i)(Bearer\s+)([A-Za-z0-9._~+/=-]{6,})",
        lambda m: f"{m.group(1)}{mask_cf_token(m.group(2))}",
        sanitized,
    )
    return sanitized


@dataclass
class CloudflareAIConfig:
    """Cấu hình kết nối Cloudflare Workers AI và AI Gateway."""

    account_id: str = ""
    api_token: str = ""
    gateway_id: str = ""
    gateway_token: str = ""
    models: List[str] = field(default_factory=lambda: list(DEFAULT_CLOUDFLARE_MODELS))
    enabled: bool = True
    gemini_gateway_enabled: bool = True
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS

    @property
    def is_configured(self) -> bool:
        """Kiểm tra đã bật và đủ thông tin tài khoản + token hay chưa."""
        return bool(self.enabled and self.account_id.strip() and self.api_token.strip())

    @property
    def chat_completions_url(self) -> str:
        """URL gọi Chat Completions (tự động đi qua AI Gateway nếu có gateway_id)."""
        acc = self.account_id.strip()
        gw = self.gateway_id.strip()
        if gw:
            return f"https://gateway.ai.cloudflare.com/v1/{acc}/{gw}/workers-ai/v1/chat/completions"
        return f"https://api.cloudflare.com/client/v4/accounts/{acc}/ai/v1/chat/completions"

    @property
    def gemini_gateway_base_url(self) -> str:
        """Base URL cho Google AI Studio đi qua Cloudflare AI Gateway."""
        acc = self.account_id.strip()
        gw = self.gateway_id.strip()
        if acc and gw:
            return f"https://gateway.ai.cloudflare.com/v1/{acc}/{gw}/google-ai-studio"
        return ""


def _get_cached_runtime_cf_settings() -> Dict[str, Any]:
    """Đọc an toàn cấu hình Cloudflare AI từ SETTINGS_CACHE runtime nếu có."""
    try:
        from core.state import SETTINGS_CACHE

        entry = SETTINGS_CACHE.get("cloudflare_ai")
        if isinstance(entry, dict) and isinstance(entry.get("data"), dict):
            return entry["data"]
    except Exception:
        pass
    return {}


def load_cloudflare_ai_config(override: Optional[Dict[str, Any]] = None) -> CloudflareAIConfig:
    """Nạp cấu hình Cloudflare AI theo thứ tự ưu tiên: override > SETTINGS_CACHE > biến môi trường."""
    ov = override if isinstance(override, dict) else {}
    cached = _get_cached_runtime_cf_settings()

    def _pick_str(key: str, *env_names: str) -> str:
        for source in (ov, cached):
            val = source.get(key)
            if val is not None and str(val).strip():
                return str(val).strip()
        for env_name in env_names:
            val = os.getenv(env_name, "")
            if val and val.strip():
                return val.strip()
        return ""

    account_id = _pick_str("account_id", "CLOUDFLARE_ACCOUNT_ID", "R2_ACCOUNT_ID")
    api_token = _pick_str("api_token", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_WORKERS_AI_TOKEN")
    gateway_id = _pick_str("gateway_id", "CLOUDFLARE_AI_GATEWAY_ID")
    gateway_token = _pick_str("gateway_token", "CLOUDFLARE_AI_GATEWAY_TOKEN")

    raw_models: Any = None
    for source in (ov, cached):
        candidate = source.get("models")
        if isinstance(candidate, list) and any(str(m).strip() for m in candidate if m is not None):
            raw_models = candidate
            break
        if isinstance(candidate, str) and candidate.strip():
            raw_models = candidate
            break
    if raw_models is None:
        raw_models = os.getenv("CLOUDFLARE_AI_MODELS", "")
    models = _parse_models_list(raw_models)

    if "enabled" in ov and ov.get("enabled") is not None:
        raw_enabled = ov.get("enabled")
    elif "enabled" in cached and cached.get("enabled") is not None:
        raw_enabled = cached.get("enabled")
    else:
        raw_enabled = os.getenv("CLOUDFLARE_AI_ENABLED")
    enabled = _parse_bool_flag(raw_enabled, default=True)

    if "gemini_gateway_enabled" in ov and ov.get("gemini_gateway_enabled") is not None:
        raw_gemini_gw = ov.get("gemini_gateway_enabled")
    elif "gemini_gateway_enabled" in cached and cached.get("gemini_gateway_enabled") is not None:
        raw_gemini_gw = cached.get("gemini_gateway_enabled")
    else:
        raw_gemini_gw = os.getenv("CLOUDFLARE_GEMINI_GATEWAY_ENABLED")
    gemini_gateway_enabled = _parse_bool_flag(raw_gemini_gw, default=True)

    raw_timeout = (
        ov.get("timeout_seconds")
        if "timeout_seconds" in ov and ov.get("timeout_seconds") is not None
        else (
            cached.get("timeout_seconds")
            if "timeout_seconds" in cached and cached.get("timeout_seconds") is not None
            else os.getenv("CLOUDFLARE_AI_TIMEOUT")
        )
    )
    timeout_seconds = DEFAULT_TIMEOUT_SECONDS
    if raw_timeout is not None and str(raw_timeout).strip():
        try:
            parsed_timeout = float(raw_timeout)
            if parsed_timeout > 0:
                timeout_seconds = parsed_timeout
        except (TypeError, ValueError):
            pass

    return CloudflareAIConfig(
        account_id=account_id,
        api_token=api_token,
        gateway_id=gateway_id,
        gateway_token=gateway_token,
        models=models,
        enabled=enabled,
        gemini_gateway_enabled=gemini_gateway_enabled,
        timeout_seconds=timeout_seconds,
    )


def get_gemini_gateway_options(config: Optional[CloudflareAIConfig] = None) -> Optional[Dict[str, Any]]:
    """Trả về thông số cấu hình Cloudflare AI Gateway cho Google Gemini nếu được bật."""
    cfg = config or load_cloudflare_ai_config()
    if not cfg.enabled or not cfg.gemini_gateway_enabled:
        return None
    base_url = cfg.gemini_gateway_base_url
    if not base_url:
        return None
    gw_token = cfg.gateway_token.strip()
    headers: Dict[str, str] = {}
    if gw_token:
        headers["cf-aig-authorization"] = f"Bearer {gw_token}"
    return {
        "base_url": base_url,
        "gateway_id": cfg.gateway_id.strip(),
        "headers": headers,
        "has_gateway_token": bool(gw_token),
    }


@dataclass
class CloudflareAIResponse:
    """Kết quả chuẩn hóa từ Cloudflare Workers AI (tương thích thuộc tính .text)."""

    text: str
    model: str
    provider: str = "cloudflare"
    prompt_tokens: int = 0
    completion_tokens: int = 0
    total_tokens: int = 0
    duration_ms: float = 0.0
    via_gateway: bool = False
    raw: Optional[Dict[str, Any]] = None


class CloudflareAIException(Exception):
    """Ngoại lệ chuyên biệt cho Cloudflare Workers AI với thông tin chẩn đoán an toàn."""

    def __init__(
        self,
        error_code: str,
        error_name: str,
        cause: str,
        solution: str,
        status_code: Optional[int] = None,
        is_quota_exceeded: bool = False,
        is_daily_quota_exhausted: bool = False,
        is_auth_error: bool = False,
        is_retryable: bool = False,
        technical_detail: str = "",
        models_tried: Optional[List[str]] = None,
    ) -> None:
        self.error_code = error_code
        self.status_code = status_code
        self.is_quota_exceeded = is_quota_exceeded
        self.is_daily_quota_exhausted = is_daily_quota_exhausted
        self.is_auth_error = is_auth_error
        self.is_retryable = is_retryable
        self.diagnostic: Dict[str, Any] = {
            "status": "error",
            "provider": "cloudflare",
            "error_code": error_code,
            "error_name": error_name,
            "cause": cause,
            "solution": solution,
            "status_code": status_code,
            "technical_detail": technical_detail,
            "models_tried": list(models_tried or []),
        }
        super().__init__(f"{error_name}: {cause} ({error_code})")


class CloudflareQuotaGuard:
    """Bộ theo dõi & bảo vệ hạn mức Cloudflare Workers AI theo ngày UTC (thread-safe)."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.reset()

    def reset(self) -> None:
        """Đặt lại toàn bộ thống kê và trạng thái cooldown."""
        with self._lock:
            self._daily_stats: Dict[str, Dict[str, Any]] = {}
            self._last_model: str = ""
            self._last_error: str = ""
            self._cooldown_until_ts: float = 0.0
            self._daily_exhausted_utc_date: str = ""

    def _ensure_day_locked(self, utc_date: str) -> Dict[str, Any]:
        if utc_date not in self._daily_stats:
            self._daily_stats[utc_date] = {
                "utc_date": utc_date,
                "total_calls": 0,
                "success_calls": 0,
                "error_calls": 0,
                "quota_errors": 0,
                "estimated_prompt_tokens": 0,
                "estimated_completion_tokens": 0,
            }
        return self._daily_stats[utc_date]

    def is_blocked(
        self,
        now: Optional[float] = None,
        today_utc: Optional[str] = None,
    ) -> Tuple[bool, str]:
        """Kiểm tra hệ thống có đang bị chặn do hết hạn mức ngày hoặc cooldown tạm thời hay không."""
        current_ts = time.time() if now is None else now
        current_date = _get_utc_date(current_ts) if today_utc is None else today_utc
        with self._lock:
            if self._daily_exhausted_utc_date == current_date:
                return True, f"Đã hết hạn mức miễn phí 10.000 Neurons trong ngày UTC {current_date}."
            if current_ts < self._cooldown_until_ts:
                remaining = max(1, int(self._cooldown_until_ts - current_ts))
                return True, f"Cloudflare AI đang tạm nghỉ chống quá tải (còn {remaining} giây)."
            return False, ""

    def record_success(
        self,
        model: str,
        prompt_tokens: int = 0,
        completion_tokens: int = 0,
        now: Optional[float] = None,
    ) -> None:
        """Ghi nhận lượt gọi thành công và xóa cooldown tạm thời."""
        current_ts = time.time() if now is None else now
        current_date = _get_utc_date(current_ts)
        with self._lock:
            day = self._ensure_day_locked(current_date)
            day["total_calls"] += 1
            day["success_calls"] += 1
            day["estimated_prompt_tokens"] += max(0, int(prompt_tokens or 0))
            day["estimated_completion_tokens"] += max(0, int(completion_tokens or 0))
            self._last_model = model
            self._last_error = ""
            self._cooldown_until_ts = 0.0

    def record_failure(
        self,
        model: str,
        error_code: str,
        error_message: str,
        is_quota_exceeded: bool = False,
        is_daily_quota_exhausted: bool = False,
        cooldown_seconds: int = TRANSIENT_COOLDOWN_SECONDS,
        now: Optional[float] = None,
    ) -> None:
        """Ghi nhận lượt gọi thất bại và kích hoạt khóa hạn mức nếu cần."""
        current_ts = time.time() if now is None else now
        current_date = _get_utc_date(current_ts)
        with self._lock:
            day = self._ensure_day_locked(current_date)
            day["total_calls"] += 1
            day["error_calls"] += 1
            if is_quota_exceeded:
                day["quota_errors"] += 1
            self._last_model = model
            self._last_error = f"[{error_code}] {error_message}"[:300]
            if is_daily_quota_exhausted:
                self._daily_exhausted_utc_date = current_date
            elif is_quota_exceeded and cooldown_seconds > 0:
                self._cooldown_until_ts = max(self._cooldown_until_ts, current_ts + cooldown_seconds)

    def get_status(self, config: Optional[CloudflareAIConfig] = None) -> Dict[str, Any]:
        """Trả về ảnh chụp trạng thái sử dụng Cloudflare Workers AI theo ngày UTC."""
        cfg = config or load_cloudflare_ai_config()
        current_ts = time.time()
        current_date = _get_utc_date(current_ts)
        blocked, block_reason = self.is_blocked(now=current_ts, today_utc=current_date)
        with self._lock:
            today_stats = dict(self._ensure_day_locked(current_date))
            return {
                "provider": "cloudflare",
                "configured": cfg.is_configured,
                "enabled": cfg.enabled,
                "via_gateway": bool(cfg.gateway_id.strip()),
                "models": list(cfg.models),
                "blocked": blocked,
                "block_reason": block_reason,
                "daily_exhausted_utc_date": self._daily_exhausted_utc_date,
                "cooldown_remaining_seconds": max(0, int(self._cooldown_until_ts - current_ts)),
                "last_model": self._last_model,
                "last_error": self._last_error,
                "today_utc": today_stats,
            }


cloudflare_quota_guard = CloudflareQuotaGuard()


def _extract_error_message(raw_body: str) -> str:
    """Trích xuất thông điệp lỗi súc tích từ JSON lỗi của Cloudflare/OpenAI."""
    if not raw_body:
        return ""
    try:
        import json

        data = json.loads(raw_body)
        if isinstance(data, dict):
            if isinstance(data.get("error"), dict):
                msg = data["error"].get("message") or data["error"].get("code")
                if msg:
                    return str(msg)
            elif data.get("error"):
                return str(data["error"])
            errors = data.get("errors")
            if isinstance(errors, list) and errors:
                first = errors[0]
                if isinstance(first, dict) and first.get("message"):
                    return str(first["message"])
                return str(first)
            if data.get("message"):
                return str(data["message"])
    except Exception:
        pass
    return raw_body.strip()[:400]


def classify_cloudflare_http_error(
    status_code: int,
    raw_body: str,
    known_tokens: Optional[List[str]] = None,
    models_tried: Optional[List[str]] = None,
) -> CloudflareAIException:
    """Phân loại lỗi HTTP từ Cloudflare Workers AI thành CloudflareAIException chuẩn hóa."""
    extracted = _extract_error_message(raw_body)
    clean_detail = sanitize_cf_error_text(extracted or raw_body, known_tokens=known_tokens)
    lower = clean_detail.lower()

    if status_code in (401, 403):
        return CloudflareAIException(
            error_code="CF_AUTH_ERROR",
            error_name="Lỗi xác thực Cloudflare API Token",
            cause="Token Cloudflare Workers AI hoặc AI Gateway không hợp lệ, đã hết hạn hoặc thiếu quyền truy cập.",
            solution="Kiểm tra lại CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN và CLOUDFLARE_AI_GATEWAY_TOKEN trong cấu hình.",
            status_code=status_code,
            is_auth_error=True,
            is_retryable=False,
            technical_detail=clean_detail,
            models_tried=models_tried,
        )

    is_quota_signal = status_code == 429 or any(
        kw in lower for kw in ("quota", "rate limit", "too many requests", "neuron", "free allocation")
    )
    if is_quota_signal:
        is_daily = any(kw in lower for kw in ("daily", "free allocation", "10000", "10,000", "neuron"))
        if is_daily:
            return CloudflareAIException(
                error_code="CF_DAILY_QUOTA_EXHAUSTED",
                error_name="Đã hết hạn mức miễn phí Cloudflare Workers AI trong ngày",
                cause="Tài khoản đã sử dụng hết 10.000 Neurons miễn phí của ngày UTC hiện tại.",
                solution="Hệ thống sẽ tự chuyển sang AI dự phòng và mở lại Cloudflare AI vào 00:00 UTC (07:00 giờ Việt Nam).",
                status_code=status_code,
                is_quota_exceeded=True,
                is_daily_quota_exhausted=True,
                is_retryable=False,
                technical_detail=clean_detail,
                models_tried=models_tried,
            )
        return CloudflareAIException(
            error_code="CF_RATE_LIMIT_429",
            error_name="Quá giới hạn tần suất gọi Cloudflare Workers AI (429)",
            cause="Số lượng yêu cầu gửi tới Cloudflare Workers AI vượt ngưỡng cho phép trong thời gian ngắn.",
            solution="Hệ thống sẽ tạm nghỉ ngắn rồi thử lại hoặc chuyển sang AI dự phòng.",
            status_code=status_code,
            is_quota_exceeded=True,
            is_daily_quota_exhausted=False,
            is_retryable=False,
            technical_detail=clean_detail,
            models_tried=models_tried,
        )

    if status_code == 404 or any(kw in lower for kw in ("model not found", "no such model", "deprecated")):
        return CloudflareAIException(
            error_code="CF_MODEL_NOT_FOUND",
            error_name="Không tìm thấy model trên Cloudflare Workers AI",
            cause="Model được cấu hình không tồn tại hoặc đã ngừng hỗ trợ trên Workers AI.",
            solution="Hệ thống sẽ tự chuyển sang model dự phòng khác trong danh sách.",
            status_code=status_code,
            is_retryable=True,
            technical_detail=clean_detail,
            models_tried=models_tried,
        )

    if status_code in (400, 422):
        if any(kw in lower for kw in ("context length", "too many tokens", "max_tokens", "context window")):
            return CloudflareAIException(
                error_code="CF_CONTEXT_TOO_LONG",
                error_name="Nội dung vượt quá giới hạn ngữ cảnh của model Cloudflare",
                cause="Độ dài đầu vào vượt mức token tối đa mà model hỗ trợ.",
                solution="Chia nhỏ nội dung đề thi hoặc chuyển tác vụ sang Gemini.",
                status_code=status_code,
                is_retryable=False,
                technical_detail=clean_detail,
                models_tried=models_tried,
            )
        return CloudflareAIException(
            error_code="CF_BAD_REQUEST",
            error_name="Yêu cầu gửi tới Cloudflare Workers AI không hợp lệ",
            cause="Tham số hoặc định dạng payload không tương thích với model hiện tại.",
            solution="Kiểm tra lại định dạng tin nhắn hoặc thử model dự phòng khác.",
            status_code=status_code,
            is_retryable=True,
            technical_detail=clean_detail,
            models_tried=models_tried,
        )

    if status_code >= 500:
        return CloudflareAIException(
            error_code="CF_SERVICE_UNAVAILABLE",
            error_name="Máy chủ Cloudflare Workers AI đang bận hoặc gặp sự cố tạm thời",
            cause=f"Cloudflare trả về mã lỗi máy chủ HTTP {status_code}.",
            solution="Hệ thống sẽ tự thử model khác hoặc chuyển sang AI dự phòng.",
            status_code=status_code,
            is_retryable=True,
            technical_detail=clean_detail,
            models_tried=models_tried,
        )

    return CloudflareAIException(
        error_code="CF_HTTP_ERROR",
        error_name="Lỗi giao tiếp với Cloudflare Workers AI",
        cause=f"Cloudflare trả về mã lỗi HTTP {status_code}.",
        solution="Kiểm tra lại kết nối mạng và cấu hình Cloudflare Workers AI.",
        status_code=status_code,
        is_retryable=True,
        technical_detail=clean_detail,
        models_tried=models_tried,
    )


def _extract_completion_text(payload: Dict[str, Any]) -> Tuple[str, int, int, int]:
    """Trích xuất văn bản phản hồi và thông số token từ OpenAI-compat hoặc Workers AI gốc."""
    if not isinstance(payload, dict):
        raise CloudflareAIException(
            error_code="CF_EMPTY_RESPONSE",
            error_name="Phản hồi từ Cloudflare Workers AI không hợp lệ",
            cause="Dữ liệu trả về không phải đối tượng JSON hợp lệ.",
            solution="Thử lại với model dự phòng khác.",
            is_retryable=True,
        )

    usage = payload.get("usage") if isinstance(payload.get("usage"), dict) else {}
    prompt_tokens = int(usage.get("prompt_tokens") or 0)
    completion_tokens = int(usage.get("completion_tokens") or 0)
    total_tokens = int(usage.get("total_tokens") or (prompt_tokens + completion_tokens))

    text = ""
    choices = payload.get("choices")
    if isinstance(choices, list) and choices:
        first_choice = choices[0] if isinstance(choices[0], dict) else {}
        message = first_choice.get("message") if isinstance(first_choice.get("message"), dict) else {}
        content = message.get("content")
        if isinstance(content, str):
            text = content.strip()
        elif isinstance(content, list):
            parts: List[str] = []
            for part in content:
                if isinstance(part, str) and part.strip():
                    parts.append(part.strip())
                elif isinstance(part, dict) and part.get("text"):
                    parts.append(str(part["text"]).strip())
            text = "\n".join(p for p in parts if p).strip()
        elif isinstance(first_choice.get("text"), str):
            text = first_choice["text"].strip()

    if not text and isinstance(payload.get("result"), dict):
        resp_val = payload["result"].get("response")
        if isinstance(resp_val, str):
            text = resp_val.strip()

    if not text:
        raise CloudflareAIException(
            error_code="CF_EMPTY_RESPONSE",
            error_name="Cloudflare Workers AI trả về nội dung rỗng",
            cause="Mô hình không sinh được nội dung văn bản cho yêu cầu này.",
            solution="Hệ thống sẽ tự động chuyển sang model dự phòng tiếp theo.",
            is_retryable=True,
        )

    return text, prompt_tokens, completion_tokens, total_tokens


async def _send_chat_completion_request(
    client: httpx.AsyncClient,
    url: str,
    headers: Dict[str, str],
    payload: Dict[str, Any],
    timeout_seconds: float,
) -> httpx.Response:
    """Thực hiện 1 lượt POST tới endpoint Chat Completions của Cloudflare."""
    return await client.post(url, headers=headers, json=payload, timeout=timeout_seconds)


async def call_cloudflare_ai(
    prompt: str,
    system_instruction: Optional[str] = None,
    models: Optional[List[str]] = None,
    config: Optional[CloudflareAIConfig] = None,
    temperature: float = 0.2,
    max_tokens: Optional[int] = None,
    json_mode: bool = False,
    timeout_seconds: Optional[float] = None,
    bypass_quota_guard: bool = False,
    http_client: Optional[httpx.AsyncClient] = None,
) -> CloudflareAIResponse:
    """
    Gọi Cloudflare Workers AI qua chuẩn OpenAI Chat Completions với fallback theo danh sách model.
    """
    cfg = config or load_cloudflare_ai_config()
    known_tokens = [t for t in (cfg.api_token, cfg.gateway_token) if t]

    if not cfg.is_configured:
        raise CloudflareAIException(
            error_code="CF_NOT_CONFIGURED",
            error_name="Chưa cấu hình Cloudflare Workers AI",
            cause="Thiếu CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN hoặc dịch vụ đang bị tắt.",
            solution="Bổ sung CLOUDFLARE_ACCOUNT_ID và CLOUDFLARE_API_TOKEN vào biến môi trường để kích hoạt.",
            is_retryable=False,
        )

    if not bypass_quota_guard:
        blocked, reason = cloudflare_quota_guard.is_blocked()
        if blocked:
            raise CloudflareAIException(
                error_code="CF_QUOTA_COOLDOWN",
                error_name="Cloudflare Workers AI đang tạm khóa để bảo vệ hạn mức",
                cause=reason,
                solution="Hệ thống tự động bỏ qua Cloudflare AI và chuyển sang AI dự phòng cho tới khi hết thời gian chờ.",
                is_quota_exceeded=True,
                is_retryable=False,
            )

    models_to_try = _parse_models_list(models if models is not None else cfg.models)
    effective_timeout = float(timeout_seconds if timeout_seconds and timeout_seconds > 0 else cfg.timeout_seconds)

    messages: List[Dict[str, str]] = []
    if system_instruction and system_instruction.strip():
        messages.append({"role": "system", "content": system_instruction.strip()})
    messages.append({"role": "user", "content": prompt})

    headers: Dict[str, str] = {
        "Authorization": f"Bearer {cfg.api_token.strip()}",
        "Content-Type": "application/json",
    }
    if cfg.gateway_id.strip() and cfg.gateway_token.strip():
        headers["cf-aig-authorization"] = f"Bearer {cfg.gateway_token.strip()}"

    url = cfg.chat_completions_url
    via_gateway = bool(cfg.gateway_id.strip())
    models_tried: List[str] = []
    last_error: Optional[CloudflareAIException] = None

    async def _run_with_client(client: httpx.AsyncClient) -> CloudflareAIResponse:
        nonlocal last_error
        for model_id in models_to_try:
            models_tried.append(model_id)
            body: Dict[str, Any] = {
                "model": model_id,
                "messages": messages,
                "temperature": temperature,
            }
            if max_tokens is not None and max_tokens > 0:
                body["max_tokens"] = int(max_tokens)
            if json_mode:
                body["response_format"] = {"type": "json_object"}

            started_at = time.perf_counter()
            try:
                resp = await _send_chat_completion_request(client, url, headers, body, effective_timeout)
            except httpx.TimeoutException as exc:
                duration_ms = (time.perf_counter() - started_at) * 1000
                err = CloudflareAIException(
                    error_code="CF_TIMEOUT",
                    error_name="Quá thời gian chờ phản hồi từ Cloudflare Workers AI",
                    cause=f"Model {model_id} không phản hồi sau {effective_timeout:.0f} giây.",
                    solution="Hệ thống sẽ tự chuyển sang model dự phòng nhanh hơn.",
                    is_retryable=True,
                    technical_detail=sanitize_cf_error_text(str(exc), known_tokens=known_tokens),
                    models_tried=models_tried,
                )
                cloudflare_quota_guard.record_failure(
                    model=model_id,
                    error_code=err.error_code,
                    error_message=f"Timeout sau {duration_ms:.0f}ms",
                )
                last_error = err
                continue
            except httpx.HTTPError as exc:
                err = CloudflareAIException(
                    error_code="CF_NETWORK_ERROR",
                    error_name="Lỗi kết nối mạng tới Cloudflare Workers AI",
                    cause="Không thể thiết lập kết nối HTTP tới máy chủ Cloudflare.",
                    solution="Kiểm tra kết nối mạng hoặc thử lại với model dự phòng.",
                    is_retryable=True,
                    technical_detail=sanitize_cf_error_text(str(exc), known_tokens=known_tokens),
                    models_tried=models_tried,
                )
                cloudflare_quota_guard.record_failure(
                    model=model_id,
                    error_code=err.error_code,
                    error_message=err.diagnostic["technical_detail"],
                )
                last_error = err
                continue

            duration_ms = (time.perf_counter() - started_at) * 1000
            if resp.status_code >= 400:
                err = classify_cloudflare_http_error(
                    status_code=resp.status_code,
                    raw_body=resp.text,
                    known_tokens=known_tokens,
                    models_tried=models_tried,
                )
                cloudflare_quota_guard.record_failure(
                    model=model_id,
                    error_code=err.error_code,
                    error_message=err.diagnostic["technical_detail"],
                    is_quota_exceeded=err.is_quota_exceeded,
                    is_daily_quota_exhausted=err.is_daily_quota_exhausted,
                )
                last_error = err
                if not err.is_retryable:
                    raise err
                continue

            try:
                payload = resp.json()
            except Exception as exc:
                err = CloudflareAIException(
                    error_code="CF_INVALID_JSON",
                    error_name="Phản hồi JSON từ Cloudflare Workers AI bị lỗi",
                    cause="Không thể phân tích dữ liệu JSON trả về từ máy chủ Cloudflare.",
                    solution="Hệ thống sẽ tự chuyển sang model dự phòng tiếp theo.",
                    status_code=resp.status_code,
                    is_retryable=True,
                    technical_detail=sanitize_cf_error_text(str(exc), known_tokens=known_tokens),
                    models_tried=models_tried,
                )
                cloudflare_quota_guard.record_failure(
                    model=model_id,
                    error_code=err.error_code,
                    error_message=err.diagnostic["technical_detail"],
                )
                last_error = err
                continue

            try:
                text, p_tok, c_tok, t_tok = _extract_completion_text(payload)
            except CloudflareAIException as err:
                err.diagnostic["models_tried"] = list(models_tried)
                cloudflare_quota_guard.record_failure(
                    model=model_id,
                    error_code=err.error_code,
                    error_message=err.diagnostic.get("cause", ""),
                )
                last_error = err
                if not err.is_retryable:
                    raise err
                continue

            cloudflare_quota_guard.record_success(
                model=model_id,
                prompt_tokens=p_tok,
                completion_tokens=c_tok,
            )
            return CloudflareAIResponse(
                text=text,
                model=model_id,
                provider="cloudflare",
                prompt_tokens=p_tok,
                completion_tokens=c_tok,
                total_tokens=t_tok,
                duration_ms=round(duration_ms, 2),
                via_gateway=via_gateway,
                raw=payload,
            )

        assert last_error is not None
        last_error.diagnostic["models_tried"] = list(models_tried)
        raise last_error

    if http_client is not None:
        return await _run_with_client(http_client)

    async with httpx.AsyncClient(timeout=effective_timeout) as client:
        return await _run_with_client(client)


async def ping_cloudflare_ai(
    config: Optional[CloudflareAIConfig] = None,
    http_client: Optional[httpx.AsyncClient] = None,
) -> Dict[str, Any]:
    """Kiểm tra nhanh kết nối tới Cloudflare Workers AI với 1 prompt siêu nhẹ."""
    cfg = config or load_cloudflare_ai_config()
    if not cfg.is_configured:
        return {
            "status": "error",
            "provider": "cloudflare",
            "error_code": "CF_NOT_CONFIGURED",
            "message": "Chưa cấu hình CLOUDFLARE_ACCOUNT_ID hoặc CLOUDFLARE_API_TOKEN.",
            "via_gateway": bool(cfg.gateway_id.strip()),
        }

    try:
        res = await call_cloudflare_ai(
            prompt="Trả lời đúng 1 từ: OK",
            config=cfg,
            temperature=0.0,
            max_tokens=16,
            bypass_quota_guard=True,
            http_client=http_client,
        )
        return {
            "status": "success",
            "provider": "cloudflare",
            "model": res.model,
            "via_gateway": res.via_gateway,
            "duration_ms": res.duration_ms,
            "reply": res.text,
            "token_masked": mask_cf_token(cfg.api_token),
        }
    except CloudflareAIException as exc:
        return {
            "status": "error",
            "provider": "cloudflare",
            "error_code": exc.error_code,
            "message": exc.diagnostic.get("error_name", str(exc)),
            "diagnostic": exc.diagnostic,
            "via_gateway": bool(cfg.gateway_id.strip()),
            "token_masked": mask_cf_token(cfg.api_token),
        }
