import asyncio
from collections import Counter
import hashlib
import json
import logging
import math
import re
import time
from typing import Any, Dict, List, Optional

from core.image_placeholders import (
    ANY_IMAGE_PLACEHOLDER_RE,
    extract_placeholder_index,
    make_image_placeholder,
    replace_image_placeholders,
    restore_image_placeholders as _restore_image_placeholders,
)

from services.cloudflare_ai_service import (
    CloudflareAIConfig,
    CloudflareAIException,
    cloudflare_quota_guard,
    get_gemini_gateway_options,
    load_cloudflare_ai_config,
    sanitize_cf_error_text,
)
from services.gemini_tracker_service import gemini_tracker, mask_api_key

logger = logging.getLogger(__name__)

try:

    import pymupdf as fitz  # PyMuPDF

except ImportError:

    try:

        import fitz

    except ImportError:

        fitz = None



try:

    import json_repair

except ImportError:

    json_repair = None



# Bộ nhớ đệm Client để tái sử dụng kết nối (Connection Pooling), tránh TLS handshake lặp lại
_client_pool: Dict[str, Any] = {}


def clear_gemini_client_pool() -> None:
    """Xóa toàn bộ Gemini client trong bộ nhớ đệm kết nối."""
    _client_pool.clear()


def get_gemini_gateway_status(config: Optional[CloudflareAIConfig] = None) -> Dict[str, Any]:
    """Trả về trạng thái cấu hình Cloudflare AI Gateway cho luồng Gemini."""
    gw_opts = get_gemini_gateway_options(config)
    if not gw_opts:
        return {
            "enabled": False,
            "gateway_id": "",
            "base_url": "",
            "has_gateway_token": False,
        }
    return {
        "enabled": True,
        "gateway_id": gw_opts["gateway_id"],
        "base_url": gw_opts["base_url"],
        "has_gateway_token": gw_opts["has_gateway_token"],
    }


def get_gemini_client(
    api_key: str,
    *,
    use_gateway: Optional[bool] = None,
    gateway_config: Optional[CloudflareAIConfig] = None,
):
    """Lấy Gemini client từ pool hoặc tạo mới (hỗ trợ định tuyến qua Cloudflare AI Gateway)."""
    key_clean = api_key.strip()
    gw_opts = None if use_gateway is False else get_gemini_gateway_options(gateway_config)

    if gw_opts:
        auth_val = gw_opts["headers"].get("cf-aig-authorization", "")
        token_hash = hashlib.sha256(auth_val.encode("utf-8")).hexdigest()[:12] if auth_val else "none"
        pool_key = f"{key_clean}|gw:{gw_opts['base_url']}|{token_hash}"
        if pool_key not in _client_pool:
            from google import genai
            from google.genai import types

            _client_pool[pool_key] = genai.Client(
                api_key=key_clean,
                http_options=types.HttpOptions(
                    base_url=gw_opts["base_url"],
                    headers=gw_opts["headers"] or None,
                ),
            )
        return _client_pool[pool_key]

    pool_key = f"{key_clean}|direct"
    if pool_key not in _client_pool:
        from google import genai

        _client_pool[pool_key] = genai.Client(api_key=key_clean)
    return _client_pool[pool_key]


class GeminiAPIException(Exception):
    """Ngoại lệ chuyên biệt cho lỗi Gemini AI, chứa thông tin chẩn đoán chi tiết."""
    def __init__(self, diagnostic: Dict[str, Any]):
        self.diagnostic = diagnostic
        err_name = diagnostic.get("error_name") or "Lỗi gọi AI"
        cause = diagnostic.get("cause") or ""
        code = diagnostic.get("error_code") or "AI_ERROR"
        super().__init__(f"{err_name}: {cause} ({code})")


def sanitize_error_text(text: str) -> str:
    """Làm sạch chuỗi lỗi, ẩn toàn bộ API Key và Bearer token nhạy cảm."""
    if not text:
        return ""
    cleaned = re.sub(
        r'AIzaSy[A-Za-z0-9_-]{33}',
        lambda m: mask_api_key(m.group(0)),
        str(text)
    )
    return sanitize_cf_error_text(cleaned)


def diagnose_gemini_error(
    error: Optional[Exception],
    keys_tried: Optional[List[str]] = None,
    models_tried: Optional[List[str]] = None
) -> Dict[str, Any]:
    """
    Phân loại chi tiết lỗi khi gọi Gemini AI:
    Trả về cấu trúc chuẩn:
    - error_code: Mã lỗi chuẩn hóa (QUOTA_EXCEEDED_429, INVALID_API_KEY, MODEL_NOT_FOUND_404, SERVICE_UNAVAILABLE_503, NO_API_KEYS, REQUEST_TIMEOUT, RESPONSE_PARSE_ERROR, GENERAL_ERROR)
    - error_name: Tên lỗi tiếng Việt dễ hiểu ("Lỗi gì")
    - cause: Nguyên nhân sâu xa gốc rễ của lỗi ("Do đâu")
    - solution: Hướng dẫn chi tiết các bước xử lý / khắc phục cụ thể
    - technical_detail: Chi tiết kỹ thuật an toàn (đã ẩn API keys)
    - models_tried: Danh sách model đã thử gọi
    - keys_count: Số lượng API Key đã thử
    """
    keys_tried = keys_tried or []
    models_tried = models_tried or []

    # Nếu lỗi đã có chẩn đoán sẵn (GeminiAPIException)
    if isinstance(error, GeminiAPIException) and hasattr(error, "diagnostic"):
        diag = dict(error.diagnostic)
        if not diag.get("models_tried") and models_tried:
            diag["models_tried"] = models_tried
        return diag

    raw_err = str(error) if error else ""
    clean_err = sanitize_error_text(raw_err)
    err_lower = raw_err.lower()

    # 1. Chưa cấu hình API Key
    if not keys_tried or "chưa được cấu hình api key" in err_lower or "chưa cấu hình api key" in err_lower or "no api key" in err_lower:
        return {
            "status": "error",
            "error_code": "NO_API_KEYS",
            "error_name": "Chưa cấu hình Google Gemini API Key",
            "cause": "Hệ thống chưa có khóa API nào trong cơ sở dữ liệu (Firestore settings/gemini) hoặc biến môi trường (GEMINI_API_KEYS).",
            "solution": "1. Đăng nhập tài khoản quản trị (Admin) -> cài đặt hệ thống.\n2. Lấy API Key miễn phí tại Google AI Studio (https://aistudio.google.com/).\n3. Dán khóa API vào mục cấu hình Gemini API Key và lưu lại.",
            "technical_detail": clean_err or "api_keys list is empty",
            "models_tried": models_tried,
            "keys_count": 0
        }

    # 2. Quota / Rate limit (429 / resource exhausted)
    if any(k in err_lower for k in ["429", "quota", "resource_exhausted", "rate limit", "exhausted"]):
        return {
            "status": "error",
            "error_code": "QUOTA_EXCEEDED_429",
            "error_name": "Quá hạn mức gọi API Google Gemini (Quota Exceeded - 429)",
            "cause": "Tài khoản Google AI Studio đã chạm trần tốc độ gọi (thường là 15 yêu cầu/phút - 15 RPM ở gói Free Tier), hoặc đã hết hạn mức token được cấp miễn phí trong ngày.",
            "solution": "1. Vui lòng đợi khoảng 30 - 60 giây để Google hồi lại quota rồi bấm thử lại.\n2. Quản trị viên: Thêm 2-3 API Key từ các tài khoản Google khác nhau vào cài đặt quản trị (Admin) để hệ thống tự động luân chuyển khi một key bị chạm quota.\n3. Hoặc liên kết thẻ tín dụng (Pay-as-you-go) trên Google Cloud Console để mở rộng hạn mức lên 1000 RPM.",
            "technical_detail": clean_err,
            "models_tried": models_tried,
            "keys_count": len(keys_tried)
        }

    # 3. Invalid API Key / Auth (400 / 403 / api key not valid)
    if any(k in err_lower for k in ["api key not valid", "invalid api key", "api_key_invalid", "permission_denied", "unregistered"]) or ("403" in err_lower and "key" in err_lower):
        return {
            "status": "error",
            "error_code": "INVALID_API_KEY",
            "error_name": "Khóa API Google Gemini không hợp lệ hoặc đã bị vô hiệu hóa",
            "cause": "Khóa API được lưu trong hệ thống không chính xác, đã bị xóa/thu hồi trên Google Cloud Console, hoặc nhập sai định dạng.",
            "solution": "1. Quản trị viên truy cập https://aistudio.google.com/app/apikey để tạo khóa mới (bắt đầu bằng AIzaSy...).\n2. Vào trang cài đặt quản trị (Admin) -> ping kiểm tra khóa -> cập nhật khóa mới và xóa các khóa đã hỏng.",
            "technical_detail": clean_err,
            "models_tried": models_tried,
            "keys_count": len(keys_tried)
        }

    # 4. Model Not Found / Deprecated (404 / not found / unavailable)
    if any(k in err_lower for k in ["404", "not found", "no longer available", "unsupported model"]):
        return {
            "status": "error",
            "error_code": "MODEL_NOT_FOUND_404",
            "error_name": "Mô hình AI không tồn tại hoặc đã ngừng cung cấp (Model 404)",
            "cause": "Phiên bản mô hình AI yêu cầu không còn khả dụng trên tài khoản Google này hoặc đã bị ngừng hỗ trợ.",
            "solution": "1. Hệ thống đã tự động chuyển qua các model dự phòng (gemini-2.5-flash, gemini-2.5-flash-lite, gemini-flash-latest, gemini-2.0-flash).\n2. Nếu tất cả đều không tìm thấy, vui lòng bấm thử lại hoặc kiểm tra quyền truy cập mô hình trong Google AI Studio.",
            "technical_detail": clean_err,
            "models_tried": models_tried,
            "keys_count": len(keys_tried)
        }

    # 5. Service Unavailable / Overload (503 / 500 / high demand)
    if any(k in err_lower for k in ["503", "unavailable", "high demand", "overloaded", "capacity"]):
        return {
            "status": "error",
            "error_code": "SERVICE_UNAVAILABLE_503",
            "error_name": "Máy chủ Google Gemini đang quá tải tạm thời (503 Unavailable)",
            "cause": "Cụm máy chủ của Google AI đang tiếp nhận lưu lượng truy cập toàn cầu đột biến hoặc đang bảo trì tạm thời.",
            "solution": "1. Vui lòng chờ 15 - 30 giây rồi bấm thử lại.\n2. Khi máy chủ Google hạ tải, yêu cầu sẽ được xử lý lại bình thường.",
            "technical_detail": clean_err,
            "models_tried": models_tried,
            "keys_count": len(keys_tried)
        }

    # 6. Timeout / Deadline Exceeded
    if any(k in err_lower for k in ["timeout", "deadline", "timed out", "timedout"]):
        return {
            "status": "error",
            "error_code": "REQUEST_TIMEOUT",
            "error_name": "Hết thời gian chờ phản hồi từ AI (Request Timeout)",
            "cause": "Tài liệu đề thi quá dài hoặc đường truyền mạng quốc tế giữa máy chủ và Google Gemini bị chậm trễ kéo dài.",
            "solution": "1. Bấm thử lại sau vài giây.\n2. Nếu đề thi quá dài (hơn 50 câu), hãy chia thành các phần nhỏ hơn để AI xử lý nhanh hơn.",
            "technical_detail": clean_err,
            "models_tried": models_tried,
            "keys_count": len(keys_tried)
        }

    # 7. JSON Parse Error
    if any(k in err_lower for k in ["json", "parse", "decode", "syntaxerror"]) and "api" not in err_lower:
        return {
            "status": "error",
            "error_code": "RESPONSE_PARSE_ERROR",
            "error_name": "Không thể giải mã cấu trúc dữ liệu phản hồi từ AI (Parse Error)",
            "cause": "AI đã phản hồi nhưng nội dung trả về chứa ký tự đặc biệt hoặc cấu trúc JSON bị đứt đoạn bất thường.",
            "solution": "1. Bấm nút thử lại để AI sinh lại cấu trúc dữ liệu chuẩn mực.\n2. Bộ lọc tự động sửa JSON (json_repair) đã xử lý, lỗi này xuất hiện khi phản hồi bị ngắt kết nối đột ngột.",
            "technical_detail": clean_err,
            "models_tried": models_tried,
            "keys_count": len(keys_tried)
        }

    # 8. Mặc định: Lỗi tổng quát
    return {
        "status": "error",
        "error_code": "AI_GENERAL_ERROR",
        "error_name": "Lỗi giao tiếp với dịch vụ Google Gemini AI",
        "cause": f"Phát sinh lỗi trong quá trình xử lý: {clean_err[:180]}..." if len(clean_err) > 180 else f"Phát sinh lỗi trong quá trình xử lý: {clean_err}",
        "solution": "1. Vui lòng kiểm tra lại kết nối mạng và bấm thử lại.\n2. Nếu lỗi vẫn tiếp tục, vui lòng liên hệ quản trị viên để kiểm tra trạng thái khóa API.",
        "technical_detail": clean_err,
        "models_tried": models_tried,
        "keys_count": len(keys_tried)
    }



def fix_json_latex_escapes(json_str: str) -> str:

    """

    Sửa lỗi LLM trả về các ký tự LaTeX (như \\frac, \\rightarrow) bị parser JSON hiểu nhầm thành ký tự escape.

    Bảo vệ các lệnh LaTeX nhạy cảm có ký tự đầu là escape char của JSON (b, f, n, r, t).

    """

    # 1. Bảo vệ placeholder {{HNTN_IMG_X}} / [IMG_X] trước khi sửa escape

    protected = re.sub(r'(\{\{HNTN_IMG_\d+\}\}|\[IMG_\d+\])', lambda m: m.group(0), json_str)

    

    # 2. Bảo vệ các lệnh LaTeX có ký tự đầu không thuộc escape JSON chuẩn (a-e, g-m, o-q, s, v-z, A-Z)
    # và các lệnh \u không phải unicode \uXXXX (như \uparrow, \underline, \upsilon)
    protected = re.sub(r'(?<!\\)\\(?=[a-eg-mo-qsv-zA-Z])', r'\\\\', protected)
    protected = re.sub(r'(?<!\\)\\(?=u(?![0-9a-fA-F]{4}))', r'\\\\', protected)

    # 3. Với nhóm ký tự trùng escape JSON (b, f, n, r, t), chỉ escape khi là tên lệnh LaTeX thực sự,
    # giữ nguyên \n, \t, \r, \b, \f hợp lệ trong JSON (ví dụ: \nVậy, \na), \tSắp)
    latex_bfnrt = (
        r'begin|beta|bar|binom|bf|boldsymbol|bigcirc|big|Big|bigg|Bigg|bot|bullet|'
        r'frac|forall|flat|frown|'
        r'neq|nu|nabla|nearrow|nwarrow|neg|notin|newline|nrightarrow|nleftarrow|nleftrightarrow|nparallel|nmid|nless|ngtr|normalsize|'
        r'rho|right|rightarrow|Rightarrow|rightleftharpoons|rangle|rceil|rfloor|rm|'
        r'text|textbf|textit|textrm|textsf|texttt|mathrm|times|tan|tau|theta|Theta|to|tilde|top|triangle|triangledown|triangleleft|triangleright|therefore'
    )
    protected = re.sub(rf'(?<!\\)\\(?=(?:{latex_bfnrt})(?![a-zA-ZÀ-ỹ]))', r'\\\\', protected)

    # 4. Bảo vệ dấu ngoặc LaTeX \( \) \[ \]
    protected = re.sub(r'(?<!\\)\\([()\[\]])', r'\\\\\1', protected)
    return protected


UNICODE_SUB_MAP = {
    '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4',
    '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9',
    '₊': '+', '₋': '-', 'ₐ': 'a', 'ₑ': 'e', 'ₒ': 'o',
    'ₓ': 'x', 'ₕ': 'h', 'ₖ': 'k', 'ₗ': 'l', 'ₘ': 'm',
    'ₙ': 'n', 'ₚ': 'p', 'ₛ': 's', 'ₜ': 't',
}
UNICODE_SUP_MAP = {
    '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4',
    '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9',
    '⁺': '+', '⁻': '-',
}

CHEM_ELEMENTS = (
    'He|Li|Be|Ne|Na|Mg|Al|Si|Cl|Ar|Ca|Sc|Ti|Cr|Mn|Fe|Co|Ni|Cu|Zn|Ga|Ge|As|Se|Br|Kr|'
    'Rb|Sr|Zr|Nb|Mo|Tc|Ru|Rh|Pd|Ag|Cd|In|Sn|Sb|Te|Xe|Cs|Ba|Pt|Au|Hg|Pb|Bi|'
    'H|B|C|N|O|F|P|S|K|I|U|V|Y|W'
)
CHEM_ELEM_PATTERN = f'(?:{CHEM_ELEMENTS})'
CHEM_FORMULA_PATTERN = (
    rf'(?<![A-Za-z0-9_])'
    rf'(?:\((?:{CHEM_ELEM_PATTERN}|\d+)+\)\d*|{CHEM_ELEM_PATTERN}\d*)*'
    rf'(?:{CHEM_ELEM_PATTERN}\d+|\)\d+)'
    rf'(?:{CHEM_ELEM_PATTERN}\d*|\))*'
)


PERCENT_AND_UNITS_PATTERN = (
    r'(?<![A-Za-z0-9_])'
    r'\d+(?:[.,]\d+)?'
    r'\s*'
    r'(?:'
    r'[%‰]'
    r'|M\b|mol(?:/[Ll])?\b|gam\b|kg\b|mg\b|g(?:/(?:mL|ml|cm3))?\b'
    r'|mL\b|ml\b|l\b|lít\b|lit\b'
    r'|atm\b|bar\b|mmHg\b|torr\b'
    r'|ppm\b|ppb\b'
    r'|V\b|W\b|J\b|kJ\b|cal\b|kcal\b'
    r'|[°℃]|oC\b|độ\b'
    r')'
)


def _format_chem_formula_token(tok: str) -> str:
    """Chuyen doi so chi so duoi sau nguyen to hoac dau ngoac thanh <sub>."""
    return re.sub(rf'({CHEM_ELEM_PATTERN}|\))\s*(\d+)', r'\1<sub>\2</sub>', tok)


def clean_subscripts_and_formulas(text: str) -> str:
    r"""
    Tu dong chuan hoa toan dien cong thuc hoa hoc va chi so duoi/tren cho de thi:
    1. Bao ve an toan tuyet doi: dai luong do luong (%, M, mol, gam, mL...), anh [IMG_X], bang bieu HTML va LaTeX.
    2. Chuyen doi ky tu chi so duoi Unicode (₁₇, ₃₅, ₂, ₄) sang <sub>...</sub> va chi so tren Unicode (², ³, ⁺, ⁻) sang <sup>...</sup>.
    3. Sua loi khoang trang roi rac trong cong thuc hoa hoc: (C 17 H 35 COO) 3 C 3 H 5 -> (C17H35COO)3C3H5.
    4. Tu dong nhan dien cong thuc hoa hoc dang so thuong (H2SO4, Fe2O3, CO2, H2O, C2H5OH, CH3COOH, (C17H35COO)3C3H5) va chuyen thanh <sub>...</sub>.
    5. Sua chi so duoi dang gach duoi (CH_2, CO_2, x_1, u_n) thanh <sub>...</sub>.
    6. Xoa triet de khoang trang thua giua chu cai va chi so (C <sub>17</sub> -> C<sub>17</sub>, ) <sub>3</sub> -> )<sub>3</sub>).
    """
    if not text or not isinstance(text, str):
        return text

    placeholders = []

    def save_ph(m):
        placeholders.append(m.group(0))
        return f'XYZPH{len(placeholders)-1}XYZ'

    # 1. Bao ve placeholder anh {{HNTN_IMG_X}}, [IMG_X], [HINH_ANH_X]
    text = re.sub(r'(\{\{HNTN_IMG_\d+\}\}|\[(?:IMG|HÌNH_ẢNH)_\d+\])', save_ph, text)

    # 2. Bao ve cac khoi LaTeX math (inline va display) voi bat ky so luong backslash nao
    text = re.sub(r'(\\+\[[\s\S]*?\\+\]|\\+\([\s\S]*?\\+\)|\$\$[\s\S]*?\$\$|\$[^\$]+?\$)', save_ph, text)

    # 2.5. Bao ve khoi ma nguon <code>...</code> va <pre>...</pre> (de Tin hoc)
    text = re.sub(r'<(code|pre)\b[^>]*>[\s\S]*?<\/\1>', save_ph, text, flags=re.IGNORECASE)

    # 2.6. Bao ve cac the HTML dang entity (vd: &lt;H1&gt;, &lt;div id="x1"&gt;) de khong bi doi thanh <sub>
    text = re.sub(r'&lt;/?(?:!--|!DOCTYPE|[a-zA-Z][a-zA-Z0-9:-]*)(?:\s(?:(?!&lt;|&gt;)[^\r\n])*?)?/?&gt;', save_ph, text)

    # 3. Bao ve bang bieu HTML va cac the HTML khac (ngoai tru sub, sup de duoc don dep khoang trang)
    text = re.sub(r'(<table\b[\s\S]*?<\/table>|<(?!/?(?:sub|sup)\b)[^>]+>)', save_ph, text)

    # 4. Bao ve cac dai luong do luong (%, mol, M, gam, mL, do C...) de khong bi bien thanh chi so hoa hoc (vd: NaOH 30% -> khong thanh NaOH30)
    text = re.sub(PERCENT_AND_UNITS_PATTERN, save_ph, text)

    # 5. Chuyen doi chi so duoi / chi so tren Unicode sang <sub> / <sup>
    sub_chars = ''.join(UNICODE_SUB_MAP.keys())
    text = re.sub(f'[{sub_chars}]+', lambda m: '<sub>' + ''.join(UNICODE_SUB_MAP.get(c, c) for c in m.group(0)) + '</sub>', text)
    sup_chars = ''.join(UNICODE_SUP_MAP.keys())
    text = re.sub(f'[{sup_chars}]+', lambda m: '<sup>' + ''.join(UNICODE_SUP_MAP.get(c, c) for c in m.group(0)) + '</sup>', text)

    # 6. Thu gon khoang trang roi rac trong cong thuc hoa hoc: (C 17 H 35 COO) 3 C 3 H 5 -> (C17H35COO)3C3H5
    def _fix_chem_parens(m):
        inner = m.group(1)
        cleaned = re.sub(rf'({CHEM_ELEM_PATTERN})\s+(\d+)', r'\1\2', inner)
        cleaned = re.sub(rf'({CHEM_ELEM_PATTERN}|\d+)\s+({CHEM_ELEM_PATTERN})', r'\1\2', cleaned)
        cleaned = re.sub(r'\s+', '', cleaned)
        return f'({cleaned})'

    text = re.sub(rf'\((?=[^)]*[A-Za-z])((?:{CHEM_ELEM_PATTERN}|\d+|\s)+)\)', _fix_chem_parens, text)
    # Chi thu gon ngoac hoa hoc ro rang theo sau boi chi so so hoc: vd (OH) 2 -> (OH)2, (SO4) 3 -> (SO4)3
    text = re.sub(r'(\([A-Za-z]+[0-9]*[A-Za-z0-9]*\))\s+(\d+)', r'\1\2', text)
    # Thu gon phan con lai cua phuc chat/chat beo: vd (C17H35COO)3 C 3 H 5 -> (C17H35COO)3C3H5
    def _fix_after_paren_tail(m):
        return m.group(1) + re.sub(r'\s+', '', m.group(2))
    text = re.sub(r'(\([A-Za-z0-9]+\)\d+)\s+([A-Z]\s*\d+(?:\s*[A-Z]\s*\d+)*)', _fix_after_paren_tail, text)
    # Thu gon cac cum nguyen to kem so ro rang: vd C17 H35 -> C17H35
    text = re.sub(r'([A-Z][a-z]?\d+)\s+([A-Z][a-z]?\d+)', r'\1\2', text)

    # 7. Don dep khoang trang ben trong the <sub>, <sup>
    text = re.sub(r'<sub>\s*([^<]+?)\s*</sub>', r'<sub>\1</sub>', text)
    text = re.sub(r'<sup>\s*([^<]+?)\s*</sup>', r'<sup>\1</sup>', text)
    text = re.sub(r'([A-Za-z\)\>\]])\s+<sub>', r'\1<sub>', text)
    text = re.sub(r'([A-Za-z\)\>\]])\s+<sup>', r'\1<sup>', text)
    text = re.sub(r'</sub>\s+([A-Z])(?!YZPH)', r'</sub>\1', text)

    # 8. Sua chi so duoi dang _{...} va _so thanh <sub>...</sub>
    text = re.sub(r'([A-Za-z0-9\)\>\]])\s*_\s*\{([^}]+)\}', r'\1<sub>\2</sub>', text)
    text = re.sub(r'([A-Za-z0-9\)\>\]])\s*_\s*([0-9]+)', r'\1<sub>\2</sub>', text)
    text = re.sub(r'([A-Z][a-z]?|(?<![a-zA-Z\u00C0-\u1EF9])[uvxyzmkn])\s*_\s*([a-z0-9]+)', r'\1<sub>\2</sub>', text)
    text = re.sub(r'([A-Za-z0-9\)\>\]])\s*\^\s*\{([^}]+)\}', r'\1<sup>\2</sup>', text)
    text = re.sub(r'([A-Za-z0-9\)\>\]])\s*\^\s*([0-9\+\-]+)', r'\1<sup>\2</sup>', text)

    # 9. Tu dong nhan dien cong thuc hoa hoc co so thuong (vd: H2SO4, Fe2O3, (C17H35COO)3C3H5, Ca(OH)2, CO2)
    def _replace_chem_token(m):
        tok = m.group(0)
        if '<sub>' in tok or '<sup>' in tok:
            return tok
        return _format_chem_formula_token(tok)

    text = re.sub(CHEM_FORMULA_PATTERN, _replace_chem_token, text)

    # 10. Chuan hoa bien so toan/ly ngoai LaTeX: x1, x2, u1, un, v0 (tranh bat nham tu tieng Viet nhu 'Cau 4')
    text = re.sub(r'(?<![a-zA-Z\u00C0-\u1EF9])([xyz])\s*([1-9])(?![a-zA-Z0-9\u00C0-\u1EF9])', r'\1<sub>\2</sub>', text)
    text = re.sub(r'(?<![a-zA-Z\u00C0-\u1EF9])([uS])(?:\s*([1-9])|_([1-9n]))(?![a-zA-Z0-9\u00C0-\u1EF9])', lambda m: f"{m.group(1)}<sub>{m.group(2) or m.group(3)}</sub>", text)
    text = re.sub(r'(?<![a-zA-Z\u00C0-\u1EF9])(v)\s*(0)(?![a-zA-Z0-9\u00C0-\u1EF9])', r'\1<sub>\2</sub>', text)

    # 11. Chuan hoa don vi do luong pho bien: cm3, m2, m3, dm3, mm2
    text = re.sub(r'\b(cm|dm|mm|m|km)\s*([23])\b', r'\1<sup>\2</sup>', text)

    # 12. Khoi phuc lai cac noi dung duoc bao ve theo thu tu nguoc lai
    for i in range(len(placeholders) - 1, -1, -1):
        text = text.replace(f'XYZPH{i}XYZ', placeholders[i])

    # 13. Quet lai triet de khoang trang giua chu cai va sub/sup sau khi hoan tat
    text = re.sub(r'([A-Za-z\)\>\]])\s+<sub>', r'\1<sub>', text)
    text = re.sub(r'([A-Za-z\)\>\]])\s+<sup>', r'\1<sup>', text)
    text = re.sub(r'</sub>\s+([A-Z])(?!YZPH)', r'</sub>\1', text)

    return text



