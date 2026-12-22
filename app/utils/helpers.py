"""
General Utility Helpers for HocNhanhTN.
"""

import html
import re
import unicodedata
from typing import Any, Dict, List, Optional, Tuple


_UNICODE_SUB_MAP = str.maketrans(
    "₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ₐₑₒₓₕₖₗₘₙₚₛₜᵢᵣᵤᵥ",
    "0123456789+-=()aeoxhklmnpstiruv",
)
_UNICODE_SUP_MAP = str.maketrans(
    "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿⁱ",
    "0123456789+-=()ni",
)
_UNICODE_SUP_RUN_RE = re.compile(r"[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿⁱ]+")
_IMG_PLACEHOLDER_RE = re.compile(r"\[img:[^\]]+\]|\{\{HNTN_IMG_\d+\}\}|\[IMG_\d+\]", re.IGNORECASE)
_LATEX_WRAPPER_RE = re.compile(r"\\(?:text|mathrm|mathbf|mathit|ce|rm|bf|it)\s*\{([^{}]*)\}")


def normalize_formula_text(text: str) -> str:
    """Chuẩn hóa chỉ số dưới/trên dạng HTML, Unicode và LaTeX về cùng dạng so khớp."""
    if not text:
        return ""
    t = str(text)

    img_tokens: List[str] = []

    def _stash_img(match: re.Match) -> str:
        img_tokens.append(match.group(0))
        return f"\x00HNTNIMG{len(img_tokens) - 1}\x00"

    t = _IMG_PLACEHOLDER_RE.sub(_stash_img, t)

    # Chuyển <sub>/<sup> trước khi gỡ các thẻ HTML còn lại (giữ nguyên độ phân biệt số mũ 2^3 vs 23)
    t = re.sub(r"<\s*sub\b[^>]*>(.*?)<\s*/\s*sub\s*>", lambda m: m.group(1).strip(), t, flags=re.IGNORECASE | re.DOTALL)
    t = re.sub(
        r"<\s*sup\b[^>]*>(.*?)<\s*/\s*sup\s*>",
        lambda m: f"^{m.group(1).strip()}" if m.group(1).strip() else "",
        t,
        flags=re.IGNORECASE | re.DOTALL,
    )
    t = re.sub(r"<[^>]+>", "", t)

    t = unicodedata.normalize("NFC", t)
    t = t.translate(_UNICODE_SUB_MAP)
    t = _UNICODE_SUP_RUN_RE.sub(lambda m: f"^{m.group(0).translate(_UNICODE_SUP_MAP)}", t)

    t = re.sub(r"\\\(|\\\)|\\\[|\\\]|\$", "", t)
    for _ in range(3):
        updated = _LATEX_WRAPPER_RE.sub(r"\1", t)
        if updated == t:
            break
        t = updated

    t = re.sub(r"\s*_\s*\{([^{}]+)\}", lambda m: m.group(1).strip(), t)
    t = re.sub(r"(?<=[A-Za-z0-9\)\]])\s*_\s*(\d+)", r"\1", t)
    t = re.sub(r"\s*\^\s*\{([^{}]+)\}", lambda m: f"^{m.group(1).strip()}", t)
    t = re.sub(r"\s*\^\s*", "^", t)

    t = t.replace("−", "-").replace("–", "-").replace("—", "-")
    t = re.sub(r"[\u00a0\u200b\u200c\u200d\ufeff\s]+", " ", t)

    for idx, orig in enumerate(img_tokens):
        t = t.replace(f"\x00HNTNIMG{idx}\x00", orig)

    return t


def sanitize_filename(filename: str) -> str:
    """Loại bỏ các ký tự nguy hiểm khỏi tên file."""
    clean = re.sub(r'[^a-zA-Z0-9_\-\.]', '_', filename)
    return clean[:200]


def unescape_content(text: str) -> str:
    """Giải mã các ký tự HTML entity trong nội dung đề thi."""
    if not text or not isinstance(text, str):
        return text
    return html.unescape(text)


def extract_dict_subset(data: Dict[str, Any], keys: list) -> Dict[str, Any]:
    """Trích xuất một tập con của dictionary an toàn."""
    return {k: data[k] for k in keys if k in data}


