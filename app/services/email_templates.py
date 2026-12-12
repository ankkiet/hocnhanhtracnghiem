"""
Mẫu email giao dịch (HTML + văn bản thuần) cho hệ thống HocNhanhTN.
Thiết kế tối giản, sáng rõ, thân thiện với màn hình điện thoại và tuân thủ chuẩn chính tả tiếng Việt (Sentence case).
"""

import html
import re
from typing import Any, Dict, Tuple

EMAIL_REGEX = re.compile(r"^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}$")

COMPLAINT_REPORT_TYPES = {
    "copyright",
    "content_violation",
    "state_secret",
    "inappropriate_content",
    "pdpd_data_rights",
}

REPORT_TYPE_LABELS: Dict[str, str] = {
    "copyright": "Báo cáo khiếu nại bản quyền học liệu (Luật SHTT 2022)",
    "content_violation": "Báo cáo nội dung đề thi vi phạm quy định (NĐ 147/2024/NĐ-CP)",
    "state_secret": "Đề thi thuộc danh mục bí mật nhà nước chưa công bố",
    "inappropriate_content": "Nội dung không phù hợp môi trường sư phạm (NĐ 147/2024/NĐ-CP)",
    "pdpd_data_rights": "Yêu cầu trích xuất hoặc xóa dữ liệu cá nhân (NĐ 13/2023/NĐ-CP)",
    "tech_issue": "Báo lỗi kỹ thuật số hóa đề thi",
    "wrong_answer": "Sai sót kiến thức hoặc đáp án trong đề thi",
    "feature_request": "Đóng góp ý kiến nâng cấp tính năng",
    "partnership": "Đề xuất hợp tác giáo dục",
    "other_inquiry": "Yêu cầu hỗ trợ khác",
}

REPORTER_ROLE_LABELS: Dict[str, str] = {
    "teacher": "Giáo viên / giảng viên",
    "student": "Học sinh / sinh viên",
    "parent": "Phụ huynh học sinh",
    "school": "Đại diện trường / cơ sở giáo dục",
    "admin": "Quản trị viên",
    "other": "Người dùng / đối tác khác",
}


def is_valid_email(value: str) -> bool:
    """Kiểm tra định dạng địa chỉ email hợp lệ và giới hạn độ dài an toàn."""
    clean = (value or "").strip()
    if not clean or len(clean) > 254:
        return False
    return bool(EMAIL_REGEX.match(clean))


def is_complaint_report(report_type: str) -> bool:
    """Xác định loại yêu cầu thuộc nhóm khiếu nại/bản quyền hay hỗ trợ kỹ thuật."""
    return (report_type or "").strip().lower() in COMPLAINT_REPORT_TYPES


def _wrap_html_layout(title: str, preheader: str, body_html: str, reply_to_email: str) -> str:
    """Khung giao diện email HTML tối giản, sáng rõ và tương thích tốt trên di động."""
    safe_title = html.escape(title)
    safe_preheader = html.escape(preheader)
    safe_reply_to = html.escape(reply_to_email)

    return f"""<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>{safe_title}</title>
</head>
<body style="margin:0;padding:0;background-color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;-webkit-font-smoothing:antialiased;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">{safe_preheader}</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f8fafc;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:560px;background-color:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
          <tr>
            <td style="height:4px;background-color:#2563eb;font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          <tr>
            <td style="padding:24px 24px 12px 24px;border-bottom:1px solid #f1f5f9;">
              <div style="font-size:18px;font-weight:800;color:#1d4ed8;letter-spacing:-0.01em;">HocNhanhTN</div>
              <div style="font-size:12px;color:#64748b;margin-top:2px;">Hệ thống học nhanh trắc nghiệm trực tuyến chuẩn GDPT 2018</div>
            </td>
          </tr>
          <tr>
            <td style="padding:24px;">
              {body_html}
            </td>
          </tr>
          <tr>
            <td style="padding:16px 24px 22px 24px;background-color:#f8fafc;border-top:1px solid #e2e8f0;font-size:12px;line-height:1.6;color:#64748b;">
              <div>Email này được gửi tự động từ <a href="https://hocnhanhtn.online" style="color:#2563eb;text-decoration:none;">hocnhanhtn.online</a>.</div>
              <div>Nếu cần hỗ trợ thêm, bạn có thể trả lời trực tiếp email này hoặc liên hệ <a href="mailto:{safe_reply_to}" style="color:#2563eb;text-decoration:none;">{safe_reply_to}</a>.</div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>"""