INLINE_BALANCE_TAG_RE = re.compile(r'<(/?)(b|strong|i|em|u|s|sub|sup|code)\b([^>]*)>', re.IGNORECASE)

SAFE_RICH_HTML_TAGS = {
    'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'del',
    'sub', 'sup', 'mark', 'code', 'pre', 'span', 'font',
    'br', 'img', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
    'col', 'colgroup', 'caption',
}
_ANY_RAW_HTML_TAG_RE = re.compile(
    r'<(/?)(!--[\s\S]*?--!?>|!DOCTYPE(?:\s[^<>]*)?|[a-zA-Z][a-zA-Z0-9:-]*(?:\s[^<>]*)?/?)>',
    re.IGNORECASE,
)
_REAL_IMG_SRC_RE = re.compile(
    r"""src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))""",
    re.IGNORECASE,
)
_IT_PROSE_TAG_RE = re.compile(
    r'(?i)((?:\b(?:thẻ|cặp\s*thẻ|tag|phần\s*tử|element|lệnh)|[\/,])\s+)'
    r'(<\/?(?:b|strong|i|em|u|s|strike|del|sub|sup|mark|code|pre|span|font|br|img|table|thead|tbody|tfoot|tr|th|td)\b[^<>]*>)'
    r'(\s*(?:\.\.\.|…|\s+và\s+|\s*\/\s*|\s*-\s*)\s*(<\/?[a-zA-Z][a-zA-Z0-9:-]*[^<>]*>))?'
)


_HTML_DOMAIN_TAG_RE = re.compile(
    r'(?:&lt;|<)/?(?:!DOCTYPE|!--|html|head|body|title|meta|link|style|script|h[1-6]|p|div|a|ul|ol|li|dl|dt|dd|form|input|button|select|option|textarea|label|fieldset|legend|iframe|video|audio|source|canvas|nav|header|footer|section|article|aside|main|hr|br)\b',
    re.IGNORECASE,
)
_ESCAPED_HTML_TAG_RE = re.compile(
    r'&lt;/?(?:!--[\s\S]*?--!?>|!DOCTYPE(?:\s(?:(?!&lt;|&gt;)[^\r\n])*)?|[a-zA-Z][a-zA-Z0-9:-]*(?:\s(?:(?!&lt;|&gt;)[^\r\n])*?)?/?)&gt;',
    re.IGNORECASE,
)
_HTML_CUE_KEYWORDS_RE = re.compile(
    r'\b(?:html|css|xml|siêu\s*văn\s*bản|trang\s*web|thuộc\s*tính|cặp\s*thẻ|thẻ\s*mở|thẻ\s*đóng|thẻ\s*đơn|thẻ\s*kép|'
    r'đoạn\s*mã|mã\s*nguồn|cú\s*pháp|trình\s*duyệt|siêu\s*liên\s*kết|biểu\s*mẫu|colspan|rowspan|href\s*=|<!DOCTYPE)\b|'
    r'\b(?:thẻ|tag)\s+(?:nào|dùng|gì|tạo|định\s*dạng|hiển\s*thị|chèn|liên\s*kết|nhấn\s*mạnh|in\s*đậm|in\s*nghiêng|gạch\s*chân|xuống\s*dòng|bảng|tiêu\s*đề|đoạn|danh\s*sách|ảnh|video|âm\s*thanh|biểu\s*mẫu|&lt;|<)',
    re.IGNORECASE,
)


def detect_html_code_document(items_or_text: Any) -> bool:
    """Tự động nhận diện tệp đề thi có chứa nội dung mã HTML/XML (môn Tin học)."""
    if not items_or_text:
        return False
    if isinstance(items_or_text, str):
        blob = items_or_text
    elif isinstance(items_or_text, list):
        chunks = []
        for it in items_or_text:
            if isinstance(it, dict):
                chunks.append(str(it.get("question", "")))
                chunks.append(str(it.get("explain", "")))
                opts = it.get("options") or []
                if isinstance(opts, list):
                    chunks.extend(str(o) for o in opts)
            else:
                chunks.append(str(it))
        blob = "\n".join(chunks)
    else:
        blob = str(items_or_text)

    if len(_ESCAPED_HTML_TAG_RE.findall(blob)) >= 2:
        return True
    if len(_HTML_DOMAIN_TAG_RE.findall(blob)) >= 2:
        return True
    if _HTML_CUE_KEYWORDS_RE.search(blob) and (
        _ESCAPED_HTML_TAG_RE.search(blob)
        or _HTML_DOMAIN_TAG_RE.search(blob)
        or re.search(r'</?(?:b|i|u|strong|em|span|font|table|tr|td|th|sub|sup)\b', blob, re.IGNORECASE)
    ):
        return True
    return False


def detect_html_code_question(item: Dict[str, Any], is_html_doc: bool = False) -> bool:
    """Tự động nhận diện câu hỏi cụ thể có chứa thẻ/mã HTML (đề Tin học)."""
    if not isinstance(item, dict):
        return False
    q_txt = str(item.get("question") or "")
    exp_txt = str(item.get("explain") or "")
    opts = item.get("options") if isinstance(item.get("options"), list) else []
    opts_joined = "\n".join(str(o) for o in opts)
    combined = f"{q_txt}\n{opts_joined}\n{exp_txt}"

    # 1. Đã có thẻ HTML escaped (&lt;...&gt;) trong câu hỏi hoặc phương án
    if _ESCAPED_HTML_TAG_RE.search(combined):
        return True

    # 2. Có thẻ HTML miền web đặc trưng (<html>, <p>, <a>, <h1>, <div>, <input>, <form>, <ul>, <ol>, <li>, <hr>, <br> trong phương án...)
    if _HTML_DOMAIN_TAG_RE.search(opts_joined):
        return True
    if re.search(
        r'</?(?:!DOCTYPE|!--|html|head|body|title|meta|link|style|script|h[1-6]|p|div|a|ul|ol|li|form|input|button|select|option|textarea|label|iframe|video|audio|nav|header|footer|section|article|hr)\b',
        q_txt,
        re.IGNORECASE,
    ):
        return True

    # 3. Có <table> không phải quiz-table do hệ thống sinh, hoặc <img> không có src thật
    if re.search(r'<table(?![^>]*class=["\'][^"\']*quiz-table)[^>]*>', opts_joined, re.IGNORECASE):
        return True
    for img_m in re.finditer(r'<img\b[^<>]*>', combined, re.IGNORECASE):
        src_m = _REAL_IMG_SRC_RE.search(img_m.group(0))
        src_val = (src_m.group(1) or src_m.group(2) or src_m.group(3) or '').strip().lower() if src_m else ''
        if not src_val.startswith(('data:', '/api/images/', 'http://', 'https://')):
            return True

    # 4. Ngữ cảnh câu hỏi nhắc rõ HTML/thẻ/cú pháp/trang web kèm thẻ trong phương án hoặc đề bài
    has_cue = bool(_HTML_CUE_KEYWORDS_RE.search(q_txt) or _HTML_CUE_KEYWORDS_RE.search(exp_txt))
    has_any_tag_in_opts = bool(re.search(r'</?(?:b|strong|i|em|u|s|sub|sup|span|font|table|tr|td|th|br|p|div|img|a)\b', opts_joined, re.IGNORECASE))
    if has_cue and (has_any_tag_in_opts or re.search(r'(?i)(?:thẻ|cặp\s*thẻ|tag)\s+</?[a-zA-Z]', q_txt)):
        return True

    # 5. Toàn bộ đề đã được nhận diện là đề HTML và >= 2 phương án của câu này chứa thẻ HTML
    if is_html_doc and opts:
        tag_opt_count = sum(
            1 for o in opts
            if re.search(r'</?(?:b|strong|i|em|u|s|sub|sup|span|font|table|tr|td|th|br|p|div|img|a)\b', re.sub(r'^\s*(?:<MARK>|<u>|<b>)*\*?[A-Fa-f][\.\:\)](?:</(?:u|MARK|b)>)*\s*', '', str(o), flags=re.IGNORECASE), re.IGNORECASE)
        )
        if tag_opt_count >= 2:
            return True

    return False


def auto_wrap_html_code_snippets(text: str) -> str:
    """Tự động bọc các đoạn mã HTML đã escape (&lt;...&gt;) vào <code> hoặc <pre><code> để hiển thị rõ như đề Tin học chuẩn."""
    if not text or not isinstance(text, str) or '&lt;' not in text:
        return text

    protected: List[str] = []

    def _stash(m: re.Match) -> str:
        protected.append(m.group(0))
        return f"\x00HNTNCW{len(protected) - 1}\x00"

    # 1. Bảo vệ <code>, <pre>, <table> thật, <img> thật, placeholder ảnh và LaTeX
    s = re.sub(r'<(code|pre)\b[^>]*>[\s\S]*?</\1>', _stash, text, flags=re.IGNORECASE)
    s = re.sub(r'<table\b[^>]*class=["\'][^"\']*quiz-table[^"\']*["\'][^>]*>[\s\S]*?</table>', _stash, s, flags=re.IGNORECASE)
    s = re.sub(r'<img\b[^<>]*>', _stash, s, flags=re.IGNORECASE)
    s = re.sub(r'(\{\{HNTN_IMG_\d+\}\}|\[(?:IMG|HÌNH_ẢNH)_\d+\])', _stash, s)
    s = re.sub(r'(\\+\[[\s\S]*?\\+\]|\\+\([\s\S]*?\\+\)|\$\$[\s\S]*?\$\$|\$[^\$]+?\$)', _stash, s)

    # 2. Nhóm các dòng mã HTML liên tiếp (>= 2 dòng bắt đầu bằng &lt;) thành khối <pre><code>...</code></pre>
    lines = s.split('\n')
    if len(lines) >= 2:
        rebuilt: List[str] = []
        code_buf: List[str] = []

        def _flush_buf():
            if len(code_buf) >= 2:
                block_html = f"<pre><code>{chr(10).join(code_buf)}</code></pre>"
                protected.append(block_html)
                rebuilt.append(f"\x00HNTNCW{len(protected) - 1}\x00")
            else:
                rebuilt.extend(code_buf)
            code_buf.clear()

        for ln in lines:
            stripped_ln = ln.strip()
            if stripped_ln.startswith('&lt;') and _ESCAPED_HTML_TAG_RE.search(stripped_ln):
                code_buf.append(ln)
            else:
                _flush_buf()
                rebuilt.append(ln)
        _flush_buf()
        s = "\n".join(rebuilt)

    # 3. Bọc chuỗi thẻ HTML nối tiếp/cặp thẻ (vd: &lt;table&gt;&lt;tr&gt;&lt;td&gt;Ô 1&lt;/td&gt;&lt;/tr&gt;&lt;/table&gt;, &lt;b&gt;Tin học 12&lt;/b&gt;)
    paired_or_seq_re = re.compile(
        r'(?:&lt;([a-zA-Z][a-zA-Z0-9:-]*)(?:\s(?:(?!&lt;|&gt;)[^\r\n])*?)?&gt;(?:(?!</?(?:div|p)\b)[^\r\n])*?&lt;/\1&gt;)'
        r'|(?:' + _ESCAPED_HTML_TAG_RE.pattern + r')',
        re.IGNORECASE,
    )

    def _wrap_inline(m: re.Match) -> str:
        chunk = m.group(0)
        if '\x00HNTNCW' in chunk:
            return chunk
        # Nếu giữa thẻ mở và thẻ đóng chỉ là từ nối tiếng Việt ("và", "hoặc", "hay") thì bọc riêng từng thẻ
        m_conn = re.match(
            r'^(&lt;[a-zA-Z][a-zA-Z0-9:-]*(?:\s(?:(?!&lt;|&gt;)[^\r\n])*?)?&gt;)(\s+(?:và|hoặc|hay)\s+)(&lt;/[a-zA-Z][a-zA-Z0-9:-]*&gt;)$',
            chunk,
            re.IGNORECASE,
        )
        if m_conn:
            return f"<code>{m_conn.group(1)}</code>{m_conn.group(2)}<code>{m_conn.group(3)}</code>"
        return f"<code>{chunk}</code>"

    s = paired_or_seq_re.sub(_wrap_inline, s)

    # Gộp các thẻ <code> liền kề nhau khi thuộc cùng 1 chuỗi thẻ (vd: <code>&lt;tr&gt;</code><code>&lt;td&gt;</code>)
    s = re.sub(r'</code><code>', '', s)

    for idx in range(len(protected) - 1, -1, -1):
        s = s.replace(f"\x00HNTNCW{idx}\x00", protected[idx])
    return s