def evaluate_mcq_answer(user_ans: Any, correct_ans: Any, options: Optional[List[str]] = None) -> bool:
    """
    So khớp chính xác đáp án trắc nghiệm 4 lựa chọn (MCQ):
    - Miễn nhiễm 100% với việc đảo trộn vị trí phương án (A, B, C, D) giữa các thiết bị.
    - Hỗ trợ correct_answer là chữ cái ('A'), chỉ số ('0'), chuỗi đầy đủ ('A. Hà Nội'), hoặc có dấu hoa thị ('*A. Hà Nội').
    - Hỗ trợ options có hoặc không có tiền tố chữ cái A-F, có hoặc không có thẻ HTML (<b>, <u>, <mark>).
    """
    if user_ans is None or correct_ans is None:
        return False

    u_raw = str(user_ans).strip()
    c_raw = str(correct_ans).strip()
    if not u_raw or not c_raw:
        return False

    def preserve_image_tags(text: str) -> str:
        def _img_sub(match):
            m_src = re.search(r'src=["\']?([^"\'>\s]+)["\']?', match.group(0), re.IGNORECASE)
            raw_src = m_src.group(1) if m_src else "image"
            src_val = raw_src if raw_src.lower().startswith('data:') else raw_src.split('/')[-1]
            return f" [img:{src_val}] "
        t = re.sub(r'<img\b[^>]*>', _img_sub, str(text or ''), flags=re.IGNORECASE)
        # Hỗ trợ cả placeholder {{HNTN_IMG_X}} và [IMG_X] cũ
        t = re.sub(r'\{\{HNTN_IMG_\d+\}\}|\[IMG_\d+\]', lambda m: f" [{m.group(0).lower()}] ", t, flags=re.IGNORECASE)
        return t

    def clean_text(text: str) -> str:
        t = preserve_image_tags(text)
        raw_t = t
        t = normalize_formula_text(t)
        if not t.strip() and raw_t.strip():
            t = raw_t
        t = html.unescape(t)
        return t.strip().lower()

    re_only_letter = r'^\*?\s*([A-Fa-f])[\.\:\)]?\s*$'
    re_prefix = r'^\*?\s*([A-Fa-f])(?:[\.\:\)]\s*|\s+)'

    def parse_item(s: Any, opts: Optional[List[str]]) -> Tuple[Optional[str], str]:
        # Nếu là chỉ số số nguyên hoặc chuỗi số '0', '1', '2'...
        if str(s).strip().isdigit() and opts and isinstance(opts, list):
            idx = int(str(s).strip())
            if 0 <= idx < len(opts):
                s = str(opts[idx]).strip()

        s_str = preserve_image_tags(str(s).strip())
        raw_s_str = s_str
        s_no_tag = normalize_formula_text(s_str).strip()
        if not s_no_tag and raw_s_str.strip():
            s_no_tag = raw_s_str.strip()
        s_no_tag = html.unescape(s_no_tag).strip()

        # TH1: Chỉ có ký tự đại diện A-F (VD: "A", "A.", "*A", "A)")
        # Chỉ áp dụng nếu chuỗi gốc KHÔNG có nội dung thẻ HTML phía sau (tránh trường hợp đề cũ "A. <p>" bị cắt mất "<p>" còn "A.")
        raw_m_p = re.match(re_prefix, raw_s_str)
        raw_after_p = raw_s_str[raw_m_p.end():].strip() if raw_m_p else ''
        m_only = re.match(re_only_letter, s_no_tag)
        if m_only and not raw_after_p:
            char = m_only.group(1).upper()
            content = ''
            if opts and isinstance(opts, list):
                idx = ord(char) - ord('A')
                if 0 <= idx < len(opts):
                    raw_opt = preserve_image_tags(str(opts[idx]).strip())
                    opt_m_p = re.match(re_prefix, raw_opt)
                    opt_raw_after = raw_opt[opt_m_p.end():].strip() if opt_m_p else raw_opt
                    opt_clean = normalize_formula_text(opt_raw_after).strip()
                    if not opt_clean and opt_raw_after:
                        opt_clean = opt_raw_after
                    content = html.unescape(opt_clean).strip().lower()
            return char, content

        # TH1b: Đề cũ có thẻ HTML không escape ngay sau tiền tố (vd: "A. <p>", "B. <div>")
        if m_only and raw_after_p:
            return m_only.group(1).upper(), html.unescape(raw_after_p).strip().lower()

        # TH2: Có tiền tố chữ cái theo sau bởi nội dung (VD: "A. Hà Nội", "B) Paris")
        m_p = re.match(re_prefix, s_no_tag)
        if m_p:
            char = m_p.group(1).upper()
            content = s_no_tag[m_p.end():].strip().lower()
            return char, content

        # TH3: Không có tiền tố chữ cái, chỉ có nội dung thuần túy
        return None, s_no_tag.strip().lower()

    u_char, u_content = parse_item(u_raw, options)
    c_char, c_content = parse_item(c_raw, options)

    # 1. Nếu cả 2 đều có nội dung text: Ưu tiên tuyệt đối so khớp nội dung
    if u_content and c_content:
        return u_content == c_content

    # 2. Nếu một trong 2 bên không có nội dung text (chỉ có chữ cái đơn A-F):
    if u_char and c_char:
        return u_char == c_char

    # 3. So khớp trực tiếp chuỗi đã làm sạch
    if clean_text(u_raw) == clean_text(c_raw):
        return True

    return False