def render_password_reset_otp_email(
    otp_code: str,
    full_name: str = "",
    expires_minutes: int = 15,
    support_email: str = "hotro@hocnhanhtn.online",
) -> Tuple[str, str, str]:
    """Tạo email mã OTP đặt lại mật khẩu (subject, html_body, text_body)."""
    subject = "Mã xác nhận đặt lại mật khẩu HocNhanhTN"
    safe_otp = html.escape(otp_code.strip())
    display_name = full_name.strip()
    greeting_html = f"Xin chào <strong>{html.escape(display_name)}</strong>," if display_name else "Xin chào bạn,"
    greeting_text = f"Xin chào {display_name}," if display_name else "Xin chào bạn,"

    body_html = f"""
      <h1 style="margin:0 0 12px 0;font-size:20px;line-height:1.35;color:#0f172a;">Đặt lại mật khẩu tài khoản</h1>
      <p style="margin:0 0 14px 0;font-size:15px;line-height:1.6;color:#334155;">{greeting_html}</p>
      <p style="margin:0 0 16px 0;font-size:15px;line-height:1.6;color:#334155;">
        Chúng tôi nhận được yêu cầu đặt lại mật khẩu cho tài khoản HocNhanhTN của bạn. Vui lòng nhập mã xác nhận 6 chữ số dưới đây để tiếp tục:
      </p>
      <div style="margin:20px 0;padding:18px 16px;background-color:#eff6ff;border:1px solid #bfdbfe;border-radius:10px;text-align:center;">
        <div style="font-size:12px;color:#475569;margin-bottom:6px;">Mã xác nhận của bạn</div>
        <div style="font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:30px;font-weight:800;letter-spacing:8px;color:#1d4ed8;">{safe_otp}</div>
        <div style="font-size:13px;color:#475569;margin-top:8px;">Mã có hiệu lực trong <strong>{expires_minutes} phút</strong> và chỉ dùng được một lần.</div>
      </div>
      <p style="margin:0 0 10px 0;font-size:14px;line-height:1.6;color:#475569;">
        Vì lý do bảo mật, tuyệt đối không chia sẻ mã này cho bất kỳ ai (kể cả người tự xưng là quản trị viên).
      </p>
      <p style="margin:0;font-size:14px;line-height:1.6;color:#64748b;">
        Nếu bạn không thực hiện yêu cầu này, hãy bỏ qua email này; mật khẩu hiện tại của bạn vẫn giữ nguyên và an toàn.
      </p>
    """

    html_body = _wrap_html_layout(
        title=subject,
        preheader=f"Mã xác nhận đặt lại mật khẩu của bạn là {otp_code} (hiệu lực {expires_minutes} phút).",
        body_html=body_html,
        reply_to_email=support_email,
    )

    text_body = (
        f"{greeting_text}\n\n"
        f"Chúng tôi nhận được yêu cầu đặt lại mật khẩu cho tài khoản HocNhanhTN của bạn.\n"
        f"Mã xác nhận của bạn là: {otp_code.strip()}\n"
        f"Mã có hiệu lực trong {expires_minutes} phút và chỉ sử dụng được một lần.\n\n"
        f"Tuyệt đối không chia sẻ mã này cho bất kỳ ai.\n"
        f"Nếu bạn không yêu cầu đặt lại mật khẩu, vui lòng bỏ qua email này.\n\n"
        f"Hỗ trợ: {support_email} | https://hocnhanhtn.online"
    )

    return subject, html_body, text_body