def escape_literal_html_tags_in_text(
    text: str,
    is_option_body: bool = False,
    force_escape_all_html: bool = False,
    is_html_context: bool = False,
) -> str:
    """Escape các thẻ HTML minh họa (đề Tin học) bị AI/parser trả về dạng thô, giữ nguyên định dạng thật."""
    if not text or not isinstance(text, str) or '<' not in text:
        return text

    # Bảo vệ placeholder ảnh và công thức LaTeX
    protected: List[str] = []

    def _stash(m: re.Match) -> str:
        protected.append(m.group(0))
        return f"\x00HNTNLT{len(protected) - 1}\x00"

    s = re.sub(r'(\{\{HNTN_IMG_\d+\}\}|\[(?:IMG|HÌNH_ẢNH)_\d+\])', _stash, text)
    s = re.sub(r'(\\+\[[\s\S]*?\\+\]|\\+\([\s\S]*?\\+\)|\$\$[\s\S]*?\$\$|\$[^\$]+?\$)', _stash, s)
    # Bảo vệ nội dung bên trong <pre><code>...</code></pre>, <code>...</code> và <pre>...</pre> (nhưng escape thẻ thô bên trong)
    def _stash_pre_code(m: re.Match) -> str:
        inner = m.group(1).replace('<', '&lt;').replace('>', '&gt;')
        protected.append(f"<pre><code>{inner}</code></pre>")
        return f"\x00HNTNLT{len(protected) - 1}\x00"

    s = re.sub(r'<pre\b[^>]*>\s*<code\b[^>]*>([\s\S]*?)<\/code>\s*<\/pre>', _stash_pre_code, s, flags=re.IGNORECASE)

    def _stash_code(m: re.Match) -> str:
        tag_name = m.group(1).lower()
        inner = m.group(2).replace('<', '&lt;').replace('>', '&gt;')
        protected.append(f"<{tag_name}>{inner}</{tag_name}>")
        return f"\x00HNTNLT{len(protected) - 1}\x00"

    s = re.sub(r'<(code|pre)\b[^>]*>([\s\S]*?)<\/\1>', _stash_code, s, flags=re.IGNORECASE)

    # Bảo vệ thẻ <img src="data:/api/images/http(s):"> thật và bảng <table class="quiz-table"> thật
    def _stash_real_img(m: re.Match) -> str:
        full = m.group(0)
        src_m = _REAL_IMG_SRC_RE.search(full)
        src_val = (src_m.group(1) or src_m.group(2) or src_m.group(3) or '').strip().lower() if src_m else ''
        if src_val.startswith(('data:', '/api/images/', 'http://', 'https://')):
            protected.append(full)
            return f"\x00HNTNLT{len(protected) - 1}\x00"
        return full

    s = re.sub(r'<img\b[^<>]*>', _stash_real_img, s, flags=re.IGNORECASE)

    def _stash_real_table(m: re.Match) -> str:
        full = m.group(0)
        is_quiz_tbl = bool(re.match(r'^<table\b[^>]*class=["\'][^"\']*quiz-table', full, flags=re.IGNORECASE))
        if is_quiz_tbl:
            protected.append(full)
            return f"\x00HNTNLT{len(protected) - 1}\x00"
        if (
            not force_escape_all_html
            and not is_html_context
            and re.search(r'<tr\b', full, flags=re.IGNORECASE)
            and re.search(r'<(?:td|th)\b', full, flags=re.IGNORECASE)
        ):
            protected.append(full)
            return f"\x00HNTNLT{len(protected) - 1}\x00"
        return full

    s = re.sub(r'<table\b[\s\S]*?<\/table>', _stash_real_table, s, flags=re.IGNORECASE)

    def _esc_tag(tag_str: str) -> str:
        return tag_str.replace('<', '&lt;').replace('>', '&gt;')

    def _esc_non_mark(m: re.Match) -> str:
        full = m.group(0)
        if re.match(r'^</?MARK>$', full, flags=re.IGNORECASE):
            return full
        return _esc_tag(full)

    # 0. Chế độ ép escape toàn bộ thẻ HTML thô cho câu hỏi mã HTML (giữ nguyên <MARK> đánh dấu đáp án nếu có)
    if force_escape_all_html:
        s = _ANY_RAW_HTML_TAG_RE.sub(_esc_non_mark, s)
        for idx in range(len(protected) - 1, -1, -1):
            s = s.replace(f"\x00HNTNLT{idx}\x00", protected[idx])
        return s

    # 1. Nếu là phần thân phương án (sau tiền tố 'A. ' / 'a) ') và chỉ gồm toàn thẻ HTML / '...' / dấu câu
    if is_option_body:
        stripped_for_check = re.sub(r'</?MARK>', '', s, flags=re.IGNORECASE).strip()
        residual = _ANY_RAW_HTML_TAG_RE.sub('', stripped_for_check)
        residual = re.sub(r'[\s\.\,\;\:\-\–\—\/\(\)\[\]\{\}\…"\'`]+', '', residual)
        if not residual and _ANY_RAW_HTML_TAG_RE.search(stripped_for_check):
            s = _ANY_RAW_HTML_TAG_RE.sub(lambda m: _esc_tag(m.group(0)), s)
            for idx in range(len(protected) - 1, -1, -1):
                s = s.replace(f"\x00HNTNLT{idx}\x00", protected[idx])
            return s

    # 1.5. Trong ngữ cảnh câu hỏi mã HTML (Tin học):
    # - Escape toàn bộ thẻ trên các dòng mã HTML (vd: "<p>Em yêu thích <b>Tin học</b>.</p>")
    # - Escape các thẻ định dạng đứng lẻ/chưa đóng (vd: "a) Đúng. <b> thường hiển thị đậm.", "d) Đúng. <sub> tạo chỉ số dưới...")
    # - Escape thẻ <br> xuất hiện trong câu giải thích mã HTML (vd: "Sai. <br> ngắt dòng...")
    if is_html_context:
        _code_line_start_re = re.compile(
            r'^\s*(?:</?(?:!DOCTYPE|!--|html|head|body|title|meta|link|style|script|h[1-6]|p|div|a|ul|ol|li|dl|dt|dd|form|input|button|select|option|textarea|label|fieldset|legend|iframe|video|audio|source|canvas|nav|header|footer|section|article|aside|main|hr|table|thead|tbody|tfoot|tr|th|td)\b|&lt;/?(?:!DOCTYPE|!--|[a-zA-Z]))',
            re.IGNORECASE,
        )
        escaped_lines = []
        for ln in s.split('\n'):
            if _code_line_start_re.match(ln):
                escaped_lines.append(_ANY_RAW_HTML_TAG_RE.sub(_esc_non_mark, ln))
            else:
                escaped_lines.append(ln)
        s = '\n'.join(escaped_lines)

        # Escape thẻ <br> mang nghĩa thẻ HTML minh họa trong ngữ cảnh Tin học
        s = re.sub(
            r'(?i)((?:\b(?:thẻ|cặp\s*thẻ|tag|phần\s*tử|element|lệnh|mỗi|còn|và|hoặc|hay|dùng)|(?:đúng|sai)\s*[\.\:\-])\s+)(<br\b[^<>]*\/?>)',
            lambda m: m.group(1) + _esc_tag(m.group(2)),
            s,
        )
        s = re.sub(
            r'(?i)(<br\b[^<>]*\/?>)(\s+(?:ngắt|tạo|dùng|xuống|là|thường|không|giúp|để|hiển\s*thị|chỉ|có|biểu\s*thị|bao\s*quanh|chứa|định\s*dạng|xác\s*định)\b)',
            lambda m: _esc_tag(m.group(1)) + m.group(2),
            s,
        )

        # Tìm và escape mọi thẻ inline đơn lẻ/không có cặp đóng-mở tương ứng bằng stack LIFO
        # (giữ nguyên cặp đóng-mở hợp lệ như <b>quan trọng</b> hoặc H<sub>2</sub>O)
        _inline_pair_re = re.compile(
            r'<(/?)(b|strong|i|em|u|s|strike|del|sub|sup|mark|span|font)\b([^<>]*)>',
            re.IGNORECASE,
        )
        tokens = list(_inline_pair_re.finditer(s))
        if tokens:
            open_stack: List[tuple] = []
            unmatched_indices = set()
            for t_idx, tok in enumerate(tokens):
                is_close = bool(tok.group(1))
                t_name = tok.group(2).lower()
                attrs = tok.group(3) or ''
                if not is_close:
                    if attrs.strip().endswith('/'):
                        unmatched_indices.add(t_idx)
                    else:
                        open_stack.append((t_name, t_idx))
                else:
                    match_pos = -1
                    for s_i in range(len(open_stack) - 1, -1, -1):
                        if open_stack[s_i][0] == t_name:
                            match_pos = s_i
                            break
                    if match_pos != -1:
                        open_stack.pop(match_pos)
                    else:
                        unmatched_indices.add(t_idx)
            for _, leftover_idx in open_stack:
                unmatched_indices.add(leftover_idx)

            if unmatched_indices:
                rebuilt = []
                last_p = 0
                for t_idx, tok in enumerate(tokens):
                    rebuilt.append(s[last_p:tok.start()])
                    if t_idx in unmatched_indices:
                        rebuilt.append(_esc_tag(tok.group(0)))
                    else:
                        rebuilt.append(tok.group(0))
                    last_p = tok.end()
                rebuilt.append(s[last_p:])
                s = ''.join(rebuilt)

    # 2. Escape thẻ HTML đứng sau ngữ cảnh Tin học ("thẻ <b>", "cặp thẻ <p> và </p>", "tag <br>")
    def _esc_it_prose(m: re.Match) -> str:
        prefix, tag1, tail_all, tag2 = m.group(1), m.group(2), m.group(3) or '', m.group(4) or ''
        # Không escape <img src='data:...'> hay <img src='/api/images/...'> thật
        if re.match(r'^<img\b', tag1, flags=re.IGNORECASE):
            src_m = _REAL_IMG_SRC_RE.search(tag1)
            src_val = (src_m.group(1) or src_m.group(2) or src_m.group(3) or '').strip().lower() if src_m else ''
            if src_val.startswith(('data:', '/api/images/', 'http://', 'https://')):
                return m.group(0)
        res = prefix + _esc_tag(tag1)
        if tail_all and tag2:
            res += tail_all[: len(tail_all) - len(tag2)] + _esc_tag(tag2)
        return res

    s = _IT_PROSE_TAG_RE.sub(_esc_it_prose, s)

    # 3. Escape mọi thẻ lạ ngoài allowlist, <img> giả/demo, và mọi thẻ bảng mồ côi nằm ngoài khối <table>...</table> hoàn chỉnh đã bảo vệ
    _TABLE_FAMILY_TAGS = {'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'col', 'colgroup', 'caption'}

    def _check_tag(m: re.Match) -> str:
        full = m.group(0)
        body = m.group(2) or ''
        if body.startswith('!--') or re.match(r'^!DOCTYPE\b', body, flags=re.IGNORECASE):
            return _esc_tag(full)
        tag_m = re.match(r'^([a-zA-Z][a-zA-Z0-9:-]*)', body)
        tag_name = tag_m.group(1).lower() if tag_m else ''
        if tag_name not in SAFE_RICH_HTML_TAGS:
            return _esc_tag(full)
        if tag_name == 'img':
            src_m = _REAL_IMG_SRC_RE.search(full)
            src_val = (src_m.group(1) or src_m.group(2) or src_m.group(3) or '').strip().lower() if src_m else ''
            if not src_val.startswith(('data:', '/api/images/', 'http://', 'https://')):
                return _esc_tag(full)
        if tag_name in _TABLE_FAMILY_TAGS:
            return _esc_tag(full)
        return full

    s = _ANY_RAW_HTML_TAG_RE.sub(_check_tag, s)

    for idx in range(len(protected) - 1, -1, -1):
        s = s.replace(f"\x00HNTNLT{idx}\x00", protected[idx])
    return s


def _escape_option_body_preserving_prefix(opt: Any, force_escape_all_html: bool = False) -> str:
    """Tách tiền tố phương án (A. / a) / <MARK><u>A.</u></MARK>) rồi chỉ escape phần thân phương án."""
    s = str(opt or '')
    m_pref = re.match(
        r'^(\s*(?:(?:<MARK>\s*|<u>\s*|<b>\s*)*\[\s*\d*\s*\,?\s*(?:NB|TH|VD|VDC)\s*\]\s*(?:</MARK>\s*|</u>\s*|</b>\s*)*)?'
        r'(?:<MARK>\s*|<u>\s*|<b>\s*)*(?:\*\s*)?[\(\[]?[A-Fa-f\d][\)\.\:\-\]\/](?:\s*</(?:u|MARK|b)>)*\s*)',
        s,
        flags=re.IGNORECASE,
    )
    if m_pref:
        prefix = m_pref.group(1)
        body = s[m_pref.end():]
        return prefix + escape_literal_html_tags_in_text(body, is_option_body=True, force_escape_all_html=force_escape_all_html)
    return escape_literal_html_tags_in_text(s, is_option_body=True, force_escape_all_html=force_escape_all_html)


def balance_inline_html_tags(text: str) -> str:
    """Cân bằng thẻ định dạng inline (b, strong, i, em, u, s, sub, sup): xóa thẻ đóng mồ côi và tự đóng thẻ hở."""
    if not text or not isinstance(text, str) or '<' not in text:
        return text

    out: List[str] = []
    stack: List[str] = []
    last_pos = 0

    for m in INLINE_BALANCE_TAG_RE.finditer(text):
        out.append(text[last_pos:m.start()])
        is_close = bool(m.group(1))
        tag_name = m.group(2).lower()
        attrs = m.group(3) or ''

        if not is_close:
            if attrs.strip().endswith('/'):
                out.append(m.group(0))
            else:
                stack.append(tag_name)
                out.append(m.group(0))
        else:
            if tag_name in stack:
                idx = len(stack) - 1 - stack[::-1].index(tag_name)
                while len(stack) - 1 > idx:
                    inner_tag = stack.pop()
                    out.append(f'</{inner_tag}>')
                stack.pop()
                out.append(m.group(0))
            # Thẻ đóng mồ côi không có thẻ mở tương ứng -> bỏ qua
        last_pos = m.end()

    out.append(text[last_pos:])
    while stack:
        out.append(f'</{stack.pop()}>')

    result = ''.join(out)
    for _ in range(2):
        result = re.sub(r'<(b|strong|i|em|u|s)\b[^>]*>\s*</\1>', '', result, flags=re.IGNORECASE)
    return result


def strip_outer_whole_bold(text: str) -> str:
    """Gỡ bỏ cặp <b>...</b> hoặc <strong>...</strong> chỉ khi bao trùm toàn bộ chuỗi từ đầu đến cuối."""
    if not text or not isinstance(text, str):
        return text

    current = text.strip()
    bold_tag_re = re.compile(r'<(/?)(b|strong)\b[^>]*>', re.IGNORECASE)
    while current:
        m_open = re.match(r'^<(b|strong)\b[^>]*>', current, re.IGNORECASE)
        if not m_open:
            break
        depth = 0
        matched_close_start = -1
        matched_end = -1
        for m in bold_tag_re.finditer(current):
            is_close = bool(m.group(1))
            if not is_close:
                depth += 1
            else:
                depth -= 1
                if depth == 0:
                    matched_close_start = m.start()
                    matched_end = m.end()
                    break
        if matched_end == len(current) and matched_close_start >= m_open.end():
            current = current[m_open.end():matched_close_start].strip()
        else:
            break
    return current


def clean_question_prefix(text: str) -> str:
    """Loại bỏ tiền tố 'Câu 1:', 'Câu 1.', 'Bài 1:', '1.', '[Câu 1]' khỏi nội dung câu hỏi, đồng thời cân bằng các thẻ đóng mở HTML."""
    if not text or not isinstance(text, str):
        return ""

    raw = text.strip()
    cleaned = re.sub(
        r'^(?:<[^>]+>\s*)*(?:(?:\[|\()?\s*(?:Câu\s*hỏi|Câu|Bài|Question|Q)\s*\d+[\.\:\-\/\)]?\s*(?:\]|\))?|\d+[\.\:\)\/])\s*(?:<\/[^>]+>\s*)*',
        '',
        raw,
        flags=re.IGNORECASE
    )
    if not cleaned:
        cleaned = re.sub(
            r'^(?:(?:\[|\()?\s*(?:Câu\s*hỏi|Câu|Bài|Question|Q)\s*\d+[\.\:\-\/\)]?\s*(?:\]|\))?|\d+[\.\:\)\/])\s*',
            '',
            raw,
            flags=re.IGNORECASE
        )

    # Chỉ khôi phục thẻ mở i/em/u nếu mở đầu bằng thẻ đóng, không tự bọc <b> toàn câu khi cắt <b>Câu X.
    first_close = re.search(r'</([a-zA-Z0-9]+)>', cleaned)
    first_open = re.search(r'<([a-zA-Z0-9]+)(?:\s+[^>]*)?>', cleaned)
    if first_close and (not first_open or first_close.start() < first_open.start()):
        tag = first_close.group(1).lower()
        if tag in ['i', 'em', 'u']:
            cleaned = f'<{tag}>{cleaned}'

    cleaned = balance_inline_html_tags(cleaned)
    cleaned = strip_outer_whole_bold(cleaned)
    return cleaned.strip()





def clean_option_text(opt: str) -> tuple:
    """
    Chuẩn hóa phương án chuẩn Bộ GD&ĐT và HocNhanhTN:
    - Bóc tách nội dung thuần túy (không dính tiền tố 'A. ', 'a) ', '*A. ', '<u>a)</u>', '<MARK><u>a)</u></MARK>')
    - Chuẩn HocNhanhTN Cách 3: Phát hiện gạch chân (thẻ <u>) hoặc <MARK> ở ký hiệu phương án -> Đáp án Đúng (is_correct=True)
    - Phát hiện đánh dấu đáp án đúng (*, [ĐÚNG], (Đúng), ✓, ✔)
    - Phát hiện đánh dấu đáp án sai ([SAI], (Sai), ✗, ✘)
    - Giữ và bảo toàn nhãn ma trận HocNhanhTN: [0, NB], [1, TH], [2, VD], [3, VDC] nếu có
    - Trả về: (nội_dung_sạch, is_correct, is_false, ký_tự_gốc)
    """
    if not opt:
        return "", False, False, ""

    opt_str = str(opt).strip()

    opt_plain = re.sub(r'</?(?:MARK|b|strong|i|u|span|font)\b[^>]*>', '', opt_str, flags=re.IGNORECASE).strip()

    # 1. Phát hiện đánh dấu Đúng theo chuẩn Bộ GD&ĐT và chuẩn HocNhanhTN
    has_leading_asterisk = bool(re.match(r'^\s*[\(\[]?\s*\*\s*[A-Fa-f\d]', opt_str) or re.match(r'^\s*\*\s*[\(\[]?[A-Fa-f\d]', opt_str))
    
    # Chuẩn HocNhanhTN Cách 3: Gạch chân ký hiệu phương án đúng: <u>a)</u>, <u>a</u>), <u>a.</u>, <u>[0, NB] a)</u>, v.v.
    has_underline_marker = bool(re.search(
        r'^\s*(?:<MARK>\s*)?(?:\[\s*\d*\s*\,?\s*(?:NB|TH|VD|VDC)\s*\]\s*)?(?:<MARK>\s*)?<u>\s*(?:\[\s*\d*\s*\,?\s*(?:NB|TH|VD|VDC)\s*\]\s*)?\*?[A-Fa-f\d]',
        opt_str,
        re.IGNORECASE
    ))
    
    # Kiểm tra <MARK> bọc ký hiệu phương án
    has_mark_prefix = bool(re.search(
        r'^\s*<MARK>\s*(?:<u>)?\s*(?:\[\s*\d*\s*\,?\s*(?:NB|TH|VD|VDC)\s*\]\s*)?\*?[A-Fa-f\d][\)\.\:\-\]\/]',
        opt_str,
        re.IGNORECASE
    ))

    # Phát hiện gạch chân (<u>), highlight / tô đỏ / tô màu nền (<MARK>), dấu tick trong phương án
    has_mark_tag = bool(re.search(r'</?MARK>', opt_str, re.IGNORECASE))
    # Chỉ coi <u> là dấu hiệu đáp án đúng nếu gạch chân ở nhãn (<u>A.</u>) hoặc gạch chân toàn bộ nội dung phương án
    # Không tính gạch chân một chữ cái/âm tiết bên trong từ (ví dụ bài tập phát âm: ch<u>i</u>ldhood, <u>i</u>dentify)
    phonetic_u_re = re.compile(
        r'(?:(?<=[A-Za-zÀ-ỹ])<u>[A-Za-zÀ-ỹ]{1,4}</u>|<u>[A-Za-zÀ-ỹ]{1,4}</u>(?=[A-Za-zÀ-ỹ]))',
        re.IGNORECASE,
    )
    opt_without_phonetic_u = phonetic_u_re.sub('', opt_str)
    has_underline_tag = bool(re.search(r'</?u>', opt_without_phonetic_u, re.IGNORECASE))
    has_star = '*' in opt_str[:15]
    has_tick = any(c in opt_plain for c in ['✓', '✔', '☑'])

    # Phát hiện nhãn chữ tường minh trên opt_plain (ưu tiên cao hơn tín hiệu màu/thẻ <MARK>)
    has_explicit_true = bool(re.search(r'\[(ĐÚNG|DUNG|Đ|TRUE|T)\]|(?<![A-Za-zÀ-ỹ])\((Đúng|Dung|Đ|True|T)\)|✓|✔|☑', opt_plain, re.IGNORECASE))
    has_explicit_false = bool(re.search(r'\[(SAI|S|FALSE|F)\]|(?<![A-Za-zÀ-ỹ])\((Sai|S|False|F)\)|✗|✘', opt_plain, re.IGNORECASE))

    # Phát hiện đánh dấu ở cuối dòng (ví dụ \tĐ, \tS, - Đ, - S, - Đúng, - Sai, : Đúng, : Sai)
    trailing_corr_m = re.search(r'(?:[\t\|]|[\-–—\:\;]\s*|\s{2,}|\s*-\s*|\s*:\s*)(Đúng|ĐÚNG|DUNG|dung|Đ)\s*$', opt_plain, re.IGNORECASE)
    trailing_fls_m = re.search(r'(?:[\t\|]|[\-–—\:\;]\s*|\s{2,}|\s*-\s*|\s*:\s*)(Sai|SAI|S)\s*$', opt_plain, re.IGNORECASE)

    explicit_t = has_explicit_true or bool(trailing_corr_m)
    explicit_f = has_explicit_false or bool(trailing_fls_m)

    if explicit_f and not explicit_t:
        is_correct = False
        is_false = True
    elif explicit_t and not explicit_f:
        is_correct = True
        is_false = False
    else:
        is_correct = has_leading_asterisk or has_underline_marker or has_mark_prefix or has_mark_tag or has_underline_tag or has_star or has_tick
        is_false = explicit_f
        if trailing_fls_m:
            is_correct = False
            is_false = True
        elif trailing_corr_m:
            is_correct = True
            is_false = False

    # Phát hiện đánh dấu Đúng/Sai dạng [ Đúng / Sai ] - ĐÚNG / SAI
    tf_bracket_tag = re.search(r'\[\s*(?:Đúng|Đ)\s*[/|\\]\s*(?:Sai|S)\s*\](?:\s*[\-–—\:]\s*(ĐÚNG|SAI|Đ|S|True|False))?', opt_plain, re.IGNORECASE)
    if tf_bracket_tag:
        tag_val = (tf_bracket_tag.group(1) or '').upper()
        if tag_val in ['ĐÚNG', 'Đ', 'TRUE']:
            is_correct = True
            is_false = False
        elif tag_val in ['SAI', 'S', 'FALSE']:
            is_correct = False
            is_false = True

    # 2. Xóa các thẻ đánh dấu explicit [ĐÚNG], [SAI], [ Đúng / Sai ], checkmarks và đánh dấu Đ/S ở đuôi
    cleaned = re.sub(r'\[\s*(?:Đúng|Đ)\s*[/|\\]\s*(?:Sai|S)\s*\](?:\s*[\-–—\:]\s*(?:ĐÚNG|SAI|Đ|S|True|False))?', '', opt_str, flags=re.IGNORECASE).strip()
    cleaned = re.sub(r'\[(ĐÚNG|DUNG|SAI|Đ|S|TRUE|FALSE|T|F)\]|(?<![A-Za-zÀ-ỹ])\((Đúng|Dung|Sai|Đ|S|True|False|T|F)\)|✓|✔|✗|✘', '', cleaned, flags=re.IGNORECASE).strip()
    for _ in range(3):
        cleaned = re.sub(r'<(MARK|b|strong|i|u|span|font)\b[^>]*>\s*</\1>', '', cleaned, flags=re.IGNORECASE).strip()
    if trailing_corr_m:
        cleaned = re.sub(r'(?:[\t\|]|[\-–—\:\;]\s*|\s{2,}|\s*-\s*|\s*:\s*)(?:Đúng|ĐÚNG|DUNG|dung|Đ)\s*$', '', cleaned, flags=re.IGNORECASE).strip()
    if trailing_fls_m:
        cleaned = re.sub(r'(?:[\t\|]|[\-–—\:\;]\s*|\s{2,}|\s*-\s*|\s*:\s*)(?:Sai|SAI|S)\s*$', '', cleaned, flags=re.IGNORECASE).strip()

    # 3. Trích xuất tag ma trận HocNhanhTN (ví dụ [0, NB], [1, TH], [NB]...) nếu có trước phương án
    azota_tag = ""
    m_tag = re.match(r'^\s*(?:<MARK>\s*|<u>\s*)*(\[\s*\d*\s*\,?\s*(?:NB|TH|VD|VDC)\s*\])\s*(?:</MARK>\s*|</u>\s*)*', cleaned, re.IGNORECASE)
    if m_tag:
        azota_tag = m_tag.group(1).strip()
        cleaned = cleaned[m_tag.end():].strip()

    # 4. Trích xuất ký tự phương án (A-F hoặc a-d hoặc số)
    # Khớp mọi thẻ HTML bao quanh ký hiệu phương án (mở hoặc đóng: p, b, span, font...), TRỪ thẻ ảnh/bảng
    WRAP_TAG = r'(?:<(?!\/?(?:img|table)\b)[^>]+>\s*)'
    char_match = re.match(
        rf'^\s*{WRAP_TAG}*(?:\*\s*)?[\(\[]?([A-Fa-f\d])[\)\.\:\-\]\/]{WRAP_TAG}*\s*(.*)',
        cleaned,
        flags=re.DOTALL | re.IGNORECASE
    )
    if not char_match:
        char_match = re.match(
            rf'^\s*{WRAP_TAG}*(?:\*\s*)?[\(\[]?([A-Fa-f\d]){WRAP_TAG}*[\)\.\:\-\]\/]\s*(.*)',
            cleaned,
            flags=re.DOTALL | re.IGNORECASE
        )

    if char_match:
        extracted_char = char_match.group(1)
        cleaned_content = char_match.group(2).strip()
    else:
        extracted_char = ""
        cleaned_content = cleaned.strip()

    # Safety fallback: nếu cleaned_content bị rỗng nhưng cleaned gốc có chứa thẻ hình ảnh <img>, {{HNTN_IMG_ hoặc [IMG_
    if not cleaned_content and ('<img' in cleaned.lower() or '{{hntn_img_' in cleaned.lower() or '[img_' in cleaned.lower()):
        fallback_content = re.sub(
            rf'^\s*{WRAP_TAG}*(?:\*\s*)?[\(\[]?[A-Fa-f\d][\)\.\:\-\]\/]{WRAP_TAG}*\s*',
            '',
            cleaned,
            flags=re.IGNORECASE
        )
        if fallback_content:
            cleaned_content = fallback_content.strip()

    # 5. Nếu sau ký hiệu phương án lại có tag HocNhanhTN (ví dụ a) [0, NB] Mệnh đề...)
    if not azota_tag:
        m_tag_post = re.match(r'^\s*(\[\s*\d*\s*\,?\s*(?:NB|TH|VD|VDC)\s*\])\s*(.*)', cleaned_content, re.IGNORECASE | re.DOTALL)
        if m_tag_post:
            azota_tag = m_tag_post.group(1).strip()
            cleaned_content = m_tag_post.group(2).strip()

    # Loại bỏ các thẻ <MARK>, </MARK>, <u>, </u> đánh dấu đáp án khỏi nội dung phương án
    # nhưng giữ nguyên các thẻ <u>...</u> gạch chân phát âm bên trong từ (ví dụ d<u>i</u>agnose, <u>i</u>dentify)
    cleaned_content = re.sub(r'</?MARK>', '', cleaned_content, flags=re.IGNORECASE)
    _phonetic_u_saved = []

    def _stash_phonetic_u(m: re.Match) -> str:
        _phonetic_u_saved.append(m.group(0))
        return f"\uFFF0HNTNPHON{len(_phonetic_u_saved) - 1}\uFFF1"

    cleaned_content = phonetic_u_re.sub(_stash_phonetic_u, cleaned_content)
    cleaned_content = re.sub(r'</?u>', '', cleaned_content, flags=re.IGNORECASE).strip()
    for _idx_pu, _val_pu in enumerate(_phonetic_u_saved):
        cleaned_content = cleaned_content.replace(f"\uFFF0HNTNPHON{_idx_pu}\uFFF1", _val_pu)
    # Loại bỏ thẻ đóng mồ côi ở đầu nội dung phương án (ví dụ </b>, </i>)
    cleaned_content = re.sub(r'^\s*</(?:b|B|i|I|u|U|MARK|mark|strong|STRONG)>\s*', '', cleaned_content).strip()

    # Giữ tiền tố ma trận HocNhanhTN chuẩn hóa
    if azota_tag:
        cleaned_content = f"{azota_tag} {cleaned_content}".strip()

    return cleaned_content, is_correct, is_false, extracted_char





def parse_tf_answer(raw_ca: Any) -> Dict[str, bool]:
    """Phân tích chuẩn xác các định dạng đáp án Đúng/Sai thành dict {'a': bool, 'b': bool, 'c': bool, 'd': bool}."""
    if not raw_ca:
        return {}

    tf_dict: Dict[str, bool] = {}

    if isinstance(raw_ca, dict):
        for k, v in raw_ca.items():
            k_clean = str(k).lower().strip().replace(')', '').replace('.', '')
            if k_clean in ['a', 'b', 'c', 'd']:
                if isinstance(v, bool):
                    tf_dict[k_clean] = v
                elif isinstance(v, (int, float)):
                    tf_dict[k_clean] = bool(v)
                elif isinstance(v, str):
                    tf_dict[k_clean] = v.strip().lower() in ['đ', 'đúng', 'dung', 'true', 't', '1', 'yes', 'y']
        return tf_dict

    elif isinstance(raw_ca, (list, tuple)) and len(raw_ca) >= 2:
        for idx, k in enumerate(['a', 'b', 'c', 'd'][:len(raw_ca)]):
            v = raw_ca[idx]
            if isinstance(v, bool):
                tf_dict[k] = v
            elif isinstance(v, (int, float)):
                tf_dict[k] = bool(v)
            elif isinstance(v, str):
                tf_dict[k] = v.strip().lower() in ['đ', 'đúng', 'dung', 'true', 't', '1', 'yes', 'y']
        return tf_dict

    elif isinstance(raw_ca, str):
        raw_str = raw_ca.strip()
        if not raw_str:
            return {}

        found_any = False
        for k in ['a', 'b', 'c', 'd']:
            m = re.search(rf'(?:^|\b|[\(\[])\s*{k}\s*(?:[\)\:\-\.\=]\s*|\s+)(?:là\s+)?(ĐÚNG|DUNG|SAI|TRUE|FALSE|Đ|S|T|F|1|0)\b', raw_str, re.IGNORECASE)
            if not m:
                m = re.search(rf'(?:^|\b|[\(\[])\s*{k}\s*[\)\:\-\.\=]\s*([^\s,;\/]+)', raw_str, re.IGNORECASE)
            if m:
                val_str = m.group(1).lower().strip()
                tf_dict[k] = val_str in ['đ', 'đúng', 'dung', 'true', 't', '1', 'yes', 'y']
                found_any = True

        if found_any:
            return tf_dict

        seq = re.findall(r'\b(Đ|S|ĐÚNG|SAI|TRUE|FALSE|T|F)\b', raw_str, re.IGNORECASE)
        if len(seq) == 4 or (len(seq) in [2, 3] and not re.search(r'[A-F]\.', raw_str)):
            for idx, k in enumerate(['a', 'b', 'c', 'd'][:len(seq)]):
                tf_dict[k] = seq[idx].lower() in ['đ', 'đúng', 'true', 't', '1']
            return tf_dict

    return tf_dict





def extract_mcq_options_from_text(text: str) -> tuple:
    """
    Tự động phát hiện và bóc tách các phương án A, B, C, D (CHỮ IN HOA) nếu bị lẫn trong nội dung câu hỏi.
    Trả về (question_stem, [A. ..., B. ..., C. ..., D. ...])
    """
    if not text or not isinstance(text, str):
        return text, []

    pattern = re.compile(
        r'(?:^|\n|\r|\t|\s{2,}|(?<=[;\.\:\?!])\s*|(?<=[\)\}\]\'\"\>])\s*)'
        r'((?:(?:<MARK>\s*|<u>\s*|<b>\s*)*\[\s*\d*\s*\,?\s*(?:NB|TH|VD|VDC|nb|th|vd|vdc)\s*\]\s*(?:</MARK>\s*|</u>\s*|</b>\s*)*)?'
        r'(?:<MARK>\s*|<u>\s*|<b>\s*)*'
        r'(?:\(?\[?(\*?[A-F])[\.\:\)]|\b(\*?[A-F])[\.\:\)]))\s*'
    )
    table_ranges = [
        (tbl_m.start(), tbl_m.end())
        for tbl_m in re.finditer(r'<table\b[^>]*>.*?</table>', text, flags=re.DOTALL | re.IGNORECASE)
    ]
    def is_inside_table(pos: int) -> bool:
        return any(t_start <= pos < t_end for t_start, t_end in table_ranges)

    matches = [m for m in pattern.finditer(text) if not is_inside_table(m.start())]
    if len(matches) < 2:
        return text, []

    matched_chars = []
    valid_matches = []
    expected_next = 'A'
    for m in matches:
        raw_char = (m.group(2) or m.group(3)).replace('*', '').strip()
        if raw_char == expected_next:
            matched_chars.append(raw_char)
            valid_matches.append(m)
            if raw_char == 'A': expected_next = 'B'
            elif raw_char == 'B': expected_next = 'C'
            elif raw_char == 'C': expected_next = 'D'
            elif raw_char == 'D': expected_next = None

    if len(matched_chars) < 2:
        return text, []

    stem = text[:valid_matches[0].start()].strip()
    options = []
    for idx, vm in enumerate(valid_matches):
        full_block = text[vm.start(): valid_matches[idx + 1].start() if idx + 1 < len(valid_matches) else len(text)].strip()
        if idx == len(valid_matches) - 1:
            ans_split = re.split(
                r'\n\s*(?:Lời giải|Hướng dẫn giải|Giải thích|HDG|Đáp án|Đáp số)\s*[\:\-\=]',
                full_block,
                flags=re.IGNORECASE
            )
            if len(ans_split) > 1:
                full_block = ans_split[0].strip()
        options.append(full_block)

    return stem, options


def extract_sub_statements_from_text(text: str) -> tuple:
    """
    Tự động phát hiện và bóc tách các ý a), b), c), d) (CHỮ THƯỜNG) nếu bị lẫn trong nội dung câu hỏi.
    Hỗ trợ chuẩn HocNhanhTN có tiền tố ma trận [0, NB], [1, TH], [2, VD], [3, VDC] và markup <u>, <MARK>.
    Trả về (question_stem, [a) ..., b) ..., c) ..., d) ...])
    """
    if not text or not isinstance(text, str):
        return text, []

    # Pattern CHỮ THƯỜNG a-d (tuyệt đối KHÔNG có re.IGNORECASE để tránh nhận nhầm A, B, C, D của MCQ)
    pattern = re.compile(
        r'(?:^|\n|\r|\t|\s{2,}|(?<=[;\.\:\?!])\s*|(?<=[\)\}\]\'\"\>])\s*)'
        r'((?:(?:<MARK>\s*|<u>\s*)*\[\s*\d*\s*\,?\s*(?:NB|TH|VD|VDC)\s*\]\s*(?:</MARK>\s*|</u>\s*)*)?'
        r'(?:<MARK>\s*|<u>\s*)*'
        r'(?:\(?\[?(\*?[a-d])[\.\:\)\/\]\-]|\b(\*?[a-d])[\.\:\)\/]))\s*'
    )
    table_ranges = [
        (tbl_m.start(), tbl_m.end())
        for tbl_m in re.finditer(r'<table\b[^>]*>.*?</table>', text, flags=re.DOTALL | re.IGNORECASE)
    ]
    def is_inside_table_sub(pos: int) -> bool:
        return any(t_start <= pos < t_end for t_start, t_end in table_ranges)

    matches = [m for m in pattern.finditer(text) if not is_inside_table_sub(m.start())]
    if len(matches) < 2:
        return text, []

    matched_chars = []
    valid_matches = []
    expected_next = 'a'
    for m in matches:
        raw_char = (m.group(2) or m.group(3)).replace('*', '').strip()
        if raw_char == expected_next:
            matched_chars.append(raw_char)
            valid_matches.append(m)
            if raw_char == 'a': expected_next = 'b'
            elif raw_char == 'b': expected_next = 'c'
            elif raw_char == 'c': expected_next = 'd'
            elif raw_char == 'd': expected_next = None

    if len(matched_chars) < 2:
        return text, []

    stem = text[:valid_matches[0].start()].strip()
    options = []
    for idx, vm in enumerate(valid_matches):
        full_block = text[vm.start(): valid_matches[idx + 1].start() if idx + 1 < len(valid_matches) else len(text)].strip()
        if idx == len(valid_matches) - 1:
            ans_split = re.split(
                r'\n\s*(?:Lời giải|Hướng dẫn giải|Giải thích|HDG|Đáp án|Đáp số)\s*[\:\-\=]',
                full_block,
                flags=re.IGNORECASE
            )
            if len(ans_split) > 1:
                full_block = ans_split[0].strip()
        options.append(full_block)

    return stem, options


def normalize_question_data(item: Dict[str, Any], use_ai: bool = True, is_html_doc: bool = False) -> Dict[str, Any]:
    """
    Chuẩn hóa toàn diện dữ liệu câu hỏi theo chuẩn Bộ GD&ĐT (GDPT 2018):
    1. Trắc nghiệm nhiều lựa chọn (mcq): 4 lựa chọn A, B, C, D, đáp án khớp nguyên văn với lựa chọn A-D.
    2. Trắc nghiệm Đúng / Sai (true_false): 4 ý a), b), c), d), đáp án dict {"a": bool, "b": bool, "c": bool, "d": bool}.
    3. Trắc nghiệm Trả lời ngắn (short_answer): options=[], đáp án chuỗi ngắn.
    Làm sạch chỉ số dưới hóa học/toán học (CH_2 -> CH<sub>2</sub>), giữ nguyên ảnh [IMG_X] và thẻ HTML.
    Tự động nhận diện câu hỏi mã HTML (Tin học) để escape & bọc <code>/<pre><code> sạch sẽ.
    """
    if not isinstance(item, dict):
        return item

    is_html_q = detect_html_code_question(item, is_html_doc=is_html_doc)
    force_opt_html_escape = bool(use_ai and is_html_q)

    # 1. Trích xuất question_number nếu AI hoặc parser trả về
    raw_num = item.get("question_number") or item.get("question_id") or item.get("id") or item.get("stt") or item.get("number")
    if raw_num is not None:
        try:
            m_num = re.search(r'\d+', str(raw_num))
            if m_num:
                item["question_number"] = int(m_num.group(0))
        except Exception:
            pass

    # 2. Chuẩn hóa question: kiểm tra các tên trường thay thế của LLM
    raw_q = str(
        item.get("question") or
        item.get("question_content") or
        item.get("content") or
        item.get("cau_hoi") or
        item.get("question_text") or
        item.get("noi_dung") or
        ""
    ).strip()

    if "question_number" not in item:
        m_q_prefix = re.match(r'^(?:(?:\[|\()?\s*(?:Câu|Bài|Question|Q)\s*(\d+)|\s*(\d+)[\.\:\)])', raw_q, re.IGNORECASE)
        if m_q_prefix:
            item["question_number"] = int(m_q_prefix.group(1) or m_q_prefix.group(2))

    q_clean = clean_question_prefix(raw_q)
    # Loại bỏ thẻ MARK khỏi nội dung câu hỏi để tránh tự động highlight màu nền
    q_cleaned = re.sub(r'</?MARK>', '', (q_clean or raw_q), flags=re.IGNORECASE)
    q_cleaned = escape_literal_html_tags_in_text(q_cleaned, is_option_body=False, is_html_context=is_html_q)
    q_final = strip_outer_whole_bold(balance_inline_html_tags(clean_subscripts_and_formulas(q_cleaned)))
    if is_html_q:
        q_final = auto_wrap_html_code_snippets(q_final)
    item["question"] = q_final

    # 3. Chuẩn hóa group_title & explain
    if "group_title" in item:
        gt = escape_literal_html_tags_in_text(str(item.get("group_title", "")).strip(), is_option_body=False, is_html_context=is_html_q)
        item["group_title"] = clean_subscripts_and_formulas(gt)
    explain_escaped = escape_literal_html_tags_in_text(str(item.get("explain", "")), is_option_body=False, is_html_context=is_html_q)
    explain_final = balance_inline_html_tags(clean_subscripts_and_formulas(explain_escaped)).strip()
    if is_html_q:
        explain_final = auto_wrap_html_code_snippets(explain_final)
    item["explain"] = explain_final

    raw_type = str(item.get("type", "")).lower().strip()

    # Chuẩn hóa options: hỗ trợ trường hợp AI trả về dạng dict {"A": "...", "B": "..."}
    raw_options = item.get("options")
    if raw_options is None:
        raw_options = item.get("choices") or item.get("phuong_an") or []

    if isinstance(raw_options, dict):
        options = [
            f"{k}. {v}" if not re.match(rf'^\*?\s*[\(\[]?{k}[\.\:\)\-\]]', str(v).strip(), re.IGNORECASE) else str(v).strip()
            for k, v in sorted(raw_options.items())
        ]
    elif isinstance(raw_options, list):
        options = raw_options
    else:
        options = []

    # Chuẩn hóa correct_answer: hỗ trợ trường hợp AI trả về answer / dap_an
    raw_ca = item.get("correct_answer")
    if raw_ca is None:
        raw_ca = item.get("answer") or item.get("dap_an") or item.get("correctAnswer") or item.get("key")

    header_text = (str(item.get("group_title", "")) + " " + str(item.get("question", ""))).lower()

    # 2.1 Tự động cứu hộ: Nếu options đang rỗng hoặc <= 1
    if len(options) <= 1:
        # Ưu tiên kiểm tra phương án trắc nghiệm A, B, C, D (chữ in hoa)
        extracted_stem_mcq, extracted_opts_mcq = extract_mcq_options_from_text(item["question"])
        if len(extracted_opts_mcq) >= 2:
            item["question"] = extracted_stem_mcq
            options = extracted_opts_mcq
            item["options"] = options
        else:
            # Nếu không có A-D, mới kiểm tra ý con Đúng/Sai a), b), c), d) (chữ thường)
            extracted_stem_tf, extracted_opts_tf = extract_sub_statements_from_text(item["question"])
            if len(extracted_opts_tf) >= 2:
                item["question"] = extracted_stem_tf
                options = extracted_opts_tf
                item["options"] = options

    # 2.2 Kiểm tra đặc trưng Đúng / Sai
    has_tf_dict = isinstance(raw_ca, dict) and any(str(k).lower() in ['a', 'b', 'c', 'd'] for k in raw_ca.keys())
    has_tf_str = False
    if isinstance(raw_ca, str):
        # Yêu cầu ít nhất 2 ý được đánh giá (ví dụ a-Đ, b-S) hoặc 3 chữ Đ/S liên tục
        tf_pat = r'(?:[a-d][\.\:\)\/\-\s]*(?:Đ|S|Đúng|Sai|True|False)[^\w\n]*[,\;\-]?\s*[a-d][\.\:\)\/\-\s]*(?:Đ|S|Đúng|Sai)|(?:Đ|S|Đúng|Sai)\s*[\,\;\-]\s*(?:Đ|S|Đúng|Sai))'
        if re.search(tf_pat, raw_ca, re.IGNORECASE):
            has_tf_str = True
        elif len(re.findall(r'\b(Đ|S|ĐÚNG|SAI|TRUE|FALSE)\b', raw_ca, re.IGNORECASE)) >= 3:
            has_tf_str = True

    has_tf_keywords = any(kw in header_text for kw in [
        "đúng sai", "đúng - sai", "đúng/sai", "dung sai", "dung-sai", "dung/sai",
        "phần ii", "phan ii", "phần 2", "phan 2", "part ii", "part 2",
        "mỗi ý a", "đúng hoặc sai", "true/false", "true or false"
    ])
    has_explicit_tf_marks = any(any(m in str(opt) for m in ['[ĐÚNG]', '[DUNG]', '[SAI]', '(Đúng)', '(Dung)', '(Sai)']) for opt in options)

    # Đếm số lượng phương án theo quy chuẩn Bộ GD&ĐT:
    # - MCQ: Ký hiệu CHỮ IN HOA A, B, C, D (A. hoặc A))
    # - Đúng / Sai: Ký hiệu CHỮ THƯỜNG a, b, c, d (a) hoặc a.)
    mcq_opt_re = re.compile(
        r'^\s*(?:<MARK>\s*|<u>\s*|<b>\s*)*'
        r'(?:\[\s*\d*\s*\,?\s*(?:NB|TH|VD|VDC|nb|th|vd|vdc)\s*\]\s*)?'
        r'(?:<MARK>\s*|<u>\s*|<b>\s*)*'
        r'\(?\[?(\*?[A-F])(?:\s*</u>)*(?:\s*</b>)*(?:\s*</MARK>)*[\.\:\)]'
    )
    tf_opt_re = re.compile(
        r'^\s*(?:<MARK>\s*|<u>\s*)*'
        r'(?:\[\s*\d*\s*\,?\s*(?:NB|TH|VD|VDC)\s*\]\s*)?'
        r'(?:<MARK>\s*|<u>\s*)*'
        r'\(?\[?(\*?[a-d])(?:\s*</u>)*(?:\s*</MARK>)*[\)\.\:\-\]\/]'
    )

    mcq_count = sum(1 for opt in options[:4] if mcq_opt_re.match(str(opt).strip()))
    tf_count = sum(1 for opt in options[:4] if tf_opt_re.match(str(opt).strip()))

    is_all_uppercase_mcq = (mcq_count >= 2 and mcq_count >= tf_count)
    is_tf_paren_options = (tf_count >= 2 and tf_count > mcq_count)

    is_single_choice_ca = bool(
        re.match(r'^\s*\(?[A-Da-d]\)?\.?\s*$', str(raw_ca).strip()) or
        re.match(r'^\s*(?:đáp án|câu|phương án|chọn)\s*[A-Da-d]\b', str(raw_ca).strip(), re.IGNORECASE)
    )

    # 3. Phân loại câu hỏi thông minh & triệt để:
    is_true_false = False
    is_short_answer = False
    is_essay = False

    if raw_type in ["essay", "tu_luan", "tự luận", "tuluan", "descriptive"]:
        if mcq_count == 0 and tf_count < 2:
            is_essay = True
        elif is_all_uppercase_mcq:
            is_true_false = False
            is_short_answer = False
            is_essay = False
    elif is_all_uppercase_mcq:
        # NẾU CÁC PHƯƠNG ÁN LÀ A, B, C, D (CHỮ IN HOA) -> BẮT BUỘC VÀ DUY NHẤT LÀ MCQ!
        is_true_false = False
        is_short_answer = False
        is_essay = False
    elif is_tf_paren_options:
        # Nếu đáp án là chọn 1 chữ cái đơn lẻ (MCQ) và không có dấu hiệu Đúng/Sai -> Vẫn là MCQ
        if is_single_choice_ca and not (has_tf_dict or has_tf_str or has_explicit_tf_marks or has_tf_keywords):
            is_true_false = False
        else:
            is_true_false = True
        is_short_answer = False
        is_essay = False
    elif (has_tf_dict or has_tf_str or has_explicit_tf_marks) and mcq_count == 0:
        is_true_false = True
    elif raw_type in ["true_false", "tf", "dung_sai", "dung-sai", "dung/sai", "dung sai"] and mcq_count == 0:
        is_true_false = True
    elif raw_type in ["short_answer", "sa", "tra_loi_ngan", "tra-loi-ngan", "short", "dien_khuyet"]:
        if tf_count >= 2:
            is_true_false = True
        else:
            is_short_answer = True
    elif len(options) == 0:
        grp_u = str(item.get("group_title") or "").upper()
        if "TỰ LUẬN" in grp_u or "TU LUAN" in grp_u or "PHẦN IV" in grp_u or "PHẦN 4" in grp_u:
            is_essay = True
        else:
            is_short_answer = True
    else:
        is_true_false = False
        is_short_answer = False
        is_essay = False



    # 4. XỬ LÝ DẠNG ĐÚNG / SAI

    if is_true_false:

        item["type"] = "true_false"

        sub_prefixes = ["a) ", "b) ", "c) ", "d) "]

        normalized_options = []

        opt_tf_marks = {}



        # Hỗ trợ nếu AI xuất dạng "statements": [{"id": "a", "content": "...", "is_correct": true}]

        statements = item.get("statements", [])

        if isinstance(statements, list) and len(statements) > 0 and len(options) == 0:

            options = [f"{s.get('id', 'a')}) {s.get('content', '')}" for s in statements if isinstance(s, dict)]

            if not item.get("correct_answer"):

                item["correct_answer"] = {
                    s.get('id', 'a'): s['is_correct']
                    for s in statements
                    if isinstance(s, dict) and isinstance(s.get('is_correct'), bool)
                }



        for idx, opt in enumerate(options[:4]):
            opt_safe = _escape_option_body_preserving_prefix(opt, force_escape_all_html=force_opt_html_escape)
            clean_text, is_corr, is_fls, ext_char = clean_option_text(opt_safe)
            if not clean_text and ('<img' in str(opt_safe).lower() or '[img_' in str(opt_safe).lower()):
                clean_text = re.sub(r'^\s*[\(\[]?[a-d][\)\.\:\-\]\/]\s*', '', str(opt_safe), flags=re.IGNORECASE).strip()
            clean_text = balance_inline_html_tags(clean_subscripts_and_formulas(clean_text))
            if is_html_q:
                clean_text = auto_wrap_html_code_snippets(clean_text)

            char_key = ['a', 'b', 'c', 'd'][idx]

            pref = sub_prefixes[idx]

            normalized_options.append(f"{pref}{clean_text}")

            if is_fls and not is_corr:

                opt_tf_marks[char_key] = False

            elif is_corr:

                opt_tf_marks[char_key] = True

            elif is_fls:

                opt_tf_marks[char_key] = False



        item["options"] = normalized_options



        raw_ca = item.get("correct_answer")

        has_explicit_raw_ca = False
        if isinstance(raw_ca, dict) and any(str(k).lower().strip().replace(')', '').replace('.', '') in ['a', 'b', 'c', 'd'] for k in raw_ca.keys()):
            has_explicit_raw_ca = True
        elif isinstance(raw_ca, str) and len(raw_ca.strip()) > 0:
            if re.search(r'(?:[a-d][\.\:\)\/\-\s]*(?:Đ|S|Đúng|Sai)|(?:Đ|S|Đúng|Sai)\s*[\,\;\-]\s*(?:Đ|S|Đúng|Sai))', raw_ca, re.IGNORECASE) or len(re.findall(r'\b(Đ|S|ĐÚNG|SAI)\b', raw_ca, re.IGNORECASE)) >= 2:
                has_explicit_raw_ca = True

        if has_explicit_raw_ca:
            tf_dict = parse_tf_answer(raw_ca)
            for k, v in opt_tf_marks.items():
                tf_dict[k] = v
        elif opt_tf_marks:
            # Chuẩn HocNhanhTN Cách 3 (Gạch chân trực tiếp đáp án đúng):
            # Ký hiệu ĐƯỢC gạch chân / đánh dấu -> Đúng (True)
            # Ký hiệu KHÔNG ĐƯỢC gạch chân / đánh dấu -> Sai (False)
            has_any_true = any(v is True for v in opt_tf_marks.values())
            if has_any_true:
                tf_dict = {k: bool(opt_tf_marks.get(k, False)) for k in ['a', 'b', 'c', 'd']}
            else:
                tf_dict = {k: opt_tf_marks.get(k, True) for k in ['a', 'b', 'c', 'd']}
        else:
            tf_dict = parse_tf_answer(raw_ca)

        # Không tự nhận hay tự gán gợi ý AI khi câu hỏi chưa có đáp án
        if not tf_dict or not use_ai or item.get("use_ai") is False:
            item["is_ai_suggested"] = False
            item["ai_suggestion_note"] = ""
        elif (item.get("is_ai_suggested") is True or item.get("ai_suggested") is True) and not item.get("from_answer_key"):
            item["is_ai_suggested"] = True
            item["ai_suggestion_note"] = "AI đề xuất, cần giáo viên xác nhận"
        else:
            item["is_ai_suggested"] = False
            item["ai_suggestion_note"] = ""

        item["correct_answer"] = tf_dict

        return item



    # 5. XỬ LÝ DẠNG TRẢ LỜI NGẮN

    elif is_short_answer:

        item["type"] = "short_answer"

        item["options"] = []

        raw_ca = str(item.get("correct_answer", "")).strip()

        raw_ca = re.sub(r'^(?:Đáp án|Đáp số|ĐS|Kết quả|Ans|Answer|x\s*=)\s*[\:\-\=]?\s*', '', raw_ca, flags=re.IGNORECASE).strip()

        if re.match(r'^-?\d+,\d+$', raw_ca):

            raw_ca = raw_ca.replace(',', '.')

        # Không tự nhận hay tự gán gợi ý AI khi câu hỏi trả lời ngắn chưa có đáp án
        if not raw_ca or not use_ai or item.get("use_ai") is False:
            item["is_ai_suggested"] = False
            item["ai_suggestion_note"] = ""
        elif (item.get("is_ai_suggested") is True or item.get("ai_suggested") is True) and not item.get("from_answer_key"):
            item["is_ai_suggested"] = True
            item["ai_suggestion_note"] = "AI đề xuất, cần giáo viên xác nhận"
        else:
            item["is_ai_suggested"] = False
            item["ai_suggestion_note"] = ""

        item["correct_answer"] = clean_subscripts_and_formulas(raw_ca)

        return item

    # 5b. XỬ LÝ DẠNG TỰ LUẬN (ESSAY)

    elif is_essay:

        item["type"] = "essay"

        item["options"] = []

        raw_ca = str(item.get("correct_answer", "")).strip()

        raw_ca = re.sub(r'^(?:Hướng dẫn chấm|Thang điểm|Biểu điểm|Đáp án và thang điểm|Gợi ý làm bài|Đáp án)\s*[\:\-\=]?\s*', '', raw_ca, flags=re.IGNORECASE).strip()

        if raw_ca:
            ca_esc = escape_literal_html_tags_in_text(raw_ca, is_option_body=False, is_html_context=is_html_q)
            ca_fin = balance_inline_html_tags(clean_subscripts_and_formulas(ca_esc)).strip()
            if is_html_q:
                ca_fin = auto_wrap_html_code_snippets(ca_fin)
            item["correct_answer"] = ca_fin
        else:
            item["correct_answer"] = ""

        if "is_ai_suggested" not in item:

            item["is_ai_suggested"] = False

        return item



    # 6. XỬ LÝ DẠNG TRẮC NGHIỆM NHIỀU LỰA CHỌN (MCQ)

    else:

        item["type"] = "mcq"

        prefixes = ["A. ", "B. ", "C. ", "D. ", "E. ", "F. "]

        normalized_options = []

        option_detected_correct = None



        for idx, opt in enumerate(options[:6]):
            opt_safe = _escape_option_body_preserving_prefix(opt, force_escape_all_html=force_opt_html_escape)
            clean_text, is_corr, _, ext_char = clean_option_text(opt_safe)
            if not clean_text and ('<img' in str(opt_safe).lower() or '[img_' in str(opt_safe).lower()):
                clean_text = re.sub(r'^\s*[\(\[]?[A-Fa-f\d][\)\.\:\-\]\/]\s*', '', str(opt_safe), flags=re.IGNORECASE).strip()
            clean_text = balance_inline_html_tags(clean_subscripts_and_formulas(clean_text))
            if is_html_q:
                clean_text = auto_wrap_html_code_snippets(clean_text)

            pref = prefixes[idx] if idx < len(prefixes) else ""

            full_opt = f"{pref}{clean_text}"

            normalized_options.append(full_opt)

            if is_corr and option_detected_correct is None:

                option_detected_correct = full_opt



        item["options"] = normalized_options

        raw_ca_obj = item.get("correct_answer")
        final_ca = None

        if isinstance(raw_ca_obj, dict):
            # Cứu hộ khi AI hoặc parser vô tình gán dict {a: True, b: False} cho câu MCQ
            true_keys = [str(k).upper().replace(')', '').replace('.', '') for k, v in raw_ca_obj.items() if v is True or str(v).lower() in ['true', '1', 'đ', 'đúng']]
            if true_keys:
                target_char = true_keys[0]
                for opt in normalized_options:
                    if opt.startswith(f"{target_char}."):
                        final_ca = opt
                        break

        raw_ca = str(raw_ca_obj or "").strip()

        if raw_ca and not final_ca:
            raw_ca_safe = _escape_option_body_preserving_prefix(raw_ca, force_escape_all_html=force_opt_html_escape)
            ca_content, _, _, _ = clean_option_text(raw_ca_safe)
            ca_content_clean = clean_subscripts_and_formulas(ca_content).strip()
            if is_html_q:
                ca_content_clean = auto_wrap_html_code_snippets(ca_content_clean)

            # 1. Kiểm tra nếu raw_ca có dạng nhãn chữ cái rõ ràng (VD: "A", "A.", "*A", "Đáp án A", "Chọn B")
            m_explicit_letter = re.match(r'^\*?\s*([A-F])(?:[\.\:\)]|\s*$)', raw_ca, re.IGNORECASE)
            if not m_explicit_letter:
                m_explicit_letter = re.search(r'(?:đáp\s*án|phương\s*án|chọn|câu)\s*([A-F])\b', raw_ca, re.IGNORECASE)

            if m_explicit_letter:
                target_char = m_explicit_letter.group(1).upper()
                for opt in normalized_options:
                    if opt.startswith(f"{target_char}."):
                        final_ca = opt
                        break

            # 2. So khớp theo nội dung văn bản (tránh bắt nhầm chữ cái đơn như "A" trong "A cat", "Điểm A")
            if not final_ca and ca_content_clean:
                for opt in normalized_options:
                    opt_body, _, _, _ = clean_option_text(opt)
                    opt_clean = clean_subscripts_and_formulas(opt_body).strip()
                    if ca_content_clean.lower() == opt_clean.lower():
                        final_ca = opt
                        break

                if not final_ca and len(ca_content_clean) >= 3:
                    for opt in normalized_options:
                        opt_body, _, _, _ = clean_option_text(opt)
                        opt_clean = clean_subscripts_and_formulas(opt_body).strip()
                        if ca_content_clean.lower() in opt_clean.lower() or opt_clean.lower() in ca_content_clean.lower():
                            final_ca = opt
                            break

            # 3. Fallback chữ cái nếu chuỗi ngắn
            if not final_ca and len(raw_ca) <= 4:
                m_single = re.search(r'\b([A-F])\b', raw_ca, re.IGNORECASE)
                if m_single:
                    target_char = m_single.group(1).upper()
                    for opt in normalized_options:
                        if opt.startswith(f"{target_char}."):
                            final_ca = opt
                            break



        if not final_ca:
            if option_detected_correct:
                final_ca = option_detected_correct
            else:
                final_ca = ""

        # Không tự nhận đáp án mặc định (như A) khi câu hỏi chưa có đáp án
        if not final_ca or not use_ai or item.get("use_ai") is False or option_detected_correct or item.get("from_answer_key"):
            item["is_ai_suggested"] = False
            item["ai_suggestion_note"] = ""
        elif item.get("is_ai_suggested") is True or item.get("ai_suggested") is True:
            item["is_ai_suggested"] = True
            item["ai_suggestion_note"] = "AI đề xuất, cần giáo viên xác nhận"
        elif "is_ai_suggested" not in item:
            item["is_ai_suggested"] = False

        item["correct_answer"] = final_ca
        return item


_EXPLICIT_Q_HEADER_RE = re.compile(
    r'(?:^|\n)[ \t]*(?:(?:<[^>]+>|\*{1,2}|\[[^\]]{1,25}\])[ \t]*)*'
    r'(?:Câu\s*hỏi|Câu|Bài|Question|Q)[ \t]*(\d+)'
    r'(?=\s*[\.\:\-\)\/]|(?:\s*</[^>]+>)*\s*[\.\:\-\)\/]|\s|$)',
    re.IGNORECASE,
)
_BARE_Q_HEADER_RE = re.compile(
    r'(?:^|\n)[ \t]*(?:<[^>]+>[ \t]*)*(\d+)[\.\:\)](?=\s|<|$)'
)


def _find_question_header_matches(text: str):
    """Tìm vị trí tiêu đề câu hỏi (ưu tiên từ khóa Câu/Bài/Question trước số thứ tự trần)."""
    if not text:
        return []
    explicit = list(_EXPLICIT_Q_HEADER_RE.finditer(text))
    if explicit:
        return explicit
    return list(_BARE_Q_HEADER_RE.finditer(text))


def chunk_marked_text(marked_text: str, questions_per_chunk: int = 15) -> List[str]:

    """Chia nhỏ văn bản dựa trên các mốc câu hỏi để chống quá tải RAM và giới hạn token AI."""

    matches = _find_question_header_matches(marked_text)

    

    if not matches:

        chunks = []

        lines = marked_text.split('\n')

        current_chunk = ""

        for line in lines:

            current_chunk += line + "\n"

            if len(current_chunk) > 8000:

                chunks.append(current_chunk)

                current_chunk = ""

        if current_chunk:

            chunks.append(current_chunk)

        return chunks if chunks else [marked_text]



    chunks = []

    current_chunk_start = 0

    for i in range(0, len(matches), questions_per_chunk):

        end_idx = i + questions_per_chunk

        chunk_end_pos = matches[end_idx].start() if end_idx < len(matches) else len(marked_text)

        chunks.append(marked_text[current_chunk_start:chunk_end_pos])

        current_chunk_start = chunk_end_pos

    return chunks



async def call_gemini_with_fallback(
    prompt: Any,
    api_keys: List[str],
    system_instruction: Optional[str] = None,
    thinking_budget: Optional[int] = 0,
    timeout: float = 30.0,
):
    """
    Gọi Gemini AI với cơ chế tối ưu hiệu năng và giám sát Quota:
    - Sử dụng Client Pool tái sử dụng kết nối
    - Tối ưu hóa chuỗi model: gemini-2.5-flash (siêu tốc ~1.4s) -> gemini-2.5-flash-lite -> gemini-3.8-flash -> gemini-flash-latest -> gemini-1.5-flash
    - Hỗ trợ đa phương thức Multimodal (chữ + hình ảnh/PDF scan)
    - Tự động ghi nhận số lượt gọi, lỗi 429 quota, tính chi phí qua gemini_tracker
    - Tự động luân chuyển Key khi gặp 429 Quota Exceeded
    """
    if not api_keys:
        diag = diagnose_gemini_error(Exception("Chưa cấu hình API Key"), keys_tried=[])
        raise GeminiAPIException(diag)

    request_timeout = max(5.0, float(timeout)) if timeout is not None else 30.0

    # Đo độ dài prompt để ước tính token
    prompt_chars = 0
    if isinstance(prompt, str):
        prompt_chars = len(prompt)
    elif isinstance(prompt, list):
        for part in prompt:
            if isinstance(part, str):
                prompt_chars += len(part)
            else:
                prompt_chars += 1200 # Ước lượng ~300 tokens cho 1 ảnh
    else:
        prompt_chars = 1000

    t_start = time.time()

    # Danh sách model tối ưu: ưu tiên gemini-2.5-flash ổn định và phản hồi nhanh nhất,
    # dự phòng qua các nhóm model khác nhau nếu Google gặp quá tải 503 cục bộ
    models_to_try = [
        'gemini-2.5-flash',
        'gemini-2.5-flash-lite',
        'gemini-flash-latest',
        'gemini-2.0-flash',
        'gemini-2.0-flash-lite',
        'gemini-3.8-flash',
    ]

    last_error = None
    saw_transient_503 = False
    gateway_active = get_gemini_gateway_options() is not None

    def _is_gateway_level_error(err: Optional[Exception]) -> bool:
        if err is None:
            return False
        err_lower = str(err).lower()
        if any(
            marker in err_lower
            for marker in (
                "gateway.ai.cloudflare.com",
                "cf-aig",
                "ai gateway",
                "gateway not found",
                "502",
                "504",
                "connecterror",
                "connection refused",
                "name or service not known",
            )
        ):
            return True
        if "authentication error" in err_lower and any(code in err_lower for code in ("2001", "2003", "2005")):
            return True
        if ("401" in err_lower or "403" in err_lower) and not any(
            g_marker in err_lower for g_marker in ("api key not valid", "invalid api key")
        ):
            return True
        return False

    async def _attempt_once(candidate_models: List[str], force_direct: bool = False):
        nonlocal last_error, saw_transient_503
        for key in api_keys:
            key = key.strip()
            if not key:
                continue

            try:
                client = get_gemini_client(key, use_gateway=False) if force_direct else get_gemini_client(key)
            except Exception as e:
                last_error = e
                gemini_tracker.record_call(
                    api_key=key,
                    model="unknown",
                    success=False,
                    error_message=f"Client pool error: {str(e)}",
                    prompt_chars=prompt_chars,
                    duration_ms=(time.time() - t_start) * 1000
                )
                continue

            from google.genai import types

            for model_name in candidate_models:
                config_params = {
                    "temperature": 0.1,
                    "response_mime_type": "application/json"
                }

                if system_instruction:
                    config_params["system_instruction"] = system_instruction

                if thinking_budget is not None and hasattr(types, "ThinkingConfig"):
                    config_params["thinking_config"] = types.ThinkingConfig(thinking_budget=thinking_budget)

                try:
                    response = await asyncio.wait_for(
                        client.aio.models.generate_content(
                            model=model_name,
                            contents=prompt,
                            config=types.GenerateContentConfig(**config_params)
                        ),
                        timeout=request_timeout
                    )

                    resp_len = len(response.text) if hasattr(response, "text") and response.text else 500
                    gemini_tracker.record_call(
                        api_key=key,
                        model=model_name,
                        success=True,
                        prompt_chars=prompt_chars,
                        response_chars=resp_len,
                        duration_ms=(time.time() - t_start) * 1000
                    )
                    return response

                except Exception as e:
                    error_str = str(e).lower()

                    if "thinking" in error_str or "invalid argument" in error_str:
                        try:
                            fallback_params = {k: v for k, v in config_params.items() if k != "thinking_config"}
                            response = await asyncio.wait_for(
                                client.aio.models.generate_content(
                                    model=model_name,
                                    contents=prompt,
                                    config=types.GenerateContentConfig(**fallback_params)
                                ),
                                timeout=request_timeout
                            )

                            resp_len = len(response.text) if hasattr(response, "text") and response.text else 500
                            gemini_tracker.record_call(
                                api_key=key,
                                model=model_name,
                                success=True,
                                prompt_chars=prompt_chars,
                                response_chars=resp_len,
                                duration_ms=(time.time() - t_start) * 1000
                            )
                            return response

                        except Exception as inner_e:
                            error_str = str(inner_e).lower()
                            last_error = inner_e
                    else:
                        last_error = e

                    gemini_tracker.record_call(
                        api_key=key,
                        model=model_name,
                        success=False,
                        error_message=str(last_error),
                        prompt_chars=prompt_chars,
                        duration_ms=(time.time() - t_start) * 1000
                    )

                    if "api key not valid" in error_str or "invalid api key" in error_str:
                        break  # Key lỗi, chuyển key kế tiếp
                    elif "404" in error_str or "not found" in error_str or "unsupported" in error_str or "no longer available" in error_str:
                        continue
                    elif "503" in error_str or "unavailable" in error_str or "high demand" in error_str or "overloaded" in error_str:
                        saw_transient_503 = True
                        continue
                    elif "429" in error_str or "quota" in error_str or "resource_exhausted" in error_str:
                        break  # Hết quota lượt gọi của key này, chuyển sang API Key tiếp theo
                    elif "deadline" in error_str or "timeout" in error_str:
                        continue
                    else:
                        continue
        return None

    res = await _attempt_once(models_to_try)
    if res is not None:
        return res

    # Nếu lỗi ở tầng Cloudflare AI Gateway, tự động rơi về kết nối trực tiếp tới Gemini để đảm bảo không gián đoạn
    if gateway_active and _is_gateway_level_error(last_error):
        logger.warning(
            "[AI GATEWAY] Phát hiện lỗi tầng Gateway (%s), tự động chuyển sang kết nối trực tiếp Gemini.",
            sanitize_error_text(str(last_error)),
        )
        res_direct = await _attempt_once(
            ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash'],
            force_direct=True,
        )
        if res_direct is not None:
            return res_direct

    # Nếu gặp quá tải 503 tạm thời từ Google, chờ 1.8s rồi thử lại nhanh với các model chính
    if saw_transient_503:
        await asyncio.sleep(1.8)
        res_retry = await _attempt_once(['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash'])
        if res_retry is not None:
            return res_retry

    diag = diagnose_gemini_error(last_error, keys_tried=api_keys, models_tried=models_to_try)
    raise GeminiAPIException(diag)



def restore_image_placeholders(text: str) -> str:

    """
    Chuẩn hóa các biến thể mã bọc code {{HNTN_IMG_X}} (hoặc [IMG_X] cũ) mà AI có thể làm lệch định dạng.
    Không bao giờ chuyển văn xuôi như [Hình 5], Hình 5, Hình 5.3 thành mã ảnh.
    """

    return _restore_image_placeholders(text)





_SECTION_BREAK_RE = re.compile(
    r'(?:^|\n)[ \t]*(?:<[^>]+>[ \t]*)*(?:PHẦN\s+(?:I|II|III|IV|1|2|3|4)\b|Sử dụng\s+(?:thông tin|dữ liệu|hình)|Đọc\s+(?:đoạn|thông tin|văn bản))',
    re.IGNORECASE,
)
_OPTION_MARKER_RE = re.compile(
    r'(?:^|\n)[ \t]*(?:<[^>]+>[ \t]*)*\*?[A-Da-d][\.\:\)]',
)


def _extract_placeholder_indices(val: Any) -> List[str]:
    if not val:
        return []
    restored = _restore_image_placeholders(str(val))
    indices: List[str] = []
    for m in ANY_IMAGE_PLACEHOLDER_RE.finditer(restored):
        num = extract_placeholder_index(m.group(0))
        if num:
            indices.append(num)
    return indices


def _collect_question_placeholder_counts(q: Dict[str, Any]) -> Counter:
    counts: Counter = Counter()
    for num in _extract_placeholder_indices(q.get('question', '')):
        counts[num] += 1

    opts_nums = set()
    for opt in (q.get('options') or []):
        for num in _extract_placeholder_indices(opt):
            counts[num] += 1
            opts_nums.add(num)

    for field in ('explain', 'group_title', 'passage'):
        for num in _extract_placeholder_indices(q.get(field, '')):
            counts[num] += 1

    ca = q.get('correct_answer')
    if isinstance(ca, str):
        for num in _extract_placeholder_indices(ca):
            if num not in opts_nums:
                counts[num] += 1

    return counts


def _tokenize_overlap(span_text: str, q: Dict[str, Any]) -> float:
    clean_span = ANY_IMAGE_PLACEHOLDER_RE.sub(' ', re.sub(r'<[^>]+>', ' ', span_text)).lower()
    span_toks = set(re.findall(r'\w{2,}', clean_span))
    q_raw = str(q.get('question', '')) + ' ' + ' '.join(str(o) for o in (q.get('options') or []))
    clean_q = ANY_IMAGE_PLACEHOLDER_RE.sub(' ', re.sub(r'<[^>]+>', ' ', q_raw)).lower()
    q_toks = set(re.findall(r'\w{2,}', clean_q))
    if not q_toks:
        return 0.0
    return len(span_toks & q_toks) / max(1, len(q_toks))


def reinject_missing_image_placeholders(chunk_text: str, questions: list) -> list:
    """
    Tự động đối soát và khôi phục các placeholder ảnh {{HNTN_IMG_X}} / [IMG_X] bị AI bỏ sót.
    Chỉ khôi phục theo ngân sách ảnh còn thiếu toàn chunk, căn chỉnh theo vị trí phần/câu
    để tránh nhân đôi hoặc đẩy nhầm ảnh lên câu phía trên.
    """
    if not chunk_text or not questions or not isinstance(questions, list):
        return questions

    img_matches = list(ANY_IMAGE_PLACEHOLDER_RE.finditer(chunk_text))
    if not img_matches:
        return questions

    chunk_img_counts: Counter = Counter()
    for m in img_matches:
        num = extract_placeholder_index(m.group(0))
        if num:
            chunk_img_counts[num] += 1

    present_img_counts: Counter = Counter()
    for q in questions:
        if isinstance(q, dict):
            present_img_counts.update(_collect_question_placeholder_counts(q))

    missing_budget: Dict[str, int] = {
        num: max(0, chunk_img_counts[num] - present_img_counts.get(num, 0))
        for num in chunk_img_counts
    }
    if not any(missing_budget.values()):
        return questions

    q_matches = _find_question_header_matches(chunk_text)
    if not q_matches:
        return questions

    spans = []
    for i, m in enumerate(q_matches):
        q_num = int(m.group(1))
        start_pos = m.start()
        end_pos = q_matches[i + 1].start() if i + 1 < len(q_matches) else len(chunk_text)
        spans.append((i, q_num, start_pos, end_pos, chunk_text[start_pos:end_pos]))

    span_missing_imgs: Dict[int, List[tuple]] = {}
    for m in img_matches:
        num = extract_placeholder_index(m.group(0))
        if not num or missing_budget.get(num, 0) <= 0:
            continue

        pos = m.start()
        if pos < spans[0][2]:
            owner_idx = 0
        else:
            owner_idx = len(spans) - 1
            for i, _, start_pos, end_pos, _ in spans:
                if start_pos <= pos < end_pos:
                    owner_idx = i
                    break

            if owner_idx + 1 < len(spans):
                between = chunk_text[spans[owner_idx][2]:pos]
                sb_matches = list(_SECTION_BREAK_RE.finditer(between))
                if sb_matches:
                    after_sb = between[sb_matches[-1].end():]
                    if not _OPTION_MARKER_RE.search(after_sb):
                        owner_idx += 1

        span_missing_imgs.setdefault(owner_idx, []).append((m.group(0), num))

    for s_idx, imgs_for_span in span_missing_imgs.items():
        _, q_num, _, _, span_text = spans[s_idx]
        cands = [
            j for j, q in enumerate(questions)
            if isinstance(q, dict) and q.get('question_number') == q_num
        ]
        target_idx: Optional[int] = None
        if len(cands) == 1:
            target_idx = cands[0]
        elif len(cands) > 1:
            target_idx = max(
                cands,
                key=lambda j: (
                    _tokenize_overlap(span_text, questions[j]),
                    -abs(j / max(1, len(questions)) - s_idx / max(1, len(spans))),
                ),
            )
        else:
            if len(spans) == len(questions) and isinstance(questions[s_idx], dict):
                target_idx = s_idx
            else:
                dict_indices = [j for j, q in enumerate(questions) if isinstance(q, dict)]
                if dict_indices:
                    best_j = max(dict_indices, key=lambda j: _tokenize_overlap(span_text, questions[j]))
                    if _tokenize_overlap(span_text, questions[best_j]) >= 0.25:
                        target_idx = best_j

        if target_idx is None:
            continue

        q_obj = questions[target_idx]
        for img_tag, num in imgs_for_span:
            if missing_budget.get(num, 0) <= 0:
                continue
            if num in _collect_question_placeholder_counts(q_obj):
                continue
            q_text = str(q_obj.get('question', ''))
            q_obj['question'] = q_text.rstrip() + f'\n\n{img_tag}\n'
            missing_budget[num] -= 1
            logger.info(
                f"AI Service: Tự động khôi phục placeholder ảnh {img_tag} vào câu {q_obj.get('question_number', target_idx + 1)} do AI bỏ sót."
            )

    return questions


async def generate_mcq_with_gemini(

    marked_text: str,

    api_keys: List[str],

    task_id: str = None,

    active_tasks: dict = None,

    answer_key: Any = None

) -> List[Dict[str, Any]]:

    """

    Dùng Gemini AI để bóc tách câu hỏi dựa trên văn bản đã gắn thẻ <MARK>.

    Tự động nhận diện và bảo toàn tuyệt đối 100% BẢNG ĐÁP ÁN ở cuối tài liệu (không để AI tự sửa đáp án hoặc tự thêm bớt câu hỏi).

    """

    if active_tasks is None:

        try:

            from core.state import active_tasks as global_active_tasks

            active_tasks = global_active_tasks

        except ImportError:

            pass



    from core.answer_key_extractor import reconcile_quiz_with_answer_key, separate_answer_key_from_text



    # Tách và phát hiện BẢNG ĐÁP ÁN ở cuối tài liệu

    if answer_key is None or not (getattr(answer_key, 'part1', None) or getattr(answer_key, 'part2', None) or getattr(answer_key, 'part3', None) or answer_key):

        text_without_ak, ak_raw, detected_ak = separate_answer_key_from_text(marked_text)

        marked_text = text_without_ak

        if detected_ak and (detected_ak.part1 or detected_ak.part2 or detected_ak.part3 or detected_ak):

            answer_key = detected_ak

    else:

        # Nếu đã có answer_key truyền vào từ file docx, cắt bỏ phần BẢNG ĐÁP ÁN khỏi text để tránh AI hiểu nhầm thành câu hỏi

        text_without_ak, _, _ = separate_answer_key_from_text(marked_text)

        marked_text = text_without_ak



    ak_prompt_section = ""

    if answer_key and hasattr(answer_key, 'to_summary_text'):

        ak_summary = answer_key.to_summary_text()

        if ak_summary:

            ak_prompt_section = f"""

            ========================================================================

            BẢNG ĐÁP ÁN CHÍNH THỨC CỦA ĐỀ THI (BẮT BUỘC TUÂN THỦ 100%):

            {ak_summary}

            ========================================================================

            QUY TẮC BẢO TOÀN ĐÁP ÁN & NỘI DUNG GỐC:

            1. TUYỆT ĐỐI TUÂN THỦ BẢNG ĐÁP ÁN TRÊN: Đối với mỗi câu hỏi, PHẢI gán đúng đáp án từ Bảng Đáp Án chính thức trên (hoặc từ ký hiệu Đ/S, dấu *, thẻ <MARK>). TUYỆT ĐỐI KHÔNG TỰ GIẢI ĐỂ THAY ĐỔI ĐÁP ÁN CỦA ĐỀ GỐC!

            2. NGUYÊN VĂN NỘI DUNG 100%: Sao chép trung thực nguyên văn nội dung câu hỏi và các phương án từ văn bản gốc. KHÔNG TỰ Ý THÊM BỚT từ ngữ, KHÔNG SÁNG TÁC THÊM PHƯƠNG ÁN HAY BỎ BỚT PHƯƠNG ÁN!

            3. ĐỐI VỚI CÂU HỎI ĐÚNG / SAI (true_false): Mọi câu hỏi có các ý a), b), c), d) BẮT BUỘC gán type: 'true_false', giữ nguyên đủ 4 ý a), b), c), d) trong options: ['a) ...', 'b) ...', 'c) ...', 'd) ...'], đáp án đúng format {{"a": bool, "b": bool, "c": bool, "d": bool}} theo đúng Bảng Đáp Án. TUYỆT ĐỐI KHÔNG GÁN 'short_answer' và TUYỆT ĐỐI KHÔNG để options là []!

            4. ĐỐI VỚI CÂU HỎI TRẢ LỜI NGẮN (short_answer): CHỈ DÀNH CHO câu tính toán ra 1 đáp số duy nhất (số hoặc từ ngắn). options BẮT BUỘC là [], correct_answer lấy chuẩn từ Bảng Đáp Án. TUYỆT ĐỐI KHÔNG dùng cho câu có các ý a), b), c), d).

            5. TUYỆT ĐỐI KHÔNG TẠO CÂU HỎI MỚI ngoài các câu có trong văn bản đề thi.

            """

    if not ak_prompt_section:
        ak_prompt_section = """
            ========================================================================
            TÀI LIỆU KHÔNG CÓ BẢNG ĐÁP ÁN TỔNG HỢP:
            1. Nếu câu hỏi ĐÃ CÓ dấu hiệu đáp án của giáo viên (thẻ <u>, thẻ <MARK>, dấu *, dấu tick ✓/✔/☑, nhãn [ĐÚNG]/(Đúng)/(Sai), hoặc dòng 'Đáp án:' / lời giải sẵn có), BẮT BUỘC giữ nguyên đáp án đó và đặt "is_ai_suggested": false, "ai_suggestion_note": "".
            2. Nếu câu hỏi CHƯA CÓ bất kỳ dấu hiệu đáp án nào: AI HÃY TỰ GIẢI ĐỘC LẬP ĐỂ TẠO ĐÁP ÁN ĐÚNG CHÍNH XÁC NHẤT KÈM LỜI GIẢI CHI TIẾT ('explain'), và BẮT BUỘC đặt:
               "is_ai_suggested": true,
               "ai_suggestion_note": "AI đề xuất, cần giáo viên xác nhận"
            3. Tuyệt đối không chọn bừa hay mặc định chọn A khi chưa giải.
            ========================================================================
        """



    # Khử trùng lặp và làm sạch danh sách API Keys
    valid_keys = []
    seen_keys = set()
    for k in (api_keys or []):
        if k and isinstance(k, str) and k.strip() and k.strip() not in seen_keys:
            seen_keys.add(k.strip())
            valid_keys.append(k.strip())

    cf_cfg = load_cloudflare_ai_config()
    if not valid_keys and not cf_cfg.is_configured:
        diag = diagnose_gemini_error(Exception("Chưa cấu hình API Key"), keys_tried=[])
        raise GeminiAPIException(diag)

    num_keys = max(1, len(valid_keys))

    # Đếm số câu hỏi sơ bộ trong văn bản để chia đều khối lượng công việc cho các API Key
    detected_count = len(_find_question_header_matches(marked_text))

    # Tối ưu kích thước từng phần (chunk) theo số lượng Worker (API Keys):
    # Nếu có nhiều key và đề thi dài (> 15 câu), chia đều số câu cho các key (mỗi chunk 8 - 15 câu)
    if num_keys > 1 and detected_count > 15:
        target_per_key = math.ceil(detected_count / num_keys)
        questions_per_chunk = max(8, min(15, target_per_key))
    else:
        questions_per_chunk = 15

    chunks = chunk_marked_text(marked_text, questions_per_chunk=questions_per_chunk)
    all_extracted_data = []

    # Đếm tổng số placeholder ảnh trong toàn bộ tài liệu để nhắc AI
    total_imgs = len(ANY_IMAGE_PLACEHOLDER_RE.findall(marked_text))
    img_reminder = (
        f" Tài liệu chứa {total_imgs} ảnh được đánh dấu bằng mã bọc code {{{{HNTN_IMG_X}}}} (X là số). "
        "TUYỆT ĐỐI PHẢI GIỮ NGUYÊN 100% các mã {{HNTN_IMG_X}} đúng từng ký tự như trong văn bản gốc. "
        "KHÔNG được viết lại thành Hình X, [Hình X], [Image X], [Ảnh X] hay bất kỳ dạng nào khác, "
        "và KHÔNG thay đổi các cụm chữ tham chiếu tự nhiên trong đề như 'xem hình 5.3' hoặc 'hình 5'."
    ) if total_imgs > 0 else ""

    system_instruction = (
        "Bạn là một chuyên gia giáo dục và biên tập viên đề thi trắc nghiệm chuẩn sư phạm. "
        "Nhiệm vụ của bạn là bóc tách chuẩn xác toàn bộ câu hỏi và đáp án từ tài liệu được cung cấp. "
        "Quy tắc bất di bất dịch:\n"
        "1. Giữ nguyên các thẻ định dạng HTML (<b>, <i>, <u>, <sub>, <sup>) và mã giữ chỗ ảnh bọc code {{HNTN_IMG_X}}. "
        "RIÊNG ĐỀ TIN HỌC / HTML / XML / CODE: Mọi thẻ HTML là nội dung câu hỏi hoặc phương án (ví dụ thẻ <html>, <head>, <b>, <i>, <u>, <p>, <table>, <a>, <br>, <img>...) "
        "BẮT BUỘC phải giữ dạng escape &lt;b&gt;, &lt;p&gt;, &lt;table&gt;, &lt;a href=\"...\"&gt;, &lt;br&gt; (hoặc bọc trong <code>&lt;...&gt;</code>), "
        "TUYỆT ĐỐI KHÔNG xuất ra dưới dạng thẻ HTML thô chưa escape. "
        "BẢO TOÀN BẢNG DỮ LIỆU HTML VÀ BẢNG BIẾN THIÊN: Nếu câu hỏi có bảng dữ liệu hoặc bảng biến thiên, "
        "BẮT BUỘC giữ nguyên vẹn 100% cấu trúc thẻ <table> thực chất trong trường 'question' (hoặc dựng thẻ <table class=\"quiz-table\" border=\"1\">...</table> như tạo bảng trong Word), tuyệt đối không xóa bảng hay làm xáo trộn các cột. "
        "BẮT BUỘC giữ nguyên vẹn 100% cấu trúc thẻ <table> trong trường 'question'. Nếu câu hỏi có bảng biến thiên/bảng số liệu, "
        "2. CÔNG THỨC HÓA HỌC / CHỈ SỐ DƯỚI (SUBSCRIPT): Tuyệt đối KHÔNG viết chỉ số dưới thành dấu gạch dưới trần như CH_2, CO_2, H_2O, Fe_2O_3, C_2H_5OH, x_1. "
        "BẮT BUỘC giữ nguyên thẻ HTML <sub> và <sup> (ví dụ: CH<sub>2</sub>, H<sub>2</sub>O, CO<sub>2</sub>, C<sub>2</sub>H<sub>5</sub>OH, cm<sup>2</sup>) "
        "hoặc đặt trọn vẹn trong công thức LaTeX \\( ... \\) như \\(\\text{CH}_2\\). "
        "3. CÔNG THỨC TOÁN LATEX: Mọi biểu thức toán học phải bọc trong \\( và \\). Nếu có chữ tiếng Việt trong công thức, phải dùng \\text{...}. "
        "4. BẢO TOÀN VÀ XÁC ĐỊNH ĐÁP ÁN ĐÚNG: Tuyệt đối tuân thủ Bảng Đáp Án đi kèm nếu có. "
        "Nếu trong đề không có bảng đáp án tổng hợp, ĐÁP ÁN ĐÚNG được xác định dựa trên bất kỳ dấu hiệu đánh dấu nào của giáo viên: "
        "- Thẻ <u> (chữ cái hoặc nội dung phương án được gạch chân), "
        "- Thẻ <MARK> (chữ được tô đỏ, đổi màu nổi bật, highlight dạ quang, hoặc tô màu nền shading trong Word), "
        "- Dấu hoa thị * (*A., A.*, *a)), "
        "- Dấu tick (✓, ✔, ☑), "
        "- Nhãn [ĐÚNG], (Đúng). "
        "Tuyệt đối KHÔNG tự ý giải lại để thay đổi đáp án đã được tác giả đánh dấu. Chỉ khi câu hỏi chưa có bất kỳ dấu hiệu đáp án nào và không có bảng đáp án, AI mới tự giải để đề xuất đáp án kèm lời giải ('explain') và gán is_ai_suggested: true, ai_suggestion_note: 'AI đề xuất, cần giáo viên xác nhận'. "
        "5. QUY TẮC BẮT BUỘC PHÂN BIỆT 3 DẠNG CÂU HỎI (CHUẨN GDPT 2018):\n"
        "   - CÂU TRẮC NGHIỆM NHIỀU LỰA CHỌN (type: 'mcq'): BẮT BUỘC có các lựa chọn bắt đầu bằng CHỮ IN HOA 'A.', 'B.', 'C.', 'D.' (hoặc 'A)', 'B)', 'C)', 'D)'). Thí sinh chọn 1 trong 4 lựa chọn. BẮT BUỘC gán type: 'mcq', 'options': ['A. ...', 'B. ...', 'C. ...', 'D. ...'], 'correct_answer': 'X. ...' (chuỗi, ví dụ 'A. Lựa chọn 1'). TUYỆT ĐỐI KHÔNG GÁN type: 'true_false' và KHÔNG ĐƯỢC gán correct_answer dạng object/dict!\n"
        "   - CÂU TRẮC NGHIỆM ĐÚNG / SAI (type: 'true_false'): BẮT BUỘC có 4 ý/mệnh đề bắt đầu bằng CHỮ THƯỜNG 'a)', 'b)', 'c)', 'd)' (hoặc 'a.', 'b.', 'c.', 'd.'). Mỗi ý được đánh giá Đúng hoặc Sai độc lập. BẮT BUỘC gán type: 'true_false', 'options': ['a) ...', 'b) ...', 'c) ...', 'd) ...'], 'correct_answer': {'a': bool, 'b': bool, 'c': bool, 'd': bool}. Nếu cuối mệnh đề có ghi tường minh (Đ)/(Đúng) hoặc (S)/(Sai), BẮT BUỘC ưu tiên đúng theo nhãn chữ (Đ)/(S) đó (tuyệt đối không đổi (S) thành true chỉ vì định dạng màu/thẻ). Khi không có nhãn chữ, nếu phương án hoặc nội dung được gạch chân (thẻ <u>), tô đỏ/highlight (thẻ <MARK>), hoặc có dấu *, ý đó là Đúng (true), các ý KHÔNG có dấu hiệu là Sai (false). Hỗ trợ đầy đủ tiền tố ma trận [0, NB], [1, TH], [2, VD], [3, VDC] trong các ý. TUYỆT ĐỐI KHÔNG GÁN type: 'mcq' và KHÔNG GÁN type: 'short_answer'!\n"
        "   - CÂU TRẢ LỜI NGẮN (short_answer): CHỈ DÀNH RIÊNG cho câu tự luận/tính toán điền một đáp số duy nhất (số nguyên, số thập phân, phân số, tọa độ hoặc từ ngắn), options: []. TUYỆT ĐỐI KHÔNG DÙNG CHO CÂU CÓ CÁC PHƯƠNG ÁN A, B, C, D HOẶC CÁC Ý a, b, c, d.\n"
        f"Trả về kết quả dưới dạng JSON array duy nhất.{img_reminder}"
    )

    last_chunk_error = None

    async def process_chunk(idx: int, chunk: str, chunk_keys: List[str]):
        nonlocal last_chunk_error

        if not chunk.strip():
            return None

        # Đếm placeholder ảnh trong chunk này
        chunk_imgs = [m.group(0) for m in ANY_IMAGE_PLACEHOLDER_RE.finditer(chunk)]
        img_list_str = ", ".join(chunk_imgs) if chunk_imgs else ""
        img_strict_rule = (
            f"\n            QUAN TRỌNG: Chunk này chứa {len(chunk_imgs)} ảnh: {img_list_str}. "
            "Bạn PHẢI sao chép nguyên xi các mã giữ chỗ ảnh bọc code này (đúng chính xác từng ký tự kể cả dấu ngoặc nhọn kép {{ và dấu gạch dưới) "
            "vào trường 'question' hoặc 'options' tương ứng. Mỗi mã {{HNTN_IMG_X}} chỉ thuộc về đúng câu hỏi hoặc phương án chứa nó trong văn bản gốc, "
            "KHÔNG ĐƯỢC nhân đôi sang câu hỏi liền kề (câu trên hoặc câu dưới) trừ khi đề ghi rõ dùng chung hình. "
            "KHÔNG ĐƯỢC bỏ qua, viết lại thành Hình X/[Hình X] hay sáng tác thêm mã ảnh mới, "
            "và giữ nguyên vẹn mọi cụm chữ tham chiếu tự nhiên trong đề như 'xem hình 5.3' hoặc 'hình 5'."
        ) if chunk_imgs else ""

        prompt = f"""
            Bạn là trợ lý AI chuyên gia phân tích và bóc tách đề thi theo CHUẨN CẤU TRÚC MỚI CỦA BỘ GIÁO DỤC VÀ ĐÀO TẠO (Chương trình GDPT 2018).
            Nhiệm vụ: Trích xuất CHÍNH XÁC toàn bộ các câu hỏi từ phần văn bản {idx + 1}/{len(chunks)} sau thành danh sách JSON chuẩn.
            {ak_prompt_section}
            ĐỀ THI GỒM 3 DẠNG CÂU HỎI THEO QUY CHUẨN BỘ GD&ĐT:
            
            1. PHẦN I: TRẮC NGHIỆM NHIỀU LỰA CHỌN (type: "mcq")
               - 4 lựa chọn A, B, C, D (bắt buộc tiền tố 'A. ', 'B. ', 'C. ', 'D. ').
               - NGUYÊN TẮC SỐNG CÒN: Khi các lựa chọn là CHỮ IN HOA A, B, C, D (hoặc A), B), C), D)) -> 100% BẮT BUỘC gán type: "mcq". TUYỆT ĐỐI CẤM KHÔNG ĐƯỢC CHUYỂN SANG type: "true_false", KHÔNG ĐƯỢC BIẾN THÀNH a), b), c), d), VÀ KHÔNG ĐƯỢC GÁN correct_answer dạng dictionary!
               - QUY TẮC XÁC ĐỊNH ĐÁP ÁN ĐÚNG CHUẨN XÁC:
                 + Cách 1: Căn cứ Bảng đáp án chính thức / tổng hợp được cung cấp ở trên.
                 + Cách 2: PHƯƠNG ÁN ĐƯỢC ĐÁNH DẤU TRỰC TIẾP LÀ ĐÁP ÁN ĐÚNG:
                   * Có thẻ gạch chân <u> (ở ký hiệu A-D hoặc ở toàn bộ nội dung phương án).
                   * Có thẻ <MARK> (tương ứng với chữ tô đỏ, đổi màu nổi bật, highlight bút dạ quang, hoặc tô màu nền shading trong Word).
                   * Có dấu hoa thị * (*A., A.*) hoặc dấu tick (✓, ✔, ☑).
                   * Có nhãn [ĐÚNG], (Đúng).
                   -> BẮT BUỘC gán phương án đó vào 'correct_answer' (ví dụ: 'A. Lựa chọn 1') và is_ai_suggested: false.
                 + Cách 3: Nếu câu hỏi CHƯA CÓ bảng đáp án và CHƯA CÓ dấu hiệu đánh dấu nào -> AI tự giải để tạo đáp án đúng vào 'correct_answer' kèm lời giải ('explain'), đồng thời đặt is_ai_suggested: true, ai_suggestion_note: 'AI đề xuất, cần giáo viên xác nhận'.
               - Trong mảng 'options' và 'correct_answer', làm sạch các thẻ <MARK>, <u> và dấu * để nội dung câu hỏi sạch đẹp chuẩn sư phạm.
               - explain: Lời giải chi tiết lý do chọn đáp án này.
               - Mẫu JSON:
                 {{
                   "question_number": 1,
                   "type": "mcq",
                   "group_title": "",
                   "question": "Nội dung câu hỏi...",
                   "options": ["A. Lựa chọn 1", "B. Lựa chọn 2", "C. Lựa chọn 3", "D. Lựa chọn 4"],
                   "correct_answer": "A. Lựa chọn 1",
                   "explain": "Lời giải chi tiết..."
                 }}

            2. PHẦN II: TRẮC NGHIỆM ĐÚNG / SAI (type: "true_false")
               - Mỗi câu gồm 4 ý/mệnh đề độc lập: a), b), c), d) (tiền tố 'a) ', 'b) ', 'c) ', 'd) ' - BẮT BUỘC LÀ CHỮ THƯỜNG).
               - ĐẶC TRƯNG BẮT BUỘC: CHỈ GÁN type: "true_false" cho câu hỏi có các ý/mệnh đề là CHỮ THƯỜNG a), b), c), d). TUYỆT ĐỐI KHÔNG GÁN type: "true_false" cho câu có phương án chữ in hoa A, B, C, D!
               - HỖ TRỢ MA TRẬN MỨC ĐỘ NHẬN THỨC THEO CHUẨN HocNhanhTN:
                 Nếu có tiền tố ma trận như [0, NB], [1, TH], [2, VD], [3, VDC] (hoặc [NB], [TH], [VD], [VDC]) đặt trước hoặc sau ký hiệu a), b), c), d), HÃY BẢO TOÀN NGUYÊN VẸN tiền tố đó trong nội dung mệnh đề (ví dụ: 'a) [0, NB] Mệnh đề a' hoặc 'a) Mệnh đề a'), KHÔNG LÀM MẤT tiền tố và KHÔNG LẶP ký hiệu 'a) a)'.
               - QUY TẮC XÁC ĐỊNH ĐÁP ÁN ĐÚNG/SAI CHUẨN HocNhanhTN:
                 + Cách 1: Căn cứ Bảng đáp án tổng hợp (sau chữ HẾT) hoặc Bảng đáp án chính thức được cung cấp ở trên.
                 + Cách 2: Bảng đáp án riêng đặt ngay dưới từng câu hỏi (cột Đúng / Sai có dấu x, v, 1, ✓; hoặc hàng a, b, c, d với Đ, S).
                 + Cách 3: Nếu cuối mệnh đề có ghi tường minh (Đ)/(Đúng) hoặc (S)/(Sai), BẮT BUỘC ưu tiên đúng theo nhãn chữ (Đ)/(S) đó (tuyệt đối không đổi (S) thành true chỉ vì định dạng màu/thẻ). Nếu không có nhãn chữ, xét gạch chân (thẻ <u>) hoặc highlight/tô màu đỏ/nền (thẻ <MARK>) hoặc dấu * hoặc dấu tick (✓, ✔, ☑) trực tiếp ở ký hiệu HOẶC ở nội dung mệnh đề:
                   * Nếu có ít nhất 1 mệnh đề có dấu hiệu đánh dấu ở trên: mệnh đề có đánh dấu -> ĐÚNG (true), mệnh đề không có đánh dấu -> SAI (false), và is_ai_suggested: false.
                   * Nếu KHÔNG có bảng đáp án và KHÔNG có bất kỳ dấu hiệu đánh dấu nào ở cả 4 mệnh đề -> AI tự giải từng ý a, b, c, d để tạo correct_answer và đặt is_ai_suggested: true, ai_suggestion_note: 'AI đề xuất, cần giáo viên xác nhận'.
               - Trong 'options', làm sạch các thẻ <MARK>, <u> và dấu * để hiển thị chuẩn đẹp.
               - correct_answer: Đối tượng quy định Đúng (true) hoặc Sai (false) cho từng ý:
                 {{"a": true, "b": false, "c": true, "d": false}}
               - explain: Lời giải chi tiết giải thích rõ lý do vì sao từng ý a, b, c, d là Đúng hoặc Sai.
               - Mẫu JSON:
                 {{
                   "question_number": 1,
                   "type": "true_false",
                   "group_title": "PHẦN II. Câu trắc nghiệm đúng sai...",
                   "question": "Nội dung câu hỏi hoặc thông tin dữ liệu...",
                   "options": [
                     "a) Mệnh đề a",
                     "b) Mệnh đề b",
                     "c) Mệnh đề c",
                     "d) Mệnh đề d"
                   ],
                   "correct_answer": {{"a": true, "b": false, "c": true, "d": false}},
                   "explain": "Giải thích vì sao a đúng, b sai, c đúng, d sai..."
                 }}

            3. PHẦN III: TRẮC NGHIỆM TRẢ LỜI NGẮN (type: "short_answer")
               - Câu hỏi tự luận điền kết quả / đáp số ngắn (số nguyên, số thập phân, phân số, tọa độ hoặc từ ngắn).
               - options: BẮT BUỘC là mảng rỗng [].
               - correct_answer: Chuỗi chứa đáp số ngắn chuẩn xác (ví dụ: "12", "-3.5", "1/2", "0.25"). Nếu đề chưa có sẵn đáp án, AI tự tính toán đáp số chính xác và đặt is_ai_suggested: true, ai_suggestion_note: 'AI đề xuất, cần giáo viên xác nhận'.
               - explain: Lời giải chi tiết cách tính ra đáp số đó.
               - LƯU Ý ĐẶC BIỆT: TUYỆT ĐỐI KHÔNG GÁN type: "short_answer" cho các câu có các ý a), b), c), d). Mọi câu có ý a, b, c, d PHẢI LÀ type: "true_false"!
               - Mẫu JSON:
                 {{
                   "question_number": 1,
                   "type": "short_answer",
                   "group_title": "PHẦN III. Câu trắc nghiệm trả lời ngắn...",
                   "question": "Nội dung câu hỏi tính toán...",
                   "options": [],
                   "correct_answer": "12.5",
                   "explain": "Lời giải từng bước tính..."
                 }}

            QUY TẮC BẮT BUỘC VỀ ĐỊNH DẠNG:
            0. NGUYÊN TẮC CỐT LÕI ĐỂ PHÂN BIỆT TRẮC NGHIỆM (mcq) VÀ ĐÚNG SAI (true_false):
               - Lựa chọn là CHỮ IN HOA A, B, C, D -> 100% BẮT BUỘC type: "mcq", options: ["A. ...", "B. ...", "C. ...", "D. ..."], correct_answer: "X. ...". TUYỆT ĐỐI KHÔNG chuyển thành true_false, KHÔNG đổi sang a, b, c, d!
               - Ý/mệnh đề là CHỮ THƯỜNG a), b), c), d) -> 100% BẮT BUỘC type: "true_false", options: ["a) ...", "b) ...", "c) ...", "d) ..."], correct_answer: {{"a": bool, "b": bool, "c": bool, "d": bool}}.
            1. TUYỆT ĐỐI KHÔNG ĐỂ TIỀN TỐ "Câu 1:", "Câu 2:", "1." vào trường "question". Chỉ lấy nội dung câu hỏi thuần túy (ví dụ: "Cho hàm số y = f(x)..." thay vì "Câu 1: Cho hàm số y = f(x)...").
            2. group_title: Chỉ điền khi là tiêu đề mở đầu cho một phần/bài đọc (ví dụ: "PHẦN II. Trắc nghiệm Đúng/Sai"). TUYỆT ĐỐI KHÔNG sao chép lặp lại group_title ở từng câu hỏi đơn lẻ.
            3. DẠNG TRẮC NGHIỆM (mcq): Các phương án trong "options" PHẢI có dạng 'A. [Nội dung]', 'B. [Nội dung]', 'C. [Nội dung]', 'D. [Nội dung]'. "correct_answer" BẮT BUỘC PHẢI KHỚP NGUYÊN VĂN với một trong 4 phương án đó (ví dụ: "A. [Nội dung]"). TUYỆT ĐỐI KHÔNG thêm dấu hoa thị '*' hay thẻ [ĐÚNG] vào options.
            4. DẠNG ĐÚNG/SAI (true_false): Bất kỳ câu nào có 4 mệnh đề a), b), c), d) BẮT BUỘC PHẢI gán type là 'true_false'. Các ý trong "options" PHẢI có dạng 'a) [Nội dung]', 'b) [Nội dung]', 'c) [Nội dung]', 'd) [Nội dung]'. TUYỆT ĐỐI KHÔNG gán type là 'short_answer' và KHÔNG để options rỗng! TUYỆT ĐỐI KHÔNG ghi kết quả [ĐÚNG], [SAI], (Đúng), (Sai) vào nội dung phương án. Kết quả Đúng/Sai phải được thể hiện trong object "correct_answer": {{"a": true, "b": false, "c": true, "d": false}}.
            5. DẠNG TRẢ LỜI NGẮN (short_answer): CHỈ DÀNH CHO câu tính ra 1 đáp số. "options" BẮT BUỘC là mảng rỗng []. "correct_answer" là chuỗi đáp số ngắn (ví dụ: "12", "-3.5"). TUYỆT ĐỐI KHÔNG dùng cho câu có các ý a, b, c, d.
            6. CHỈ SỐ DƯỚI & CÔNG THỨC HÓA HỌC: Giữ nguyên thẻ <sub> và <sup>, TUYỆT ĐỐI KHÔNG viết thành CH_2, CO_2, H_2O. Phải viết là CH<sub>2</sub>, CO<sub>2</sub>, H<sub>2</sub>O hoặc \\(\text{{CH}}_2\\).
            7. CÔNG THỨC TOÁN LATEX: Mọi biểu thức toán học phải bọc trong \\( và \\).
            8. TUYỆT ĐỐI KHÔNG ĐƯỢC XÓA BỎ các mã bọc code {{{{HNTN_IMG_X}}}}. Phải sao chép NGUYÊN XI, ĐÚNG TỪNG KÝ TỰ các mã {{{{HNTN_IMG_X}}}} vào đúng câu hỏi hoặc đáp án chứa nó, KHÔNG ĐƯỢC nhân đôi sang câu hỏi liền kề (câu trên hoặc câu dưới) trừ khi đề nêu rõ dùng chung hình, không sửa thành Hình X hay [Hình X], và không sửa đổi chữ 'hình 5', 'hình 5.3' có sẵn trong đề.
            9. Chỉ trả về duy nhất mảng JSON [...] không có văn bản giải thích nào khác ngoài JSON.{img_strict_rule}

            Văn bản:
            {chunk}
            """

        from services.ai_orchestrator import call_ai_for_task

        for attempt in range(2):
            if abort_event.is_set():
                return None
            try:
                response = await call_ai_for_task(
                    task_type="mcq_extract",
                    prompt=prompt,
                    api_keys=chunk_keys,
                    system_instruction=system_instruction,
                    thinking_budget=0
                )

                raw_text = response.text
                # Khôi phục lại placeholder ảnh mà AI có thể đã viết sai
                raw_text = restore_image_placeholders(raw_text)
                fixed_raw = fix_json_latex_escapes(raw_text)
                parsed_json = None

                if json_repair is not None:
                    try:
                        parsed_json = json_repair.loads(fixed_raw)
                    except Exception:
                        try:
                            parsed_json = json_repair.loads(raw_text)
                        except Exception:
                            pass

                if parsed_json is None:
                    match = re.search(r'\[\s*\{.*\}\s*\]', fixed_raw, re.DOTALL)
                    json_text = match.group(0) if match else fixed_raw
                    try:
                        parsed_json = json.loads(json_text, strict=False)
                    except Exception:
                        pass

                # Nếu AI trả về bọc trong Object {"questions": [...]}, tự động trích xuất danh sách
                if isinstance(parsed_json, dict):
                    for k in ["questions", "data", "quiz", "result", "items", "cau_hoi", "list"]:
                        if isinstance(parsed_json.get(k), list):
                            parsed_json = parsed_json[k]
                            break
                    else:
                        if "question" in parsed_json:
                            parsed_json = [parsed_json]
                        else:
                            parsed_json = []

                if isinstance(parsed_json, list) and len(parsed_json) > 0:
                    norm_questions = [normalize_question_data(q) for q in parsed_json if isinstance(q, dict)]
                    if norm_questions:
                        return reinject_missing_image_placeholders(chunk, norm_questions)
                logger.warning(f"Chunk {idx + 1} (lần {attempt + 1}) trả về JSON rỗng hoặc không hợp lệ.")
            except Exception as e:
                last_chunk_error = e
                logger.warning(f"Lỗi khi xử lý chunk {idx + 1} (lần {attempt + 1}): {e}")
                err_str = str(e).lower()
                is_fatal = isinstance(e, GeminiAPIException) or any(k in err_str for k in ["429", "quota", "invalid", "not valid", "no api key", "chưa cấu hình", "tất cả các key"])
                if is_fatal:
                    abort_event.set()
                    return None

        if not abort_event.is_set() and re.search(r'(?:Câu|Bài|Question)\s*\d+', chunk, re.IGNORECASE):
            try:
                from core.text_parser import extract_questions_from_text_bulletproof
                fallback_qs = extract_questions_from_text_bulletproof(chunk)
                if fallback_qs:
                    logger.info(f"Chunk {idx + 1} tự động cứu hộ bằng Regex nội bộ ({len(fallback_qs)} câu).")
                    return [normalize_question_data(q, use_ai=False) for q in fallback_qs]
            except Exception as fb_err:
                logger.warning(f"Fallback chunk {idx + 1} thất bại: {fb_err}")
        return None

    # Thiết lập Multi-Key Worker Pool song song:
    # 1 key: 2 luồng, 2 keys: 4 luồng, 3 keys: 6 luồng, >= 4 keys: tối đa 8 luồng
    max_concurrency = max(2, min(num_keys * 2, 8))
    worker_semaphore = asyncio.Semaphore(max_concurrency)
    abort_event = asyncio.Event()
    completed_chunks = 0
    total_valid_chunks = sum(1 for c in chunks if c.strip()) or 1

    async def sem_process_chunk(idx: int, chunk: str, chunk_keys: List[str]):
        if abort_event.is_set():
            return (idx, None)
        async with worker_semaphore:
            if abort_event.is_set():
                return (idx, None)

            if active_tasks is not None and task_id and task_id in active_tasks:
                worker_no = (idx % num_keys) + 1
                active_tasks[task_id]["message"] = f"AI Worker #{worker_no} đang bóc tách phần {idx + 1}/{len(chunks)}..."

            res = await process_chunk(idx, chunk, chunk_keys)
            if res is not None and task_id and not abort_event.is_set():
                nonlocal completed_chunks
                completed_chunks += 1
                try:
                    from core.state import active_tasks as g_tasks
                    if task_id in g_tasks:
                        pct = min(85, round(35 + (completed_chunks / total_valid_chunks * 45)))
                        g_tasks[task_id]["progress"] = pct
                        g_tasks[task_id]["message"] = f"AI đã hoàn thành {completed_chunks}/{total_valid_chunks} phần ({pct}%)..."
                except Exception:
                    pass
            return (idx, res)

    # Phân phối đều các phần cho từng API Key theo mô hình Round-Robin kết hợp Fallback
    tasks = []
    for idx, chunk in enumerate(chunks):
        if not chunk.strip():
            continue
        if valid_keys:
            primary_k_idx = idx % len(valid_keys)
            # Key chính được thử trước, các key còn lại làm fallback nếu key chính hết quota
            rotated_keys = [valid_keys[(primary_k_idx + offset) % len(valid_keys)] for offset in range(len(valid_keys))]
        else:
            rotated_keys = []
        tasks.append(sem_process_chunk(idx, chunk, rotated_keys))

    raw_results = await asyncio.gather(*tasks)

    # RÁP LẠI TOÀN BỘ ĐỀ THI THEO ĐÚNG THỨ TỰ BAN ĐẦU (sắp xếp theo chunk index idx)
    sorted_results = sorted(raw_results, key=lambda x: x[0])
    for idx, chunk_res in sorted_results:
        if chunk_res:
            all_extracted_data.extend(chunk_res)

    if not all_extracted_data and any(c.strip() for c in chunks):
        if isinstance(last_chunk_error, CloudflareAIException):
            raise GeminiAPIException(last_chunk_error.diagnostic)
        diag = diagnose_gemini_error(last_chunk_error or Exception("AI không thể trích xuất bất kỳ câu hỏi nào từ tài liệu."), keys_tried=valid_keys)
        raise GeminiAPIException(diag)

    # Áp đặt lại Bảng đáp án chuẩn (Source of Truth) lên toàn bộ dữ liệu bóc tách
    if answer_key and hasattr(answer_key, 'get_answer'):
        from core.answer_key_extractor import reconcile_quiz_with_answer_key
        all_extracted_data = reconcile_quiz_with_answer_key(all_extracted_data, answer_key)



    return all_extracted_data



def apply_image_mapping_to_data(data, mapping):

    """Thay thế các placeholder ảnh {{HNTN_IMG_X}} (hoặc [IMG_X] cũ) thành thẻ img HTML trong toàn bộ dữ liệu câu hỏi."""

    return replace_image_placeholders(data, mapping)



async def generate_mcq_from_pdf(

    pdf_path: str,

    api_keys: List[str],

    task_id: str = None,

    active_tasks: dict = None

) -> List[Dict[str, Any]]:

    """Dùng PyMuPDF bóc tách text và trích xuất hình ảnh chính xác sau đó đưa cho AI xử lý."""

    if not api_keys:

        raise Exception("Hệ thống chưa được cấu hình API Key.")

        

    if fitz is None:

        raise Exception("Thư viện PyMuPDF chưa được cài đặt.")

        

    from core.image_converter import process_image_blob
    from services.r2_service import upload_image_to_r2



    doc = fitz.open(pdf_path)

    full_text_parts = []

    image_mapping = {}

    img_counter = 0



    for page in doc:

        page_items = []
        text_boxes = []

        # 1. Khối văn bản

        blocks = page.get_text("blocks")

        for b in blocks:

            txt = b[4].strip()

            if txt:
                safe_b_txt = re.sub(r'&(?=(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);)', '&amp;', b[4]).replace('<', '&lt;').replace('>', '&gt;')
                page_items.append((b[1], b[0], 'text', safe_b_txt))
                text_boxes.append((b[1], b[0], b[3], b[2], txt))

        # 2. Khối hình ảnh

        seen_xrefs = set()

        for img_info in page.get_images(full=True):

            xref = img_info[0]
            if xref in seen_xrefs:
                continue
            seen_xrefs.add(xref)

            width, height = img_info[2], img_info[3]

            if width < 30 or height < 30:

                continue

            rects = page.get_image_rects(xref)

            if not rects:

                continue

            unique_rects = []
            seen_rect_keys = set()
            for r in rects:
                rect_key = (round(r.y0, 1), round(r.x0, 1), round(r.y1, 1), round(r.x1, 1))
                if rect_key not in seen_rect_keys:
                    seen_rect_keys.add(rect_key)
                    unique_rects.append(r)

            try:

                extracted = doc.extract_image(xref)

                if not extracted or not extracted.get('image'):

                    continue

                raw_bytes = extracted['image']

                raw_ext = extracted.get('ext', 'png').lower()

                mime = f"image/{raw_ext}" if raw_ext != 'jpg' else "image/jpeg"

                processed_bytes, processed_mime = process_image_blob(raw_bytes, mime)

                img_url = upload_image_to_r2(processed_bytes, mime_type=processed_mime)

                if img_url:

                    img_counter += 1

                    ph = make_image_placeholder(img_counter)

                    image_mapping[ph] = f"<img src='{img_url}' class='quiz-image' style='max-width: 100%; height: auto; margin: 8px 0;' />"

                    for r in unique_rects:
                        sort_y = r.y0
                        r_h = max(1.0, r.y1 - r.y0)
                        for b_y0, b_x0, b_y1, _, b_txt in text_boxes:
                            if (
                                0 < (b_y0 - r.y0) <= 25
                                and r.x0 > b_x0 + 40
                                and re.match(r'^\s*(?:Câu\s*hỏi|Câu|Bài|Question|Q)\s*\d+|\s*\d+[\.\:\)]', b_txt, re.IGNORECASE)
                            ):
                                overlap = min(r.y1, b_y1) - max(r.y0, b_y0)
                                if overlap >= 0.5 * r_h:
                                    sort_y = b_y0 + 0.01
                                    break
                        page_items.append((sort_y, r.x0, 'image', f"\n{ph}\n"))

            except Exception as e:

                print(f"[CẢNH BÁO] Lỗi trích xuất ảnh PDF xref {xref}: {e}")



        page_items.sort(key=lambda x: (x[0], x[1]))

        page_text = "\n".join(item[3] for item in page_items)

        full_text_parts.append(page_text)



    doc.close()

    pdf_text = "\n\n".join(full_text_parts)



    extracted_data = await generate_mcq_with_gemini(pdf_text, api_keys, task_id, active_tasks)

    if image_mapping and extracted_data:

        extracted_data = apply_image_mapping_to_data(extracted_data, image_mapping)

        

    return extracted_data





async def process_pdf_with_ocr(
    pdf_path: str,
    api_keys: List[str],
    task_id: Optional[str] = None,
    active_tasks: Optional[dict] = None
) -> List[Dict[str, Any]]:
    """
    OCR chuyên sâu cho PDF scan / tài liệu chụp ảnh.
    Chuyển đổi từng trang thành ảnh chất lượng cao và dùng Gemini Multimodal để bóc tách câu hỏi,
    công thức LaTeX và hình vẽ.
    """
    valid_keys = []
    seen_keys = set()
    for k in (api_keys or []):
        if k and isinstance(k, str) and k.strip() and k.strip() not in seen_keys:
            seen_keys.add(k.strip())
            valid_keys.append(k.strip())

    cf_cfg = load_cloudflare_ai_config()
    if not valid_keys and not cf_cfg.is_configured:
        diag = diagnose_gemini_error(Exception("Chưa cấu hình API Key"), keys_tried=[])
        raise GeminiAPIException(diag)

    num_keys = max(1, len(valid_keys))

    if fitz is None:
        raise Exception("Thư viện PyMuPDF chưa được cài đặt để đọc PDF.")

    if active_tasks is None:
        try:
            from core.state import active_tasks as global_active_tasks
            active_tasks = global_active_tasks
        except ImportError:
            pass

    doc = fitz.open(pdf_path)
    total_pages = len(doc)
    pages_bytes = []
    for page_idx in range(total_pages):
        page = doc[page_idx]
        pix = page.get_pixmap(dpi=180)
        pages_bytes.append((page_idx, pix.tobytes("jpeg")))
    doc.close()

    system_instruction = (
        "Bạn là chuyên gia OCR tài liệu đề thi trắc nghiệm Việt Nam chuẩn xác nhất.\n"
        "Nhiệm vụ: Đọc ảnh trang đề thi chụp/scan và bóc tách CHÍNH XÁC toàn bộ câu hỏi theo chuẩn GDPT 2018 (mcq, true_false, short_answer).\n"
        "Quy tắc sống còn:\n"
        "1. Nhận diện trung thực mọi chữ, số, công thức toán/hóa học, bảng biểu từ ảnh.\n"
        "2. Biểu thức toán BẮT BUỘC đặt trong \\( và \\). Công thức hóa học / chỉ số dưới dùng thẻ HTML <sub> và <sup> (vd: H<sub>2</sub>SO<sub>4</sub>, Fe<sup>3+</sup>). "
        "Riêng đề Tin học có thẻ HTML (<b>, <p>, <table>, <a>, <br>, <img>...): BẮT BUỘC escape thành &lt;b&gt;, &lt;p&gt;, &lt;table&gt;... hoặc bọc <code>&lt;...&gt;</code>, KHÔNG xuất thẻ HTML thô.\n"
        "3. ĐÁP ÁN: Nếu đề có dấu hiệu đáp án của giáo viên (khoanh tròn, gạch chân, tô màu, dấu tick, dấu *, nhãn [ĐÚNG]/(Đúng)/(Sai), dòng 'Đáp án:', hoặc bảng đáp án): "
        "hãy gán đúng đáp án đó và đặt is_ai_suggested: false, ai_suggestion_note: \"\".\n"
        "Nếu câu hỏi KHÔNG có bất kỳ dấu hiệu đáp án nào trong ảnh: AI HÃY TỰ GIẢI ĐỂ TẠO ĐÁP ÁN ĐÚNG KÈM LỜI GIẢI ('explain'), "
        "và BẮT BUỘC đặt is_ai_suggested: true, ai_suggestion_note: 'AI đề xuất, cần giáo viên xác nhận'.\n"
        "4. Định dạng trả về: DUY NHẤT một JSON array [...] gồm các câu hỏi của trang này."
    )

    max_concurrency = max(2, min(num_keys * 2, 8))
    worker_semaphore = asyncio.Semaphore(max_concurrency)
    completed_pages = 0

    async def ocr_single_page(page_idx: int, img_bytes: bytes, page_keys: List[str]):
        page_num = page_idx + 1
        async with worker_semaphore:
            if active_tasks and task_id and task_id in active_tasks:
                worker_no = (page_idx % num_keys) + 1
                active_tasks[task_id]["message"] = f"AI Worker #{worker_no} đang OCR trang scan {page_num}/{total_pages}..."

            from google.genai import types
            image_part = types.Part.from_bytes(data=img_bytes, mime_type="image/jpeg")
            prompt_text = f"""
            Trang đề thi số {page_num}/{total_pages}. Hãy nhận diện toàn bộ câu hỏi và trích xuất thành mảng JSON (nếu câu nào chưa có đáp án đánh dấu sẵn thì tự giải để đề xuất correct_answer kèm explain và đặt is_ai_suggested: true):
            [
              {{
                "question_number": {page_num},
                "type": "mcq",
                "group_title": "",
                "question": "Nội dung câu hỏi...",
                "options": ["A. ...", "B. ...", "C. ...", "D. ..."],
                "correct_answer": "A. ...",
                "explain": "Lời giải chi tiết...",
                "is_ai_suggested": true,
                "ai_suggestion_note": "AI đề xuất, cần giáo viên xác nhận"
              }}
            ]
            """
            multimodal_contents = [image_part, prompt_text]

            try:
                response = await call_gemini_with_fallback(
                    prompt=multimodal_contents,
                    api_keys=page_keys,
                    system_instruction=system_instruction,
                    thinking_budget=0
                )

                raw_text = response.text
                fixed_raw = fix_json_latex_escapes(raw_text)
                parsed_page = None

                if json_repair is not None:
                    try:
                        parsed_page = json_repair.loads(fixed_raw)
                    except Exception:
                        try:
                            parsed_page = json_repair.loads(raw_text)
                        except Exception:
                            pass

                if parsed_page is None:
                    match = re.search(r'\[\s*\{.*\}\s*\]', fixed_raw, re.DOTALL)
                    json_text = match.group(0) if match else fixed_raw
                    try:
                        parsed_page = json.loads(json_text, strict=False)
                    except Exception:
                        pass

                if isinstance(parsed_page, dict):
                    for k in ["questions", "data", "quiz", "result", "items", "cau_hoi", "list"]:
                        if isinstance(parsed_page.get(k), list):
                            parsed_page = parsed_page[k]
                            break
                    else:
                        if "question" in parsed_page:
                            parsed_page = [parsed_page]
                        else:
                            parsed_page = []

                page_questions = []
                if isinstance(parsed_page, list):
                    for q in parsed_page:
                        if isinstance(q, dict):
                            norm_q = normalize_question_data(q)
                            page_questions.append(norm_q)

                nonlocal completed_pages
                completed_pages += 1
                if active_tasks and task_id and task_id in active_tasks:
                    pct = min(85, round(20 + (completed_pages / total_pages * 65)))
                    active_tasks[task_id]["progress"] = pct
                    active_tasks[task_id]["message"] = f"Đã OCR xong {completed_pages}/{total_pages} trang ({pct}%)..."

                return (page_idx, page_questions)
            except Exception as page_err:
                logger.warning(f"[CẢNH BÁO] OCR trang {page_num} gặp lỗi: {page_err}")
                return (page_idx, [])

    page_tasks = []
    for page_idx, img_b in pages_bytes:
        primary_k_idx = page_idx % num_keys
        page_keys = [valid_keys[(primary_k_idx + off) % num_keys] for off in range(num_keys)]
        page_tasks.append(ocr_single_page(page_idx, img_b, page_keys))

    page_results = await asyncio.gather(*page_tasks)
    sorted_page_results = sorted(page_results, key=lambda x: x[0])

    all_extracted_questions = []
    for p_idx, q_list in sorted_page_results:
        all_extracted_questions.extend(q_list)

    if not all_extracted_questions:
        raise Exception("Không thể nhận diện câu hỏi từ tài liệu PDF scan / ảnh.")

    return all_extracted_questions


async def process_image_with_ocr(
    image_bytes: bytes,
    api_keys: List[str],
    mime_type: str = "image/jpeg",
    task_id: Optional[str] = None
) -> List[Dict[str, Any]]:
    """OCR xử lý trực tiếp 1 ảnh chụp đề thi (.png, .jpg, .webp)."""
    from google.genai import types
    image_part = types.Part.from_bytes(data=image_bytes, mime_type=mime_type)
    prompt_text = """
    Hãy đọc kỹ ảnh chụp đề thi này và bóc tách toàn bộ câu hỏi trắc nghiệm thành danh sách JSON chuẩn.
    Nếu đề đã có đáp án đánh dấu sẵn thì giữ nguyên và đặt is_ai_suggested: false.
    Nếu câu hỏi chưa có đáp án đánh dấu sẵn, hãy tự giải để tạo correct_answer kèm lời giải ('explain') và gán is_ai_suggested: true, ai_suggestion_note: 'AI đề xuất, cần giáo viên xác nhận'.
    Trả về DUY NHẤT một mảng JSON các câu hỏi.
    """
    system_instruction = (
        "Bạn là chuyên gia OCR tài liệu sư phạm đề thi trắc nghiệm Việt Nam. "
        "Nhận diện chính xác chữ, ký hiệu, công thức LaTeX \\( ... \\), chỉ số dưới HTML <sub>, <sup>. "
        "Chuẩn hóa 3 dạng câu hỏi GDPT 2018 (mcq, true_false, short_answer). "
        "Riêng đề Tin học có thẻ HTML (<b>, <p>, <table>, <a>, <br>...): BẮT BUỘC escape thành &lt;b&gt;, &lt;p&gt;... hoặc bọc <code>&lt;...&gt;</code>. "
        "Gợi ý đáp án kèm lời giải nếu đề chưa có đáp án và đánh dấu is_ai_suggested: true."
    )
    response = await call_gemini_with_fallback(
        prompt=[image_part, prompt_text],
        api_keys=api_keys,
        system_instruction=system_instruction,
        thinking_budget=0
    )
    raw_text = response.text
    fixed_raw = fix_json_latex_escapes(raw_text)
    parsed = None
    if json_repair is not None:
        try:
            parsed = json_repair.loads(fixed_raw)
        except Exception:
            pass
    if parsed is None:
        match = re.search(r'\[\s*\{.*\}\s*\]', fixed_raw, re.DOTALL)
        json_text = match.group(0) if match else fixed_raw
        try:
            parsed = json.loads(json_text, strict=False)
        except Exception:
            pass
    if isinstance(parsed, dict):
        for k in ["questions", "data", "quiz", "result", "items"]:
            if isinstance(parsed.get(k), list):
                parsed = parsed[k]
                break
        else:
            parsed = [parsed] if "question" in parsed else []
    if isinstance(parsed, list):
        return [normalize_question_data(q) for q in parsed if isinstance(q, dict)]
    return []


def compact_quiz_for_ai_prompt(
    quiz_data: List[Dict[str, Any]],
    include_answers: bool = True,
    include_explain: bool = True,
    indices: Optional[List[int]] = None,
) -> List[Dict[str, Any]]:
    """
    Rút gọn dữ liệu câu hỏi trước khi gửi vào prompt Gemini:
    - Loại bỏ Base64 image data URIs (thay bằng placeholder ngắn) và metadata UI thừa.
    - Chuẩn hóa loại câu hỏi qua resolve_question_type.
    - Không làm thay đổi (mutate) danh sách câu hỏi gốc.
    """
    from app.utils.helpers import resolve_question_type

    compacted = []
    target_pairs = (
        [(idx, quiz_data[idx]) for idx in indices if 0 <= idx < len(quiz_data)]
        if indices is not None
        else list(enumerate(quiz_data or []))
    )

    for idx, q in target_pairs:
        if not isinstance(q, dict):
            continue
        q_type = resolve_question_type(q)
        item: Dict[str, Any] = {
            "index": idx,
            "type": q_type,
            "question": q.get("question", ""),
        }
        opts = q.get("options")
        if isinstance(opts, list) and len(opts) > 0:
            item["options"] = opts
        if q.get("group_title"):
            item["group_title"] = q.get("group_title")
        if q.get("passage"):
            item["passage"] = q.get("passage")
        img = q.get("image")
        if img:
            img_str = str(img)
            item["image"] = "[CÓ_HÌNH_ẢNH]" if (img_str.startswith("data:") or len(img_str) > 300) else img_str
        if include_answers and q.get("correct_answer") not in (None, ""):
            item["correct_answer"] = q.get("correct_answer")
        if include_explain and q.get("explain"):
            item["explain"] = q.get("explain")
        compacted.append(item)

    return compacted


def _parse_cross_check_batch_response(raw_text: str) -> List[Dict[str, Any]]:
    """Phân tích JSON phản hồi từ AI kiểm tra chéo thành danh sách phần tử."""
    fixed_raw = fix_json_latex_escapes(raw_text)
    batch_list = None
    if json_repair is not None:
        try:
            batch_list = json_repair.loads(fixed_raw)
        except Exception:
            pass
    if batch_list is None:
        m = re.search(r'\[.*\]', fixed_raw, re.DOTALL)
        if m:
            try:
                batch_list = json.loads(m.group(0), strict=False)
            except Exception:
                pass

    if isinstance(batch_list, dict):
        for k in ["results", "data", "solutions", "answers"]:
            if isinstance(batch_list.get(k), list):
                batch_list = batch_list[k]
                break

    if isinstance(batch_list, list):
        return [item for item in batch_list if isinstance(item, dict)]
    return []


def _index_solved_items(solved_list: List[Dict[str, Any]], total_questions: int) -> Dict[int, Dict[str, Any]]:
    """Lập chỉ mục danh sách kết quả AI giải theo 0-based index (tự đồng bộ nếu AI trả về 1-based)."""
    solved_map: Dict[int, Dict[str, Any]] = {}
    for item in solved_list:
        if not isinstance(item, dict):
            continue
        idx_val = item.get("index")
        if idx_val is None:
            idx_val = item.get("question_index") or item.get("id") or item.get("cau")
        if idx_val is not None:
            try:
                num_match = re.search(r'\d+', str(idx_val))
                if num_match:
                    parsed_idx = int(num_match.group(0))
                    solved_map[parsed_idx] = item
            except Exception:
                pass

    if solved_map and 0 not in solved_map and total_questions in solved_map:
        solved_map = {k - 1: v for k, v in solved_map.items()}
    return solved_map


def _extract_ai_answer_and_explain(ai_item: Optional[Dict[str, Any]]) -> tuple:
    """Trích xuất cặp (đáp_án, lời_giải) từ một phần tử kết quả kiểm tra chéo."""
    if not isinstance(ai_item, dict):
        return None, ""
    ai_ans = (
        ai_item.get("ai_solved_answer")
        or ai_item.get("ai_answer")
        or ai_item.get("answer")
        or ai_item.get("correct_answer")
        or ai_item.get("solution")
        or ai_item.get("dap_an")
    )
    ai_explain = (
        ai_item.get("explain")
        or ai_item.get("explanation")
        or ai_item.get("reason")
        or ai_item.get("loi_giai")
        or ""
    )
    return ai_ans, ai_explain


def _evaluate_ai_mismatch(
    q_copy: Dict[str, Any],
    q_type: str,
    teacher_ca: Any,
    ai_ans: Any,
    evaluate_mcq_answer,
    evaluate_short_answer,
    evaluate_true_false_answer,
) -> bool:
    """So sánh đáp án giáo viên và đáp án AI bằng bộ chấm chuẩn hóa."""
    if ai_ans is None:
        return False
    if q_type == "mcq":
        t_str = str(teacher_ca or "").strip()
        a_str = str(ai_ans or "").strip()
        if t_str and a_str:
            options = q_copy.get("options")
            a_clean = re.sub(
                r"^(?:đáp\s*án(?:\s*đúng)?|chọn|kết\s*quả|answer|dap\s*an)\s*[:\-]?\s*",
                "",
                a_str,
                flags=re.IGNORECASE,
            ).strip() or a_str

            if evaluate_mcq_answer(a_clean, t_str, options):
                return False

            import html as _html
            from app.utils.helpers import normalize_formula_text

            re_only_letter = r"^\*?\s*([A-Fa-f])[\.\:\)]?\s*$"
            re_prefix = r"^\*?\s*([A-Fa-f])(?:[\.\:\)]\s*|\s+)"

            def _extract_norm(val_str: str) -> tuple:
                raw = val_str.strip()
                if raw.isdigit() and isinstance(options, list):
                    idx = int(raw)
                    if 0 <= idx < len(options):
                        raw = str(options[idx]).strip()
                norm = normalize_formula_text(_html.unescape(raw)).strip()
                m_only = re.match(re_only_letter, norm)
                if m_only:
                    ch = m_only.group(1).upper()
                    content = ""
                    if isinstance(options, list):
                        idx = ord(ch) - ord("A")
                        if 0 <= idx < len(options):
                            opt_norm = normalize_formula_text(_html.unescape(str(options[idx]).strip())).strip()
                            m_op = re.match(re_prefix, opt_norm)
                            content = (opt_norm[m_op.end():] if m_op else opt_norm).strip().lower()
                    return ch, content
                m_p = re.match(re_prefix, norm)
                if m_p:
                    return m_p.group(1).upper(), norm[m_p.end():].strip().lower()
                return None, norm.strip().lower()

            a_char, a_norm = _extract_norm(a_clean)
            t_char, t_norm = _extract_norm(t_str)
            a_cmp = a_norm.rstrip(".;, ")
            t_cmp = t_norm.rstrip(".;, ")

            if a_cmp and t_cmp and a_cmp == t_cmp:
                return False

            if a_char and t_char and a_char == t_char:
                a_no_caret = a_norm.replace("^", "").rstrip(".;, ")
                t_no_caret = t_norm.replace("^", "").rstrip(".;, ")
                if a_no_caret and t_no_caret and a_no_caret == t_no_caret:
                    matches_other_option = False
                    if isinstance(options, list) and a_cmp != t_cmp:
                        for idx, opt in enumerate(options):
                            if chr(65 + idx) == t_char:
                                continue
                            _, opt_norm = _extract_norm(str(opt))
                            if opt_norm.rstrip(".;, ") == a_cmp:
                                matches_other_option = True
                                break
                    if not matches_other_option:
                        return False

            return True
        return False
    if q_type == "true_false":
        t_tf = parse_tf_answer(teacher_ca)
        a_tf = parse_tf_answer(ai_ans)
        if t_tf and a_tf:
            is_same, _ = evaluate_true_false_answer(a_tf, t_tf)
            return not is_same
        return False
    t_str = str(teacher_ca or "").strip()
    a_str = str(ai_ans or "").strip()
    if t_str and a_str:
        if evaluate_short_answer(a_str, t_str):
            return False
        a_trimmed = a_str.rstrip(". ")
        t_trimmed = t_str.rstrip(". ")
        if (a_trimmed != a_str or t_trimmed != t_str) and a_trimmed and t_trimmed:
            if evaluate_short_answer(a_trimmed, t_trimmed):
                return False
        return True
    return False


async def cross_check_answers(
    quiz_data: List[Dict[str, Any]],
    api_keys: List[str],
    mode: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Kiểm tra chéo đáp án độc lập:
    AI tự giải lại từng câu hỏi mà KHÔNG nhìn vào đáp án của giáo viên,
    sau đó so sánh và phát hiện những câu có đáp án lệch nhau để cảnh báo giáo viên rà soát.
    Hỗ trợ chế độ 'independent' (ưu tiên Cloudflare, fallback Gemini) và 'dual' (chạy song song 2 AI).
    """
    from services.ai_orchestrator import call_ai_for_task, get_cross_check_mode

    effective_mode = get_cross_check_mode(mode)
    if not quiz_data:
        return {
            "status": "success",
            "total_checked": 0,
            "mismatch_count": 0,
            "mismatches": [],
            "data": quiz_data,
            "ai_providers_used": [],
            "cross_check_mode": effective_mode,
        }

    valid_keys = []
    seen_keys = set()
    for k in (api_keys or []):
        if k and isinstance(k, str) and k.strip() and k.strip() not in seen_keys:
            seen_keys.add(k.strip())
            valid_keys.append(k.strip())

    cf_cfg = load_cloudflare_ai_config()
    if not valid_keys and not cf_cfg.is_configured:
        return {"status": "error", "message": "Chưa cấu hình API Key"}

    num_keys = max(1, len(valid_keys))

    from app.utils.helpers import (
        evaluate_mcq_answer,
        evaluate_short_answer,
        evaluate_true_false_answer,
        resolve_question_type,
    )

    # Chuẩn bị dữ liệu gọn nhẹ chỉ chứa câu hỏi và phương án (bỏ qua câu tự luận mở)
    compacted_all = compact_quiz_for_ai_prompt(quiz_data, include_answers=False, include_explain=False)
    blind_questions = [item for item in compacted_all if item.get("type") != "essay"]

    if not blind_questions:
        cleaned = []
        for orig_q in quiz_data:
            q_copy = dict(orig_q)
            q_copy["has_cross_check_warning"] = False
            q_copy["cross_check_info"] = None
            cleaned.append(q_copy)
        return {
            "status": "success",
            "total_checked": len(quiz_data),
            "total_questions": len(quiz_data),
            "mismatch_count": 0,
            "mismatches_found": 0,
            "mismatches": [],
            "quiz_data": cleaned,
            "data": cleaned,
            "ai_providers_used": [],
            "cross_check_mode": effective_mode,
        }

    system_instruction = (
        "Bạn là Giám khảo Khảo thí Độc lập và Chuyên gia Giải đề cấp cao. "
        "Nhiệm vụ của bạn là GIẢI ĐỘC LẬP VÀ TUYỆT ĐỐI CHÍNH XÁC từng câu hỏi được giao. "
        "Hãy tính toán, suy luận logic, sư phạm để đưa ra đáp án chuẩn nhất. "
        "Đối với câu mcq: chọn đúng chữ cái A, B, C, D (ví dụ 'A. ...'). "
        "Đối với câu true_false: xác định đúng/sai cho từng ý a, b, c, d: {'a': bool, 'b': bool, 'c': bool, 'd': bool}. "
        "Đối với câu short_answer: điền đáp số ngắn. "
        "Trả về DUY NHẤT một mảng JSON các kết quả giải: "
        "[{\"index\": 0, \"ai_solved_answer\": \"...\", \"explain\": \"...\"}]"
    )

    # Chia thành các batch tối đa 15 câu để tránh chạm giới hạn output tokens
    batch_size = 15
    batches = [blind_questions[i:i + batch_size] for i in range(0, len(blind_questions), batch_size)]

    cf_blocked, _ = cloudflare_quota_guard.is_blocked()
    can_dual = effective_mode == "dual" and bool(valid_keys) and cf_cfg.is_configured and not cf_blocked

    providers_used = set()
    mismatches = []
    updated_quiz_data = []

    if can_dual:
        import services.cloudflare_ai_service as cf_service_mod

        async def solve_dual_batch(b_idx: int, b_questions: list, b_keys: List[str]):
            prompt = f"""
            Hãy giải độc lập danh sách {len(b_questions)} câu hỏi sau và cung cấp đáp án đúng cùng lời giải:
            {json.dumps(b_questions, ensure_ascii=False)}
            """
            cf_task = cf_service_mod.call_cloudflare_ai(
                prompt=prompt,
                system_instruction=system_instruction,
                config=cf_cfg,
            )
            gem_task = call_gemini_with_fallback(
                prompt=prompt,
                api_keys=b_keys,
                system_instruction=system_instruction,
                thinking_budget=0,
            )
            cf_res, gem_res = await asyncio.gather(cf_task, gem_task, return_exceptions=True)

            cf_items = []
            gem_items = []
            cf_err = None
            gem_err = None

            if isinstance(cf_res, Exception):
                cf_err = cf_res
                logger.warning(f"Lỗi Cloudflare khi kiểm tra chéo song song batch {b_idx + 1}: {cf_res}")
            else:
                cf_items = _parse_cross_check_batch_response(getattr(cf_res, "text", "") or "")

            if isinstance(gem_res, Exception):
                gem_err = gem_res
                logger.warning(f"Lỗi Gemini khi kiểm tra chéo song song batch {b_idx + 1}: {gem_res}")
            else:
                gem_items = _parse_cross_check_batch_response(getattr(gem_res, "text", "") or "")

            return {
                "cf_items": cf_items,
                "gem_items": gem_items,
                "cf_err": cf_err,
                "gem_err": gem_err,
            }

        dual_tasks = []
        for b_idx, b_q in enumerate(batches):
            b_keys = [valid_keys[(b_idx + off) % num_keys] for off in range(num_keys)]
            dual_tasks.append(solve_dual_batch(b_idx, b_q, b_keys))

        dual_results = await asyncio.gather(*dual_tasks)
        if dual_results and all(
            dr["cf_err"] is not None and dr["gem_err"] is not None for dr in dual_results
        ):
            raise (dual_results[0]["gem_err"] or dual_results[0]["cf_err"])

        cf_solved_list = []
        gem_solved_list = []
        for dr in dual_results:
            if dr["cf_err"] is None:
                providers_used.add("cloudflare")
                cf_solved_list.extend(dr["cf_items"])
            if dr["gem_err"] is None:
                providers_used.add("gemini")
                gem_solved_list.extend(dr["gem_items"])

        cf_map = _index_solved_items(cf_solved_list, len(quiz_data))
        gem_map = _index_solved_items(gem_solved_list, len(quiz_data))

        for idx, orig_q in enumerate(quiz_data):
            q_copy = dict(orig_q)
            teacher_ca = q_copy.get("correct_answer")
            q_type = resolve_question_type(q_copy)

            if q_type != "essay" and (idx in cf_map or idx in gem_map):
                cf_ans, cf_explain = _extract_ai_answer_and_explain(cf_map.get(idx))
                gem_ans, gem_explain = _extract_ai_answer_and_explain(gem_map.get(idx))

                cf_diff = _evaluate_ai_mismatch(
                    q_copy, q_type, teacher_ca, cf_ans,
                    evaluate_mcq_answer, evaluate_short_answer, evaluate_true_false_answer
                )
                gem_diff = _evaluate_ai_mismatch(
                    q_copy, q_type, teacher_ca, gem_ans,
                    evaluate_mcq_answer, evaluate_short_answer, evaluate_true_false_answer
                )

                ai_details: Dict[str, Any] = {}
                if cf_ans is not None:
                    ai_details["cloudflare"] = {
                        "answer": cf_ans,
                        "explain": cf_explain,
                        "is_mismatch": cf_diff,
                    }
                if gem_ans is not None:
                    ai_details["gemini"] = {
                        "answer": gem_ans,
                        "explain": gem_explain,
                        "is_mismatch": gem_diff,
                    }

                if cf_diff and gem_diff:
                    primary_ans = gem_ans
                    primary_explain = gem_explain or cf_explain
                    mismatch_record = {
                        "question_index": idx,
                        "teacher_answer": teacher_ca,
                        "ai_answer": primary_ans,
                        "ai_explain": primary_explain,
                        "ai_consensus": "both_mismatch",
                        "ai_details": ai_details,
                        "reason": f"Cả Gemini ({gem_ans}) và Cloudflare ({cf_ans}) đều giải ra kết quả khác.",
                        "warning_message": (
                            f"Cảnh báo lệch đáp án (cả Cloudflare & Gemini đều không khớp): "
                            f"giáo viên chọn [{teacher_ca}], Gemini giải ra [{gem_ans}], "
                            f"Cloudflare giải ra [{cf_ans}]. Cần rà soát lại."
                        ),
                    }
                    mismatches.append(mismatch_record)
                    q_copy["has_cross_check_warning"] = True
                    q_copy["cross_check_info"] = mismatch_record
                elif cf_diff or gem_diff:
                    diff_provider = "Gemini" if gem_diff else "Cloudflare"
                    primary_ans = gem_ans if gem_diff else cf_ans
                    primary_explain = (gem_explain if gem_diff else cf_explain) or ""
                    mismatch_record = {
                        "question_index": idx,
                        "teacher_answer": teacher_ca,
                        "ai_answer": primary_ans,
                        "ai_explain": primary_explain,
                        "ai_consensus": "single_mismatch",
                        "ai_details": ai_details,
                        "reason": f"{diff_provider} giải ra kết quả khác: {primary_ans}",
                        "warning_message": (
                            f"Cảnh báo lệch đáp án ({diff_provider} phát hiện khác): "
                            f"giáo viên chọn [{teacher_ca}], {diff_provider} giải ra [{primary_ans}]. Cần rà soát lại."
                        ),
                    }
                    mismatches.append(mismatch_record)
                    q_copy["has_cross_check_warning"] = True
                    q_copy["cross_check_info"] = mismatch_record
                else:
                    q_copy["has_cross_check_warning"] = False
                    q_copy["cross_check_info"] = None
            else:
                q_copy["has_cross_check_warning"] = False
                q_copy["cross_check_info"] = None

            updated_quiz_data.append(q_copy)
    else:
        async def solve_single_batch(b_idx: int, b_questions: list, b_keys: List[str]):
            prompt = f"""
            Hãy giải độc lập danh sách {len(b_questions)} câu hỏi sau và cung cấp đáp án đúng cùng lời giải:
            {json.dumps(b_questions, ensure_ascii=False)}
            """
            try:
                response = await call_ai_for_task(
                    task_type="cross_check",
                    prompt=prompt,
                    api_keys=b_keys,
                    system_instruction=system_instruction,
                    thinking_budget=0
                )
                return {
                    "items": _parse_cross_check_batch_response(response.text),
                    "provider": getattr(response, "provider", "gemini"),
                    "error": None,
                }
            except Exception as e:
                logger.warning(f"Lỗi khi giải chéo batch {b_idx + 1}: {e}")
                return {"items": [], "provider": None, "error": e}

        # Phân phối đều các batch cho từng API Key theo Round-Robin
        batch_tasks = []
        for b_idx, b_q in enumerate(batches):
            b_keys = [valid_keys[(b_idx + off) % num_keys] for off in range(num_keys)] if valid_keys else []
            batch_tasks.append(solve_single_batch(b_idx, b_q, b_keys))

        batch_results = await asyncio.gather(*batch_tasks)
        if batch_results and all(br.get("error") is not None for br in batch_results):
            raise batch_results[0]["error"]

        solved_list = []
        for br in batch_results:
            if br.get("provider"):
                providers_used.add(br["provider"])
            items = br.get("items") if isinstance(br, dict) else br
            if items:
                solved_list.extend(items)

        solved_map = _index_solved_items(solved_list, len(quiz_data))

        for idx, orig_q in enumerate(quiz_data):
            q_copy = dict(orig_q)
            teacher_ca = q_copy.get("correct_answer")
            q_type = resolve_question_type(q_copy)

            if q_type != "essay" and idx in solved_map:
                ai_ans, ai_explain = _extract_ai_answer_and_explain(solved_map[idx])
                is_different = _evaluate_ai_mismatch(
                    q_copy, q_type, teacher_ca, ai_ans,
                    evaluate_mcq_answer, evaluate_short_answer, evaluate_true_false_answer
                )

                if is_different:
                    mismatch_record = {
                        "question_index": idx,
                        "teacher_answer": teacher_ca,
                        "ai_answer": ai_ans,
                        "ai_explain": ai_explain,
                        "reason": f"AI giải ra kết quả khác: {ai_ans}",
                        "warning_message": f"Cảnh báo lệch đáp án: giáo viên chọn [{teacher_ca}], AI giải ra [{ai_ans}]. Cần rà soát lại."
                    }
                    mismatches.append(mismatch_record)
                    q_copy["has_cross_check_warning"] = True
                    q_copy["cross_check_info"] = mismatch_record
                else:
                    q_copy["has_cross_check_warning"] = False
                    q_copy["cross_check_info"] = None
            else:
                q_copy["has_cross_check_warning"] = False
                q_copy["cross_check_info"] = None

            updated_quiz_data.append(q_copy)

    return {
        "status": "success",
        "total_checked": len(quiz_data),
        "total_questions": len(quiz_data),
        "mismatch_count": len(mismatches),
        "mismatches_found": len(mismatches),
        "mismatches": mismatches,
        "quiz_data": updated_quiz_data,
        "data": updated_quiz_data,
        "ai_providers_used": sorted(providers_used),
        "cross_check_mode": effective_mode,
    }


async def generate_similar_questions(
    base_question: Dict[str, Any],
    count: int = 1,
    mode: str = "change_numbers",
    difficulty: str = "keep",
    api_keys: List[str] = None
) -> List[Dict[str, Any]]:
    """
    Sinh các câu hỏi tương tự từ một câu hỏi có sẵn:
    - mode="change_numbers": Thay đổi số liệu, tính toán lại chính xác đáp án và lời giải.
    - mode="change_context": Thay đổi tình huống đời sống / ngữ cảnh thực tế nhưng giữ nguyên dạng toán.
    - mode="both": Thay đổi toàn diện cả số liệu và ngữ cảnh.
    """
    valid_keys = [k.strip() for k in (api_keys or []) if isinstance(k, str) and k.strip()]
    cf_cfg = load_cloudflare_ai_config()
    if not valid_keys and not cf_cfg.is_configured:
        raise Exception("Chưa cấu hình API Key.")

    q_type = base_question.get("type", "mcq")
    mode_instructions = {
        "change_numbers": (
            "THAY ĐỔI SỐ LIỆU: Giữ nguyên hoàn toàn dạng bài, công thức và cấu trúc câu hỏi. "
            "Thay đổi các số liệu tham số đầu vào bằng các con số hợp lý, tính toán lại 100% ĐÁP ÁN ĐÚNG "
            "và tạo các phương án nhiễu logic. BẮT BUỘC cập nhật lời giải 'explain' từng bước theo số liệu mới."
        ),
        "change_context": (
            "THAY ĐỔI NGỮ CẢNH: Giữ nguyên dạng toán, mức độ tư duy và cốt lõi lý thuyết. "
            "Đổi tình huống thực tế, tên nhân vật, vật thể hoặc bối cảnh ứng dụng đời sống "
            "để học sinh tiếp cận dưới góc nhìn mới phong phú."
        ),
        "both": (
            "KẾT HỢP CẢ HAI: Thay đổi cả số liệu tính toán và đổi mới toàn diện tình huống đời sống / ngữ cảnh thực tế. "
            "Tính toán lại đáp án chuẩn xác 100% kèm lời giải chi tiết."
        )
    }.get(mode, "THAY ĐỔI SỐ LIỆU VÀ NGỮ CẢNH")

    system_instruction = (
        f"Bạn là Chuyên gia Khảo thí và Biên soạn Ngân hàng Đề thi chuẩn GDPT 2018. "
        f"Nhiệm vụ của bạn là sinh ra {count} câu hỏi tương tự từ câu hỏi gốc được cung cấp.\n"
        f"Yêu cầu nghiệp vụ:\n"
        f"1. {mode_instructions}\n"
        f"2. Đảm bảo câu hỏi mới có cùng kiểu loại (type: '{q_type}') và mức độ tư duy tương đương.\n"
        f"3. Công thức toán học bọc trong \\( và \\), chỉ số dưới hóa học dùng <sub> / <sup>. Nếu câu hỏi có bảng biến thiên hoặc bảng số liệu, BẮT BUỘC dùng định dạng bảng HTML thực chất <table class=\"quiz-table\" border=\"1\">...</table> chuẩn mực như tạo bảng trong Word.\n"
        f"4. Trả về DUY NHẤT một JSON array [...] gồm đúng {count} câu hỏi mới."
    )

    prompt = f"""
    Câu hỏi gốc:
    {json.dumps(base_question, ensure_ascii=False)}

    Hãy sinh ra đúng {count} câu hỏi tương tự theo chế độ '{mode}' (độ khó: '{difficulty}').
    Trả về định dạng JSON array:
    [
      {{
        "type": "{q_type}",
        "group_title": "",
        "question": "Nội dung câu hỏi mới...",
        "options": [...],
        "correct_answer": ...,
        "explain": "Lời giải chi tiết từng bước..."
      }}
    ]
    """

    from services.ai_orchestrator import call_ai_for_task

    response = await call_ai_for_task(
        task_type="similar_questions",
        prompt=prompt,
        api_keys=valid_keys,
        system_instruction=system_instruction,
        thinking_budget=0
    )

    fixed_raw = fix_json_latex_escapes(response.text)
    new_questions = None
    if json_repair is not None:
        try:
            new_questions = json_repair.loads(fixed_raw)
        except Exception:
            pass
    if new_questions is None:
        m = re.search(r'\[.*\]', fixed_raw, re.DOTALL)
        if m:
            try:
                new_questions = json.loads(m.group(0), strict=False)
            except Exception:
                pass

    if isinstance(new_questions, dict):
        for k in ["questions", "data", "items", "list"]:
            if isinstance(new_questions.get(k), list):
                new_questions = new_questions[k]
                break

    if not isinstance(new_questions, list):
        new_questions = []

    normalized_results = []
    for q in new_questions[:count]:
        if isinstance(q, dict):
            q["is_ai_generated_variant"] = True
            norm_q = normalize_question_data(q)
            normalized_results.append(norm_q)

    return normalized_results


class AIService:
    """
    Dịch vụ AI thông minh (AI Service) tương tác với Google Gemini.
    Tích hợp xoay vòng API Keys tự động, thử lại (Retry) khi gặp Rate Limit (429),
    chống treo tiến trình với Timeout an toàn và cơ chế sửa lỗi JSON/LaTeX.
    """

    async def generate_quiz_from_text(
        self,
        marked_text: str,
        api_keys: List[str],
        task_id: Optional[str] = None,
        active_tasks: Optional[dict] = None
    ) -> List[dict]:
        """Bóc tách và tạo đề thi trắc nghiệm chuẩn từ văn bản đã đánh dấu."""
        return await generate_mcq_with_gemini(marked_text, api_keys, task_id, active_tasks)

    async def generate_quiz_from_pdf(
        self,
        pdf_bytes: bytes,
        api_keys: List[str],
        task_id: Optional[str] = None,
        active_tasks: Optional[dict] = None
    ) -> List[dict]:
        """Trích xuất đề thi trắc nghiệm kèm công thức và hình ảnh từ tệp PDF."""
        return await generate_mcq_from_pdf(pdf_bytes, api_keys, task_id, active_tasks)

    async def call_gemini(
        self,
        prompt: str,
        api_keys: List[str],
        json_mode: bool = True
    ) -> Optional[str]:
        """Gọi mô hình Gemini an toàn với cơ chế tự động luân phiên khóa API và sửa lỗi."""
        return await call_gemini_with_fallback(prompt, api_keys, json_mode=json_mode)

    async def process_pdf_ocr(
        self,
        pdf_path: str,
        api_keys: List[str],
        task_id: Optional[str] = None,
        active_tasks: Optional[dict] = None
    ) -> List[dict]:
        """OCR bóc tách đề thi từ PDF scan / tài liệu chụp ảnh."""
        return await process_pdf_with_ocr(pdf_path, api_keys, task_id, active_tasks)

    async def cross_check_quiz(
        self,
        quiz_data: List[dict],
        api_keys: List[str]
    ) -> Dict[str, Any]:
        """Kiểm tra chéo đáp án độc lập và cảnh báo câu lệch đáp án."""
        return await cross_check_answers(quiz_data, api_keys)

    async def generate_variants(
        self,
        base_question: dict,
        count: int = 1,
        mode: str = "change_numbers",
        difficulty: str = "keep",
        api_keys: List[str] = None
    ) -> List[dict]:
        """Sinh câu hỏi tương tự từ câu hỏi gốc."""
        return await generate_similar_questions(base_question, count, mode, difficulty, api_keys)


# Thực thể singleton dùng chung
ai_service = AIService()