def evaluate_true_false_answer(user_ans: Any, correct_ans: Any) -> Tuple[bool, float]:
    """
    Chấm điểm câu hỏi trắc nghiệm Đúng / Sai theo chuẩn Bộ GD&ĐT:
    - Thang điểm chuẩn (4 ý): 1 ý đúng = 0.1đ | 2 ý đúng = 0.25đ | 3 ý đúng = 0.5đ | 4 ý đúng = 1.0đ
    - Chuẩn hóa linh hoạt: key 'a'-'d' (hoặc 'a)', '(a)', 'a.', '0'-'3'), giá trị bool hoặc 'true'/'đúng'/'dung'/'đ'/'d'/'1'
    - Nếu câu hỏi có số ý khác 4 (VD: 2 hoặc 3 ý): tính điểm tỉ lệ theo số ý đúng
    """
    def norm_tf(d: Any) -> Dict[str, bool]:
        if not isinstance(d, dict):
            if isinstance(d, (str, list, tuple)):
                from services.ai_service import parse_tf_answer
                d = parse_tf_answer(d)
            else:
                return {}
        if not isinstance(d, dict):
            return {}

        res = {}
        idx_map = {'0': 'a', '1': 'b', '2': 'c', '3': 'd'}
        for k, v in d.items():
            raw_k = str(k).lower().strip()
            # Làm sạch dấu ngoặc, dấu chấm: 'a)' -> 'a', '(b)' -> 'b', 'c.' -> 'c'
            clean_k = re.sub(r'[\(\)\[\]\.\:\-\s]', '', raw_k)
            if clean_k in idx_map:
                clean_k = idx_map[clean_k]
            if clean_k not in ['a', 'b', 'c', 'd']:
                m_k = re.search(r'[a-d0-3]', raw_k)
                if m_k:
                    found = m_k.group(0)
                    clean_k = idx_map.get(found, found)
                else:
                    continue

            if v is None:
                continue
            elif isinstance(v, bool):
                res[clean_k] = v
            elif isinstance(v, (int, float)):
                res[clean_k] = bool(v)
            elif isinstance(v, str):
                val_l = v.strip().lower()
                if not val_l:
                    continue
                if val_l in ('true', 't', 'đúng', 'dung', 'đ', 'd', '1', 'yes', 'y'):
                    res[clean_k] = True
                elif val_l in ('false', 'f', 'sai', 's', '0', 'no', 'n'):
                    res[clean_k] = False
                else:
                    continue
            else:
                continue
        return res

    u_norm = norm_tf(user_ans)
    c_norm = norm_tf(correct_ans)
    total_tf = len(c_norm)
    if total_tf == 0:
        return False, 0.0

    matches = sum(1 for k in c_norm if k in u_norm and u_norm[k] == c_norm[k])
    if total_tf == 4:
        tf_scale = {0: 0.0, 1: 0.1, 2: 0.25, 3: 0.5, 4: 1.0}
        earned = tf_scale.get(matches, 0.0)
    else:
        earned = round(float(matches) / float(total_tf), 2)

    is_correct = (matches == total_tf)
    return is_correct, earned


