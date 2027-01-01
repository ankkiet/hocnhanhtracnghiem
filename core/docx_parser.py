import base64

import re

from typing import Any, Dict, List, Optional, Tuple



from docx import Document

from docx.oxml.ns import nsmap, qn



if 'o' not in nsmap:

    nsmap['o'] = 'urn:schemas-microsoft-com:office:office'

if 'v' not in nsmap:

    nsmap['v'] = 'urn:schemas-microsoft-com:vml'

from docx.table import Table

from docx.text.paragraph import Paragraph



from core.answer_key_extractor import (

    AnswerKeyMap,

    align_mcq_correct_answer,

    extract_answer_key_from_doc,

    reconcile_quiz_with_answer_key,

)

from core.image_converter import detect_image_format, process_image_blob, wmf_layout_to_latex

from core.image_placeholders import make_image_placeholder, replace_image_placeholders

from core.mathml_parser import parse_omath

from core.mtef_parser import ole_equation_to_latex, wmf_equation_to_latex

from services.r2_service import upload_image_to_r2



# Biên dịch sẵn Regex (Tối ưu tốc độ quét vòng lặp văn bản)

RE_NUMBERING = re.compile(r'^\s*(Câu\s*hỏi|Câu|Bài|Question|Q|\d+[\.\:\)]|\*?\s*[A-F][\.\:\)])', re.IGNORECASE)

RE_GROUP_TITLE = re.compile(
    r'^\s*(?:'
    r'(?:PHẦN|PHAN|PART|CHƯƠNG|CHUONG)\s+(?:(?:IV|III|II|I|VI|V|[1-9]\d?|[A-D])(?:\s*[\.\:\-\–\—\)]|\s|$)|(?:TỰ\s*LUẬN|TRẮC\s*NGHIỆM|ĐÚNG\s*[\/\-]?\s*SAI|TRẢ\s*LỜI\s*NGẮN|ĐỌC\s*HIỂU|THỨ\s+(?:NHẤT|HAI|BA|TƯ|NĂM))\b)'
    r'|(?:Phần|Phan|Part|Chương|Chuong)\s+(?:(?:IV|III|II|I|VI|V|[1-9]\d?|[A-D])\s*[\.\:\-\–\—\)]|(?:tự\s*luận|trắc\s*nghiệm|đúng\s*[\/\-]?\s*sai|trả\s*lời\s*ngắn|đọc\s*hiểu|thứ\s+(?:nhất|hai|ba|tư|năm))\b)'
    r'|BÀI\s+TẬP\s+(?:(?:TỰ\s*LUẬN|TRẮC\s*NGHIỆM|VẬN\s*DỤNG|THỰC\s*HÀNH)\b|(?:IV|III|II|I|VI|V|[1-9]\d?)\s*[\.\:\-\–\—])'
    r'|TEST\s+\d+\b'
    r'|MỨC\s+ĐỘ\s*[\:\-]?\s*(?:NHẬN\s*BIẾT|THÔNG\s*HIỂU|VẬN\s*DỤNG(?:\s*CAO)?)\b'
    r'|(?:X|IX|VIII|VII|VI|V|IV|III|II|I)\.\s+(?:[A-ZÀ-Ỹ\s]{4,}|.*(?:TRẮC\s*NGHIỆM|TỰ\s*LUẬN|ĐÚNG\s*[\/\-]?\s*SAI|TRẢ\s*LỜI\s*NGẮN|ĐỌC\s*HIỂU|(?i:MARK\s+THE\s+LETTER|INDICATE\s+THE\s+WORD|CHOOSE\s+THE|PRONUNCIATION|PRIMARY\s+STRESS|CLOSEST\s+IN\s+MEANING|OPPOSITE\s+IN\s+MEANING|CORRECT\s+ARRANGEMENT|READ\s+THE\s+FOLLOWING|MULTIPLE\s+CHOICE|PHONETICS|VOCABULARY|GRAMMAR)))'
    r')'
)

SYMBOL_FONT_MAP: Dict[int, str] = {
    0x22: '∀', 0x24: '∃', 0x5E: '⊥',
    0x41: 'Α', 0x42: 'Β', 0x43: 'Χ', 0x44: 'Δ', 0x45: 'Ε', 0x46: 'Φ',
    0x47: 'Γ', 0x48: 'Η', 0x49: 'Ι', 0x4A: 'ϑ', 0x4B: 'Κ', 0x4C: 'Λ',
    0x4D: 'Μ', 0x4E: 'Ν', 0x4F: 'Ο', 0x50: 'Π', 0x51: 'Θ', 0x52: 'Ρ',
    0x53: 'Σ', 0x54: 'Τ', 0x55: 'Υ', 0x56: 'ς', 0x57: 'Ω', 0x58: 'Ξ',
    0x59: 'Ψ', 0x5A: 'Ζ',
    0x61: 'α', 0x62: 'β', 0x63: 'χ', 0x64: 'δ', 0x65: 'ε', 0x66: 'φ',
    0x67: 'γ', 0x68: 'η', 0x69: 'ι', 0x6A: 'ϕ', 0x6B: 'κ', 0x6C: 'λ',
    0x6D: 'μ', 0x6E: 'ν', 0x6F: 'ο', 0x70: 'π', 0x71: 'θ', 0x72: 'ρ',
    0x73: 'σ', 0x74: 'τ', 0x75: 'υ', 0x76: 'ϖ', 0x77: 'ω', 0x78: 'ξ',
    0x79: 'ψ', 0x7A: 'ζ',
    0xA3: '≤', 0xA5: '∞', 0xAB: '↔', 0xAC: '←', 0xAE: '→',
    0xB0: '°', 0xB1: '±', 0xB3: '≥', 0xB4: '×', 0xB5: '∝',
    0xB6: '∂', 0xB7: '·', 0xB8: '÷', 0xB9: '≠', 0xBA: '≡', 0xBB: '≈',
    0xC7: '∩', 0xC8: '∪', 0xC9: '⊃', 0xCC: '⊂', 0xCE: '∈', 0xCF: '∉',
    0xD0: '∠', 0xD1: '∇', 0xD6: '√', 0xDB: '⇔', 0xDE: '⇒', 0xF2: '∫',
}


def _decode_w_sym(node: Any) -> str:
    """Giải mã phần tử <w:sym> (ví dụ ký hiệu μ, Δ, Ω dùng font Symbol trong Word)."""
    font_name = ""
    char_hex = ""
    for attr_k, attr_v in (node.attrib or {}).items():
        local_k = attr_k.rsplit('}', 1)[-1].lower()
        if local_k == 'font':
            font_name = str(attr_v or "").strip()
        elif local_k == 'char':
            char_hex = str(attr_v or "").strip()
    if not char_hex:
        return ""
    try:
        code = int(char_hex, 16)
    except ValueError:
        return ""
    if font_name.lower() == 'symbol':
        mapped = SYMBOL_FONT_MAP.get(code & 0xFF)
        if mapped:
            return mapped
    if 0xF000 <= code <= 0xF0FF:
        return SYMBOL_FONT_MAP.get(code & 0xFF, "")
    try:
        ch = chr(code)
        return ch if ch.isprintable() else ""
    except ValueError:
        return ""


def _convert_symbol_font_text(rPr: Any, text: str) -> str:
    """Chuyển đổi ký tự từ run dùng font Symbol (ví dụ 'm' -> 'μ') sang Unicode chuẩn."""
    if not text or rPr is None:
        return text
    is_symbol_font = False
    for rf in rPr.xpath('./*[local-name()="rFonts"]'):
        for attr_k, attr_v in (rf.attrib or {}).items():
            local_k = attr_k.rsplit('}', 1)[-1].lower()
            if local_k in ('ascii', 'hansi') and str(attr_v or '').strip().lower() == 'symbol':
                is_symbol_font = True
                break
        if is_symbol_font:
            break
    if not is_symbol_font:
        return text
    out_chars = []
    for ch in text:
        code = ord(ch)
        mapped = SYMBOL_FONT_MAP.get(code & 0xFF if 0xF000 <= code <= 0xF0FF else code)
        out_chars.append(mapped if mapped else ch)
    return "".join(out_chars)





def extract_answer_key(doc: Any, full_text: str = "") -> AnswerKeyMap:

    """Tự động dò tìm và bóc tách Bảng đáp án ở cuối tài liệu Word theo chuẩn Bộ GD&ĐT"""

    return extract_answer_key_from_doc(doc, full_text)





def _get_owned_image_nodes(container_node):
    """Chỉ lấy node ảnh thuộc sở hữu trực tiếp của container drawing/pict/object hiện tại, bỏ qua Fallback và container lồng nhau."""
    candidates = container_node.xpath(
        './/*[(local-name()="blip" or local-name()="imagedata" or local-name()="svgBlip") '
        'and not(ancestor::*[local-name()="Fallback"])]'
    )
    owned = []
    for img_node in candidates:
        curr = img_node.getparent()
        nearest_container = None
        while curr is not None:
            tag = getattr(curr, 'tag', '')
            if isinstance(tag, str) and (
                tag.endswith('}drawing') or tag.endswith('}pict') or tag.endswith('}object')
            ):
                nearest_container = curr
                break
            curr = curr.getparent()
        if nearest_container is container_node:
            owned.append(img_node)
    return owned


def find_image_part_and_id(img_node, doc):

    """Tìm mã quan hệ rId và image_part của ảnh trong tài liệu Word một cách toàn diện nhất"""

    rId = None

    attrs_to_check = [

        '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}embed',

        '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id',

        '{http://schemas.microsoft.com/office/2006/relationships}id',

        '{urn:schemas-microsoft-com:office:office}relid',

        '{http://schemas.openxmlformats.org/drawingml/2006/main}embed',

        '{http://schemas.openxmlformats.org/drawingml/2006/main}link',

        'id'

    ]

    try:

        attrs_to_check.append(qn('r:embed'))

        attrs_to_check.append(qn('r:id'))

    except Exception:

        pass



    for attr in attrs_to_check:

        try:

            val = img_node.get(attr)

            if val and isinstance(val, str) and (val.startswith('rId') or 'rId' in val):

                rId = val

                break

        except Exception:

            continue

            

    if not rId:

        try:

            for k, v in img_node.attrib.items():

                if isinstance(v, str) and ('rId' in v or 'image' in v.lower()):

                    rId = v

                    break

        except Exception:

            pass



    if not rId:

        return None, None



    image_part = None

    try:

        if hasattr(doc, 'part') and doc.part is not None:

            if hasattr(doc.part, 'related_parts') and rId in doc.part.related_parts:

                image_part = doc.part.related_parts[rId]

            elif hasattr(doc.part, 'rels') and rId in doc.part.rels:

                rel = doc.part.rels[rId]

                if hasattr(rel, 'target_part'):

                    image_part = rel.target_part

    except Exception:

        pass



    return rId, image_part


def _is_non_equation_ole(container_node) -> bool:
    """Trả về True nếu container chứa đối tượng OLE không phải công thức toán (ví dụ ChemWindow, Excel)."""
    if container_node is None:
        return False
    try:
        for ole_node in container_node.xpath('.//*[local-name()="OLEObject"]'):
            for attr_k, attr_v in (ole_node.attrib or {}).items():
                if attr_k.rsplit('}', 1)[-1].lower() == 'progid':
                    prog_id = str(attr_v or "").strip()
                    if prog_id and not prog_id.lower().startswith("equation"):
                        return True
    except Exception:
        return False
    return False


def _try_extract_ole_equation_latex(object_node, doc) -> Optional[str]:
    """
    Tầng 1: Trích xuất và chuyển đổi công thức Equation Editor 3.0 / MathType (OLE MTEF)
    từ phần tử <w:object>/<w:pict> sang chuỗi LaTeX chuẩn.
    """
    if object_node is None or doc is None or _is_non_equation_ole(object_node):
        return None
    try:
        ole_nodes = object_node.xpath('.//*[local-name()="OLEObject"]')
        for ole_node in ole_nodes:
            _rId, ole_part = find_image_part_and_id(ole_node, doc)
            blob = getattr(ole_part, 'blob', None) if ole_part is not None else None
            if blob:
                latex = ole_equation_to_latex(blob)
                if latex:
                    return latex
    except Exception:
        return None
    return None