def render_report_admin_notification_email(
    report_record: Dict[str, Any],
    target_inbox: str,
) -> Tuple[str, str, str]:
    """Tạo email thông báo cho ban quản trị khi có báo cáo/khiếu nại/hỗ trợ mới."""
    ticket_code = str(report_record.get("ticket_code") or "").strip() or "HNTN"
    report_type = str(report_record.get("report_type") or "other_inquiry").strip()
    type_label = REPORT_TYPE_LABELS.get(report_type, report_type)
    role_key = str(report_record.get("reporter_role") or "other").strip()
    role_label = REPORTER_ROLE_LABELS.get(role_key, role_key)
    reporter_name = str(report_record.get("reporter_name") or "Ẩn danh").strip()
    reporter_email = str(report_record.get("reporter_email") or "Không cung cấp").strip()
    quiz_id = str(report_record.get("quiz_id") or "").strip()
    description = str(report_record.get("description") or "").strip()
    created_at = str(report_record.get("created_at") or "").strip()

    prefix = "Khiếu nại / báo cáo" if is_complaint_report(report_type) else "Yêu cầu hỗ trợ"
    subject = f"[HocNhanhTN] {prefix} mới #{ticket_code}"

    quiz_row_html = ""
    quiz_line_text = ""
    if quiz_id:
        quiz_row_html = (
            f"<tr><td style=\"padding:6px 0;color:#64748b;width:140px;vertical-align:top;\">Đề thi / liên kết:</td>"
            f"<td style=\"padding:6px 0;color:#0f172a;word-break:break-word;\">{html.escape(quiz_id)}</td></tr>"
        )
        quiz_line_text = f"Đề thi / liên kết: {quiz_id}\n"

    safe_desc_html = html.escape(description).replace("\n", "<br>")

    body_html = f"""
      <h1 style="margin:0 0 12px 0;font-size:19px;line-height:1.35;color:#0f172a;">{html.escape(prefix)} mới từ người dùng</h1>
      <p style="margin:0 0 14px 0;font-size:14px;line-height:1.6;color:#475569;">
        Hệ thống vừa tiếp nhận một hồ sơ mới gửi qua biểu mẫu trực tuyến. Chi tiết như sau:
      </p>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="font-size:14px;line-height:1.55;margin-bottom:16px;border-top:1px solid #e2e8f0;border-bottom:1px solid #e2e8f0;padding:8px 0;">
        <tr>
          <td style="padding:6px 0;color:#64748b;width:140px;vertical-align:top;">Mã hồ sơ:</td>
          <td style="padding:6px 0;color:#1d4ed8;font-weight:700;">#{html.escape(ticket_code)}</td>
        </tr>
        <tr>
          <td style="padding:6px 0;color:#64748b;width:140px;vertical-align:top;">Phân loại:</td>
          <td style="padding:6px 0;color:#0f172a;font-weight:600;">{html.escape(type_label)}</td>
        </tr>
        <tr>
          <td style="padding:6px 0;color:#64748b;width:140px;vertical-align:top;">Người gửi:</td>
          <td style="padding:6px 0;color:#0f172a;">{html.escape(reporter_name)} ({html.escape(role_label)})</td>
        </tr>
        <tr>
          <td style="padding:6px 0;color:#64748b;width:140px;vertical-align:top;">Liên hệ:</td>
          <td style="padding:6px 0;color:#0f172a;">{html.escape(reporter_email)}</td>
        </tr>
        {quiz_row_html}
        <tr>
          <td style="padding:6px 0;color:#64748b;width:140px;vertical-align:top;">Thời gian (UTC):</td>
          <td style="padding:6px 0;color:#0f172a;">{html.escape(created_at)}</td>
        </tr>
      </table>
      <div style="font-size:13px;font-weight:700;color:#334155;margin-bottom:6px;">Nội dung chi tiết:</div>
      <div style="padding:14px;background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;font-size:14px;line-height:1.65;color:#0f172a;word-break:break-word;">
        {safe_desc_html}
      </div>
    """

    html_body = _wrap_html_layout(
        title=subject,
        preheader=f"Hồ sơ #{ticket_code} - {type_label}",
        body_html=body_html,
        reply_to_email=target_inbox,
    )

    text_body = (
        f"{prefix} mới từ người dùng HocNhanhTN\n"
        f"Mã hồ sơ: #{ticket_code}\n"
        f"Phân loại: {type_label}\n"
        f"Người gửi: {reporter_name} ({role_label})\n"
        f"Liên hệ: {reporter_email}\n"
        f"{quiz_line_text}"
        f"Thời gian (UTC): {created_at}\n\n"
        f"Nội dung chi tiết:\n{description}\n"
    )

    return subject, html_body, text_body