def evaluate_short_answer(user_ans: Any, correct_ans: Any) -> bool:
    """
    Chấm điểm câu hỏi trả lời ngắn (Short Answer):
    - Chuẩn hóa dấu phẩy thập phân ',' thành '.', loại bỏ khoảng trắng, dấu trừ unicode '−' thành '-'
    - Bỏ qua các tiền tố biến như 'x = ', 'y = ', 'kết quả: ', 'đáp số: '
    - Loại bỏ đơn vị đo lường và chú thích trong ngoặc (VD: '5 m' == '5', '5 (m)' == '5')
    - Hỗ trợ nhiều đáp án tương đương phân tách bởi '|' hoặc ';'
    - So sánh số thực (float) để 2.5 == 2.50 == 2,5
    - So sánh phân số cơ bản (VD: 1/2 == 0.5)
    """
    if user_ans is None or correct_ans is None:
        return False

    def clean_sa(s: Any) -> str:
        t = normalize_formula_text(html.unescape(str(s or ''))).strip()
        t = re.sub(r'^(?:x|y|z|t|kết\s*quả|đáp\s*số|ans|answer|ket\s*qua|dap\s*so)\s*[:=]\s*', '', t, flags=re.IGNORECASE)
        # Loại bỏ chú thích trong ngoặc ở cuối (VD: "(m)", "(cm)", "(đvdt)", "(đáp số)")
        t = re.sub(r'\s*\([^\)]*\)\s*$', '', t).strip()
        # Loại bỏ đơn vị đo lường ở đuôi sau số (VD: 5m, 10cm, 2.5km/h, 30°, 50%)
        t = re.sub(r'(?<=\d)\s*(?:[a-zA-Z°%]+(?:\/[a-zA-Z]+)?(?:\^\d+)?)\s*$', '', t).strip()
        t = t.replace(' ', '')
        t = t.replace(',', '.')
        return t.strip().lower()

    def parse_frac(val: str) -> Optional[float]:
        m = re.match(r'^([\+\-]?\d+(?:\.\d+)?)\/([\+\-]?\d+(?:\.\d+)?)$', val)
        if m:
            denom = float(m.group(2))
            if denom != 0:
                return float(m.group(1)) / denom
        return None

    def compare_single(u_val: Any, c_val: Any) -> bool:
        u_raw = str(u_val or '').strip()
        c_raw_single = str(c_val or '').strip()
        c_unwrapped = re.sub(r'^<code\b[^>]*>([\s\S]*?)</code>$', r'\1', c_raw_single, flags=re.IGNORECASE).strip()

        # So khớp nguyên văn cho đáp án chứa thẻ HTML / mã nguồn (ví dụ: <br>, <b>Hello</b>, <code>&lt;table&gt;</code>)
        is_html_or_code = bool(
            re.search(r'<[a-zA-Z/!][^>]*>', u_raw)
            or re.search(r'&lt;/?[a-zA-Z!]', c_unwrapped, re.IGNORECASE)
            or re.match(r'^<code\b', c_raw_single, re.IGNORECASE)
        )
        if is_html_or_code:
            u_lit = re.sub(r'[\u00a0\u200b\s]+', ' ', html.unescape(u_raw)).strip().lower()
            c_lit = re.sub(r'[\u00a0\u200b\s]+', ' ', html.unescape(c_unwrapped)).strip().lower()
            return bool(u_lit and c_lit and u_lit == c_lit)

        u = clean_sa(u_val)
        c = clean_sa(c_val)
        if not u or not c:
            return False
        if u == c:
            return True

        # 1. So sánh số thực (float)
        try:
            if abs(float(u) - float(c)) < 1e-6:
                return True
        except Exception:
            pass

        # 2. So sánh phân số cơ bản (VD: 1/2 == 0.5 hoặc 2/4 == 1/2)
        try:
            u_f = parse_frac(u)
            c_f = parse_frac(c)
            if u_f is not None and c_f is not None and abs(u_f - c_f) < 1e-6:
                return True
            if u_f is not None:
                if abs(u_f - float(c)) < 1e-6:
                    return True
            if c_f is not None:
                if abs(float(u) - c_f) < 1e-6:
                    return True
        except Exception:
            pass

        return False

    c_raw = str(correct_ans).strip()
    # Bảo vệ các HTML entity (&lt;, &gt;, &amp;, &quot;, &#...;) trước khi kiểm tra tách dấu ';'
    c_for_split = re.sub(r'&(?:lt|gt|amp|quot|nbsp|#\d+|#x[0-9a-fA-F]+);', lambda m: m.group(0)[:-1] + '\ufff2', c_raw, flags=re.IGNORECASE)
    # Hỗ trợ nhiều đáp án tương đương nếu được phân tách bằng '|' hoặc ';'
    if '|' in c_for_split or (';' in c_for_split and not re.search(r'\d+;\d+', c_for_split)):
        candidates = [p.replace('\ufff2', ';').strip() for p in re.split(r'\s*[|;]\s*', c_for_split) if p.strip()]
        return any(compare_single(user_ans, cand) for cand in candidates)

    return compare_single(user_ans, correct_ans)