def _try_extract_equation_latex(container_node, doc) -> Optional[str]:
    """
    Chuỗi nhận diện công thức Equation Editor 3.0 / MathType 3 tầng:
    - Tầng 1: Đọc luồng nhị phân OLE2 (oleObject*.bin) -> MTEF -> LaTeX.
    - Tầng 2: Đọc comment AppsMFCC nhúng trong ảnh WMF/EMF -> MTEF -> LaTeX.
    - Tầng 3: Tái dựng LaTeX từ bố cục ký tự & thanh phân số trong WMF thuần văn bản.
    Bỏ qua toàn bộ đối tượng OLE không phải Equation (như ChemWindow, Excel).
    """
    if container_node is None or doc is None or _is_non_equation_ole(container_node):
        return None

    # Tầng 1: OLE2 MTEF
    latex = _try_extract_ole_equation_latex(container_node, doc)
    if latex:
        return latex

    # Tầng 2 & 3: WMF/EMF preview đi kèm trong <w:object>, <w:pict> hoặc <w:drawing>
    try:
        img_nodes = _get_owned_image_nodes(container_node)
        for img_node in img_nodes:
            if img_node.tag.endswith('}svgBlip') and img_node.xpath('ancestor::*[local-name()="blip"]'):
                continue
            _rId, image_part = find_image_part_and_id(img_node, doc)
            blob = getattr(image_part, 'blob', None) if image_part is not None else None
            if not blob or len(blob) < 18:
                continue
            fmt = detect_image_format(blob)
            if fmt in ("wmf", "emf"):
                latex = wmf_equation_to_latex(blob)
                if latex:
                    return latex
                if fmt == "wmf":
                    latex = wmf_layout_to_latex(blob)
                    if latex:
                        return latex
            break
    except Exception:
        return None
    return None





def replace_placeholders(data, mapping):

    """Thay thế các placeholder {{HNTN_IMG_X}} (hoặc [IMG_X] cũ) thành thẻ img HTML."""

    return replace_image_placeholders(data, mapping)





def _unescape_plain_text_segment(seg: str) -> str:
    """Giải mã thực thể so sánh thuần (x &lt; 5, GD&amp;ĐT) nhưng bảo toàn thẻ HTML escaped và entity literal."""
    if not seg or '&' not in seg:
        return seg
    placeholders: List[str] = []

    def _stash(m: re.Match) -> str:
        placeholders.append(m.group(0))
        return f"\x00HNTNRU{len(placeholders) - 1}\x00"

    # Bảo vệ thẻ HTML escaped (vd: &lt;b&gt;, &lt;p&gt;, &lt;table&gt;, &lt;a href="#"&gt;, &lt;br&gt;)
    protected = re.sub(
        r'&lt;/?(?:!--|!DOCTYPE|[a-zA-Z][a-zA-Z0-9:-]*)(?:\s(?:(?!&lt;|&gt;)[^\r\n])*?)?/?&gt;',
        _stash,
        seg,
    )
    # Bảo vệ entity literal bị double-escape (vd: &amp;nbsp;, &amp;lt;, &amp;gt;)
    protected = re.sub(
        r'&amp;(?:lt|gt|amp|quot|nbsp|#\d+|#x[0-9a-fA-F]+);',
        _stash,
        protected,
        flags=re.IGNORECASE,
    )
    protected = protected.replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")
    for idx in range(len(placeholders) - 1, -1, -1):
        protected = protected.replace(f"\x00HNTNRU{idx}\x00", placeholders[idx])
    return protected