def render_report_confirmation_email(
    report_record: Dict[str, Any],
    reply_to_email: str,
) -> Tuple[str, str, str]:
    """Tạo email xác nhận đã tiếp nhận gửi cho người dùng."""
    ticket_code = str(report_record.get("ticket_code") or "").strip() or "HNTN"
    report_type = str(report_record.get("report_type") or "other_inquiry").strip()
    type_label = REPORT_TYPE_LABELS.get(report_type, report_type)
    reporter_name = str(report_record.get("reporter_name") or "").strip()
    greeting_html = (
        f"Xin chào <strong>{html.escape(reporter_name)}</strong>,"
        if reporter_name and reporter_name != "Ẩn danh"
        else "Xin chào bạn,"
    )
    greeting_text = (
        f"Xin chào {reporter_name},"
        if reporter_name and reporter_name != "Ẩn danh"
        else "Xin chào bạn,"
    )

    subject = f"[HocNhanhTN] Đã tiếp nhận yêu cầu #{ticket_code}"

    body_html = f"""
      <h1 style="margin:0 0 12px 0;font-size:19px;line-height:1.35;color:#0f172a;">Đã tiếp nhận yêu cầu của bạn</h1>
      <p style="margin:0 0 12px 0;font-size:15px;line-height:1.6;color:#334155;">{greeting_html}</p>
      <p style="margin:0 0 16px 0;font-size:15px;line-height:1.6;color:#334155;">
        Ban quản trị HocNhanhTN đã ghi nhận yêu cầu của bạn và sẽ thẩm tra, phản hồi trong vòng <strong>24 - 48 giờ làm việc</strong>.
      </p>
      <div style="padding:14px 16px;background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;font-size:14px;line-height:1.65;margin-bottom:16px;">
        <div><strong>Mã hồ sơ:</strong> <span style="color:#1d4ed8;">#{html.escape(ticket_code)}</span></div>
        <div><strong>Chủ đề:</strong> {html.escape(type_label)}</div>
      </div>
      <p style="margin:0;font-size:14px;line-height:1.6;color:#475569;">
        Nếu cần bổ sung tài liệu hoặc thông tin chi tiết, bạn chỉ cần trả lời trực tiếp email này (thư sẽ được chuyển đến bộ phận phụ trách tại <a href="mailto:{html.escape(reply_to_email)}" style="color:#2563eb;text-decoration:none;">{html.escape(reply_to_email)}</a>).
      </p>
    """

    html_body = _wrap_html_layout(
        title=subject,
        preheader=f"HocNhanhTN đã tiếp nhận hồ sơ #{ticket_code} của bạn.",
        body_html=body_html,
        reply_to_email=reply_to_email,
    )

    text_body = (
        f"{greeting_text}\n\n"
        f"Ban quản trị HocNhanhTN đã tiếp nhận yêu cầu của bạn.\n"
        f"- Mã hồ sơ: #{ticket_code}\n"
        f"- Chủ đề: {type_label}\n"
        f"- Thời gian dự kiến phản hồi: 24 - 48 giờ làm việc.\n\n"
        f"Nếu cần bổ sung thông tin, bạn có thể trả lời trực tiếp email này để gửi về {reply_to_email}.\n"
        f"Trân trọng,\nHocNhanhTN (https://hocnhanhtn.online)"
    )

    return subject, html_body, text_body
