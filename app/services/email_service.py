"""
Dịch vụ gửi email giao dịch (Transactional Email) cho HocNhanhTN.
Hỗ trợ đa nhà cung cấp qua biến môi trường (mặc định Resend, dễ chuyển sang Brevo),
fallback an toàn khi thiếu API key và retry có kiểm soát cho lỗi mạng tạm thời.
"""

import asyncio
from dataclasses import dataclass
from email.utils import parseaddr
from typing import Any, Dict, List, Optional, Tuple, Union

import httpx

from app.config.settings import settings
from app.services.email_templates import (
    is_complaint_report,
    is_valid_email,
    render_password_reset_otp_email,
    render_report_admin_notification_email,
    render_report_confirmation_email,
)
from core.logging_config import get_logger

logger = get_logger(__name__)

RESEND_API_URL = "https://api.resend.com/emails"
BREVO_API_URL = "https://api.brevo.com/v3/smtp/email"


@dataclass
class EmailSendResult:
    """Kết quả thực thi gửi một email giao dịch."""

    sent: bool
    skipped: bool = False
    provider: str = ""
    message_id: str = ""
    status_code: Optional[int] = None
    error: str = ""
    attempts: int = 0


class EmailService:
    """
    Dịch vụ gửi email bất đồng bộ dùng httpx.AsyncClient.
    - Tách biệt subdomain gửi tự động (mặc định no-reply@mail.hocnhanhtn.online)
      khỏi hệ thống iCloud+ Custom Email Domain trên tên miền gốc.
    - Đặt Reply-To về hộp thư iCloud Mail (hotro@ hoặc khieunai@hocnhanhtn.online).
    """

    def get_report_target_inbox(self, report_type: str) -> str:
        """Chọn hộp thư nội bộ tiếp nhận báo cáo/khiếu nại theo phân loại."""
        if is_complaint_report(report_type):
            return settings.EMAIL_COMPLAINT_ADDRESS
        return settings.EMAIL_SUPPORT_ADDRESS

    def _normalize_recipients(self, to: Union[str, List[str]]) -> List[str]:
        raw_list = [to] if isinstance(to, str) else list(to or [])
        cleaned: List[str] = []
        seen = set()
        for item in raw_list:
            addr = (item or "").strip()
            lowered = addr.lower()
            if is_valid_email(addr) and lowered not in seen:
                seen.add(lowered)
                cleaned.append(addr)
        return cleaned

    def _build_resend_request(
        self,
        api_key: str,
        from_addr: str,
        to_list: List[str],
        subject: str,
        html: str,
        text: str,
        reply_to: str,
    ) -> Tuple[str, Dict[str, str], Dict[str, Any]]:
        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        }
        payload: Dict[str, Any] = {
            "from": from_addr,
            "to": to_list,
            "subject": subject,
            "html": html,
            "text": text,
        }
        if is_valid_email(reply_to):
            payload["reply_to"] = reply_to
        return RESEND_API_URL, headers, payload

    def _build_brevo_request(
        self,
        api_key: str,
        from_addr: str,
        to_list: List[str],
        subject: str,
        html: str,
        text: str,
        reply_to: str,
    ) -> Tuple[str, Dict[str, str], Dict[str, Any]]:
        sender_name, sender_email = parseaddr(from_addr)
        if not is_valid_email(sender_email):
            _, sender_email = parseaddr(settings.EMAIL_FROM)
        if not is_valid_email(sender_email):
            sender_email = "no-reply@mail.hocnhanhtn.online"

        sender_obj: Dict[str, str] = {"email": sender_email}
        if sender_name:
            sender_obj["name"] = sender_name

        headers = {
            "api-key": api_key,
            "Content-Type": "application/json",
            "Accept": "application/json",
        }
        payload: Dict[str, Any] = {
            "sender": sender_obj,
            "to": [{"email": addr} for addr in to_list],
            "subject": subject,
            "htmlContent": html,
            "textContent": text,
        }
        if is_valid_email(reply_to):
            payload["replyTo"] = {"email": reply_to}
        return BREVO_API_URL, headers, payload

    def _extract_message_id(self, provider: str, resp: httpx.Response) -> str:
        try:
            data = resp.json()
            if isinstance(data, dict):
                if provider == "brevo":
                    return str(data.get("messageId") or "")
                return str(data.get("id") or "")
        except Exception:
            pass
        return ""

    async def send_email(
        self,
        to: Union[str, List[str]],
        subject: str,
        html: str,
        text: str,
        reply_to: Optional[str] = None,
        from_address: Optional[str] = None,
    ) -> EmailSendResult:
        """Gửi email bất đồng bộ qua nhà cung cấp đã cấu hình; fallback an toàn nếu thiếu API key."""
        try:
            recipients = self._normalize_recipients(to)
            if not recipients:
                logger.warning("EmailService: Bỏ qua gửi email vì không có địa chỉ người nhận hợp lệ.")
                return EmailSendResult(sent=False, skipped=True, error="invalid_recipient")

            provider = settings.EMAIL_PROVIDER
            if provider not in ("resend", "brevo"):
                logger.warning(
                    f"EmailService: Nhà cung cấp email '{provider}' chưa được hỗ trợ. Bỏ qua gửi email."
                )
                return EmailSendResult(sent=False, skipped=True, provider=provider, error="unsupported_provider")

            api_key = settings.EMAIL_API_KEY
            if not api_key:
                logger.warning(
                    f"EmailService: Chưa cấu hình EMAIL_API_KEY (provider={provider}). "
                    f"Bỏ qua gửi email tới {recipients[0]}."
                )
                return EmailSendResult(
                    sent=False,
                    skipped=True,
                    provider=provider,
                    error="missing_api_key",
                )

            resolved_from = (from_address or settings.EMAIL_FROM).strip()
            resolved_reply_to = (reply_to or settings.EMAIL_REPLY_TO).strip()

            if provider == "brevo":
                url, headers, payload = self._build_brevo_request(
                    api_key=api_key,
                    from_addr=resolved_from,
                    to_list=recipients,
                    subject=subject,
                    html=html,
                    text=text,
                    reply_to=resolved_reply_to,
                )
            else:
                url, headers, payload = self._build_resend_request(
                    api_key=api_key,
                    from_addr=resolved_from,
                    to_list=recipients,
                    subject=subject,
                    html=html,
                    text=text,
                    reply_to=resolved_reply_to,
                )

            max_retries = settings.EMAIL_MAX_RETRIES
            timeout = settings.EMAIL_TIMEOUT_SECONDS
            last_error = ""
            last_status: Optional[int] = None

            async with httpx.AsyncClient(timeout=timeout) as client:
                for attempt in range(max_retries + 1):
                    attempts_used = attempt + 1
                    try:
                        resp = await client.post(url, headers=headers, json=payload)
                        last_status = resp.status_code

                        if 200 <= resp.status_code < 300:
                            message_id = self._extract_message_id(provider, resp)
                            logger.info(
                                f"EmailService: Đã gửi email qua {provider} tới {recipients[0]} "
                                f"(message_id={message_id or 'n/a'})."
                            )
                            return EmailSendResult(
                                sent=True,
                                provider=provider,
                                message_id=message_id,
                                status_code=resp.status_code,
                                attempts=attempts_used,
                            )

                        err_snippet = (resp.text or "")[:200]
                        last_error = f"HTTP {resp.status_code}: {err_snippet}"

                        # Không retry khi vượt quota (429) hoặc lỗi dữ liệu/xác thực (4xx)
                        if resp.status_code == 429 or resp.status_code < 500:
                            logger.warning(
                                f"EmailService: Không thể gửi email qua {provider} "
                                f"(status={resp.status_code}, không retry): {err_snippet}"
                            )
                            return EmailSendResult(
                                sent=False,
                                provider=provider,
                                status_code=resp.status_code,
                                error=last_error,
                                attempts=attempts_used,
                            )

                        logger.warning(
                            f"EmailService: Lỗi máy chủ {provider} HTTP {resp.status_code} "
                            f"(lần {attempts_used}/{max_retries + 1})."
                        )
                    except (httpx.TimeoutException, httpx.TransportError) as exc:
                        last_error = f"{type(exc).__name__}: {exc}"
                        logger.warning(
                            f"EmailService: Lỗi kết nối tới {provider} "
                            f"(lần {attempts_used}/{max_retries + 1}): {last_error}"
                        )

                    if attempt < max_retries:
                        await asyncio.sleep(0.5 * (2 ** attempt))

            return EmailSendResult(
                sent=False,
                provider=provider,
                status_code=last_status,
                error=last_error or "send_failed",
                attempts=max_retries + 1,
            )
        except Exception as exc:
            logger.error(f"EmailService: Lỗi không mong đợi khi gửi email: {exc}")
            return EmailSendResult(sent=False, provider=settings.EMAIL_PROVIDER, error=str(exc))

    async def send_password_reset_otp(
        self,
        to_email: str,
        otp_code: str,
        full_name: str = "",
        expires_minutes: Optional[int] = None,
    ) -> EmailSendResult:
        """Gửi email chứa mã OTP đặt lại mật khẩu cho người dùng."""
        ttl = expires_minutes or settings.PASSWORD_RESET_OTP_TTL_MINUTES
        support_email = settings.EMAIL_SUPPORT_ADDRESS
        subject, html_body, text_body = render_password_reset_otp_email(
            otp_code=otp_code,
            full_name=full_name,
            expires_minutes=ttl,
            support_email=support_email,
        )
        return await self.send_email(
            to=to_email,
            subject=subject,
            html=html_body,
            text=text_body,
            reply_to=support_email,
        )

    async def send_legal_report_emails(self, report_record: Dict[str, Any]) -> Dict[str, EmailSendResult]:
        """
        Gửi thông báo hồ sơ mới về hộp thư iCloud Mail tương ứng (khieunai@ hoặc hotro@),
        đồng thời gửi thư xác nhận cho người báo cáo nếu có địa chỉ email hợp lệ.
        """
        report_type = str(report_record.get("report_type") or "")
        target_inbox = self.get_report_target_inbox(report_type)
        reporter_email = str(report_record.get("reporter_email") or "").strip()

        admin_subject, admin_html, admin_text = render_report_admin_notification_email(
            report_record=report_record,
            target_inbox=target_inbox,
        )
        admin_reply_to = reporter_email if is_valid_email(reporter_email) else target_inbox

        admin_result = await self.send_email(
            to=target_inbox,
            subject=admin_subject,
            html=admin_html,
            text=admin_text,
            reply_to=admin_reply_to,
        )

        if is_valid_email(reporter_email):
            conf_subject, conf_html, conf_text = render_report_confirmation_email(
                report_record=report_record,
                reply_to_email=target_inbox,
            )
            reporter_result = await self.send_email(
                to=reporter_email,
                subject=conf_subject,
                html=conf_html,
                text=conf_text,
                reply_to=target_inbox,
            )
        else:
            reporter_result = EmailSendResult(
                sent=False,
                skipped=True,
                provider=settings.EMAIL_PROVIDER,
                error="no_valid_reporter_email",
            )

        return {"admin": admin_result, "reporter": reporter_result}


email_service = EmailService()
