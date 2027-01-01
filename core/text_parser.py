import re
from typing import Any, Dict, List

from core.answer_key_extractor import (
    align_mcq_correct_answer,
    reconcile_quiz_with_answer_key,
    separate_answer_key_from_text,
)
from core.docx_parser import replace_placeholders, split_merged_options
from services.ai_service import clean_option_text, parse_tf_answer


def _strip_trailing_subheadings(opt_text: str) -> str:
    """Loại bỏ dòng tiêu đề mức độ nhận thức hoặc tiêu đề bảng đáp án bị dính vào cuối phương án."""
    if not opt_text:
        return opt_text
    subhead_re = re.compile(
        r'^(?:(?:\d+\.\d+|[A-D]\.|[IVX]+\.)\s*(?:Nhận\s*biết|Biết|Thông\s*hiểu|Vận\s*dụng(?:\s*cao)?)\b|(?:BẢNG\s+)?ĐÁP\s+ÁN\s+(?:TRẮC\s*NGHIỆM|LỰA\s*CHỌN|PHẦN)\b).*$',
        re.IGNORECASE
    )
    lines = opt_text.splitlines()
    while lines:
        last_line = lines[-1].strip()
        if not last_line:
            lines.pop()
            continue
        plain_line = re.sub(r'<[^>]+>', '', last_line).strip()
        if subhead_re.match(plain_line):
            lines.pop()
            continue
        break
    return "\n".join(lines).strip()


def extract_explain_from_block(text: str) -> tuple:
    """
    Trích xuất lời giải từ khối văn bản chứa câu hỏi (chuẩn Bộ GD&ĐT).
    Hỗ trợ các từ khóa: 'Lời giải:', 'Giải thích:', 'Hướng dẫn:', 'ĐÁP ÁN:'...
    Trả về: (text_không_có_lời_giải, lời_giải)
    """
    explain_pattern = re.compile(
        r'(?:^|\n)\s*(?:<[^>]+>\s*)*(?:Lời giải|Lời giải chi tiết|Hướng dẫn giải|Giải thích|Hướng dẫn|Phân tích|Giải)\s*[:\-]\s*(?:</[^>]+>\s*)*',
        re.IGNORECASE
    )
    m = explain_pattern.search(text)
    if m:
        main_text = text[:m.start()].strip()
        explain_text = text[m.end():].strip()
        # Xóa các thẻ <MARK> khỏi lời giải
        explain_text = explain_text.replace('<MARK>', '').replace('</MARK>', '').strip()
        return main_text, explain_text
    return text, ""


def match_trailing_tf(text_line: str):
    """
    Nhận diện nhãn Đúng/Sai ở cuối dòng an toàn:
    - Bắt buộc từ rõ ràng (Đúng, Sai, [Đ], [S], [ĐÚNG], [SAI], True, False)
    - Hoặc chữ in hoa Đ, S sau dấu phân cách rõ ràng
    - Tuyệt đối không nhận nhầm đơn vị giây 's' (2 s, 10 m/s) hay ký hiệu toán học 'd', 'D', 'S'.
    Trả về: (is_true: bool, start_idx: int, raw_match: str) hoặc None
    """
    if not text_line or not text_line.strip():
        return None
    m_exp = re.search(
        r'(?:[\s\t\xa0]+|(?<=[;\.\:\?!]))(\[(?:ĐÚNG|DUNG|SAI|Đ|S|TRUE|FALSE|T|F)\]|\((?:Đúng|Dung|Sai|Đ|S|True|False|T|F)\)|Đúng|Sai|True|False)\s*$',
        text_line,
        re.IGNORECASE
    )
    if m_exp:
        val = re.sub(r'[\[\]\(\)]', '', m_exp.group(1)).upper()
        is_true = ('Đ' in val or 'D' in val or 'TRUE' in val or val == 'T')
        return is_true, m_exp.start(), m_exp.group(1)

    m_sep = re.search(r'(?:[\t\xa0]+|[\:\-–—]\s*|(?<=[;\.\:\?!])\s*)([ĐS])\s*$', text_line)
    if m_sep:
        return (m_sep.group(1) == 'Đ'), m_sep.start(), m_sep.group(1)

    return None


def extract_unlabeled_tf_statements(block: str) -> tuple:
    """
    Cứu hộ câu hỏi Đúng/Sai không có nhãn a), b), c), d) ở đầu dòng
    nhưng có chữ Đ / S / Đúng / Sai / D ở cuối mỗi dòng phát biểu.
    Trả về: (stem, [a) ..., b) ..., c) ..., d) ...], {'a': bool, ...})
    """
    lines = [line.strip() for line in block.split('\n') if line.strip()]
    if len(lines) < 3:
        return None, None, None

    def _search_trailing_tf(text_line: str):
        res = match_trailing_tf(text_line)
        if res is not None:
            return res[0], res[1]
        return None, -1

    tf_line_indices = [idx for idx, l in enumerate(lines) if _search_trailing_tf(l)[0] is not None]

    if len(tf_line_indices) >= 2:
        first_opt_idx = tf_line_indices[0]
        stem_lines = lines[:first_opt_idx]
        opt_lines = lines[first_opt_idx:]

        options = []
        tf_dict = {}
        char_code = ord('a')

        for l in opt_lines:
            is_tr, start_idx = _search_trailing_tf(l)
            if is_tr is not None:
                content = l[:start_idx].strip()
                char = chr(char_code)
                options.append(f"{char}) {content}")
                tf_dict[char] = is_tr
                char_code += 1
            else:
                if options:
                    options[-1] += " " + l
                else:
                    stem_lines.append(l)

        if len(options) >= 2:
            stem = "\n".join(stem_lines).strip()
            return stem, options, tf_dict

    return None, None, None