def recursive_unescape(data):
    """Giải mã &lt;/&gt;/&amp; trong công thức LaTeX và bất đẳng thức thuần, giữ nguyên thẻ HTML đề Tin học."""
    if isinstance(data, dict):
        return {k: recursive_unescape(v) for k, v in data.items()}
    elif isinstance(data, list):
        return [recursive_unescape(v) for v in data]
    elif isinstance(data, str):
        if '&' not in data:
            return data
        math_re = re.compile(
            r'(\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|(?<!\\)\$(?!\$)[^\$\n]+?(?<!\\)\$)'
        )
        parts = math_re.split(data)
        out = []
        for idx, part in enumerate(parts):
            if idx % 2 == 1:
                out.append(part.replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&"))
            else:
                out.append(_unescape_plain_text_segment(part))
        return "".join(out)
    return data





def get_auto_numbering_prefix(para, doc, counters: dict) -> str:
    """Khôi phục lại text (Câu X / A, B / a, b / 1, 2) khi giáo viên dùng List Tự động trong Word"""
    pPr = para._p.pPr
    if pPr is None or pPr.numPr is None or pPr.numPr.numId is None:
        return ""

    numId = pPr.numPr.numId.val
    ilvl = pPr.numPr.ilvl.val if pPr.numPr.ilvl is not None else 0
    numFmt = "decimal"
    lvlText = "%1."

    try:
        if doc.part.numbering_part is not None:
            numbering_part = doc.part.numbering_part
            num = numbering_part.element.num_having_numId(numId)
            if num is not None and num.abstractNumId is not None:
                abstractNum = numbering_part.element.abstractNum_having_abstractNumId(num.abstractNumId.val)
                for lvl in abstractNum.xpath('./*[local-name()="lvl"]'):
                    if lvl.get(qn('w:ilvl')) == str(ilvl):
                        numFmt_el = lvl.xpath('./*[local-name()="numFmt"]')
                        if numFmt_el:
                            numFmt = numFmt_el[0].get(qn('w:val'))
                        lvlText_el = lvl.xpath('./*[local-name()="lvlText"]')
                        if lvlText_el:
                            lvlText = lvlText_el[0].get(qn('w:val'))
                        break
    except Exception:
        pass

    if numFmt == "lowerLetter":
        if counters.get('last_sub_numId') != numId:
            counters['sub'] = 0
            counters['last_sub_numId'] = numId
        counters['sub'] = counters.get('sub', 0) + 1
        delim = ")" if ")" in lvlText else "."
        char = chr(ord('a') + (counters['sub'] - 1) % 26)
        return f"{char}{delim} "
    elif numFmt == "upperLetter":
        if counters.get('last_opt_numId') != numId:
            counters['opt'] = 0
            counters['last_opt_numId'] = numId
        counters['opt'] = counters.get('opt', 0) + 1
        delim = ")" if ")" in lvlText else "."
        char = chr(ord('A') + (counters['opt'] - 1) % 26)
        return f"{char}{delim} "
    elif numFmt in ["upperRoman", "lowerRoman"]:
        counters['roman'] = counters.get('roman', 0) + 1
        val = counters['roman']
        roman_map = {1: 'I', 2: 'II', 3: 'III', 4: 'IV', 5: 'V', 6: 'VI', 7: 'VII', 8: 'VIII', 9: 'IX', 10: 'X'}
        roman_str = roman_map.get(val, f"I{val}")
        return f"{roman_str}. "
    else:
        # KIỂM TRA ĐẶC BIỆT: Nếu đoạn văn bản chứa các phương án trắc nghiệm tiếp nối như B., C., D. (hoặc b, c, d)
        # thì tiền tố danh sách này thực chất là phương án A (hoặc a), KHÔNG PHẢI là số thứ tự câu hỏi 1. hay Câu 1!
        raw_p_text = para.text or ""
        if re.search(r'(?:\s+|^)[B-F][\.\:\)]', raw_p_text):
            if counters.get('last_opt_numId') != numId:
                counters['opt'] = 0
                counters['last_opt_numId'] = numId
            counters['opt'] = counters.get('opt', 0) + 1
            return "A. "
        if re.search(r'(?:\s+|^)[b-d][\)\.\:]', raw_p_text):
            if counters.get('last_sub_numId') != numId:
                counters['sub'] = 0
                counters['last_sub_numId'] = numId
            counters['sub'] = counters.get('sub', 0) + 1
            return "a) "

        if "câu" in lvlText.lower() or "bài" in lvlText.lower():
            counters['q'] = counters.get('q', 0) + 1
            counters['opt'] = 0
            counters['sub'] = 0
            delim = ":" if ":" in lvlText else "."
            return f"Câu {counters['q']}{delim} "
        else:
            counters['dec'] = counters.get('dec', 0) + 1
            delim = ")" if ")" in lvlText else "."
            return f"{counters['dec']}{delim} "

def _extract_leading_group_title(html_block: str) -> str:
    """Chỉ trích xuất tiêu đề nhóm hợp lệ từ phần dẫn giữa hai câu hỏi hoặc đầu tài liệu."""
    if not html_block or not html_block.strip():
        return ""
    plain = sanitize_group_title(html_block)
    if not plain:
        return ""
    context_re = re.compile(
        r'^\s*(?:Đọc\s+(?:đoạn\s+văn|văn\s+bản|bài\s+đọc|thông\s+tin)|Read\s+the\s+(?:following|passage)|Based\s+on\s+the\s+(?:passage|information)|Dựa\s+vào\s+(?:đoạn\s+văn|thông\s+tin\s+dưới\s+đây|bảng\s+số\s+liệu))\b',
        re.IGNORECASE,
    )
    if RE_GROUP_TITLE.match(plain) or context_re.match(plain):
        return plain
    lines = [sanitize_group_title(line) for line in re.split(r'\r?\n|<br\s*/?>', html_block)]
    matched = [l for l in lines if l and (RE_GROUP_TITLE.match(l) or context_re.match(l))]
    return " ".join(matched).strip()


def split_option_and_leading_text(text: str) -> int:

    """Trả về độ dài của phần đáp án (opt_part). Phần còn lại là leading_text."""

    lines = text.split('\n')

    opt_lines = []
    has_opt_content = False

    explain_re = re.compile(
        r'^\s*(?:<[^>]+>\s*)*(?:Lời\s*giải|Lời\s*giải\s*chi\s*tiết|Hướng\s*dẫn\s*giải|Giải\s*thích|Hướng\s*dẫn|Phân\s*tích|HDG|Đáp\s*án|Đáp\s*số|ĐS|Ans|Answer)\s*[:\-=]',
        re.IGNORECASE,
    )
    context_hint_re = re.compile(
        r'^\s*(?:Đọc\s+(?:đoạn\s+văn|văn\s+bản|bài\s+đọc|thông\s+tin)|Read\s+the\s+(?:following|passage)|Based\s+on\s+the\s+(?:passage|information)|Dựa\s+vào\s+(?:đoạn\s+văn|thông\s+tin\s+dưới\s+đây|bảng\s+số\s+liệu))\b',
        re.IGNORECASE,
    )

    for i, line in enumerate(lines):

        stripped = line.strip()

        if stripped:
            plain_stripped = sanitize_group_title(stripped)
            if has_opt_content and not explain_re.match(plain_stripped):
                is_keyword = bool(RE_GROUP_TITLE.match(plain_stripped))
                is_context_hint = bool(context_hint_re.match(plain_stripped))
                if is_keyword or is_context_hint:
                    break

            has_opt_content = True

        opt_lines.append(line)

    opt_str = '\n'.join(opt_lines)

    return min(len(opt_str), len(text))





def _get_protected_html_code_ranges(text: str) -> List[tuple]:
    """Trả về danh sách (start, end) các vùng <table>, <code>, <pre>, và thẻ entity &lt;...&gt; để không cắt nhầm phương án."""
    ranges: List[tuple] = []
    for pat in (
        r'<table\b[^>]*>[\s\S]*?</table>',
        r'<(code|pre)\b[^>]*>[\s\S]*?</\1>',
        r'&lt;/?(?:!--|!DOCTYPE|[a-zA-Z][a-zA-Z0-9:-]*)(?:\s(?:(?!&lt;|&gt;)[^\r\n])*?)?/?&gt;',
    ):
        for m in re.finditer(pat, text, flags=re.IGNORECASE):
            ranges.append((m.start(), m.end()))
    return ranges


def split_merged_options(options: List[str]) -> List[str]:

    """Hàm cứu hộ: Nếu 1 phương án bị gộp nhiều đáp án (ví dụ A chứa cả B, C, D), tự động bóc tách."""

    if not options or len(options) >= 4:

        return options

    def _is_protected_pos(pos: int, ranges: List[tuple]) -> bool:
        return any(s <= pos < e for s, e in ranges)

    opt_split_pattern = re.compile(
        r'(?:^|\n|\t|\s{2,}|(?<!&lt)(?<!&gt)(?<!&amp)(?<!&quot)(?<!&nbsp)(?<=[;\.\:\?!])\s*|(?<=[\)\}\]\'\"\>])\s{2,})(?:\(?\[?([A-F])(?:[\.\:\/\)\]\-]|\b))\s*',
        re.IGNORECASE
    )

    has_merged = False

    for opt in options:
        p_ranges = _get_protected_html_code_ranges(opt)
        for m_chk in re.finditer(r'(?:(?<!&lt)(?<!&gt)(?<!&amp)(?<!&quot)(?<!&nbsp)(?<=[;\.\:\?!])\s*|\t|\s{2,})[B-F][\.\:\)\/\-]\s*', opt):
            if not _is_protected_pos(m_chk.start(), p_ranges):
                has_merged = True
                break
        if has_merged:
            break

    if not has_merged:

        return options

    new_options = []

    for opt in options:
        p_ranges = _get_protected_html_code_ranges(opt)
        matches = [m for m in opt_split_pattern.finditer(opt) if not _is_protected_pos(m.start(), p_ranges)]

        if len(matches) <= 1:

            new_options.append(opt)

        else:

            for k, m in enumerate(matches):

                char = m.group(1).upper()

                c_start = m.end()

                c_end = matches[k+1].start() if k+1 < len(matches) else len(opt)

                content = opt[c_start:c_end].strip()

                new_options.append(f"{char}. {content}")

    return new_options





def evaluate_correct_answer(options: List[Dict], full_text: str, format_weights: List[int], char_html: List[str] = None) -> str:

    """So sánh trọng số giữa các đáp án (A,B,C,D) để lọc ra đáp án chính xác nhất dựa trên định dạng."""

    def get_html(start, end):

        if not char_html: return ""

        joined = "".join(char_html[start:end])

        for tag in ['b', 'i', 'u', 'sup', 'sub']:

            joined = joined.replace(f"</{tag}><{tag}>", "")

        return joined.strip()



    for opt in options:

        if opt.get('is_asterisk'):

            if char_html:

                return f"{opt['char']}. {get_html(opt['content_start'], opt['end_idx'])}"

            else:

                opt_len = split_option_and_leading_text(opt['text_raw'])

                return f"{opt['char']}. {opt['text_raw'][:opt_len].strip()}"

            

    scored_options = []

    marker_weights = [format_weights[opt['start_idx']] if opt['start_idx'] < len(format_weights) else 0 for opt in options]
    all_markers_bold = len(marker_weights) >= 2 and all(w == 1 for w in marker_weights)

    for opt in options:

        score = 0

        start_idx = opt['start_idx']

        content_start = opt['marker_end']

        content_end = opt['end_idx']

        

        raw_mw = format_weights[start_idx] if start_idx < len(format_weights) else 0
        marker_weight = 0 if (all_markers_bold and raw_mw == 1) else raw_mw

        if marker_weight == 3: score += 1000

        elif marker_weight == 2: score += 500

        elif marker_weight == 1: score += 100

        

        if content_start < content_end:

            content_weights = format_weights[content_start:content_end]

            alnum_count = sum(1 for i in range(content_start, content_end) if i < len(full_text) and full_text[i].isalnum())

            

            if alnum_count > 0:

                formatted_chars = sum(1 for i, w in enumerate(content_weights) if w > 0 and (content_start+i) < len(full_text) and full_text[content_start+i].isalnum())

                max_w = max(content_weights) if content_weights else 0

                ratio = formatted_chars / alnum_count

                

                if ratio > 0.4:

                    if max_w == 3: score += 800

                    elif max_w == 2: score += 400

                    elif max_w == 1: score += 250

                elif formatted_chars >= 2:

                    if max_w == 3: score += 300

                    elif max_w == 2: score += 150

                    elif max_w == 1: score += 150

                    

        if char_html:

            opt_text = f"{opt['char']}. {get_html(content_start, content_end)}"

        else:

            opt_len = split_option_and_leading_text(opt['text_raw'])

            opt_text = f"{opt['char']}. {opt['text_raw'][:opt_len].strip()}"

        scored_options.append((score, opt_text))

    if not scored_options:

        return None

    best_score = max(s for s, _ in scored_options)

    if best_score <= 0:

        return None

    top_matches = [txt for s, txt in scored_options if s == best_score]

    if len(top_matches) != 1:

        return None

    return top_matches[0]





def inspect_run_formatting(rPr, run_text: str = ""):

    """

    Phát hiện toàn diện các đặc trưng định dạng dùng để đánh dấu đáp án đúng trong Word:

    1. Gạch chân (w:u): Gạch chân chữ cái A-D, a-d hoặc gạch chân toàn bộ nội dung phương án

    2. Bút dạ quang (w:highlight): Tô vàng, xanh, hồng, lục...

    3. Thùng sơn / Màu nền (w:shd): Tô nền ký tự hoặc ô

    4. Màu chữ nổi bật (w:color): Chữ đỏ, cam, xanh lá, xanh dương, tím... (khác màu đen/auto)

    5. Ký tự tick (✓, ✔, ☑)

    6. In đậm (w:b), In nghiêng (w:i), Chỉ số dưới (subscript), Chỉ số trên (superscript)

    """

    is_bold = is_italic = is_underline = is_highlighted = is_red_text = is_subscript = is_superscript = False



    if rPr is not None:

        b_node = rPr.find(qn('w:b'))

        if b_node is not None and str(b_node.get(qn('w:val'), '')).lower() not in ['none', '0', 'false', 'off']:

            is_bold = True



        i_node = rPr.find(qn('w:i'))

        if i_node is not None and str(i_node.get(qn('w:val'), '')).lower() not in ['none', '0', 'false', 'off']:

            is_italic = True



        u_node = rPr.find(qn('w:u'))

        if u_node is not None and str(u_node.get(qn('w:val'), '')).lower() not in ['none', '0', 'false', 'off']:

            is_underline = True



        hl_node = rPr.find(qn('w:highlight'))

        if hl_node is not None and str(hl_node.get(qn('w:val'), '')).lower() not in ['none', '', '0']:

            is_highlighted = True



        shd_node = rPr.find(qn('w:shd'))

        if shd_node is not None:

            shd_val = str(shd_node.get(qn('w:fill'), '')).upper()

            if shd_val not in ['', 'NONE', 'AUTO', 'FFFFFF', '000000']:

                is_highlighted = True



        c_node = rPr.find(qn('w:color'))

        if c_node is not None:

            c_val = str(c_node.get(qn('w:val'), '')).upper().strip('#')

            if c_val not in ['', 'AUTO', 'NONE', 'WINDOWSTEXT', 'DEFAULT']:
                is_neutral = False
                if len(c_val) == 6:
                    try:
                        r_c = int(c_val[0:2], 16)
                        g_c = int(c_val[2:4], 16)
                        b_c = int(c_val[4:6], 16)
                        if max(abs(r_c - g_c), abs(g_c - b_c), abs(r_c - b_c)) <= 25:
                            is_neutral = True
                    except ValueError:
                        pass
                elif c_val in ['000000', '111111', '222222', '333333', '444444', '555555', '666666', '777777', '888888', '999999', '595959', '7F7F7F', '808080', '404040', '262626']:
                    is_neutral = True
                if not is_neutral:
                    is_red_text = True



        va_node = rPr.find(qn('w:vertAlign'))

        if va_node is not None:

            val = va_node.get(qn('w:val'))

            if val == 'subscript':

                is_subscript = True

            elif val == 'superscript':

                is_superscript = True



    if any(t in run_text for t in ['✓', '✔', '☑']):

        is_red_text = True



    return is_bold, is_italic, is_underline, is_highlighted, is_red_text, is_subscript, is_superscript





def sanitize_group_title(text: str) -> str:
    """Loại bỏ sạch sẽ các thẻ HTML thừa hoặc bị vỡ (như </B>, <B>, <b>, vv.) khỏi tiêu đề nhóm."""
    if not text:
        return ""
    clean = re.sub(r'</?[a-zA-Z0-9]+[^>]*>', ' ', str(text))
    return re.sub(r'\s+', ' ', clean).strip()


def extract_formatting_from_docx(file_path: str) -> List[Dict[str, Any]]:

    """Thuật toán phân tách Câu hỏi trắc nghiệm siêu tốc và thông minh từ tệp DOCX."""

    doc = Document(file_path)

    full_text_list = []

    format_weights = []

    char_html = []

    image_mapping = {}

    img_counter = 0

    counters = {'q': 0, 'opt': 0}

    

    for p_element in doc.element.xpath('.//*[local-name()="p"]'):

        para = Paragraph(p_element, doc._body)

        raw_text = "".join(node.text for node in para._element.iter() if node.tag.endswith('}t') and node.text)

        has_text = bool(raw_text.strip())

        has_media = bool(para._element.xpath('.//*[local-name()="drawing" or local-name()="pict" or local-name()="object" or local-name()="oMath"]'))

        if not has_text and not has_media:

            full_text_list.append("\n")

            format_weights.append(0)

            char_html.append("\n")

            continue

            

        prefix = get_auto_numbering_prefix(para, doc, counters)

        if prefix:

            para_text_strip = raw_text.strip()

            is_numbering_text = RE_NUMBERING.match(para_text_strip)

            is_group_title = RE_GROUP_TITLE.match(para_text_strip)

            

            if not is_numbering_text and not is_group_title:

                full_text_list.append(prefix)

                format_weights.extend([0] * len(prefix))

                char_html.extend(list(prefix))

                

        for node in para._element.xpath('.//*[local-name()="t" or local-name()="sym" or local-name()="tab" or local-name()="br" or local-name()="cr" or local-name()="drawing" or local-name()="pict" or local-name()="object" or local-name()="oMath"]'):

            if node.xpath('ancestor::*[local-name()="Fallback"]'):

                continue

            if node.xpath('ancestor::*[local-name()="oMath"]') and not node.tag.endswith('}oMath'):

                continue

                

            if node.tag.endswith('}tab'):

                full_text_list.append("\t")

                format_weights.append(0)

                char_html.append("\t")

            elif node.tag.endswith('}br') or node.tag.endswith('}cr'):

                full_text_list.append("\n")

                format_weights.append(0)

                char_html.append("\n")

            elif node.tag.endswith('}oMath'):

                try:

                    math_latex = parse_omath(node)

                    if math_latex:

                        encoded_math = math_latex.replace("<", "&lt;").replace(">", "&gt;")

                        math_tag = f" \\({encoded_math}\\) "

                        full_text_list.append(math_tag)

                        format_weights.extend([0] * len(math_tag))

                        for char in math_tag:

                            char_html.append(f"<i>{char}</i>")

                except Exception:

                    pass

            elif node.tag.endswith('}drawing') or node.tag.endswith('}pict') or node.tag.endswith('}object'):

                if not (node.tag.endswith('}pict') and node.xpath('.//*[local-name()="object"]')):

                    math_latex = _try_extract_equation_latex(node, doc)

                    if math_latex:

                        r = node.getparent()

                        rPr = r.xpath('./*[local-name()="rPr"]')[0] if r is not None and r.tag.endswith('}r') and r.xpath('./*[local-name()="rPr"]') else None

                        is_bold, _is_it, is_underline, is_highlighted, is_red_text, _is_sub, _is_sup = inspect_run_formatting(rPr, "")

                        weight = 3 if (is_red_text or is_highlighted or is_underline) else (1 if is_bold else 0)

                        encoded_math = math_latex.replace("<", "&lt;").replace(">", "&gt;")

                        math_tag = f" \\({encoded_math}\\) "

                        full_text_list.append(math_tag)

                        format_weights.extend([weight] * len(math_tag))

                        for char in math_tag:

                            char_html.append(f"<i>{char}</i>")

                        continue

                img_nodes = _get_owned_image_nodes(node)

                if not img_nodes:

                    continue

                extent = node.xpath('.//*[local-name()="extent"]')

                img_style = "max-width: 100%; height: auto;"
                px_width = 0

                if extent:

                    try:

                        cx = int(extent[0].get('cx', 0))

                        if cx > 0:

                            px_width = int(cx / 9525)

                            if px_width <= 2:

                                continue

                            img_style = f"width: {px_width}px; max-width: 100%; height: auto; vertical-align: middle; margin: 4px;"

                    except Exception:

                        pass

                if not px_width:

                    try:

                        shapes = node.xpath('.//*[local-name()="shape"]')

                        for s in shapes:

                            s_style = s.get('style', '')

                            w_match = re.search(r'width:\s*([0-9.]+)\s*(pt|in|px)?', s_style, re.IGNORECASE)

                            if w_match:

                                val = float(w_match.group(1))

                                unit = (w_match.group(2) or 'px').lower()

                                if unit == 'pt':

                                    px_width = int(val * 1.3333)

                                elif unit == 'in':

                                    px_width = int(val * 96)

                                else:

                                    px_width = int(val)

                                if px_width <= 2:

                                    break

                                img_style = f"width: {px_width}px; max-width: 100%; height: auto; vertical-align: middle; margin: 4px;"

                                break

                        if px_width > 0 and px_width <= 2:

                            continue

                    except Exception:

                        pass

                        

                processed_rids = set()

                for img_node in img_nodes:

                    try:

                        if img_node.tag.endswith('}svgBlip') and img_node.xpath('ancestor::*[local-name()="blip"]'):

                            continue



                        rId, image_part = find_image_part_and_id(img_node, doc)

                        if rId and rId not in processed_rids and image_part is not None:

                            processed_rids.add(rId)

                            mime_type = image_part.content_type

                            blob = image_part.blob

                            if not blob or len(blob) < 50:

                                continue



                            processed_blob, processed_mime = process_image_blob(blob, mime_type)

                            if not processed_blob:

                                continue



                            img_url = upload_image_to_r2(processed_blob, mime_type=processed_mime)

                            img_tag = None

                            if img_url:

                                img_tag = f"<br><img src='{img_url}' class='quiz-image' style='{img_style}' /><br>"

                            elif processed_mime and processed_mime.startswith("image/"):

                                b64_encoded = base64.b64encode(processed_blob).decode('utf-8')

                                img_tag = f"<br><img src='data:{processed_mime};base64,{b64_encoded}' class='quiz-image' style='{img_style}' /><br>"

                            

                            if img_tag:

                                img_counter += 1

                                placeholder = make_image_placeholder(img_counter)

                                image_mapping[placeholder] = img_tag

                                img_ph = f" {placeholder} " if (px_width > 0 and px_width <= 60) else f"\n{placeholder}\n"
                                full_text_list.append(img_ph)

                                format_weights.extend([0] * len(img_ph))

                                char_html.extend(list(img_ph))

                    except Exception as img_err:

                        print(f"[CẢNH BÁO] Không thể xử lý ảnh: {img_err}")

            elif node.tag.endswith('}t') or node.tag.endswith('}sym'):

                r = node.getparent()

                rPr = r.xpath('./*[local-name()="rPr"]')[0] if r is not None and r.tag.endswith('}r') and r.xpath('./*[local-name()="rPr"]') else None

                run_text = _decode_w_sym(node) if node.tag.endswith('}sym') else _convert_symbol_font_text(rPr, node.text)

                if not run_text: continue

                is_bold, is_italic, is_underline, is_highlighted, is_red_text, is_subscript, is_superscript = inspect_run_formatting(rPr, run_text)

                

                full_text_list.append(run_text)

                weight = 3 if (is_red_text or is_highlighted or is_underline) else (1 if is_bold else 0)

                format_weights.extend([weight] * len(run_text))

                

                safe_run_text = re.sub(r'&(?=(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);)', '&amp;', run_text)
                for char in safe_run_text:

                    encoded_char = char.replace("<", "&lt;").replace(">", "&gt;")

                    if is_subscript: encoded_char = f"<sub>{encoded_char}</sub>"

                    if is_superscript: encoded_char = f"<sup>{encoded_char}</sup>"

                    if is_italic: encoded_char = f"<i>{encoded_char}</i>"

                    if is_underline and not is_red_text: encoded_char = f"<u>{encoded_char}</u>"

                    if is_bold and not is_red_text: encoded_char = f"<b>{encoded_char}</b>"

                    char_html.append(encoded_char)

            

        full_text_list.append("\n")

        format_weights.append(0)

        char_html.append("\n")

        

    full_text = "".join(full_text_list)



    def get_html(start, end):

        joined = "".join(char_html[start:end])

        for tag in ['b', 'i', 'u', 'sup', 'sub']:

            joined = joined.replace(f"</{tag}><{tag}>", "")

        return joined.strip()



    # Nhận diện biểu thức phân đoạn

    from core.text_parser import extract_explain_from_block

    q_regex = r'(?i:(?:^|\n)\s*(?:(?:\[|\()?\s*(?:Câu\s*hỏi|Câu|Bài|Question|Q)\s*\d*[\.\:\-\/\)]?\s*(?:\]|\))?|(?<![a-zA-Z0-9])\d+[\.\:\)\/])(?:\s+|$))'

    opt_regex = r'(?:^|\n|\t|\s{2,}|(?<=[;\.\:\?!])\s*|(?<=[\)\}\]\'\"\>])\s*|(?<=\s)(?=[B-F](?:<[^>]+>\s*)*[\.\:\)\/\-]))(?:\(?\[?(\*?[A-F])(?:<[^>]+>\s*)*(?:[\.\:\/\)\]\-]|\b))(?:\s+|$)'

    token_pattern = re.compile(f'({q_regex})|({opt_regex})')

    

    matches = list(token_pattern.finditer(full_text))

    if not matches: return []



    extracted_data = []

    current_q_start = 0

    current_q_end = 0

    options = []

    last_idx = 0

    state = "OUTSIDE"

    shared_context = ""
    current_section_header = ""

    

    for m in matches:

        is_question = m.group(1) is not None

        is_option = m.group(2) is not None

        match_start = m.start()

        match_end = m.end()

        text_between = full_text[last_idx:match_start]

        

        if is_question:
            # Nếu chỉ khớp số trần (\d+.) nhưng ngay sau đó cùng dòng lại có phương án B, C -> đây là dòng phương án của câu trước, không phải câu hỏi mới!
            if not re.search(r'(?i:Câu|Bài|Question|Q)', m.group(1)):
                nl_pos = full_text.find('\n', match_end)
                line_rest = full_text[match_end:nl_pos if nl_pos != -1 else len(full_text)]
                if re.search(r'(?:\s+|^)[B-F][\.\:\)]', line_rest) or re.search(r'(?:\s+|^)[b-d][\)\.\:]', line_rest):
                    continue

            if state == "IN_OPTION" and options:

                opt_len = split_option_and_leading_text(text_between)

                options[-1]['text_raw'] += text_between[:opt_len]

                options[-1]['end_idx'] = last_idx + opt_len

                lead_part_raw = text_between[opt_len:]

                

                correct_ans = evaluate_correct_answer(options, full_text, format_weights, char_html)

                q_text_html = get_html(current_q_start, current_q_end)

                opts_html = [f"{opt['char']}. {get_html(opt['content_start'], opt['end_idx'])}" for opt in options]

                q_text_clean, explain = extract_explain_from_block(q_text_html)

                if not explain and opts_html:

                    last_opt_clean, explain = extract_explain_from_block(opts_html[-1])

                    if explain:

                        opts_html[-1] = last_opt_clean

                    

                extracted_data.append({

                    "group_title": sanitize_group_title(shared_context),

                    "question": q_text_clean,

                    "options": opts_html,

                    "correct_answer": correct_ans,

                    "explain": explain

                })
                shared_context = ""

                

                if lead_part_raw.strip():

                    extracted_grp = _extract_leading_group_title(get_html(last_idx + opt_len, match_start))
                    if extracted_grp:
                        shared_context = extracted_grp
                        current_section_header = extracted_grp

                current_q_start = match_end

                current_q_end = match_end

            elif state == "IN_QUESTION":

                q_text = get_html(current_q_start, match_start)

                if q_text.strip():

                    q_text_clean, explain = extract_explain_from_block(q_text)

                    grp_upper = str(current_section_header or shared_context or '').upper()

                    is_essay = ("TỰ LUẬN" in grp_upper or "TU LUAN" in grp_upper or "PHẦN IV" in grp_upper or "PHẦN 4" in grp_upper) or bool(re.search(r'\(?\[?\s*Tự\s*luận\s*\]?\)?', q_text_clean, re.IGNORECASE))

                    q_type = "essay" if is_essay else "short_answer"

                    extracted_data.append({

                        "group_title": sanitize_group_title(shared_context),

                        "question": q_text_clean,

                        "type": q_type,

                        "options": [],

                        "correct_answer": "",

                        "explain": explain

                    })
                    shared_context = ""

                current_q_start = match_end

                current_q_end = match_end

            elif state == "OUTSIDE":

                opt_len = split_option_and_leading_text(text_between)

                lead_part_raw = text_between[opt_len:]

                if lead_part_raw.strip():

                    extracted_grp = _extract_leading_group_title(get_html(last_idx + opt_len, match_start))
                    if extracted_grp:
                        shared_context = extracted_grp
                        current_section_header = extracted_grp

                current_q_start = match_end

                current_q_end = match_end

            else:

                current_q_start = match_end

                current_q_end = match_end

                

            options = []

            state = "IN_QUESTION"

            

        elif is_option:

            char_raw = m.group(3).upper() if m.group(3) else 'A'

            is_asterisk = '*' in char_raw

            char = char_raw.replace('*', '').strip()

            

            if state == "IN_QUESTION":

                current_q_end = match_start

            elif state == "IN_OPTION" and options:

                options[-1]['text_raw'] += text_between

                options[-1]['end_idx'] = match_start

                

            state = "IN_OPTION"

            options.append({

                'char': char,

                'start_idx': m.start(3) if m.start(3) != -1 else match_start,

                'content_start': match_end,

                'text_raw': "",

                'marker_end': match_end,

                'is_asterisk': is_asterisk,

                'end_idx': match_end

            })

            

        last_idx = match_end

        

    if state == "IN_OPTION" and options:

        text_between = full_text[last_idx:]

        opt_len = split_option_and_leading_text(text_between)

        options[-1]['text_raw'] += text_between[:opt_len]

        options[-1]['end_idx'] = last_idx + opt_len

        

        correct_ans = evaluate_correct_answer(options, full_text, format_weights, char_html)

        q_text_html = get_html(current_q_start, current_q_end)

        opts_html = [f"{opt['char']}. {get_html(opt['content_start'], opt['end_idx'])}" for opt in options]

        q_text_clean, explain = extract_explain_from_block(q_text_html)

        if not explain and opts_html:

            last_opt_clean, explain = extract_explain_from_block(opts_html[-1])

            if explain:

                opts_html[-1] = last_opt_clean

        extracted_data.append({

            "group_title": sanitize_group_title(shared_context),

            "question": q_text_clean,

            "options": opts_html,

            "correct_answer": correct_ans,

            "explain": explain

        })

    elif state == "IN_QUESTION":

        q_text = get_html(current_q_start, len(full_text))

        if q_text.strip():

            q_text_clean, explain = extract_explain_from_block(q_text)

            grp_upper = str(current_section_header or shared_context or '').upper()

            is_essay = ("TỰ LUẬN" in grp_upper or "TU LUAN" in grp_upper or "PHẦN IV" in grp_upper or "PHẦN 4" in grp_upper) or bool(re.search(r'\(?\[?\s*Tự\s*luận\s*\]?\)?', q_text_clean, re.IGNORECASE))

            q_type = "essay" if is_essay else "short_answer"

            extracted_data.append({

                "group_title": sanitize_group_title(shared_context),

                "question": q_text_clean,

                "type": q_type,

                "options": [],

                "correct_answer": "",

                "explain": explain

            })



    try:

        answer_key = extract_answer_key_from_doc(doc, full_text)

        if answer_key:

            extracted_data = reconcile_quiz_with_answer_key(extracted_data, answer_key)

    except Exception as e:

        print(f"[CẢNH BÁO] Lỗi đọc bảng đáp án: {e}")



    for q_item in extracted_data:

        if q_item.get("type", "mcq") == "mcq" and q_item.get("options"):

            q_item["options"] = split_merged_options(q_item["options"])

            if q_item.get("correct_answer"):

                q_item["correct_answer"] = align_mcq_correct_answer(q_item["correct_answer"], q_item["options"])



    if image_mapping:

        extracted_data = replace_placeholders(extracted_data, image_mapping)



    return extracted_data





def parse_hocnhanhtn_tf_table(table: Table) -> Optional[Dict[str, bool]]:

    """

    Kiểm tra và bóc tách bảng đáp án Đúng/Sai đặt ngay dưới từng câu hỏi (chuẩn HocNhanhTN Cách 2).

    Trả về dict {'a': bool, 'b': bool, 'c': bool, 'd': bool} nếu phát hiện, ngược lại None.

    Hàm này duy trì tương thích ngược 100% với các hàm gọi cũ.

    """

    res = parse_hocnhanhtn_tf_table_full(table)

    if res:

        return res[0]

    return None





def _process_p_element(p_element, doc, counters: dict, image_mapping: dict) -> str:

    """Xử lý định dạng HTML, toán LaTeX và hình ảnh cho một phần tử paragraph <w:p>"""

    para = Paragraph(p_element, doc._body)

    raw_text = "".join(
        node.text
        for node in para._element.xpath('.//*[local-name()="t" and not(ancestor::*[local-name()="Fallback"])]')
        if node.text
    )

    has_text = bool(raw_text.strip())

    has_media = bool(para._element.xpath('.//*[(local-name()="drawing" or local-name()="pict" or local-name()="object" or local-name()="oMath") and not(ancestor::*[local-name()="Fallback"])]'))

    if not has_text and not has_media:

        return ""

    raw_strip = raw_text.strip()
    if re.match(r'^\s*(?:Câu\s*hỏi|Câu|Bài|Question|Q)\s*\d+', raw_strip, re.IGNORECASE):
        counters['opt'] = 0
        counters['sub'] = 0

    is_heading_para = bool(
        RE_GROUP_TITLE.match(raw_strip)
        or re.match(r'^\s*(?:\d+\.\d+|[A-D]\.|[IVX]+\.)\s*(?:Nhận\s*biết|Biết|Thông\s*hiểu|Vận\s*dụng(?:\s*cao)?)\b', raw_strip, re.IGNORECASE)
        or re.match(r'^\s*(?:BẢNG\s+)?ĐÁP\s+ÁN\b', raw_strip, re.IGNORECASE)
    )

    para_text = ""

    prefix = get_auto_numbering_prefix(para, doc, counters)

    if prefix:

        para_text_strip = raw_strip

        is_numbering_text = RE_NUMBERING.match(para_text_strip)

        is_group_title = RE_GROUP_TITLE.match(para_text_strip)

        if not is_numbering_text and not is_group_title:

            para_text += prefix



    for node in para._element.xpath('.//*[local-name()="t" or local-name()="sym" or local-name()="tab" or local-name()="br" or local-name()="cr" or local-name()="drawing" or local-name()="pict" or local-name()="object" or local-name()="oMath"]'):

        if node.xpath('ancestor::*[local-name()="Fallback"]'):

            continue

        if node.xpath('ancestor::*[local-name()="oMath"]') and not node.tag.endswith('}oMath'):

            continue



        if node.tag.endswith('}tab'):

            para_text += "\t"

        elif node.tag.endswith('}br') or node.tag.endswith('}cr'):

            para_text += "\n"

        elif node.tag.endswith('}oMath'):

            math_latex = parse_omath(node)

            if math_latex:

                encoded_math = math_latex.replace("<", "&lt;").replace(">", "&gt;")

                para_text += f" \\({encoded_math}\\) "

        elif node.tag.endswith('}drawing') or node.tag.endswith('}pict') or node.tag.endswith('}object'):

            if not (node.tag.endswith('}pict') and node.xpath('.//*[local-name()="object"]')):

                math_latex = _try_extract_equation_latex(node, doc)

                if math_latex:

                    r = node.getparent()

                    rPr = r.xpath('./*[local-name()="rPr"]')[0] if r is not None and r.tag.endswith('}r') and r.xpath('./*[local-name()="rPr"]') else None

                    _is_b, _is_i, is_underline, is_highlighted, is_red_text, _is_sub, _is_sup = inspect_run_formatting(rPr, "")

                    encoded_math = math_latex.replace("<", "&lt;").replace(">", "&gt;")

                    math_chunk = f" \\({encoded_math}\\) "

                    if (is_red_text or is_highlighted or is_underline) and not is_heading_para:

                        para_text += f"<MARK>{math_chunk}</MARK>"

                    else:

                        para_text += math_chunk

                    continue

            img_nodes = _get_owned_image_nodes(node)

            if not img_nodes:

                continue

            extent = node.xpath('.//*[local-name()="extent"]')

            img_style = "max-width: 100%; height: auto;"
            px_width = 0

            if extent:

                try:

                    cx = int(extent[0].get('cx', 0))

                    if cx > 0:

                        px_width = int(cx / 9525)

                        if px_width <= 2:

                            continue

                        img_style = f"width: {px_width}px; max-width: 100%; height: auto; vertical-align: middle; margin: 4px;"

                except Exception:

                    pass

            if not px_width:

                try:

                    shapes = node.xpath('.//*[local-name()="shape"]')

                    for s in shapes:

                        s_style = s.get('style', '')

                        w_match = re.search(r'width:\s*([0-9.]+)\s*(pt|in|px)?', s_style, re.IGNORECASE)

                        if w_match:

                            val = float(w_match.group(1))

                            unit = (w_match.group(2) or 'px').lower()

                            if unit == 'pt':

                                px_width = int(val * 1.3333)

                            elif unit == 'in':

                                px_width = int(val * 96)

                            else:

                                px_width = int(val)

                            if px_width <= 2:

                                break

                            img_style = f"width: {px_width}px; max-width: 100%; height: auto; vertical-align: middle; margin: 4px;"

                            break

                    if px_width > 0 and px_width <= 2:

                        continue

                except Exception:

                    pass



            processed_rids = set()

            for img_node in img_nodes:

                try:

                    if img_node.tag.endswith('}svgBlip') and img_node.xpath('ancestor::*[local-name()="blip"]'):

                        continue



                    rId, image_part = find_image_part_and_id(img_node, doc)

                    if rId and rId not in processed_rids and image_part is not None:

                        processed_rids.add(rId)

                        mime_type = image_part.content_type

                        blob = image_part.blob

                        if not blob or len(blob) < 50:

                            continue



                        processed_blob, processed_mime = process_image_blob(blob, mime_type)

                        if not processed_blob:

                            continue



                        img_url = upload_image_to_r2(processed_blob, mime_type=processed_mime)

                        img_tag = None

                        if img_url:

                            img_tag = f"<img src='{img_url}' class='quiz-image' style='{img_style}' />"

                        elif processed_mime and processed_mime.startswith("image/"):

                            b64_encoded = base64.b64encode(processed_blob).decode('utf-8')

                            img_tag = f"<img src='data:{processed_mime};base64,{b64_encoded}' class='quiz-image' style='{img_style}' />"



                        if img_tag:

                            img_counter = len(image_mapping) + 1

                            placeholder = make_image_placeholder(img_counter)

                            image_mapping[placeholder] = img_tag

                            if px_width > 0 and px_width <= 60:
                                para_text += f" {placeholder} "
                            else:
                                para_text += f"\n{placeholder}\n"

                except Exception as img_err:

                    print(f"[CẢNH BÁO] parse_docx_to_marked_text lỗi ảnh: {img_err}")

        elif node.tag.endswith('}t') or node.tag.endswith('}sym'):

            r = node.getparent()

            rPr = r.xpath('./*[local-name()="rPr"]')[0] if r is not None and r.tag.endswith('}r') and r.xpath('./*[local-name()="rPr"]') else None

            run_text = _decode_w_sym(node) if node.tag.endswith('}sym') else _convert_symbol_font_text(rPr, node.text)

            if not run_text: continue

            is_bold, is_italic, is_underline, is_highlighted, is_red_text, is_subscript, is_superscript = inspect_run_formatting(rPr, run_text)



            formatted_text = re.sub(r'&(?=(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);)', '&amp;', run_text).replace("<", "&lt;").replace(">", "&gt;")

            if is_subscript: formatted_text = f"<sub>{formatted_text}</sub>"

            if is_superscript: formatted_text = f"<sup>{formatted_text}</sup>"

            if is_italic: formatted_text = f"<i>{formatted_text}</i>"

            if is_underline: formatted_text = f"<u>{formatted_text}</u>"

            if is_bold: formatted_text = f"<b>{formatted_text}</b>"



            is_explicit_false_run = bool(re.match(r'^\s*[\(\[]\s*(?:S|Sai|False|F)\s*[\)\]]\s*$', run_text, re.IGNORECASE))

            if (is_red_text or is_highlighted) and not is_heading_para and not is_explicit_false_run:

                para_text += f"<MARK>{formatted_text}</MARK>"

            elif is_underline and not is_heading_para and not is_explicit_false_run and re.match(r'^\s*\(?\[?\*?[A-Fa-f\d][\)\.\:\-\]\/]', run_text):

                para_text += f"<MARK>{formatted_text}</MARK>"

            else:

                para_text += formatted_text



    return para_text





def is_cell_shaded(cell) -> bool:

    """Kiểm tra xem ô bảng Word có được tô màu nền (highlight/shading) hay không"""

    try:

        tcPr = cell._tc.get_or_add_tcPr()

        shd = tcPr.find(qn('w:shd'))

        if shd is not None:

            fill = str(shd.get(qn('w:fill'), '')).upper()

            if fill and fill not in ['AUTO', 'NONE', 'FFFFFF', '000000', 'CLEAR']:

                return True

    except Exception:

        pass

    return False





def _extract_cell_content(cell, doc=None, counters: Optional[dict] = None, image_mapping: Optional[dict] = None) -> str:

    """Trích xuất nội dung văn bản, LaTeX và hình ảnh trong một ô bảng Word"""

    if not cell:

        return ""

    if doc is not None and counters is not None and image_mapping is not None:

        cell_paras = []

        for cp in cell._element.xpath(
            './/*[local-name()="p" and not(ancestor::*[local-name()="txbxContent"]) and not(ancestor::*[local-name()="Fallback"])]'
        ):

            pt = _process_p_element(cp, doc, counters, image_mapping)

            if pt.strip():

                cell_paras.append(pt.strip())

        return " ".join(cell_paras)

    return cell.text.strip()


def _extract_layout_cell_lines(cell, doc=None, counters: Optional[dict] = None, image_mapping: Optional[dict] = None) -> str:
    """Trích xuất nội dung ô bảng dàn trang câu hỏi và giữ nguyên dấu xuống dòng giữa các đoạn văn."""
    if not cell:
        return ""
    if doc is not None and counters is not None and image_mapping is not None:
        cell_paras = []
        for cp in cell._element.xpath(
            './/*[local-name()="p" and not(ancestor::*[local-name()="txbxContent"]) and not(ancestor::*[local-name()="Fallback"])]'
        ):
            pt = _process_p_element(cp, doc, counters, image_mapping)
            if pt.strip():
                cell_paras.append(pt.strip())
        return "\n".join(cell_paras)
    return cell.text.strip()





def is_answer_key_table(table: Table) -> bool:

    """Kiểm tra xem bảng có phải là Bảng đáp án tổng hợp ở cuối đề thi không."""

    if not table or not table.rows or len(table.rows) < 2:

        return False



    if len(table.rows) >= 2:

        r0 = [c.text.strip() for c in table.rows[0].cells]

        r1 = [c.text.strip() for c in table.rows[1].cells]

        if r0 and r1:
            has_header_pair = (
                any(k in r0[0].lower() for k in ['câu', 'bài', 'tt', 'stt']) and
                any(k in r1[0].lower() for k in ['đáp án', 'đáp số', 'chọn', 'đ/a', 'kết quả', 'phương án'])
            )
            if has_header_pair:
                return True

        if len(table.rows) == 2:
            nums = [c for c in r0 if re.search(r'(?:Câu\s*)?\d+', c)]
            ans_chars = [c for c in r1 if re.match(r'^[A-FĐS]$', c, re.IGNORECASE) or re.search(r'^[a-d][\.\:\)\ blank\/\-\s]*(?:Đ|S)', c, re.IGNORECASE)]
            if len(nums) >= 3 and len(ans_chars) >= len(nums) * 0.7:
                return True

        if len(table.rows) >= 4 and len(table.rows) % 2 == 0 and len(table.rows[0].cells) >= 3:
            all_pairs_valid = True
            for r_idx in range(0, len(table.rows), 2):
                top_vals = [c.text.strip() for c in table.rows[r_idx].cells if c.text.strip()]
                bot_vals = [c.text.strip() for c in table.rows[r_idx + 1].cells if c.text.strip()]
                if len(top_vals) < 3 or len(bot_vals) < 3:
                    all_pairs_valid = False
                    break
                num_matches = sum(1 for v in top_vals if re.fullmatch(r'(?:Câu\s*)?\d+[\.\:\)]?', v, re.IGNORECASE))
                ans_matches = sum(
                    1
                    for v in bot_vals
                    if re.fullmatch(r'[A-F]', v, re.IGNORECASE)
                    or re.search(r'^[a-d][\.\:\)\/\-\s]*(?:Đ|S)\b', v, re.IGNORECASE)
                )
                if num_matches < len(top_vals) * 0.8 or ans_matches < len(bot_vals) * 0.8:
                    all_pairs_valid = False
                    break
            if all_pairs_valid:
                return True



    h_texts = [c.text.strip().lower() for c in table.rows[0].cells]
    # Bảng câu hỏi hoặc ngân hàng đề tuyệt đối KHÔNG PHẢI bảng đáp án
    has_question_content_col = any(any(k in h for k in ['nội dung', 'câu hỏi', 'phương án', 'lựa chọn']) for h in h_texts)
    if has_question_content_col:
        return False


    has_q_col = any(re.search(r'^(?:câu|stt|số tt)\b', h) for h in h_texts)

    has_a_col = any(re.search(r'^(?:đáp án|đa|key|kết quả)\b', h) for h in h_texts)

    if has_q_col and has_a_col:

        short_ans_count = 0

        for r in table.rows[1:min(6, len(table.rows))]:

            for c in r.cells:

                txt = c.text.strip()

                if re.match(r'^[A-F]$', txt, re.IGNORECASE) or re.match(r'^[ĐS]$', txt, re.IGNORECASE):

                    short_ans_count += 1

        if short_ans_count >= 2:

            return True

    # Bảng Đúng / Sai: cột Câu (hoặc cột 0 rỗng nhưng hàng dữ liệu là số câu) và các cột a, b, c, d
    sample_rows = table.rows[1:min(6, len(table.rows))]
    has_col0_nums = (
        len(h_texts) >= 5
        and h_texts[0] == ''
        and bool(sample_rows)
        and sum(1 for r in sample_rows if re.fullmatch(r'(?:câu\s*)?\d+[\.\:\)]?', r.cells[0].text.strip(), re.IGNORECASE)) >= max(1, int(len(sample_rows) * 0.7))
    )
    has_q_col_or_nums = has_q_col or has_col0_nums

    col_a_idx = next((i for i, h in enumerate(h_texts) if re.fullmatch(r'a[\.\:\)]?', h)), None)
    col_b_idx = next((i for i, h in enumerate(h_texts) if re.fullmatch(r'b[\.\:\)]?', h)), None)
    col_c_idx = next((i for i, h in enumerate(h_texts) if re.fullmatch(r'c[\.\:\)]?', h)), None)
    col_d_idx = next((i for i, h in enumerate(h_texts) if re.fullmatch(r'd[\.\:\)]?', h)), None)
    tf_col_indices = [col_a_idx, col_b_idx, col_c_idx, col_d_idx]
    has_exact_tf_cols = all(idx is not None for idx in tf_col_indices)

    has_tf_cols = has_exact_tf_cols or (
        has_q_col and any('a' in h for h in h_texts) and any('b' in h for h in h_texts) and any('c' in h for h in h_texts) and any('d' in h for h in h_texts)
    )
    if has_q_col_or_nums and has_tf_cols:
        tf_count = 0
        total_checked = 0
        for r in sample_rows:
            indices_to_check = tf_col_indices if has_exact_tf_cols else range(len(r.cells))
            for ci in indices_to_check:
                if ci < len(r.cells):
                    txt = r.cells[ci].text.strip().lower()
                    if txt:
                        total_checked += 1
                        if txt in ['đ', 's', 'đúng', 'sai', 't', 'f', '✓', '✔']:
                            tf_count += 1
        if tf_count >= 2 and (not has_exact_tf_cols or (total_checked > 0 and tf_count >= total_checked * 0.7)):
            return True

    return False





def parse_hocnhanhtn_tf_table_full(table: Table, doc=None, counters=None, image_mapping=None) -> Optional[Tuple[Dict[str, bool], List[str]]]:
    """
    Bóc tách bảng Đúng / Sai toàn diện và trả về cả đáp án lẫn nội dung mệnh đề:
    - Bảng dọc 3 cột hoặc 4 cột: [Ý], [Mệnh đề/Khẳng định/Lệnh hỏi], [Đúng], [Sai]
    - Bảng dọc 2 cột: [Mệnh đề], [Đúng/Sai hoặc Đ/S]
    - Bảng ngang: Hàng chứa các ý a, b, c, d; Hàng tiếp theo chứa Đ, S (hoặc kèm nội dung)
    - Bảng không tiêu đề nhưng bắt đầu bằng ý a, b, c, d
    - Đánh dấu bằng ký tự (x, v, 1, ✓, ✔, Đ) hoặc tô màu nền (cell shading).
    Trả về: (tf_dict, statements) nếu phát hiện, ngược lại None.
    """
    if not table or not table.rows or len(table.rows) < 2:
        return None

    num_rows = len(table.rows)

    # 1. KIỂM TRA DẠNG NGANG (Hàng chứa a, b, c, d; Hàng tiếp theo chứa Đ, S)
    for r_idx in range(num_rows - 1):
        row_labels = [c.text.strip().lower() for c in table.rows[r_idx].cells]
        matched_cols = {}
        for c_idx, lab in enumerate(row_labels):
            m = re.match(r'^\s*(?:(?:lệnh hỏi|ý|phương án|mệnh đề|câu)\s*)?([a-d])[\)\.\:\-]?\s*$', lab, re.IGNORECASE)
            if m:
                matched_cols[m.group(1).lower()] = c_idx

        if len(matched_cols) >= 2:
            val_row_idx = None
            content_row_idx = None
            for next_r in range(r_idx + 1, num_rows):
                test_vals = [c.text.strip().lower() for c in table.rows[next_r].cells]
                is_val_row = any(re.match(r'^(?:[đstf10xv✓✔]|đúng|sai|true|false)$', v.strip(), re.IGNORECASE) for v in test_vals if v.strip())
                if is_val_row:
                    val_row_idx = next_r
                    if next_r == r_idx + 2:
                        content_row_idx = r_idx + 1
                    break

            if val_row_idx is not None:
                row_vals = [c.text.strip().lower() for c in table.rows[val_row_idx].cells]
                tf_dict = {}
                statements = []
                for char_key in ['a', 'b', 'c', 'd']:
                    if char_key in matched_cols:
                        c_idx = matched_cols[char_key]
                        if c_idx < len(row_vals):
                            val_str = row_vals[c_idx]
                            is_t = bool(re.search(r'\b(?:[đt1v✓✔]|đúng|true)\b', val_str, re.IGNORECASE)) and not bool(re.search(r'\b(?:[sf0]|sai|false)\b', val_str, re.IGNORECASE))
                            tf_dict[char_key] = is_t
                        if content_row_idx is not None and c_idx < len(table.rows[content_row_idx].cells):
                            cell = table.rows[content_row_idx].cells[c_idx]
                            cnt = _extract_cell_content(cell, doc, counters, image_mapping)
                            cnt_clean = re.sub(r'^\s*\(?\[?(?:Ý\s*)?[a-d][\)\.\:\-\]\/]?\s*', '', cnt, flags=re.IGNORECASE).strip()
                            if len(cnt_clean) > 3:
                                statements.append(f"{char_key}) {cnt_clean}")

                if len(tf_dict) >= 2:
                    for c in ['a', 'b', 'c', 'd']:
                        if c not in tf_dict:
                            tf_dict[c] = False
                    if len(statements) < 2:
                        statements = []
                    return tf_dict, statements

    # 2. KIỂM TRA DẠNG DỌC
    header_texts = [c.text.strip().lower() for c in table.rows[0].cells]
    col_correct = None
    col_false = None
    col_combined = None
    col_label = None
    col_content = None
    start_row = 1

    for idx, h in enumerate(header_texts):
        if re.search(r'(?:đúng\s*[\/\-]\s*sai|đ\s*[\/\-]\s*s|kết quả|ket qua|lựa chọn|lua chon|chọn)', h, re.IGNORECASE):
            col_combined = idx
        elif re.search(r'(?:^|[\s\(])(?:đúng|dung|true|đ|t)(?:[\s\)]|$)', h, re.IGNORECASE) and not re.search(r'sai|false', h, re.IGNORECASE):
            col_correct = idx
        elif re.search(r'(?:^|[\s\(])(?:sai|false|s|f)(?:[\s\)]|$)', h, re.IGNORECASE):
            col_false = idx
        elif any(k in h for k in ['lệnh hỏi', 'lenh hoi', 'ý hỏi', 'phương án', 'mệnh đề', 'khẳng định', 'phát biểu', 'nội dung', 'câu', 'ý kiến', 'thông tin']):
            if any(k in h for k in ['lệnh hỏi', 'lenh hoi', 'ý hỏi', 'ý', 'kí hiệu', 'ký hiệu', 'stt']):
                col_label = idx
            else:
                col_content = idx
        elif any(k in h for k in ['ý', 'stt', 'kí hiệu', 'ký hiệu']):
            col_label = idx

    if (col_correct is None or col_false is None) and col_combined is None:
        r0_cells = [c.text.strip() for c in table.rows[0].cells]
        if len(r0_cells) >= 3 and re.search(r'^[a-d][\)\.\:\-]', r0_cells[0], re.IGNORECASE):
            c1_m = any(k in r0_cells[1].lower() for k in ['x', 'v', '✓', '✔', '1', 'đ', 's'])
            c2_m = any(k in r0_cells[2].lower() for k in ['x', 'v', '✓', '✔', '1', 'đ', 's'])
            if c1_m or c2_m:
                start_row = 0
                col_correct = 1
                col_false = 2
                col_content = 0
        elif len(r0_cells) == 2 and re.search(r'^[a-d][\)\.\:\-]', r0_cells[0], re.IGNORECASE):
            c1_val = r0_cells[1].lower().strip()
            has_shd = any(is_cell_shaded(r.cells[1]) for r in table.rows if len(r.cells) > 1)
            if has_shd or any(re.match(r'^(?:[đstf10xv✓✔]|đúng|sai|true|false)$', w, re.IGNORECASE) for w in c1_val.split()):
                start_row = 0
                col_combined = 1
                col_content = 0

    if (col_correct is not None and col_false is not None) or col_combined is not None:
        tf_cols = {col_correct, col_false, col_combined} - {None}
        non_tf_cols = [i for i in range(len(table.rows[0].cells)) if i not in tf_cols]
        if col_content is None or col_label is None:
            if len(non_tf_cols) == 1:
                col_content = non_tf_cols[0]
                if col_label is None:
                    col_label = col_content
            elif len(non_tf_cols) >= 2:
                if col_label is None and col_content is None:
                    col_label = non_tf_cols[0]
                    col_content = non_tf_cols[1]
                elif col_label is None:
                    col_label = non_tf_cols[0] if non_tf_cols[0] != col_content else non_tf_cols[1]
                elif col_content is None:
                    col_content = non_tf_cols[1] if non_tf_cols[1] != col_label else non_tf_cols[0]

        tf_dict = {}
        statements = []
        found_chars = set()

        for r_idx in range(start_row, num_rows):
            row_cells = table.rows[r_idx].cells
            if not row_cells:
                continue

            label_text = row_cells[col_label].text.strip() if col_label is not None and col_label < len(row_cells) else ''
            content_text_raw = row_cells[col_content].text.strip() if col_content is not None and col_content < len(row_cells) else ''
            
            char_m = re.search(r'\b([a-d])[\)\.\:\-]?', label_text, re.IGNORECASE)
            if not char_m:
                char_m = re.search(r'^\s*\(?([a-d])[\)\.\:\-]?', content_text_raw, re.IGNORECASE)
            if not char_m and row_cells:
                char_m = re.search(r'\b([a-d])[\)\.\:\-]?', row_cells[0].text.strip(), re.IGNORECASE)

            expected_idx = r_idx - start_row
            if char_m:
                char_key = char_m.group(1).lower()
            elif 0 <= expected_idx < 4:
                char_key = ['a', 'b', 'c', 'd'][expected_idx]
            else:
                continue

            if col_correct is not None and col_false is not None:
                val_corr = row_cells[col_correct].text.strip().lower() if col_correct < len(row_cells) else ''
                val_fls = row_cells[col_false].text.strip().lower() if col_false < len(row_cells) else ''
                shd_corr = is_cell_shaded(row_cells[col_correct]) if col_correct < len(row_cells) else False
                shd_fls = is_cell_shaded(row_cells[col_false]) if col_false < len(row_cells) else False

                mark_corr = bool(re.search(r'[xv✓✔1đt]|đúng|true', val_corr, re.IGNORECASE)) or shd_corr
                mark_fls = bool(re.search(r'[xv✓✔1sf]|sai|false', val_fls, re.IGNORECASE)) or shd_fls

                if mark_corr and not mark_fls:
                    tf_dict[char_key] = True
                    found_chars.add(char_key)
                elif mark_fls and not mark_corr:
                    tf_dict[char_key] = False
                    found_chars.add(char_key)
                elif mark_corr and mark_fls:
                    tf_dict[char_key] = ('đ' in val_corr or 'true' in val_corr or shd_corr)
                    found_chars.add(char_key)
            elif col_combined is not None:
                val_comb = row_cells[col_combined].text.strip().lower() if col_combined < len(row_cells) else ''
                shd = is_cell_shaded(row_cells[col_combined]) if col_combined < len(row_cells) else False
                is_t = shd or (bool(re.search(r'\b(?:[đt1v✓✔]|đúng|true)\b', val_comb, re.IGNORECASE)) and not bool(re.search(r'\b(?:[sf0]|sai|false)\b', val_comb, re.IGNORECASE)))
                tf_dict[char_key] = is_t
                found_chars.add(char_key)

            cell_for_content = row_cells[col_content] if col_content is not None and col_content < len(row_cells) else row_cells[0]
            cnt_html = _extract_cell_content(cell_for_content, doc, counters, image_mapping)
            cnt_clean = re.sub(r'^\s*\(?\[?(?:Ý\s*)?[a-d][\)\.\:\-\]\/]?\s*', '', cnt_html, flags=re.IGNORECASE).strip()
            if len(cnt_clean) > 3:
                statements.append(f"{char_key}) {cnt_clean}")

        if len(found_chars) >= 2:
            for c in ['a', 'b', 'c', 'd']:
                if c not in tf_dict:
                    tf_dict[c] = False
            if len(statements) < 2:
                statements = []
            return tf_dict, statements

    return None


def extract_mcq_question_table(table: Table, doc=None, counters=None, image_mapping=None) -> Optional[List[str]]:

    """

    Nhận diện và bóc tách bảng câu hỏi trắc nghiệm A, B, C, D nhiều dòng (chuẩn ngân hàng đề / bảng đề thi).

    Cấu trúc: Cột STT/Câu, Cột Câu hỏi, Cột A, Cột B, Cột C, Cột D, Cột Đáp án, Cột Lời giải.

    """

    if not table or not table.rows or len(table.rows) < 2:

        return None



    header_texts = [c.text.strip().lower() for c in table.rows[0].cells]

    col_q = None

    col_a = None

    col_b = None

    col_c = None

    col_d = None

    col_ans = None

    col_exp = None

    col_num = None



    for idx, h in enumerate(header_texts):

        if re.search(r'^(?:stt|câu|số tt|tt|id)\b', h, re.IGNORECASE) and not re.search(r'câu hỏi', h, re.IGNORECASE):

            col_num = idx

        elif any(k in h for k in ['câu hỏi', 'nội dung câu hỏi', 'nội dung', 'đề bài', 'yêu cầu']):

            col_q = idx

        elif re.search(r'^(?:phương án\s*a|đáp án\s*a|lựa chọn\s*a|cột\s*a|a[\.\:\)]?$)', h, re.IGNORECASE):

            col_a = idx

        elif re.search(r'^(?:phương án\s*b|đáp án\s*b|lựa chọn\s*b|cột\s*b|b[\.\:\)]?$)', h, re.IGNORECASE):

            col_b = idx

        elif re.search(r'^(?:phương án\s*c|đáp án\s*c|lựa chọn\s*c|cột\s*c|c[\.\:\)]?$)', h, re.IGNORECASE):

            col_c = idx

        elif re.search(r'^(?:phương án\s*d|đáp án\s*d|lựa chọn\s*d|cột\s*d|d[\.\:\)]?$)', h, re.IGNORECASE):

            col_d = idx

        elif any(k in h for k in ['đáp án đúng', 'đáp án', 'đ/a', 'đa', 'key']):

            col_ans = idx

        elif any(k in h for k in ['lời giải', 'hướng dẫn giải', 'hướng dẫn', 'giải thích']):

            col_exp = idx



    opt_cols_found = [c for c in [col_a, col_b, col_c, col_d] if c is not None]

    if col_q is None or len(opt_cols_found) < 3:

        return None



    questions_output = []

    for r_idx in range(1, len(table.rows)):

        row_cells = table.rows[r_idx].cells

        if not row_cells or col_q >= len(row_cells):

            continue



        q_stem = _extract_cell_content(row_cells[col_q], doc, counters, image_mapping)

        if not q_stem.strip():

            continue



        q_num = None

        if col_num is not None and col_num < len(row_cells):

            num_m = re.search(r'\d+', row_cells[col_num].text.strip())

            if num_m:

                q_num = int(num_m.group(0))

        if q_num is None:

            num_m = re.search(r'^(?:Câu|Bài|Question|Q)?\s*(\d+)[\.\:\)]', q_stem, re.IGNORECASE)

            if num_m:

                q_num = int(num_m.group(1))

        if q_num is None:

            if counters is not None:

                counters['q'] += 1

                q_num = counters['q']

            else:

                q_num = r_idx



        q_stem_clean = re.sub(r'^(?:Câu|Bài|Question|Q)?\s*\d+[\.\:\)\-]?\s*', '', q_stem, flags=re.IGNORECASE).strip()



        ans_txt = ""
        ans_letter = None
        if col_ans is not None and col_ans < len(row_cells):
            ans_raw = row_cells[col_ans].text.strip()
            ans_m = re.search(r'\b([A-D])\b', ans_raw, re.IGNORECASE)
            if ans_m:
                ans_txt = ans_m.group(1).upper()
                ans_letter = ans_txt
            elif ans_raw:
                ans_txt = ans_raw

        opts = []
        for char_l, col_opt in [('A', col_a), ('B', col_b), ('C', col_c), ('D', col_d)]:
            if col_opt is not None and col_opt < len(row_cells):
                opt_txt = _extract_cell_content(row_cells[col_opt], doc, counters, image_mapping)
                opt_clean = re.sub(r'^\s*[\(\[]?' + char_l + r'[\)\.\:\-\]\/]?\s*', '', opt_txt, flags=re.IGNORECASE).strip()
                star = "*" if (ans_letter and char_l == ans_letter) else ""
                opts.append(f"{star}{char_l}. {opt_clean}")

        exp_txt = ""

        if col_exp is not None and col_exp < len(row_cells):

            exp_txt = _extract_cell_content(row_cells[col_exp], doc, counters, image_mapping)



        q_block = f"\nCâu {q_num}: {q_stem_clean}\n" + "\n".join(opts)

        if ans_txt:

            q_block += f"\nĐáp án: {ans_txt}"

        if exp_txt:

            q_block += f"\nLời giải: {exp_txt}"

        questions_output.append(q_block + "\n")



    return questions_output if questions_output else None





def extract_options_only_table(table: Table, doc=None, counters=None, image_mapping=None) -> Optional[List[str]]:

    """

    Nhận diện bảng chứa duy nhất các phương án lựa chọn A, B, C, D của một câu hỏi (thường là bảng 1x4 hoặc 2x2 hoặc 4x1).

    """

    if not table or not table.rows:

        return None



    total_cells = sum(len(r.cells) for r in table.rows)

    if total_cells < 2 or total_cells > 6 or len(table.rows) > 4:

        return None



    opt_cells = []

    matched_opts = 0

    for row in table.rows:

        for cell in row.cells:

            txt = _extract_cell_content(cell, doc, counters, image_mapping).strip()

            if not txt:

                continue

            # Chuẩn hóa nếu nhãn phương án (A., B., C., D.) nằm sau hình ảnh hoặc không đứng đầu ô
            m_label = re.search(r'(?:^|\s|<[^>]+>)([\(\[]?\*?[A-Da-d][\)\.\:\-\]\/])(?:\s*</[^>]+>)?', txt)
            if m_label and not re.match(r'^\s*(?:<[^>]+>\s*)*[\(\[]?(\*?[A-Da-d])[\)\.\:\-\]\/]', txt):
                lbl = m_label.group(1).strip()
                rem = (txt[:m_label.start()] + ' ' + txt[m_label.end():]).strip()
                txt = f"{lbl}\n{rem}"

            is_opt = bool(re.match(r'^\s*(?:<[^>]+>\s*)*[\(\[]?(\*?[A-Da-d])[\)\.\:\-\]\/]', txt))

            if is_opt:

                matched_opts += 1

            opt_cells.append(txt)



    if matched_opts >= 2 and matched_opts >= (len(opt_cells) * 0.6):

        return opt_cells

    return None


def extract_layout_questions_table(table: Table, doc=None, counters=None, image_mapping=None) -> Optional[List[str]]:
    """
    Nhận diện và bóc tách bảng dàn trang chứa câu hỏi trắc nghiệm không có dòng tiêu đề.
    Ví dụ: bảng phát âm/trọng âm tiếng Anh dạng [Question 1. | A. ... | B. ... | C. ... | D. ...],
    hoặc dạng 4 cột [Question 1. A. ... | B. ... | C. ... | D. ...],
    hoặc dạng 2 dòng cho mỗi câu ([Question 1. ...] / [A. | B. | C. | D.]).
    """
    if not table or not table.rows:
        return None

    re_q_explicit = re.compile(
        r'^\s*(?:[\(\[]?\s*(?:Câu\s*hỏi|Câu|Bài|Question|Q)\s*\d+[\.\:\-\/\)]?)',
        re.IGNORECASE,
    )
    re_q_bare_num = re.compile(r'^\s*\d+[\.\:\)]?\s*$')
    re_q_with_opt_a = re.compile(
        r'^\s*(?:(?:Câu\s*hỏi|Câu|Bài|Question|Q)\s*\d+|\d+)[\.\:\-\/\)]\s*\*?A[\.\:\)\-\]]',
        re.IGNORECASE,
    )
    re_opt_cell = re.compile(r'^\s*[\(\[]?\*?([A-D])[\.\:\)\-\]](?:\s|$)')
    re_inline_opts = re.compile(r'(?:^|\n|\t|\s{2,})[\(\[]?\*?([A-D])[\.\:\)\-\]]\s+\S')

    # Lượt 1: chỉ đọc plain text để nhận diện, tuyệt đối không làm biến đổi counters/image_mapping
    seen_tcs = set()
    explicit_q_row_count = 0
    opt_row_count = 0
    mcq_row_count = 0
    max_row_opt_count = 0
    all_opt_letters = set()

    for row in table.rows:
        row_texts = []
        for cell in row.cells:
            if cell._tc in seen_tcs:
                continue
            seen_tcs.add(cell._tc)
            txt = cell.text.strip()
            if txt:
                row_texts.append(txt)

        if not row_texts:
            continue

        has_explicit_q = any(re_q_explicit.match(t) for t in row_texts)
        has_bare_num_q = bool(re_q_bare_num.match(row_texts[0]))

        row_opt_letters = set()
        for t in row_texts:
            m_cell = re_opt_cell.match(t)
            if m_cell:
                row_opt_letters.add(m_cell.group(1))
            if re_q_with_opt_a.match(t):
                row_opt_letters.add('A')
            if re_q_explicit.match(t):
                inline_found = re_inline_opts.findall(t)
                if len(set(inline_found)) >= 2:
                    row_opt_letters.update(inline_found)

        all_opt_letters.update(row_opt_letters)
        max_row_opt_count = max(max_row_opt_count, len(row_opt_letters))

        if has_explicit_q:
            explicit_q_row_count += 1
        if len(row_opt_letters) >= 2:
            opt_row_count += 1
        if (has_explicit_q and len(row_opt_letters) >= 2) or (has_bare_num_q and len(row_opt_letters) >= 3):
            mcq_row_count += 1

    is_layout_q_table = (
        mcq_row_count >= 2
        or (mcq_row_count == 1 and explicit_q_row_count >= 1 and max_row_opt_count >= 3)
        or (explicit_q_row_count >= 1 and opt_row_count >= 1 and len(all_opt_letters) >= 3)
    )
    if not is_layout_q_table:
        return None

    # Lượt 2: trích xuất nội dung HTML giữ nguyên định dạng (kể cả gạch chân <u> phát âm)
    re_inline_opt_a_split = re.compile(
        r'^((?:<[^>]+>\s*)*[\(\[]?\s*(?:(?:Câu\s*hỏi|Câu|Bài|Question|Q)\s*\d+|\d+)[\.\:\-\/\)]\s*(?:</[^>]+>\s*)*)\s+((?:<[^>]+>\s*)*\*?A[\.\:\)\-\]])',
        re.IGNORECASE,
    )

    seen_tcs_extract = set()
    question_blocks: List[str] = []

    for row in table.rows:
        row_lines: List[str] = []
        for cell in row.cells:
            if cell._tc in seen_tcs_extract:
                continue
            seen_tcs_extract.add(cell._tc)
            extracted = _extract_layout_cell_lines(cell, doc, counters, image_mapping).strip()
            if extracted:
                row_lines.append(extracted)

        if not row_lines:
            continue

        first_line = row_lines[0]
        plain_first = re.sub(r'<[^>]+>', '', first_line).strip()
        if re.fullmatch(r'\d+', plain_first):
            row_lines[0] = f"{first_line}."
        elif re_inline_opt_a_split.match(first_line):
            row_lines[0] = re_inline_opt_a_split.sub(r'\1\n\2', first_line, count=1)

        question_blocks.append("\n" + "\n".join(row_lines) + "\n")

    return question_blocks if question_blocks else None





def format_data_table_as_html(table: Table, doc=None, counters=None, image_mapping=None) -> str:

    """

    Chuyển đổi bảng dữ liệu/số liệu thông thường (thí nghiệm, biến thiên, thống kê...) thành bảng HTML đẹp mắt

    được bao bọc chuẩn class='quiz-table' và inline CSS để bảo toàn nguyên vẹn 100% định dạng trên giao diện thi.

    """

    html_rows = []

    for r_idx, row in enumerate(table.rows):

        cells_html = []

        is_header = (r_idx == 0)

        tag = "th" if is_header else "td"

        bg_style = "background: #f8fafc; font-weight: 700; color: #1e293b;" if is_header else "color: #334155;"



        for cell in row.cells:

            cell_content = _extract_cell_content(cell, doc, counters, image_mapping)

            if not cell_content.strip():

                cell_content = "&nbsp;"

            cells_html.append(

                f"<{tag} style='border: 1px solid #cbd5e1; padding: 6px 12px; {bg_style}'>{cell_content}</{tag}>"

            )

        html_rows.append(f"<tr>{''.join(cells_html)}</tr>")



    return f"<table class='quiz-table' border='1' style='border-collapse: collapse; margin: 10px auto; width: 100%; max-width: 650px; text-align: center;'><tbody>{''.join(html_rows)}</tbody></table>"





# Alias tương thích ngược

parse_azota_tf_table = parse_hocnhanhtn_tf_table





def parse_docx_to_marked_text(file_path):

    """Đánh dấu thẻ <MARK> cho các từ in đậm/đỏ/gạch chân để gửi lên AI, đồng thời giữ định dạng HTML và bóc tách bảng Đúng/Sai HocNhanhTN"""

    if hasattr(file_path, 'element') and hasattr(file_path, 'paragraphs'):

        doc = file_path

    else:

        doc = Document(file_path)

    full_text = []

    image_mapping = {}

    counters = {'q': 0, 'opt': 0}



    # Quét tuần tự các phần tử con của body để bảo toàn đúng vị trí câu hỏi và bảng đáp án (chuẩn HocNhanhTN Cách 2)

    for child in doc.element.body:

        if child.tag.endswith('}p'):

            para_text = _process_p_element(child, doc, counters, image_mapping)

            if para_text:

                full_text.append(para_text)

            else:

                full_text.append("\n")

        elif child.tag.endswith('}tbl'):
            tbl = Table(child, doc._body)

            # 1. Kiểm tra xem có phải bảng đáp án tổng hợp ở cuối hoặc giữa đề không
            if is_answer_key_table(tbl):
                ak_header_line = "BẢNG ĐÁP ÁN"
                for back_idx in range(len(full_text) - 1, -1, -1):
                    item_str = full_text[back_idx]
                    if not item_str or not item_str.strip():
                        continue
                    plain_prev = re.sub(r'<[^>]+>', '', item_str).strip()
                    if re.match(r'^(?:BẢNG\s+)?ĐÁP\s+ÁN\b', plain_prev, re.IGNORECASE):
                        ak_header_line = plain_prev
                        full_text.pop(back_idx)
                    break
                lines = [f"\n[ANSWER_KEY_START]\n{ak_header_line}\n"]
                for r in tbl.rows:
                    row_txts = [c.text.strip() for c in r.cells if c.text.strip()]
                    lines.append("\t".join(row_txts))
                lines.append("[ANSWER_KEY_END]\n")
                full_text.append("\n".join(lines) + "\n")
                continue

            r_c = len(tbl.rows)
            c_c = len(tbl.columns) if hasattr(tbl, 'columns') else len(tbl.rows[0].cells)

            # 1b. Layout Table 1 (1 hàng x 2-3 cột kết hợp nội dung câu hỏi/phương án và hình ảnh minh họa)
            if r_c == 1 and c_c in [2, 3] and any(len(c._element.xpath('.//*[local-name()="blip"]')) > 0 for c in tbl.rows[0].cells):
                seen_tcs = set()
                unique_cells = []
                for c in tbl.rows[0].cells:
                    if c._tc not in seen_tcs:
                        seen_tcs.add(c._tc)
                        unique_cells.append(c)
                cell_texts = [_extract_cell_content(c, doc, counters, image_mapping) for c in unique_cells]
                full_text.append("\n" + "\n".join(t for t in cell_texts if t.strip()) + "\n")
                continue

            # 1c. Layout Table 2 (2 hàng x 4 cột: 1 hàng hình ảnh và 1 hàng phương án A, B, C, D)
            if r_c == 2 and c_c == 4 and any(len(c._element.xpath('.//*[local-name()="blip"]')) > 0 for c in tbl.rows[0].cells) and any(re.search(r'^[A-D]\.', c.text.strip()) for c in tbl.rows[1].cells):
                opt_cells = []
                for col_i in range(4):
                    img_cnt = _extract_cell_content(tbl.rows[0].cells[col_i], doc, counters, image_mapping)
                    opt_cnt = _extract_cell_content(tbl.rows[1].cells[col_i], doc, counters, image_mapping)
                    opt_cells.append(f"\n{opt_cnt}\n{img_cnt}\n")
                full_text.append("\n".join(opt_cells))
                continue

            # 2. Kiểm tra xem có phải Bảng danh sách câu hỏi trắc nghiệm (MCQ Table nhiều dòng)
            mcq_table_res = extract_mcq_question_table(tbl, doc, counters, image_mapping)
            if mcq_table_res:
                for q_str in mcq_table_res:
                    full_text.append(q_str)
                continue

            # 3. Kiểm tra xem có phải bảng chứa riêng các phương án lựa chọn A-D của 1 câu hỏi (2x2, 1x4...)
            opts_res = extract_options_only_table(tbl, doc, counters, image_mapping)
            if opts_res:
                for opt_item in opts_res:
                    full_text.append(f"\n{opt_item}\n")
                continue

            # 3b. Bảng dàn trang danh sách câu hỏi trắc nghiệm không có dòng tiêu đề (VD: Question 1. | A. | B. | C. | D.)
            layout_q_res = extract_layout_questions_table(tbl, doc, counters, image_mapping)
            if layout_q_res:
                for q_block in layout_q_res:
                    full_text.append(q_block)
                continue

            # 4. Kiểm tra xem có phải bảng Đúng/Sai (chuẩn GDPT 2018 Phần II hoặc HocNhanhTN Cách 2)
            tf_full = parse_hocnhanhtn_tf_table_full(tbl, doc, counters, image_mapping)
            if tf_full:
                tf_res, statements = tf_full
                if statements:
                    full_text.append("\n" + "\n".join(statements))
                ans_str = ", ".join(f"{k}-{'Đ' if v else 'S'}" for k, v in tf_res.items())
                if ans_str:
                    full_text.append(f"\nĐáp án: {ans_str}\n")
                continue

            # 4b. Kiểm tra bảng câu hỏi Đúng/Sai dạng bảng Phát biểu / Đúng / Sai nhưng chưa tích sẵn đáp án
            if tbl.rows:
                r0_txts = [c.text.strip().lower() for c in tbl.rows[0].cells]
                if any(k in r0_txts for k in ['phát biểu', 'mệnh đề', 'lệnh hỏi', 'nội dung']) and any('đúng' in k for k in r0_txts) and any('sai' in k for k in r0_txts):
                    statements = []
                    col_content = 0
                    for c_i, h in enumerate(r0_txts):
                        if any(k in h for k in ['phát biểu', 'mệnh đề', 'lệnh hỏi', 'nội dung']):
                            col_content = c_i
                            break
                    for r_i, r in enumerate(tbl.rows[1:]):
                        cnt = _extract_cell_content(r.cells[col_content], doc, counters, image_mapping)
                        cnt_clean = re.sub(r'^\s*\(?\[?(?:Ý\s*)?[a-d][\)\.\:\-\]\/]?\s*', '', cnt, flags=re.IGNORECASE).strip()
                        char_key = ['a', 'b', 'c', 'd'][r_i] if r_i < 4 else chr(ord('a') + r_i)
                        statements.append(f"{char_key}) {cnt_clean}")
                    full_text.append("\n" + "\n".join(statements) + "\n")
                    continue

            # 4c. Khung mã nguồn 1x1 trong Word (giáo viên Tin học hay đóng khung đoạn code HTML/Python/C++ bằng bảng 1 ô)
            if len(tbl.rows) == 1 and len(tbl.rows[0].cells) == 1:
                single_cell = tbl.rows[0].cells[0]
                code_lines = []
                for cp in single_cell._element.xpath(
                    './/*[local-name()="p" and not(ancestor::*[local-name()="txbxContent"]) and not(ancestor::*[local-name()="Fallback"])]'
                ):
                    pt = _process_p_element(cp, doc, counters, image_mapping)
                    if pt and pt.strip():
                        code_lines.append(pt.rstrip())
                joined_code = "\n".join(code_lines).strip()
                if joined_code and (
                    re.search(r'&lt;/?(?:!DOCTYPE|!--|[a-zA-Z][a-zA-Z0-9:-]*)(?:\s(?:(?!&lt;|&gt;)[^\r\n])*?)?/?&gt;', joined_code)
                    or re.search(r'(?:^|\n)\s*(?:#include\b|def\s+\w+\s*\(|class\s+\w+|function\s+\w+|SELECT\s+|CREATE\s+TABLE\b)', joined_code, re.IGNORECASE)
                ):
                    clean_code = re.sub(r'</?(?:b|strong|i|em|u|MARK)\b[^>]*>', '', joined_code, flags=re.IGNORECASE)
                    full_text.append(f"\n<pre><code>{clean_code}</code></pre>\n")
                    continue

            # 5. Bảng thông thường (bảng dữ liệu thí nghiệm, số liệu...), bóc tách thành HTML Table để hiển thị đúng định dạng
            html_table = format_data_table_as_html(tbl, doc, counters, image_mapping)
            full_text.append("\n" + html_table + "\n")



    raw_output = "\n".join(full_text)

    raw_output = raw_output.replace("</MARK><MARK>", "")

    for tag in ['b', 'i', 'u', 'sup', 'sub']:

        raw_output = raw_output.replace(f"</{tag}> <{tag}>", " ").replace(f"</{tag}><{tag}>", "")

    raw_output = re.sub(
        r'<MARK>((?:\s*</?(?:b|strong|i|u)>\s*)*[\(\[]\s*(?:S|Sai|False|F)\s*[\)\]]\s*(?:</?(?:b|strong|i|u)>\s*)*)</MARK>',
        r'\1',
        raw_output,
        flags=re.IGNORECASE
    )



    end_markers = ['\nHẾT\n', '\nHET\n', '\n--- HẾT ---\n', '\n---HẾT---\n', '\nTHE END\n']

    for marker in end_markers:

        pos = raw_output.upper().find(marker.upper())

        if pos != -1 and pos > len(raw_output) * 0.5:

            tail = raw_output[pos:].upper()

            if any(k in tail for k in ["BẢNG ĐÁP ÁN", "BANG DAP AN", "ĐÁP ÁN", "DAP AN", "ANSWER KEY", "HƯỚNG DẪN CHẤM", "LỜI GIẢI", "LOI GIAI", "HƯỚNG DẪN GIẢI", "HUONG DAN GIAI", "GIẢI THÍCH"]):

                pass

            else:

                raw_output = raw_output[:pos]

            break



    # Bảo vệ các khối <table>, <pre>, <code> trước khi tách phương án cùng dòng
    _protected_blocks: List[str] = []

    def _stash_protected_block(m: re.Match) -> str:
        idx = len(_protected_blocks)
        _protected_blocks.append(m.group(0))
        return f"\uFFF0HNTNPROT{idx}\uFFF1"

    raw_output = re.sub(
        r'<table\b[^>]*>[\s\S]*?</table>|<(pre|code)\b[^>]*>[\s\S]*?</\1>',
        _stash_protected_block,
        raw_output,
        flags=re.IGNORECASE,
    )

    # Tách các phương án A-D trên cùng 1 dòng thành từng dòng riêng biệt (yêu cầu tab, 2 khoảng trắng trở lên hoặc sau dấu câu)

    raw_output = re.sub(

        r'(?<!\n)(?<!Đáp án:)(?<!Đáp số:)(?<!ĐS:)(?<!Kết quả:)(?:\t|\s{2,}|(?<=[;\.\?!])\s+)((?:(?:<MARK>\s*|<u>\s*)*\[\s*\d*\s*\,?\s*(?:NB|TH|VD|VDC)\s*\]\s*(?:</MARK>\s*|</u>\s*)*)?(?:<MARK>\s*|<u>\s*)*\*?[A-D][\.\:\)]\s*)',

        r'\n\1',

        raw_output

    )

    # Hỗ trợ tách các ý con a-d trên cùng 1 dòng kèm tiền tố ma trận HocNhanhTN [0, NB] và markup <u>, <MARK>

    raw_output = re.sub(

        r'(?<!\n)(?:\t|\s{2,}|(?<=[;\.\:\?!])\s+)((?:(?:<MARK>\s*|<u>\s*)*\[\s*\d*\s*\,?\s*(?:NB|TH|VD|VDC)\s*\]\s*(?:</MARK>\s*|</u>\s*)*)?(?:<MARK>\s*|<u>\s*)*\*?[a-d][\)\.\:\-]\s*)',

        r'\n\1',

        raw_output

    )

    for idx, block_html in enumerate(_protected_blocks):
        raw_output = raw_output.replace(f"\uFFF0HNTNPROT{idx}\uFFF1", block_html)

    return raw_output, image_mapping