_MCQ_OPT_RE = re.compile(
    r'^\s*(?:(?:<MARK>\s*|<u>\s*)*\[\s*\d*\s*,?\s*(?:NB|TH|VD|VDC)\s*\]\s*(?:</MARK>\s*|</u>\s*)*)?'
    r'(?:<MARK>\s*|<u>\s*)*(?:\*\s*)?\(?\[?(\*?[A-F])(?:\s*</u>)*(?:\s*</MARK>)*[.:)]'
)
_TF_OPT_RE = re.compile(
    r'^\s*(?:(?:<MARK>\s*|<u>\s*)*\[\s*\d*\s*,?\s*(?:NB|TH|VD|VDC)\s*\]\s*(?:</MARK>\s*|</u>\s*)*)?'
    r'(?:<MARK>\s*|<u>\s*)*(?:\*\s*)?\(?\[?(\*?[a-d])(?:\s*</u>)*(?:\s*</MARK>)*[).:\-\]/]'
)


def resolve_question_type(q: dict) -> str:
    """Chuẩn hóa loại câu hỏi (mcq, true_false, short_answer, essay) đồng nhất với Frontend getRealQuestionType."""
    if not isinstance(q, dict):
        return 'mcq'
    opts = q.get('options') if isinstance(q.get('options'), list) else []
    mcq_count = sum(1 for o in opts if _MCQ_OPT_RE.match(str(o).strip()))
    tf_count = sum(1 for o in opts if _TF_OPT_RE.match(str(o).strip()))

    if mcq_count >= 2 and mcq_count >= tf_count:
        return 'mcq'
    if tf_count >= 2 and tf_count > mcq_count:
        return 'true_false'

    raw_type = str(q.get('type') or '').strip().lower()
    grp = str(q.get('group_title') or '').upper()
    correct_ans = q.get('correct_answer')

    if len(opts) == 0:
        if any(k in grp for k in ('TỰ LUẬN', 'TU LUAN', 'PHẦN IV', 'PHAN IV', 'PART IV')) or re.search(r'\bPHẦN\s+4\b', grp, re.I):
            return 'essay'
        if any(k in grp for k in ('TRẢ LỜI NGẮN', 'TRA LOI NGAN', 'PHẦN III', 'PHAN III', 'PART III')) or re.search(r'\bPHẦN\s+3\b', grp, re.I):
            return 'short_answer'
        if any(k in grp for k in ('ĐÚNG SAI', 'DUNG SAI', 'PHẦN II', 'PHAN II', 'PART II')) or re.search(r'\bPHẦN\s+2\b', grp, re.I):
            return 'true_false'
        if raw_type in ('essay', 'tu_luan', 'tự luận', 'tuluan'):
            return 'essay'
        if raw_type in ('short_answer', 'sa', 'tra_loi_ngan'):
            return 'short_answer'
        if raw_type in ('true_false', 'tf', 'dung_sai'):
            return 'true_false'
        if isinstance(correct_ans, dict) and len(correct_ans) > 0:
            return 'true_false'
        if isinstance(correct_ans, str) and correct_ans.strip():
            if not re.match(r'^[A-F]$', correct_ans.strip(), re.I):
                return 'short_answer'

    if raw_type in ('essay', 'tu_luan', 'tự luận', 'tuluan') and mcq_count == 0 and tf_count < 2:
        return 'essay'
    if raw_type in ('true_false', 'tf', 'dung_sai') and mcq_count == 0:
        return 'true_false'
    if raw_type in ('short_answer', 'sa', 'tra_loi_ngan') and mcq_count == 0 and tf_count < 2:
        return 'short_answer'
    if raw_type == 'mcq':
        return 'mcq'

    if isinstance(correct_ans, dict) and len(correct_ans) > 0 and mcq_count == 0:
        return 'true_false'

    return 'mcq'