def filter_valid_option_sequence(matches: list, is_upper: bool = False) -> list:
    """
    Lọc danh sách matches phương án để chọn chuỗi phương án chuẩn xác nhất:
    - Bắt đầu bằng 'a' (hoặc 'A' nếu is_upper).
    - Tiến dần theo thứ tự: a -> b -> c -> d (hoặc A -> B -> C -> D).
    - Nếu có nhiều ứng viên (ví dụ 'd.' trong 'ở mỗi ý a, b, c, d.' hoặc 'A.' ngẫu nhiên trong đề bài),
      chọn chuỗi dài nhất và ưu tiên chuỗi ở cuối khối câu hỏi.
    """
    if not matches:
        return []

    first_char = 'A' if is_upper else 'a'
    expected_order = ['A', 'B', 'C', 'D', 'E', 'F'] if is_upper else ['a', 'b', 'c', 'd', 'e', 'f']

    # Tìm tất cả các index của match có char == first_char
    candidate_start_indices = []
    for idx, m in enumerate(matches):
        char = m.group(2 if len(m.groups()) >= 2 and m.group(2) else 1).replace('*', '').strip()
        if (char.upper() if is_upper else char.lower()) == first_char:
            candidate_start_indices.append(idx)

    if not candidate_start_indices:
        return matches

    best_sequence = []

    for start_idx in candidate_start_indices:
        current_seq = [matches[start_idx]]
        next_exp_idx = 1
        for m in matches[start_idx + 1:]:
            char = m.group(2 if len(m.groups()) >= 2 and m.group(2) else 1).replace('*', '').strip()
            char_norm = char.upper() if is_upper else char.lower()
            if next_exp_idx < len(expected_order) and char_norm == expected_order[next_exp_idx]:
                current_seq.append(m)
                next_exp_idx += 1
                if next_exp_idx >= 4:
                    break
        if len(current_seq) > len(best_sequence):
            best_sequence = current_seq
        elif len(current_seq) == len(best_sequence) and len(current_seq) >= 2:
            best_sequence = current_seq

    if len(best_sequence) >= 2:
        return best_sequence

    return matches


def _find_protected_block_ranges(text: str) -> List[tuple]:
    """Trả về danh sách (start, end) các khối <table>, <pre>, <code> để không cắt nhầm tiêu đề phần hoặc câu hỏi."""
    ranges: List[tuple] = []
    for pat in (
        r'<table\b[^>]*>[\s\S]*?</table>',
        r'<(code|pre)\b[^>]*>[\s\S]*?</\1>',
    ):
        for m in re.finditer(pat, text, flags=re.IGNORECASE):
            ranges.append((m.start(), m.end()))
    return ranges


_PHONETIC_U_RE = re.compile(
    r'(?:(?<=[A-Za-zÀ-ỹ])<u>[A-Za-zÀ-ỹ]{1,4}</u>|<u>[A-Za-zÀ-ỹ]{1,4}</u>(?=[A-Za-zÀ-ỹ]))',
    re.IGNORECASE,
)


def extract_questions_from_text_bulletproof(raw_text: str, image_mapping: dict = None) -> List[Dict[str, Any]]:
    """
    Bộ bóc tách câu hỏi siêu bền vững theo chuẩn Bộ GD&ĐT (GDPT 2018):
    1. PHẦN I: Trắc nghiệm 4 lựa chọn (A, B, C, D)
    2. PHẦN II: Trắc nghiệm Đúng / Sai (ý a, b, c, d độc lập, hỗ trợ dấu *, gạch chân HocNhanhTN, [ĐÚNG]/[SAI])
    3. PHẦN III: Trắc nghiệm Trả lời ngắn (điền kết quả ngắn, bóc tách 'Đáp án: ...', 'ĐS: ...')
    Bảo toàn số thứ tự câu hỏi (question_number), phân đoạn rõ ràng không để tiêu đề phần lẫn vào phương án.
    """
    if not raw_text or not raw_text.strip():
        return []

    # Chuẩn hóa khoảng trắng và ký tự đặc biệt (NBSP, BOM, soft-hyphen, en-dash, em-dash)
    raw_text = raw_text.replace('\xa0', ' ').replace('\u202f', ' ').replace('\ufeff', '')
    raw_text = raw_text.replace('\xad', '-').replace('\u2013', '-').replace('\u2014', '-')
    raw_text = re.sub(r'<sup>\s*[oO0°]\s*</sup>\s*([CFK])', r'°\1', raw_text)
    raw_text = re.sub(r'([SĐD])\s*([a-d]\))', r'\1\n\2', raw_text)

    # 1. Tách Bảng đáp án ở cuối văn bản trước khi xử lý
    raw_text_questions, ak_raw, detected_ak = separate_answer_key_from_text(raw_text)
    raw_text = raw_text_questions

    # Cắt bỏ nội dung sau 'HẾT'
    end_markers = ['\nHẾT\n', '\nHET\n', '\n--- HẾT ---\n', '\n---HẾT---\n', '\nTHE END\n']
    for marker in end_markers:
        pos = raw_text.upper().find(marker.upper())
        if pos != -1 and pos > len(raw_text) * 0.4:
            raw_text = raw_text[:pos]
            break

    # 2. Phân đoạn theo các PHẦN (nếu đề có PHẦN I, PHẦN II, PHẦN III, PHẦN IV / TỰ LUẬN)
    q_split_pattern = re.compile(
        r'(?:^|\n)\s*(?:<(?!/?(?:table|thead|tbody|tfoot|tr|td|th|pre|code)\b)[^>]+>\s*)*(?:(?:\[|\()?\s*(?:Câu\s*hỏi|Câu|Bài|Question|Q)\s*(\d*)[\.\:\-\/\)]?\s*(?:\]|\))?|(?<![a-zA-Z0-9])(\d+)[\.\:\)\/])(?:\s+|<[^>]+>|$)',
        re.IGNORECASE
    )

    section_split_pat = re.compile(
        r'(?:^|\n)\s*(?:<(?!/?(?:table|thead|tbody|tfoot|tr|td|th|pre|code)\b)[^>]+>\s*)*('
        r'(?:PHẦN|PHAN|PART|CHƯƠNG|CHUONG)\s+(?:'
        r'(?:IV|III|II|I|VI|V|[1-4]|[A-D])(?:\s*[\.\:\-\–\—\)]|\s|$)'
        r'|(?:TỰ\s*LUẬN|TRẮC\s*NGHIỆM|ĐÚNG\s*[\/\-]?\s*SAI|TRẢ\s*LỜI\s*NGẮN|ĐỌC\s*HIỂU|THỨ\s+(?:NHẤT|HAI|BA|TƯ|NĂM))\b'
        r')[^\n]*'
        r'|(?:Phần|Phan|Part|Chương|Chuong)\s+(?:'
        r'(?:IV|III|II|I|VI|V|[1-4]|[A-D])\s*[\.\:\-\–\—\)]'
        r'|(?:tự\s*luận|trắc\s*nghiệm|đúng\s*[\/\-]?\s*sai|trả\s*lời\s*ngắn|đọc\s*hiểu|thứ\s+(?:nhất|hai|ba|tư|năm))\b'
        r')[^\n]*'
        r'|(?:X|IX|VIII|VII|VI|V|IV|III|II|I)\.\s+[^\n]+'
        r')'
    )
    raw_protected_ranges = _find_protected_block_ranges(raw_text)
    raw_section_matches = [
        sm for sm in section_split_pat.finditer(raw_text)
        if not any(t_start < sm.end() and sm.start() < t_end for t_start, t_end in raw_protected_ranges)
    ]

    sec_keyword_re = re.compile(
        r'(?:TRẮC\s*NGHIỆM|TỰ\s*LUẬN|ĐÚNG\s*[\/\-]?\s*SAI|TRẢ\s*LỜI\s*NGẮN|ĐỌC\s*HIỂU|'
        r'MULTIPLE\s*CHOICE|READING|WRITING|LISTENING|NHẬN\s*BIẾT|THÔNG\s*HIỂU|VẬN\s*DỤNG|ĐẠI\s*SỐ|HÌNH\s*HỌC|'
        r'MARK\s+THE\s+LETTER|INDICATE\s+THE\s+WORD|CHOOSE\s+THE|PRONUNCIATION|PRIMARY\s+STRESS|'
        r'CLOSEST\s+IN\s+MEANING|OPPOSITE\s+IN\s+MEANING|CORRECT\s+ARRANGEMENT|READ\s+THE\s+FOLLOWING|'
        r'PHONETICS|GRAMMAR|VOCABULARY)',
        re.IGNORECASE
    )
    opt_line_re = re.compile(
        r'(?:^|\n)\s*(?:<[^>]+>\s*)*(?:\[\s*\d*\s*,?\s*(?:NB|TH|VD|VDC)\s*\]\s*)?(?:<[^>]+>\s*)*(?:\*\s*)?\(?\[?(?:\*?[A-D]|\*?[a-d])(?:</[^>]+>)*[\.\:\)]',
    )

    section_matches = []
    for idx, sm in enumerate(raw_section_matches):
        cand_plain = re.sub(r'</?[a-zA-Z0-9]+[^>]*>', ' ', sm.group(1))
        cand_plain = re.sub(r'\s+', ' ', cand_plain).strip()
        next_start = raw_section_matches[idx + 1].start() if idx + 1 < len(raw_section_matches) else len(raw_text)
        seg_after = raw_text[sm.end():next_start]

        q_after = q_split_pattern.search(seg_after)
        before_first_q = seg_after[:q_after.start()] if q_after else seg_after
        has_opt_before_q = bool(opt_line_re.search(before_first_q))

        is_roman_only = bool(re.match(r'^(?:X|IX|VIII|VII|VI|V|IV|III|II|I)\.\s+', cand_plain))
        is_all_caps_head = bool(re.match(r'^(?:PHẦN|PHAN|PART|CHƯƠNG|CHUONG)\b', cand_plain))

        if is_roman_only:
            after_roman = re.sub(r'^(?:X|IX|VIII|VII|VI|V|IV|III|II|I)\.\s+', '', cand_plain).strip()
            letters_only = re.sub(r'[^A-Za-zÀ-ỹ]', '', after_roman)
            is_upper_title = len(letters_only) >= 4 and letters_only.isupper()
            if not (sec_keyword_re.search(after_roman) or is_upper_title):
                continue
            if not q_after or has_opt_before_q:
                continue
        elif not is_all_caps_head:
            if not q_after or has_opt_before_q:
                continue

        section_matches.append(sm)

    sections = []
    if section_matches and section_matches[0].start() > 0:
        prefix_text = raw_text[:section_matches[0].start()].strip()
        if re.search(r'(?:Câu\s*hỏi|Câu|Bài|Question|\bQ\b)\s*\d+', prefix_text, re.IGNORECASE):
            sections.append({
                "header": "PHẦN I",
                "type": "mcq",
                "part": 1,
                "content": prefix_text
            })

    if section_matches:
        for idx, sm in enumerate(section_matches):
            header = re.sub(r'</?[a-zA-Z0-9]+[^>]*>', ' ', sm.group(1))
            header = re.sub(r'\s+', ' ', header).strip()
            sec_start = sm.end()
            sec_end = section_matches[idx + 1].start() if idx + 1 < len(section_matches) else len(raw_text)
            content = raw_text[sec_start:sec_end].strip()

            h_upper = header.upper()
            is_english_mcq_header = any(k in h_upper for k in (
                "MARK THE LETTER",
                "INDICATE THE WORD",
                "CHOOSE THE BEST",
                "CHOOSE THE CORRECT",
                "PRONUNCIATION",
                "PRIMARY STRESS",
                "CLOSEST IN MEANING",
                "OPPOSITE IN MEANING",
                "CORRECT ARRANGEMENT",
                "MULTIPLE CHOICE",
                "PHONETICS",
            ))
            if is_english_mcq_header:
                sec_type = "mcq"
                part_num = 1
            elif "TỰ LUẬN" in h_upper or "TU LUAN" in h_upper or re.search(r'\b(?:PHẦN\s+(?:IV|4)|IV\.)\b', h_upper):
                sec_type = "essay"
                part_num = 4
            elif "TRẢ LỜI NGẮN" in h_upper or "TRA LOI NGAN" in h_upper or re.search(r'\b(?:PHẦN\s+(?:III|3)|III\.)\b', h_upper):
                sec_type = "short_answer"
                part_num = 3
            elif "ĐÚNG SAI" in h_upper or "ĐÚNG - SAI" in h_upper or "ĐÚNG/SAI" in h_upper or "DUNG SAI" in h_upper or re.search(r'\b(?:PHẦN\s+(?:II|2)|II\.)\b', h_upper):
                sec_type = "true_false"
                part_num = 2
            elif "NHIỀU LỰA CHỌN" in h_upper or "NHIỀU PHƯƠNG ÁN" in h_upper or re.search(r'\b(?:PHẦN\s+(?:I|1)\b|I\.)', h_upper):
                sec_type = "mcq"
                part_num = 1
            else:
                sec_type = None
                part_num = 1
            sections.append({
                "header": header,
                "type": sec_type,
                "part": part_num,
                "content": content
            })
    else:
        sections.append({
            "header": "",
            "type": None,
            "part": 1,
            "content": raw_text
        })

    mcq_opt_pattern = re.compile(
        r'(?:^|\n|\t|\s{2,}|(?<!&lt)(?<!&amp)(?<=[;\.\:\?!])\s*|(?<=[\)\}\]\'\"\>])\s*|(?<=\s)(?=[B-F](?:<[^>]+>\s*)*[\.\:\)\/\-]))'
        r'((?:(?:<MARK>|<mark>|<u>|<U>|<b>|<B>\s*)*\[\s*\d*\s*\,?\s*(?:NB|TH|VD|VDC|nb|th|vd|vdc)\s*\]\s*(?:</MARK>|</mark>|</u>|</U>|</b>|</B>\s*)*)?'
        r'(?:<MARK>|<mark>|<u>|<U>|<b>|<B>\s*)*\(?\[?(?<![°oO\d\w])(\*?[A-D])(?:<[^>]+>\s*)*(?:[\.\:\/\)\]\-]|\s*\]|\s*\)|(?=</(?:b|B|u|U|mark|MARK|strong|STRONG)>)))\s*'
    )

    sub_opt_pattern = re.compile(
        r'(?:^|\n|\t|\s{2,}|(?<!&lt)(?<!&amp)(?<=[;\.\:\?!])\s*|(?<=[\)\}\}\'\"\>])\s*|(?<=\s)(?=[b-d](?:<[^>]+>\s*)*[\.\:\)\/\-]))'
        r'((?:(?:<MARK>|<mark>|<u>|<U>|<b>|<B>\s*)*\[\s*\d*\s*\,?\s*(?:NB|TH|VD|VDC|nb|th|vd|vdc)\s*\]\s*(?:</MARK>|</mark>|</u>|</U>|</b>|</B>\s*)*)?'
        r'(?:<MARK>|<mark>|<u>|<U>|<b>|<B>\s*)*\(?\[?(?<![°oO\d\w])(\*?[a-d])(?:<[^>]+>\s*)*(?:[\.\:\/\)\]\-]|\s*\]|\s*\)|(?=</(?:b|B|u|U|mark|MARK|strong|STRONG)>)))\s*'
    )

    results = []

    for sec in sections:
        sec_type = sec["type"]
        sec_content = sec["content"]
        sec_header = sec["header"]
        sec_part = sec["part"]

        sec_protected_ranges = _find_protected_block_ranges(sec_content)
        raw_matches = [
            m for m in q_split_pattern.finditer(sec_content)
            if not any(t_start < m.end() and m.start() < t_end for t_start, t_end in sec_protected_ranges)
        ]
        if not raw_matches:
            continue

        matches = []
        for m in raw_matches:
            g1 = m.group(1)
            # Nếu không có "Câu/Bài/Question/Q" mà chỉ khớp số trần (\d+.)
            if not (g1 and g1.strip()):
                nl_pos = sec_content.find('\n', m.end())
                line_rest = sec_content[m.end():nl_pos if nl_pos != -1 else len(sec_content)]
                if re.search(r'(?:\s+|^)[B-F][\.\:\)]', line_rest) or re.search(r'(?:\s+|^)[b-d][\)\.\:]', line_rest):
                    continue
            matches.append(m)
        if not matches:
            continue

        for i, m in enumerate(matches):
            g1 = m.group(1)
            raw_q_num = int(g1) if g1 and g1.isdigit() else (int(m.group(2)) if m.group(2) else i + 1)
            q_start = m.end()
            q_end = matches[i+1].start() if i+1 < len(matches) else len(sec_content)
            raw_block = sec_content[q_start:q_end].strip()

            block, explain = extract_explain_from_block(raw_block)

            protected_ranges = [
                (tbl_m.start(), tbl_m.end())
                for tbl_m in re.finditer(r'<table\b[^>]*>.*?</table>', block, flags=re.DOTALL | re.IGNORECASE)
            ]
            for code_m in re.finditer(r'<(code|pre)\b[^>]*>.*?</\1>', block, flags=re.DOTALL | re.IGNORECASE):
                protected_ranges.append((code_m.start(), code_m.end()))
            for ent_m in re.finditer(r'&lt;/?(?:!--|!DOCTYPE|[a-zA-Z][a-zA-Z0-9:-]*)(?:\s(?:(?!&lt;|&gt;)[^\r\n])*?)?/?&gt;', block):
                protected_ranges.append((ent_m.start(), ent_m.end()))

            def is_inside_protected(pos: int) -> bool:
                return any(t_start <= pos < t_end for t_start, t_end in protected_ranges)

            sub_matches = [m for m in sub_opt_pattern.finditer(block) if not is_inside_protected(m.start()) and not is_inside_protected(m.start(2))]
            mcq_matches = [m for m in mcq_opt_pattern.finditer(block) if not is_inside_protected(m.start()) and not is_inside_protected(m.start(2))]
            sub_matches = filter_valid_option_sequence(sub_matches, is_upper=False)
            mcq_matches = filter_valid_option_sequence(mcq_matches, is_upper=True)

            # 0. Nếu là phần Tự luận (PHẦN IV / TỰ LUẬN): Nhận là essay khi KHÔNG có phương án trắc nghiệm A-D và KHÔNG có ý đúng sai a-d
            is_explicit_essay = (sec_type == "essay") or bool(re.search(r'\(?\[?\s*Tự\s*luận\s*\]?\)?', raw_block, re.IGNORECASE))
            if is_explicit_essay and len(mcq_matches) < 2 and len(sub_matches) < 2:
                ans_val = ""
                ans_m = re.search(
                    r'(?:<[^>]+>\s*)*(?:\(?\s*(?:Hướng dẫn chấm|Thang điểm|Biểu điểm|Đáp án và thang điểm|Gợi ý làm bài|Đáp án|Đáp số|ĐS|Ans|Answer)\s*[\:\.\-\=]?\s*)(?:</[^>]+>\s*)*([\s\S]+)',
                    block,
                    re.IGNORECASE
                )
                if ans_m:
                    ans_val = ans_m.group(1).strip()
                    stem = block[:ans_m.start()].strip()
                elif explain:
                    ans_val = explain
                    stem = block
                else:
                    stem = block

                # Làm sạch nhãn [Tự luận] hoặc (Tự luận) ở đầu câu hỏi nếu có
                stem = re.sub(r'^\s*(?:<[^>]+>\s*)*\(?\[?\s*Tự\s*luận\s*\]?\)?\s*[\:\-\.]?\s*', '', stem, flags=re.IGNORECASE).strip()

                results.append({
                    "question_number": raw_q_num,
                    "part": sec_part,
                    "type": "essay",
                    "group_title": sec_header if i == 0 else "",
                    "question": stem,
                    "options": [],
                    "correct_answer": ans_val,
                    "explain": explain
                })
                continue

            # 1. Nếu là phần Trả lời ngắn (PHẦN III): Chỉ nhận là short_answer khi KHÔNG có phương án trắc nghiệm A-D và KHÔNG có ý đúng sai a-d
            if sec_type == "short_answer" and len(mcq_matches) < 2 and len(sub_matches) < 2:
                ans_val = ""
                stem = block
                ans_m = re.search(
                    r'(?:^|\n)\s*(?:<[^>]+>\s*)*\(?\s*(?:(?:Đáp án|Đáp số|ĐS|Đs|đs|DDS|Kết quả|Ans|Answer)\s*[\:\-\=]\s*|\bĐS\b\s*[\:\-\=]?\s*)(?:</[^>]+>\s*)*([^\n\r]+)',
                    block,
                    re.IGNORECASE,
                )
                if ans_m:
                    ans_val = re.sub(r'</?[a-zA-Z0-9]+[^>]*>', '', ans_m.group(1)).rstrip(' )').strip()
                    stem = (block[:ans_m.start()].strip() + " " + block[ans_m.end():].strip()).strip()
                elif explain:
                    ans_m_exp = re.search(
                        r'(?:^|\n|\.\s*)\s*(?:<[^>]+>\s*)*(?:Đáp án|Đáp số|ĐS|Kết quả)\s*[\:\-\=]\s*(?:</[^>]+>\s*)*([^\n\r\;\,\|]+)',
                        explain,
                        re.IGNORECASE,
                    )
                    if ans_m_exp:
                        ans_val = re.sub(r'</?[a-zA-Z0-9]+[^>]*>', '', ans_m_exp.group(1)).strip()
                results.append({
                    "question_number": raw_q_num,
                    "part": sec_part,
                    "type": "short_answer",
                    "group_title": sec_header if i == 0 else "",
                    "question": stem,
                    "options": [],
                    "correct_answer": ans_val,
                    "explain": explain
                })
                continue

            # 2. DẠNG TRẮC NGHIỆM ĐÚNG / SAI (PHẦN II)
            # Chỉ coi là Đúng / Sai khi KHÔNG CÓ phương án A-D in hoa và có các ý a), b), c), d) chữ thường
            is_tf = (len(mcq_matches) < 2) and ((sec_type == "true_false" and len(sub_matches) >= 2) or (len(sub_matches) >= 3 and sec_type != "mcq"))

            unlabeled_stem, unlabeled_opts, unlabeled_tf_dict = None, None, None
            if not is_tf and len(mcq_matches) < 2:
                unlabeled_stem, unlabeled_opts, unlabeled_tf_dict = extract_unlabeled_tf_statements(block)
                if unlabeled_opts and len(unlabeled_opts) >= 2:
                    is_tf = True

            if is_tf:
                if unlabeled_opts:
                    results.append({
                        "question_number": raw_q_num,
                        "part": sec_part,
                        "type": "true_false",
                        "group_title": sec_header if i == 0 else "",
                        "question": unlabeled_stem,
                        "options": unlabeled_opts,
                        "correct_answer": unlabeled_tf_dict,
                        "explain": explain
                    })
                    continue
                q_text = block[:sub_matches[0].start()].strip()
                options = []
                opt_tf_marks = {}
                explicit_ans = None

                ans_m = re.search(r'(?:\n|\r)\s*(?:Đáp án|Đáp số|ĐS|Kết quả|Ans)\s*[\:\-\=]?\s*([\s\S]*)$', block, re.IGNORECASE)
                if ans_m:
                    ans_content = ans_m.group(1).strip()
                    parsed_ans = parse_tf_answer(ans_content)
                    if parsed_ans and any(parsed_ans.values()):
                        explicit_ans = parsed_ans
                    sub_matches = [m for m in sub_matches if m.start() < ans_m.start()]

                inline_tf_explains = []

                for j, opt_m in enumerate(sub_matches[:4]):
                    char = opt_m.group(2).replace('*', '').lower()
                    opt_start = opt_m.start()
                    if j + 1 < len(sub_matches[:4]):
                        opt_end = sub_matches[j+1].start()
                    elif ans_m:
                        opt_end = ans_m.start()
                    else:
                        opt_end = len(block)

                    opt_content_raw = block[opt_start:opt_end].strip()
                    if j == len(sub_matches[:4]) - 1:
                        opt_content_raw = _strip_trailing_subheadings(opt_content_raw)

                    trailing_tf = None
                    # Bóc tách dòng đáp án + giải thích nằm ngay dưới mệnh đề (VD: "\n<MARK><b>Đúng.</b></MARK> <table> bao quanh..." hoặc "\n<MARK><b>Sai.</b></MARK> ...")
                    m_inline_tf_exp = re.search(
                        r'\n\s*(?:<(?:MARK|b|strong|i|em|u|span|font)\b[^>]*>\s*)*(Đúng|ĐÚNG|Sai|SAI)(?:\s*</(?:MARK|b|strong|i|em|u|span|font)>)*\s*(?:([\.\:\-–—])(?:\s*</(?:MARK|b|strong|i|em|u|span|font)>)*\s*([\s\S]*)|(?:\s*</(?:MARK|b|strong|i|em|u|span|font)>)*\s*$)',
                        opt_content_raw,
                        flags=re.IGNORECASE,
                    )
                    if m_inline_tf_exp:
                        verdict_word = m_inline_tf_exp.group(1).strip().lower()
                        trailing_tf = (verdict_word == 'đúng')
                        exp_body = (m_inline_tf_exp.group(3) or '').strip()
                        exp_body = re.sub(r'</?MARK>', '', exp_body, flags=re.IGNORECASE).strip()
                        exp_body = re.sub(r'^\s*</(?:b|strong|i|em|u|span|font)>\s*', '', exp_body, flags=re.IGNORECASE).strip()
                        if exp_body:
                            verdict_label = 'Đúng' if trailing_tf else 'Sai'
                            inline_tf_explains.append(f"{char}) {verdict_label}. {exp_body}")
                        opt_content_raw = opt_content_raw[:m_inline_tf_exp.start()].strip()

                    opt_plain_tail = re.sub(r'</?(?:MARK|b|strong|i|u|span|font)\b[^>]*>', '', opt_content_raw, flags=re.IGNORECASE).strip()
                    if trailing_tf is None:
                        m_end_tf = re.search(
                            r'(?:[\s\t\xa0]+|(?<=[;\.\:\?!]))(\[(?:ĐÚNG|DUNG|SAI|Đ|S|TRUE|FALSE|T|F)\]|\((?:Đúng|Dung|Sai|Đ|S|True|False|T|F)\)|Đúng|Sai|True|False)\s*$',
                            opt_plain_tail,
                            re.IGNORECASE
                        )
                        if m_end_tf:
                            tf_str = re.sub(r'[\[\]\(\)]', '', m_end_tf.group(1)).upper()
                            trailing_tf = True if ('Đ' in tf_str or 'D' in tf_str or 'TRUE' in tf_str or tf_str == 'T') else False
                            marker_re = re.escape(m_end_tf.group(1))
                            opt_content_raw = re.sub(
                                rf'(?:[\s\t\xa0]+|(?<=[;\.\:\?!]))?(?:<(?:MARK|b|strong|i|u|span|font)\b[^>]*>\s*)*{marker_re}(?:\s*</(?:MARK|b|strong|i|u|span|font)>)*\s*$',
                                '',
                                opt_content_raw,
                                flags=re.IGNORECASE
                            ).strip()
                        else:
                            m_sep_tf = re.search(r'(?:[\t\xa0]+|[\:\-–—]\s*|(?<=[;\.\:\?!])\s*)([ĐS])\s*$', opt_plain_tail)
                            if m_sep_tf:
                                trailing_tf = (m_sep_tf.group(1) == 'Đ')
                                marker_re = re.escape(m_sep_tf.group(1))
                                opt_content_raw = re.sub(
                                    rf'(?:[\t\xa0]+|[\:\-–—]\s*|(?<=[;\.\:\?!])\s*)(?:<(?:MARK|b|strong|i|u|span|font)\b[^>]*>\s*)*{marker_re}(?:\s*</(?:MARK|b|strong|i|u|span|font)>)*\s*$',
                                    '',
                                    opt_content_raw
                                ).strip()

                    clean_text, is_corr, is_fls, ext_char = clean_option_text(opt_content_raw)
                    options.append(f"{char}) {clean_text}")
                    if trailing_tf is not None:
                        opt_tf_marks[char] = trailing_tf
                    elif is_fls and not is_corr:
                        opt_tf_marks[char] = False
                    elif is_corr:
                        opt_tf_marks[char] = True
                    elif is_fls:
                        opt_tf_marks[char] = False

                if inline_tf_explains:
                    joined_inline_exp = "\n".join(inline_tf_explains)
                    explain = f"{joined_inline_exp}\n{explain}".strip() if explain else joined_inline_exp

                if explicit_ans:
                    tf_dict = explicit_ans
                    for k, v in opt_tf_marks.items():
                        tf_dict[k] = v
                elif opt_tf_marks:
                    has_any_true = any(v is True for v in opt_tf_marks.values())
                    if has_any_true:
                        tf_dict = {k: bool(opt_tf_marks.get(k, False)) for k in ['a', 'b', 'c', 'd']}
                    else:
                        tf_dict = {k: opt_tf_marks.get(k, True) for k in ['a', 'b', 'c', 'd']}
                else:
                    tf_dict = {}

                results.append({
                    "question_number": raw_q_num,
                    "part": sec_part,
                    "type": "true_false",
                    "group_title": sec_header if i == 0 else "",
                    "question": q_text,
                    "options": options,
                    "correct_answer": tf_dict,
                    "explain": explain
                })

            elif len(mcq_matches) >= 2 or sec_type == "mcq":
                # 3. DẠNG TRẮC NGHIỆM NHIỀU LỰA CHỌN (PHẦN I)
                # Lọc options hỗ trợ A->B->C->D và A->C->B->D (2 cột Word)
                first_a_idx = next((idx_m for idx_m, m_m in enumerate(mcq_matches) if 'A' in m_m.group(2).upper()), None)
                cand_matches = mcq_matches[first_a_idx:] if first_a_idx is not None else mcq_matches
                seen_chars = set()
                filtered_matches = []
                for m_opt in cand_matches:
                    c_char = m_opt.group(2).upper().replace('*', '').strip()
                    if c_char in ['A', 'B', 'C', 'D'] and c_char not in seen_chars:
                        seen_chars.add(c_char)
                        filtered_matches.append(m_opt)
                        if len(seen_chars) == 4:
                            break

                # Nếu chỉ tìm thấy B, C, D (khuyết A): tự động phục hồi A
                if len(filtered_matches) == 3 and filtered_matches[0].group(2).upper() == 'B':
                    b_start = filtered_matches[0].start()
                    pre_b = block[:b_start]
                    m_a = re.search(r'(?:^|\s|\b)((?:<[^>]+>\s*)*\*?A(?:<[^>]+>\s*)*(?:[\.\:\/\)\]\-]|\s*\]|\s*\)|(?=</(?:b|B|u|U|mark|MARK|strong|STRONG)>))\s*)', pre_b)
                    if m_a:
                        stem_part = pre_b[:m_a.start()].strip()
                        opt_a_text = pre_b[m_a.start():].strip()
                        block = stem_part + f"\n{opt_a_text}\n" + block[b_start:]
                    else:
                        first_nl = block.find('\n')
                        if first_nl != -1 and first_nl < b_start:
                            stem_part = block[:first_nl].strip()
                            opt_a_text = block[first_nl:b_start].strip()
                            opt_a_text = re.sub(r'^\s*(?:<[^>]+>\s*)*(?:\d+|[a-zA-Z])[\.\:\)\/]\s*', '', opt_a_text).strip()
                            block = stem_part + f"\nA. {opt_a_text}\n" + block[b_start:]
                    mcq_matches_new = list(mcq_opt_pattern.finditer(block))
                    first_a_idx = next((idx_m for idx_m, m_m in enumerate(mcq_matches_new) if 'A' in m_m.group(2).upper()), None)
                    cand_matches = mcq_matches_new[first_a_idx:] if first_a_idx is not None else mcq_matches_new
                    seen_chars = set()
                    filtered_matches = []
                    for m_opt in cand_matches:
                        c_char = m_opt.group(2).upper().replace('*', '').strip()
                        if c_char in ['A', 'B', 'C', 'D'] and c_char not in seen_chars:
                            seen_chars.add(c_char)
                            filtered_matches.append(m_opt)
                            if len(seen_chars) == 4:
                                break

                mcq_matches = filtered_matches if filtered_matches else mcq_matches
                q_text = block[:mcq_matches[0].start()].strip() if mcq_matches else block
                options = []
                opt_candidates = []

                for j, opt_m in enumerate(mcq_matches[:4]):
                    char_raw = opt_m.group(2).upper()
                    is_asterisk = '*' in char_raw or '*' in opt_m.group(1)
                    char = char_raw.replace('*', '').strip()

                    opt_start = opt_m.end()
                    opt_end = mcq_matches[j+1].start() if j+1 < len(mcq_matches) else len(block)
                    opt_content_raw = block[opt_start:opt_end].strip()
                    if j == len(mcq_matches[:4]) - 1:
                        opt_content_raw = _strip_trailing_subheadings(opt_content_raw)

                    prefix_raw = opt_m.group(1)
                    full_opt_text = prefix_raw + " " + opt_content_raw

                    clean_text, is_corr, is_fls, ext_char = clean_option_text(full_opt_text)
                    clean_opt = clean_text if clean_text else re.sub(r'</?(?:MARK|u)>', '', opt_content_raw, flags=re.IGNORECASE).strip()
                    if '<pre' not in clean_opt.lower():
                        clean_opt = re.sub(r'\s+', ' ', clean_opt).strip()
                    else:
                        clean_opt = clean_opt.strip()
                    full_opt = f"{char}. {clean_opt}"
                    options.append(full_opt)

                    # Phân loại tín hiệu đáp án đúng theo mức độ ưu tiên
                    has_explicit = (
                        is_asterisk
                        or bool(re.search(r'</?MARK>', full_opt_text, re.IGNORECASE))
                        or bool(re.search(r'\[(ĐÚNG|DUNG|Đ|TRUE|T)\]|\((Đúng|Dung|Đ|True|T)\)|✓|✔|☑', full_opt_text, re.IGNORECASE))
                    )
                    opt_for_u_check = _PHONETIC_U_RE.sub('', full_opt_text)
                    has_u_prefix = (
                        bool(re.search(r'^\s*(?:<[^>]+>\s*)*<u>\s*\*?' + char + r'[\.\:\)]', opt_for_u_check, re.IGNORECASE))
                        or bool(re.search(r'^\s*\*?' + char + r'[\.\:\)]\s*<u>', opt_for_u_check, re.IGNORECASE))
                    )
                    has_u_any = bool(re.search(r'</?u>', opt_for_u_check, re.IGNORECASE))

                    opt_candidates.append({
                        "char": char,
                        "full_opt": full_opt,
                        "has_explicit": has_explicit,
                        "has_u_prefix": has_u_prefix,
                        "has_u_any": has_u_any,
                        "is_corr": is_corr
                    })

                # Quyết định đáp án đúng dựa trên tương quan tín hiệu giữa các phương án:
                correct_ans = ""
                explicit_matches = [c["full_opt"] for c in opt_candidates if c["has_explicit"]]
                u_prefix_matches = [c["full_opt"] for c in opt_candidates if c["has_u_prefix"]]
                u_any_matches = [c["full_opt"] for c in opt_candidates if c["has_u_any"]]
                corr_helper_matches = [c["full_opt"] for c in opt_candidates if c["is_corr"]]

                if len(explicit_matches) == 1:
                    correct_ans = explicit_matches[0]
                elif len(explicit_matches) == 0 and len(u_prefix_matches) == 1:
                    correct_ans = u_prefix_matches[0]
                elif len(explicit_matches) == 0 and len(u_prefix_matches) == 0 and len(u_any_matches) == 1:
                    correct_ans = u_any_matches[0]
                elif len(explicit_matches) == 0 and len(u_prefix_matches) == 0 and len(u_any_matches) == 0 and len(corr_helper_matches) == 1:
                    correct_ans = corr_helper_matches[0]

                # Nếu chưa phát hiện đáp án qua gạch chân/tô đỏ/sao, kiểm tra phương án in đậm nội dung hoặc toàn bộ
                if not correct_ans:
                    bold_content_opts = []
                    bold_total_opts = []
                    bold_pattern = re.compile(r'<(?:b|strong)\b[^>]*>(?:(?!</(?:b|strong)>).)*\S.*?</(?:b|strong)>|<(?:b|strong)\b[^>]*>[^<]*\S|\*\*[^*]+\*\*', re.IGNORECASE | re.DOTALL)
                    for k_idx, opt_str in enumerate(options):
                        start = mcq_matches[k_idx].start()
                        end = mcq_matches[k_idx+1].start() if k_idx+1 < len(mcq_matches) else len(block)
                        raw_k = block[start:end]
                        if k_idx == len(mcq_matches[:4]) - 1:
                            raw_k = _strip_trailing_subheadings(raw_k)
                        cleaned_k = re.sub(r'<(?:b|strong)\b[^>]*>\s*</(?:b|strong)>', '', raw_k, flags=re.IGNORECASE)
                        cleaned_k = re.sub(r'\*\*\s*\*\*', '', cleaned_k)
                        content_after_marker = re.sub(r'^\s*(?:<(?:b|strong)\b[^>]*>\s*)*\*?[A-Fa-f][\.\:\)](?:\s*</(?:b|strong)>)*\s*', '', cleaned_k.strip(), flags=re.IGNORECASE)
                        has_open_bold_in_prefix = bool(
                            re.match(r'^\s*<(?:b|strong)\b[^>]*>(?:(?!</(?:b|strong)>).)*\*?[A-Fa-f][\.\:\)]', cleaned_k.strip(), re.IGNORECASE)
                        )
                        if bold_pattern.search(content_after_marker) or (
                            has_open_bold_in_prefix and re.search(r'\S.*?</(?:b|strong)>', content_after_marker, re.IGNORECASE | re.DOTALL)
                        ):
                            bold_content_opts.append(opt_str)
                        if bold_pattern.search(cleaned_k):
                            bold_total_opts.append(opt_str)
                    if len(bold_content_opts) == 1:
                        correct_ans = bold_content_opts[0]
                    elif len(bold_content_opts) == 0 and len(bold_total_opts) == 1:
                        correct_ans = bold_total_opts[0]

                # Làm sạch các thẻ in đậm đánh dấu khỏi options và correct_answer
                options = [re.sub(r'</?(?:b|strong)\b[^>]*>', '', opt, flags=re.IGNORECASE).replace('**', '').strip() for opt in options]
                if correct_ans:
                    correct_ans = re.sub(r'</?(?:b|strong)\b[^>]*>', '', correct_ans, flags=re.IGNORECASE).replace('**', '').strip()

                # Điền đề bài từ chỉ dẫn cụ thể của phần nếu câu hỏi chỉ có phương án (VD: phát âm / trọng âm tiếng Anh)
                if not re.sub(r'<[^>]+>', '', q_text).strip() and sec_header:
                    inst_text = re.sub(r'^(?:X|IX|VIII|VII|VI|V|IV|III|II|I)\.\s+', '', sec_header).strip()
                    if re.search(
                        r'(?:MARK\s+THE\s+LETTER|INDICATE\s+THE\s+WORD|CHOOSE\s+THE|PRONUNCIATION|STRESS|CLOSEST|OPPOSITE|ARRANGEMENT|CHỌN\s+TỪ|TÌM\s+TỪ)',
                        inst_text,
                        re.IGNORECASE,
                    ):
                        q_text = inst_text

                results.append({
                    "question_number": raw_q_num,
                    "part": sec_part,
                    "type": "mcq",
                    "group_title": sec_header if i == 0 else "",
                    "question": q_text,
                    "options": options,
                    "correct_answer": correct_ans,
                    "explain": explain
                })
            else:
                # Cứu hộ: Kiểm tra xem block có các phương án A-D hay ý a-d bị dính liền không
                from services.ai_service import extract_mcq_options_from_text, extract_sub_statements_from_text
                stem_mcq, mcq_opts = extract_mcq_options_from_text(block)
                if len(mcq_opts) >= 2:
                    results.append({
                        "question_number": raw_q_num,
                        "part": sec_part,
                        "type": "mcq",
                        "group_title": sec_header if i == 0 else "",
                        "question": stem_mcq,
                        "options": mcq_opts,
                        "correct_answer": "",
                        "explain": explain
                    })
                else:
                    stem, tf_opts = extract_sub_statements_from_text(block)
                    if len(tf_opts) >= 3:
                        ans_match = re.search(r'(?:Đáp án|Đáp số|ĐS|Kết quả|Ans)\s*[\:\-\=]?\s*([^\n\r]+)', block, re.IGNORECASE)
                        tf_ca = parse_tf_answer(ans_match.group(1).strip()) if ans_match else {}
                        results.append({
                            "question_number": raw_q_num,
                            "part": sec_part,
                            "type": "true_false",
                            "group_title": sec_header if i == 0 else "",
                            "question": stem,
                            "options": tf_opts,
                            "correct_answer": tf_ca,
                            "explain": explain
                        })
                    else:
                        ans_val = ""
                        ans_match = re.search(r'(?:Hướng dẫn chấm|Thang điểm|Biểu điểm|Đáp án|Đáp số|ĐS|Kết quả|Ans|Answer)\s*[\:\-\=]?\s*([^\n\r\;]+)', block, re.IGNORECASE)
                        if ans_match:
                            ans_val = ans_match.group(1).strip()
                            stem = block[:ans_match.start()].strip() + " " + block[ans_match.end():].strip()
                            stem = stem.strip()
                        else:
                            stem = block

                        is_essay_fallback = (sec_type == "essay") or bool(re.search(r'\(?\[?\s*Tự\s*luận\s*\]?\)?', raw_block, re.IGNORECASE))
                        fallback_type = "essay" if is_essay_fallback else "short_answer"

                        results.append({
                            "question_number": raw_q_num,
                            "part": sec_part,
                            "type": fallback_type,
                            "group_title": sec_header if i == 0 else "",
                            "question": stem,
                            "options": [],
                            "correct_answer": ans_val,
                            "explain": explain
                        })

    # Đối chiếu toàn diện với Bảng đáp án bóc tách được từ văn bản
    if detected_ak:
        results = reconcile_quiz_with_answer_key(results, detected_ak)

    for q_item in results:
        if q_item.get("type", "mcq") == "mcq" and q_item.get("options"):
            q_item["options"] = split_merged_options(q_item["options"])
            if q_item.get("correct_answer"):
                q_item["correct_answer"] = align_mcq_correct_answer(q_item["correct_answer"], q_item["options"])

    if image_mapping and results:
        results = replace_placeholders(results, image_mapping)

    return results
