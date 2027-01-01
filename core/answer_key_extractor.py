import os
import re
from typing import Any, Dict, List, Tuple


class AnswerKeyMap(dict):
    """
    Cấu trúc dữ liệu thông minh lưu trữ Bảng đáp án chuẩn Bộ GD&ĐT (GDPT 2018):
    - part1: {q_num: 'A'|'B'|'C'|'D'} (Phần I - Trắc nghiệm 4 lựa chọn)
    - part2: {q_num: {'a': bool, 'b': bool, 'c': bool, 'd': bool}} (Phần II - Đúng / Sai)
    - part3: {q_num: '12.5'} (Phần III - Trả lời ngắn)
    - linear: {global_idx: answer} (Dò theo số thứ tự liên tục 1, 2, 3...)
    """
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.part1: Dict[int, str] = {}
        self.part2: Dict[int, Dict[str, bool]] = {}
        self.part3: Dict[int, str] = {}
        self.part4: Dict[int, Any] = {}

    def set_answer(self, part: int, q_num: int, ans: Any):
        if part == 1:
            self.part1[q_num] = ans
        elif part == 2:
            self.part2[q_num] = ans
        elif part == 3:
            self.part3[q_num] = ans
        elif part == 4:
            self.part4[q_num] = ans
        self[q_num] = ans

    def get_answer(self, q_type: str, linear_num: int = None, part_num: int = None, raw_num: int = None) -> Any:
        """
        Tìm đáp án chuẩn xác nhất dựa trên loại câu hỏi và số thứ tự:
        Ưu tiên: raw_num -> part_num -> linear_num
        """
        candidates = [c for c in [raw_num, part_num, linear_num] if c is not None]

        if q_type == "true_false":
            for c in candidates:
                if c in self.part2:
                    return self.part2[c]
            for c in candidates:
                if c in self and isinstance(self[c], dict):
                    return self[c]
            # Fallback nếu linear_num khớp trong part2
            if linear_num is not None and linear_num in self.part2:
                return self.part2[linear_num]

        elif q_type == "short_answer":
            for c in candidates:
                if c in self.part3:
                    return self.part3[c]
            has_structured_parts = bool(self.part1 or self.part2 or self.part3 or self.part4)
            if not has_structured_parts:
                for c in candidates:
                    if c in self and isinstance(self[c], (str, int, float)) and not isinstance(self[c], dict):
                        s = str(self[c]).strip()
                        if len(s) <= 25 and not re.match(r'^[A-F]$', s, re.IGNORECASE):
                            return s
            if linear_num is not None and linear_num in self.part3:
                return self.part3[linear_num]

        elif q_type == "essay":
            for c in candidates:
                if c in self.part4:
                    return self.part4[c]
            for c in candidates:
                if c in self and isinstance(self[c], (str, int, float)) and not isinstance(self[c], dict):
                    return str(self[c]).strip()
            if linear_num is not None and linear_num in self.part4:
                return self.part4[linear_num]

        else: # MCQ
            for c in candidates:
                if c in self.part1:
                    return self.part1[c]
            for c in candidates:
                if c in self and isinstance(self[c], str) and re.match(r'^[A-F]$', self[c].strip(), re.IGNORECASE):
                    return self[c].strip().upper()
            if linear_num is not None and linear_num in self.part1:
                return self.part1[linear_num]

        # Cuối cùng thử tra trong self nói chung (có kiểm tra kiểu để tránh trả nhầm dict Đúng/Sai cho câu MCQ)
        for c in candidates:
            if c not in self:
                continue
            val = self[c]
            if q_type == "true_false":
                if isinstance(val, dict):
                    return val
                if isinstance(val, str) and not re.fullmatch(r'[A-F]', val.strip(), re.IGNORECASE) and len(val.strip()) >= 2:
                    return val
            elif q_type == "short_answer":
                if isinstance(val, (str, int, float)) and not isinstance(val, bool):
                    s = str(val).strip()
                    has_structured = bool(self.part1 or self.part2 or self.part3 or self.part4)
                    if not (has_structured and re.fullmatch(r'[A-F]', s, re.IGNORECASE)):
                        return s
            elif q_type == "essay":
                if isinstance(val, (str, int, float)) and not isinstance(val, bool):
                    return str(val).strip()
            else: # MCQ: tuyệt đối không trả dict Đúng/Sai
                if isinstance(val, str) and not isinstance(val, dict):
                    return val
        return None

    def to_summary_text(self) -> str:
        """Xuất Bảng đáp án thành dạng văn bản ngắn gọn, rõ ràng để chèn vào prompt AI."""
        lines = []
        if self.part1:
            lines.append("--- PHẦN I (TRẮC NGHIỆM NHIỀU LỰA CHỌN) ---")
            p1_items = [f"{q}.{ans}" for q, ans in sorted(self.part1.items())]
            lines.append("  ".join(p1_items))

        if self.part2:
            lines.append("--- PHẦN II (TRẮC NGHIỆM ĐÚNG / SAI) ---")
            for q, d in sorted(self.part2.items()):
                if isinstance(d, dict):
                    parts_str = ", ".join(f"{k}-{'Đ' if d.get(k) else 'S'}" for k in ['a', 'b', 'c', 'd'] if k in d)
                    lines.append(f"Câu {q}: {parts_str}")
                else:
                    lines.append(f"Câu {q}: {d}")

        if self.part3:
            lines.append("--- PHẦN III (TRẮC NGHIỆM TRẢ LỜI NGẮN) ---")
            p3_items = [f"Câu {q}: {ans}" for q, ans in sorted(self.part3.items())]
            lines.append(" | ".join(p3_items))

        if self.part4:
            lines.append("--- PHẦN IV (TỰ LUẬN) ---")
            p4_items = [f"Câu {q}: {ans}" for q, ans in sorted(self.part4.items())]
            lines.append(" | ".join(p4_items))

        # Nếu không có chia part nhưng có self chung
        if not lines and self:
            lines.append("--- BẢNG ĐÁP ÁN ---")
            for q, ans in sorted(self.items(), key=lambda x: int(x[0]) if str(x[0]).isdigit() else 999):
                if isinstance(ans, dict):
                    parts_str = ", ".join(f"{k}-{'Đ' if ans.get(k) else 'S'}" for k in ['a', 'b', 'c', 'd'] if k in ans)
                    lines.append(f"Câu {q}: {parts_str}")
                else:
                    lines.append(f"Câu {q}: {ans}")

        return "\n".join(lines)


def extract_answer_key_from_doc(doc, full_text: str = "") -> AnswerKeyMap:
    """
    Bóc tách toàn diện Bảng đáp án từ tài liệu Word (doc.tables) và từ khối văn bản cuối tài liệu.
    Hỗ trợ mọi định dạng chuẩn Bộ GD&ĐT:
    - Bảng ngang 2 hàng: Câu 1, 2... / Đáp án A, B...
    - Bảng Đúng/Sai 4 cột a, b, c, d
    - Bảng dọc 2 cột: Cột 0: Câu / Cột 1: Đáp án
    - Khối văn bản sau các tiêu đề BẢNG ĐÁP ÁN / ĐÁP ÁN / HƯỚNG DẪN CHẤM
    """
    ak = AnswerKeyMap()

    if isinstance(doc, str):
        if (doc.lower().endswith('.docx') or doc.lower().endswith('.doc')) and os.path.exists(doc):
            try:
                from docx import Document
                doc = Document(doc)
            except Exception:
                doc = None
        else:
            if not full_text:
                full_text = doc
            doc = None

    # Tự động trích xuất toàn bộ văn bản từ doc.paragraphs nếu chưa có full_text
    if doc is not None and hasattr(doc, 'paragraphs') and not full_text:
        full_text = "\n".join(p.text for p in doc.paragraphs if p.text)

    # 1. Quét các bảng trong tài liệu
    if doc is not None and hasattr(doc, 'tables') and doc.tables:
        for table in doc.tables:
            if not table.rows:
                continue

            num_rows = len(table.rows)
            num_cols = len(table.columns) if hasattr(table, 'columns') else len(table.rows[0].cells)

            header_cells = [c.text.strip().lower() for c in table.rows[0].cells]
            # Bỏ qua bảng câu hỏi hoặc bảng phương án trắc nghiệm (VD: Question 1. | A. ... | B. ... | C. ... | D. ...)
            if any(k in h for h in header_cells for k in ('câu hỏi', 'nội dung câu hỏi', 'phương án a', 'lựa chọn a')):
                continue
            re_mcq_opt_cell = re.compile(r'^\s*[\(\[]?\*?[A-D][\.\:\)\-\]]\s+\S')
            is_mcq_layout_tbl = any(
                sum(1 for c in r.cells if re_mcq_opt_cell.match(c.text.strip())) >= 2
                for r in table.rows
            )
            if is_mcq_layout_tbl:
                continue

            # Dạng A: Bảng phân tích Đúng/Sai có các cột nhãn ngắn [Câu, a, b, c, d]
            re_tf_col_label = re.compile(r'^(?:(?:lệnh\s*hỏi|ý|mệnh\s*đề|phương\s*án|cột|câu)\s*)?([a-d])[\.\:\)\-]?$', re.IGNORECASE)
            re_tf_token = re.compile(r'^(?:đ|s|đúng|sai|true|false|t|f|✓|✔|x|v|1|0)[\.\)]?$', re.IGNORECASE)
            col_map_tf = {}
            for idx, h in enumerate(header_cells):
                m_lbl = re_tf_col_label.fullmatch(h.strip())
                if m_lbl:
                    ch = m_lbl.group(1).lower()
                    if ch not in col_map_tf:
                        col_map_tf[ch] = idx
            col_a = col_map_tf.get('a')
            col_b = col_map_tf.get('b')
            col_c = col_map_tf.get('c')
            col_d = col_map_tf.get('d')

            if col_a is not None and col_b is not None and num_rows >= 2:
                tf_col_pairs = [(ch, ci) for ch, ci in [('a', col_a), ('b', col_b), ('c', col_c), ('d', col_d)] if ci is not None]
                total_non_empty = 0
                valid_tf_tokens = 0
                pending_rows = []
                for r_idx in range(1, num_rows):
                    row = table.rows[r_idx].cells
                    q_match = re.search(r'\b(\d+)\b', row[0].text.strip())
                    if not q_match:
                        continue
                    q_num = int(q_match.group(1))
                    tf_dict = {}
                    for char, c_idx in tf_col_pairs:
                        if c_idx < len(row):
                            val_text = row[c_idx].text.strip().lower()
                            if not val_text:
                                continue
                            total_non_empty += 1
                            if re_tf_token.fullmatch(val_text):
                                valid_tf_tokens += 1
                                val_norm = val_text.rstrip('.)')
                                tf_dict[char] = val_norm in {'đ', 'đúng', 'true', 't', '✓', '✔', 'x', 'v', '1'}
                    if tf_dict:
                        pending_rows.append((q_num, tf_dict))
                if valid_tf_tokens >= 2 and total_non_empty > 0 and valid_tf_tokens >= total_non_empty * 0.7:
                    for q_num, tf_dict in pending_rows:
                        ak.set_answer(2, q_num, tf_dict)
                    continue

            # Dạng E: Bảng phân tách 2 cột riêng biệt [Đúng] và [Sai] (VD: [Câu, Ý, Đúng, Sai] hoặc [Câu, Lệnh hỏi, Đúng, Sai])
            has_col_dung = any(h in ['đúng', 'đ', 'true', 't'] for h in header_cells)
            has_col_sai = any(h in ['sai', 's', 'false', 'f'] for h in header_cells)
            if has_col_dung and has_col_sai and num_rows >= 2:
                idx_dung = next((i for i, h in enumerate(header_cells) if h in ['đúng', 'đ', 'true', 't']), None)
                idx_sai = next((i for i, h in enumerate(header_cells) if h in ['sai', 's', 'false', 'f']), None)
                cur_q_num = None
                matched_dang_e = False
                for r in table.rows[1:]:
                    cells = r.cells
                    row_txt = [c.text.strip() for c in cells]
                    for c_txt in row_txt[:2]:
                        qm = re.search(r'\b(?:câu\s*)?(\d+)\b', c_txt, re.I)
                        if qm:
                            cur_q_num = int(qm.group(1))
                            break
                    sub_char = None
                    for c_txt in row_txt[:3]:
                        sm = re.search(r'\b([a-d])[\.\:\)\/]?\b', c_txt, re.I)
                        if sm:
                            sub_char = sm.group(1).lower()
                            break
                    if cur_q_num and sub_char and idx_dung is not None and idx_sai is not None:
                        cell_d = cells[idx_dung].text.strip().lower() if idx_dung < len(cells) else ""
                        cell_s = cells[idx_sai].text.strip().lower() if idx_sai < len(cells) else ""
                        is_t = any(k in cell_d for k in ['x', '✓', '✔', '1', 'đ', 'true', 't']) or (bool(cell_d) and not bool(cell_s))
                        is_f = any(k in cell_s for k in ['x', '✓', '✔', '1', 's', 'sai', 'false', '0']) or (bool(cell_s) and not bool(cell_d))
                        if is_t and not is_f:
                            is_true = True
                        elif is_f and not is_t:
                            is_true = False
                        else:
                            is_true = bool(is_t)
                        if cur_q_num not in ak.part2:
                            ak.part2[cur_q_num] = {}
                        ak.part2[cur_q_num][sub_char] = is_true
                        ak[cur_q_num] = ak.part2[cur_q_num]
                        matched_dang_e = True
                if matched_dang_e:
                    continue

                        # Dạng D: Bảng đáp án Đúng/Sai dạng nhiều bộ ba cột: [Câu, Lệnh hỏi, Đáp án (Đ/S)]
            if num_cols >= 3 and num_cols % 3 == 0 and num_rows >= 2:
                r0 = [c.text.strip().lower() for c in table.rows[0].cells]
                has_cau = any('câu' in h for h in r0)
                has_lenh = any('lệnh hỏi' in h or 'ý' in h or 'phương án' in h for h in r0)
                has_ans = any('đáp án' in h or 'đ/s' in h or 'đúng' in h for h in r0)
                if has_cau and has_lenh and has_ans:
                    for r in table.rows[1:]:
                        cells = r.cells
                        for col_i in range(0, num_cols, 3):
                            if col_i + 2 >= len(cells):
                                break
                            q_txt = cells[col_i].text.strip()
                            sub_txt = cells[col_i+1].text.strip()
                            ans_txt = cells[col_i+2].text.strip()
                            q_m = re.search(r'\d+', q_txt)
                            sub_m = re.search(r'[a-d]', sub_txt, re.IGNORECASE)
                            if q_m and sub_m and ans_txt:
                                q_num = int(q_m.group(0))
                                sub_char = sub_m.group(0).lower()
                                is_true = any(k in ans_txt.lower() for k in ['đ', 'd', 'true', 't', '1', '✓', '✔']) and not any(k in ans_txt.lower() for k in ['s', 'sai', 'false', '0'])
                                if q_num not in ak.part2:
                                    ak.part2[q_num] = {}
                                ak.part2[q_num][sub_char] = is_true
                                ak[q_num] = ak.part2[q_num]
                    continue

            # Dạng B: Bảng 2 hàng kế tiếp (Hàng trên: Câu 1, Câu 2... Hàng dưới: Đáp án)
            matched_dang_b = False
            if num_rows >= 2:
                r_idx = 0
                while r_idx < num_rows - 1:
                    row_top = [c.text.strip() for c in table.rows[r_idx].cells]
                    row_bot = [c.text.strip() for c in table.rows[r_idx + 1].cells]

                    first_top = row_top[0].lower() if row_top else ""
                    first_bot = row_bot[0].lower() if row_bot else ""
                    top_is_ans_label = any(k in first_top for k in ['đáp án', 'đáp số', 'đ/a', 'chọn', 'kết quả', 'phương án'])
                    bot_is_q_label = bool(re.search(r'\b(?:Câu|Bài|Question|STT)\b', first_bot, re.IGNORECASE))
                    if top_is_ans_label or bot_is_q_label:
                        r_idx += 1
                        continue

                    # Bắt buộc hàng trên phải chứa từ khóa 'Câu' hoặc cột 0 là STT/Bài, hoặc hàng dưới có nhãn đáp án rõ ràng,
                    # hoặc là cặp hàng số câu / đáp án chữ cái A-F thuần túy (>= 3 ô, >= 80% khớp)
                    has_cau_top = any(re.search(r'\b(?:Câu|Bài|Question|STT)\b', c, re.IGNORECASE) for c in row_top)
                    has_ak_bot = any(k in first_bot for k in ['đáp án', 'đáp số', 'đ/a', 'chọn', 'kết quả', 'lệnh hỏi', 'đ/s', 'phương án'])
                    top_non_empty = [c for c in row_top if c]
                    bot_non_empty = [c for c in row_bot if c]
                    is_pure_mcq_pair = (
                        len(top_non_empty) >= 3 and len(bot_non_empty) >= 3
                        and sum(1 for v in top_non_empty if re.fullmatch(r'(?:Câu\s*)?\d+[\.\:\)]?', v, re.IGNORECASE)) >= len(top_non_empty) * 0.8
                        and sum(1 for v in bot_non_empty if re.fullmatch(r'[A-F]', v, re.IGNORECASE)) >= len(bot_non_empty) * 0.8
                    )
                    if not (has_cau_top or has_ak_bot or is_pure_mcq_pair):
                        r_idx += 1
                        continue

                    pair_matched = False
                    for c_top, c_bot in zip(row_top, row_bot):
                        num_m = re.fullmatch(r'(?:Câu\s*|Bài\s*|Question\s*|Q\s*)?(\d+)[\.\:\)]?', c_top.strip(), re.IGNORECASE)
                        if not num_m or not c_bot:
                            continue
                        q_num = int(num_m.group(1))

                        # 1. Đúng/Sai: a-Đ, b-S, c-Đ, d-S hoặc aĐ bS cĐ dS hoặc a. Đúng...
                        tf_m = re.search(r'(?:[a-d][\.\:\)\/\-\s]*(?:Đ|S|Đúng|Sai)|(?:Đ|S|Đúng|Sai)\s*[\,\;\-]\s*(?:Đ|S|Đúng|Sai))', c_bot, re.IGNORECASE)
                        if tf_m or len(re.findall(r'\b(Đ|S|ĐÚNG|SAI)\b', c_bot, re.IGNORECASE)) >= 3:
                            from services.ai_service import parse_tf_answer
                            tf_dict = parse_tf_answer(c_bot)
                            if tf_dict and any(tf_dict.values()):
                                ak.set_answer(2, q_num, tf_dict)
                                matched_dang_b = True
                                pair_matched = True
                                continue

                        # Chuỗi 4 chữ Đ/S liên tục (ví dụ: Đ S Đ S hoặc Đ-S-Đ-S)
                        seq_tf = re.findall(r'\b(Đ|S|ĐÚNG|SAI)\b', c_bot, re.IGNORECASE)
                        if len(seq_tf) == 4:
                            ak.set_answer(2, q_num, {
                                'a': seq_tf[0].lower() in ['đ', 'đúng'],
                                'b': seq_tf[1].lower() in ['đ', 'đúng'],
                                'c': seq_tf[2].lower() in ['đ', 'đúng'],
                                'd': seq_tf[3].lower() in ['đ', 'đúng']
                            })
                            matched_dang_b = True
                            pair_matched = True
                            continue

                        # 2. MCQ: A, B, C, D
                        ans_m = re.match(r'^\s*([A-F])\b', c_bot, re.IGNORECASE)
                        if ans_m and len(c_bot.strip()) <= 3:
                            ak.set_answer(1, q_num, ans_m.group(1).upper())
                            matched_dang_b = True
                            pair_matched = True
                            continue

                        # 3. Trả lời ngắn: 12.5, 12,5, -3, 1/2 v.v.
                        if len(c_bot) <= 35 and not re.search(r'^[A-F]\.', c_bot.strip()):
                            clean_sa = c_bot.strip()
                            clean_sa = re.sub(r'^(?:Đáp án|Đáp số|ĐS|Kết quả|Ans)\s*[\:\-\=]?\s*', '', clean_sa, flags=re.IGNORECASE).strip()
                            # Chuẩn hóa dấu phẩy thập phân kiểu Việt Nam: 12,5 -> 12.5
                            if re.match(r'^-?\d+,\d+$', clean_sa):
                                clean_sa = clean_sa.replace(',', '.')
                            ak.set_answer(3, q_num, clean_sa)
                            matched_dang_b = True
                            pair_matched = True
                            continue

                    r_idx += 2 if pair_matched else 1

                if matched_dang_b:
                    continue

            # Dạng C: Bảng theo cặp cột [Câu, Đáp án] (2 cột, 4 cột, 6 cột, 8 cột...)
            if num_cols >= 2 and num_cols % 2 == 0 and num_rows >= 2:
                for r_idx in range(num_rows):
                    cells = table.rows[r_idx].cells
                    for col_pair in range(0, num_cols, 2):
                        if col_pair + 1 >= len(cells):
                            continue
                        c0 = cells[col_pair].text.strip()
                        c1 = cells[col_pair + 1].text.strip()
                        if re.search(r'\b(?:Câu|Bài|Question)\s*\d+\b', c1, re.IGNORECASE):
                            continue
                        has_col_header_cau = any(k in table.rows[0].cells[col_pair].text.lower() for k in ['câu', 'stt', 'bài'])
                        if has_col_header_cau:
                            num_m = re.search(r'(?:Câu\s*)?(\d+)', c0)
                        else:
                            num_m = re.search(r'(?:Câu|Bài|Question)\s*(\d+)', c0, re.IGNORECASE)
                        if not num_m or not c1:
                            continue
                        q_num = int(num_m.group(1))

                        tf_m = re.search(r'(?:[a-d][\.\:\)\/\-\s]*(?:Đ|S|Đúng|Sai)|(?:Đ|S|Đúng|Sai)\s*[\,\;\-]\s*(?:Đ|S|Đúng|Sai))', c1, re.IGNORECASE)
                        if tf_m or len(re.findall(r'\b(Đ|S|ĐÚNG|SAI)\b', c1, re.IGNORECASE)) >= 3:
                            from services.ai_service import parse_tf_answer
                            tf_dict = parse_tf_answer(c1)
                            if tf_dict and any(tf_dict.values()):
                                ak.set_answer(2, q_num, tf_dict)
                                continue

                        seq_tf = re.findall(r'\b(Đ|S|ĐÚNG|SAI)\b', c1, re.IGNORECASE)
                        if len(seq_tf) == 4:
                            ak.set_answer(2, q_num, {
                                'a': seq_tf[0].lower() in ['đ', 'đúng'],
                                'b': seq_tf[1].lower() in ['đ', 'đúng'],
                                'c': seq_tf[2].lower() in ['đ', 'đúng'],
                                'd': seq_tf[3].lower() in ['đ', 'đúng']
                            })
                            continue

                        ans_m = re.match(r'^\s*([A-F])\b', c1, re.IGNORECASE)
                        if ans_m and len(c1.strip()) <= 3:
                            ak.set_answer(1, q_num, ans_m.group(1).upper())
                            continue

                        if len(c1) <= 35:
                            clean_sa = c1.strip()
                            clean_sa = re.sub(r'^(?:Đáp án|Đáp số|ĐS|Kết quả|Ans)\s*[\:\-\=]?\s*', '', clean_sa, flags=re.IGNORECASE).strip()
                            if re.match(r'^-?\d+,\d+$', clean_sa):
                                clean_sa = clean_sa.replace(',', '.')
                            ak.set_answer(3, q_num, clean_sa)

    # 2. Quét trong khối văn bản cuối tài liệu sau tiêu đề BẢNG ĐÁP ÁN (bổ sung/kết hợp thêm)
    key_headers = [
        "BẢNG ĐÁP ÁN", "BANG DAP AN", "BẢNG ĐÁP SỐ", "ĐÁP ÁN CHI TIẾT",
        "ĐÁP ÁN VÀ HƯỚNG DẪN GIẢI", "ĐÁP ÁN", "DAP AN", "ANSWER KEY",
        "HƯỚNG DẪN CHẤM", "HƯỚNG DẪN GIẢI", "THANG ĐIỂM", "BẢNG ĐÁP ÁN VÀ THANG ĐIỂM"
    ]
    ans_section = ""
    if not doc and any(h in full_text.upper()[:150] for h in ["BẢNG ĐÁP", "BANG DAP", "ANSWER KEY", "HƯỚNG DẪN CHẤM"]):
        ans_section = full_text
    else:
        section_patterns_local = [
            r'(?:^|\n)\s*(?:<[^>]+>\s*)*(?:[-=~_*#]{2,}\s*)?(?:BẢNG\s+ĐÁP\s+ÁN|BANG\s+DAP\s+AN|BẢNG\s+ĐÁP\s+SỐ|ANSWER\s+KEY|HƯỚNG\s+DẪN\s+CHẤM|ĐÁP\s+ÁN\s+CHI\s+TIẾT|ĐÁP\s+ÁN\s+VÀ\s+LỜI\s+GIẢI)[^\n]*(?:\n|$)',
            r'(?:^|\n)\s*(?:<[^>]+>\s*)*(?:[-=~_*#]{2,}\s*)?(?:ĐÁP\s+ÁN|DAP\s+AN)\s*[:\-]?\s*(?:[-=~_*#]{2,})?\s*(?:</[^>]+>\s*)*(?:\n|$)'
        ]
        earliest_pos = -1
        for p in section_patterns_local:
            for m in re.finditer(p, full_text, re.IGNORECASE):
                pos = m.start()
                if pos > len(full_text) * 0.2:
                    if earliest_pos == -1 or pos < earliest_pos:
                        earliest_pos = pos
        if earliest_pos != -1:
            ans_section = full_text[earliest_pos:]
        elif not doc and len(full_text.strip()) < 300 and not re.search(r'\b(?:câu|bài|question)\s*\d+\b', full_text, re.I):
            ans_section = full_text

    if ans_section:
        part_splits = re.split(r'([^\n]*\bPHẦN\s+(?:III|II|I|3|2|1)\b[^\n]*)', ans_section, flags=re.IGNORECASE)

        current_part = None
        for chunk in part_splits:
            chunk_upper = chunk.upper()
            is_header_line = bool(re.search(r'\bPHẦN\s+(?:III|II|I|3|2|1)\b', chunk_upper)) and len(chunk.strip()) <= 120
            if is_header_line:
                if re.search(r'\bPHẦN\s+(?:III|3)\b|TRẢ LỜI NGẮN', chunk_upper):
                    current_part = 3
                    continue
                elif ("TRẮC NGHIỆM" in chunk_upper or "NHIỀU LỰA CHỌN" in chunk_upper or "NHIỀU PHƯƠNG ÁN" in chunk_upper) and not any(k in chunk_upper for k in ["ĐÚNG SAI", "ĐÚNG - SAI", "ĐÚNG – SAI", "DUNG SAI"]):
                    current_part = 1
                    continue
                elif re.search(r'\bPHẦN\s+(?:II|2)\b|ĐÚNG\s*[-–/]?\s*SAI', chunk_upper):
                    current_part = 2
                    continue
                elif re.search(r'\bPHẦN\s+(?:I|1)\b|NHIỀU LỰA CHỌN|NHIỀU PHƯƠNG ÁN', chunk_upper):
                    current_part = 1
                    continue

            lines = chunk.strip().split('\n')
            # Dò bảng tab hoặc markdown pipe (|) 2 dòng liên tiếp (Dòng 1: Câu/1/2/3, Dòng 2: Chọn/A/B/C hoặc Đáp án/12/8)
            # hoặc bảng Đúng/Sai dạng cột: a | b | c | d + các hàng số câu | Đ | S | Đ | S
            def _split_key_row(raw_line: str) -> List[str]:
                cleaned = re.sub(r'<[^>]+>', '', raw_line).strip()
                if '|' in cleaned and cleaned.count('|') >= 2:
                    return [p.strip() for p in cleaned.strip('|').split('|') if p.strip()]
                return [p.strip() for p in cleaned.split('\t') if p.strip()]

            li = 0
            while li < len(lines) - 1:
                p1 = _split_key_row(lines[li])
                p2 = _split_key_row(lines[li + 1])

                # Kiểm tra bảng Đúng/Sai dạng header [a, b, c, d] hoặc [Câu, a, b, c, d]
                p1_lower = [c.lower() for c in p1]
                if len(p1_lower) >= 4 and p1_lower[-4:] == ['a', 'b', 'c', 'd']:
                    tf_row_li = li + 1
                    parsed_tf_table = False
                    while tf_row_li < len(lines):
                        row_vals = _split_key_row(lines[tf_row_li])
                        if len(row_vals) >= 5 and re.fullmatch(r'(?:Câu\s*)?\d+[\.\:\)]?', row_vals[0], re.IGNORECASE):
                            q_num_m = re.search(r'\d+', row_vals[0])
                            tf_vals = [v.lower() for v in row_vals[1:5]]
                            if q_num_m and all(v in ['đ', 's', 'đúng', 'sai', 't', 'f', '✓', '✔'] for v in tf_vals):
                                ak.set_answer(2, int(q_num_m.group(0)), {
                                    'a': tf_vals[0] in ['đ', 'đúng', 't', '✓', '✔'],
                                    'b': tf_vals[1] in ['đ', 'đúng', 't', '✓', '✔'],
                                    'c': tf_vals[2] in ['đ', 'đúng', 't', '✓', '✔'],
                                    'd': tf_vals[3] in ['đ', 'đúng', 't', '✓', '✔'],
                                })
                                parsed_tf_table = True
                                tf_row_li += 1
                                continue
                        break
                    if parsed_tf_table:
                        li = tf_row_li
                        continue

                first_p1 = p1[0].lower() if p1 else ""
                first_p2 = p2[0].lower() if p2 else ""
                p1_is_ans = any(k in first_p1 for k in ['đáp án', 'đáp số', 'đ/a', 'chọn', 'kết quả', 'phương án'])
                p2_is_q = bool(re.search(r'\b(?:Câu|Bài|Question|STT)\b', first_p2, re.IGNORECASE))
                if not p1_is_ans and not p2_is_q and len(p1) >= 2 and len(p2) >= 2 and abs(len(p1) - len(p2)) <= 1:
                    q_cells = p1[1:] if len(p1) > len(p2) or re.search(r'^(?:câu|bài|stt)\b', first_p1, re.I) else p1
                    ans_items = p2[1:] if len(p2) > len(q_cells) or any(k in first_p2 for k in ['đáp án', 'đáp số', 'đ/a', 'chọn', 'kết quả']) else p2
                    nums = [int(m.group(1)) for p in q_cells if (m := re.fullmatch(r'(?:Câu\s*|Bài\s*)?(\d+)[\.\:\)]?', p.strip(), re.I))]
                    if len(nums) >= 1 and len(nums) == len(q_cells):
                        for q_n, a_val in zip(nums, ans_items):
                            a_clean = a_val.strip()
                            if current_part == 3 or (len(a_clean) <= 15 and re.search(r'^\-?\d+', a_clean) and not re.search(r'^[A-F]$', a_clean, re.I)):
                                if re.match(r'^-?\d+,\d+$', a_clean):
                                    a_clean = a_clean.replace(',', '.')
                                ak.set_answer(3, q_n, a_clean)
                            else:
                                m_c = re.search(r'^[A-F]$', a_clean, re.I)
                                if m_c:
                                    ak.set_answer(1, q_n, m_c.group(0).upper())
                        li += 2
                        continue
                li += 1

            for line in lines:
                line_str = line.strip()
                if not line_str:
                    continue

                # 1. Dò câu Đúng / Sai: Câu 1: a-Đ, b-S, c-Đ, d-Đ hoặc 1. aĐ bS cĐ dS
                m_num = re.match(r'^(?:Câu\s*)?(\d+)\s*[\.\:\-\)]\s*(.*)$', line_str, re.IGNORECASE)
                if m_num:
                    q_num = int(m_num.group(1))
                    body = m_num.group(2).strip()
                    from services.ai_service import parse_tf_answer
                    tf_m = re.search(r'(?:[a-d][\.\:\)\/\-\s]*(?:Đ|S|Đúng|Sai)\b|(?:Đ|S|Đúng|Sai)\s*[\,\;\-]\s*(?:Đ|S|Đúng|Sai)\b)', body, re.IGNORECASE)
                    has_4_tf = len(re.findall(r'\b(Đ|S|ĐÚNG|SAI)\b', body, re.IGNORECASE)) >= 3
                    if (tf_m or has_4_tf) and any(c in body.lower() for c in ['a', 'b', 'c', 'd', 'đ', 's']):
                        tf_dict = parse_tf_answer(body)
                        if tf_dict and any(tf_dict.values()):
                            ak.set_answer(2, q_num, tf_dict)
                            continue

                    # 2. Dò trả lời ngắn nếu có từ khóa hoặc là chuỗi đáp số ngắn độc lập
                    if re.search(r'^(?:Đáp án|Đáp số|ĐS|Kết quả|Ans)\s*[\:\-\=]?', body, re.IGNORECASE) or (current_part == 3 and len(body) <= 20 and re.match(r'^-?\d+(?:[\.,]\d+)?$', body.strip())):
                        clean_sa = re.sub(r'^(?:Đáp án|Đáp số|ĐS|Kết quả|Ans)\s*[\:\-\=]?\s*', '', body, flags=re.IGNORECASE).strip()
                        if clean_sa and len(clean_sa) <= 35 and not re.match(r'^[A-F]$', clean_sa, re.IGNORECASE):
                            if re.match(r'^-?\d+,\d+$', clean_sa):
                                clean_sa = clean_sa.replace(',', '.')
                            ak.set_answer(3, q_num, clean_sa)
                            continue
                elif current_part == 2:
                    # Dòng không có "Câu X:" nhưng nằm trong khối PHẦN II của bảng đáp án và có ít nhất 2 ý a-Đ, b-S...
                    tf_items = re.findall(r'(?:^|[\s\,\;])\*?([a-d])[\.\:\)\/\-\s]+(Đ|S|Đúng|Sai)\b', line_str, re.IGNORECASE)
                    if len(tf_items) >= 2:
                        from services.ai_service import parse_tf_answer
                        tf_dict = parse_tf_answer(line_str)
                        if tf_dict and any(tf_dict.values()):
                            q_n = len(ak.part2) + 1
                            ak.set_answer(2, q_n, tf_dict)
                            continue

                # 3. Dò MCQ dạng: 1.A 2.B hoặc Câu 1: A hoặc 1:A 2:B trong dòng
                if current_part == 1 or current_part is None:
                    for mm in re.finditer(r'(?:^|\s|\b)(?:Câu\s*)?(\d+)\s*[\.\:\-\)\/]?\s*([A-F])(?![a-zA-Z0-9])', line_str, re.IGNORECASE):
                        ak.set_answer(1, int(mm.group(1)), mm.group(2).upper())

    return ak


def separate_answer_key_from_text(full_text: str) -> Tuple[str, str, AnswerKeyMap]:
    """
    Phát hiện và tách khối BẢNG ĐÁP ÁN ở cuối hoặc giữa văn bản:
    Trả về: (văn_bản_câu_hỏi_đã_lược_bỏ_bảng_đáp_án, văn_bản_bảng_đáp_án_gốc, AnswerKeyMap)
    Giúp AI chỉ bóc tách câu hỏi thực sự, không bị nhầm bảng đáp án thành câu hỏi.
    """
    ak_blocks = list(re.finditer(r'\[ANSWER_KEY_START\](.*?)\[ANSWER_KEY_END\]', full_text, re.DOTALL))
    blocks_ans_raw = "\n\n".join(b.group(1).strip() for b in ak_blocks) if ak_blocks else ""
    working_text = re.sub(r'\[ANSWER_KEY_START\].*?\[ANSWER_KEY_END\]', '', full_text, flags=re.DOTALL).strip() if ak_blocks else full_text

    section_patterns = [
        r'(?:^|\n)\s*(?:<[^>]+>\s*)*(?:[-=~_*#]{2,}\s*)?(?:BẢNG\s+ĐÁP\s+ÁN|BANG\s+DAP\s+AN|BẢNG\s+ĐÁP\s+SỐ|ANSWER\s+KEY|HƯỚNG\s+DẪN\s+CHẤM|ĐÁP\s+ÁN\s+CHI\s+TIẾT|ĐÁP\s+ÁN\s+VÀ\s+LỜI\s+GIẢI|ĐÁP\s+ÁN\s+(?:TRẮC\s+NGHIỆM|LỰA\s+CHỌN))[^\n]*(?:\n|$)',
        r'(?:^|\n)\s*(?:<[^>]+>\s*)*(?:[-=~_*#]{2,}\s*)?(?:ĐÁP\s+ÁN|DAP\s+AN)\s*[:\-]?\s*(?:[-=~_*#]{2,})?\s*(?:</[^>]+>\s*)*(?:\n|$)'
    ]

    found_pos = -1
    for p in section_patterns:
        for m in re.finditer(p, working_text, re.IGNORECASE):
            pos = m.start()
            # Bảng đáp án nằm ở phần thân dưới tài liệu (> 20% độ dài văn bản)
            if pos > len(working_text) * 0.2:
                if found_pos == -1 or pos < found_pos:
                    found_pos = pos

    if found_pos != -1:
        tail_text = working_text[found_pos:]
        first_nl = tail_text.find('\n')
        search_offset = first_nl if first_nl != -1 else len(tail_text)
        # Kiểm tra xem sau found_pos có tiêu đề PHẦN câu hỏi mới thực sự không
        # (bỏ qua các tiêu đề phân mục PHẦN I / II / III của chính bảng đáp án)
        sec_iter = list(re.finditer(
            r'(?:^|\n)\s*(?:<[^>]+>\s*)*((?:PHẦN\s+(?:IV|III|II|I|4|3|2|1)|(?:IV|III|II|I)\.|\bPHẦN\s+THỨ\b)[^\n]*)',
            tail_text[search_offset:],
            re.IGNORECASE
        ))
        for s_idx, next_sec_m in enumerate(sec_iter):
            matched_h = next_sec_m.group(1).upper()
            if any(k in matched_h for k in ['ĐÁP ÁN', 'DAP AN', 'LỜI GIẢI', 'HƯỚNG DẪN', 'THANG ĐIỂM']):
                continue
            after_start = search_offset + next_sec_m.end()
            after_end = search_offset + sec_iter[s_idx + 1].start() if s_idx + 1 < len(sec_iter) else len(tail_text)
            sec_body = tail_text[after_start:after_end]
            has_real_options = (
                len(re.findall(r'(?:^|\n)\s*(?:<[^>]+>\s*)*\*?[A-D][\.\:\)]\s+\S+', sec_body)) >= 2
                or len(re.findall(r'(?:^|\n)\s*(?:<[^>]+>\s*)*\*?[a-d][\)\.\:]\s+\S+', sec_body)) >= 2
            )
            has_long_q_stem = any(
                len(qm.group(0).strip()) > 45 and not re.search(r'[a-d]\s*[\-\:\.]\s*[ĐS]\b', qm.group(0), re.IGNORECASE)
                for qm in re.finditer(r'(?:^|\n)\s*(?:<[^>]+>\s*)*(?:Câu|Bài|Question|Q)\s*\d+[^\n]+', sec_body, re.IGNORECASE)
            )
            if has_real_options or has_long_q_stem:
                cut_end = found_pos + search_offset + next_sec_m.start()
                ans_raw = working_text[found_pos:cut_end].strip()
                if blocks_ans_raw:
                    ans_raw = f"{blocks_ans_raw}\n\n{ans_raw}".strip()
                text_questions = (working_text[:found_pos].strip() + "\n\n" + working_text[cut_end:].strip()).strip()
                ak = extract_answer_key_from_doc(None, ans_raw)
                return text_questions, ans_raw, ak

        text_questions = working_text[:found_pos].strip()
        ans_raw = working_text[found_pos:].strip()
        if blocks_ans_raw:
            ans_raw = f"{blocks_ans_raw}\n\n{ans_raw}".strip()
        ak = extract_answer_key_from_doc(None, ans_raw)

        # Chỉ tách khi thực sự tìm thấy cấu trúc bảng đáp án hợp lệ hoặc có từ khóa rõ ràng
        is_explicit_header = any(k in ans_raw.upper() for k in ["BẢNG ĐÁP ÁN", "BANG DAP AN", "ANSWER KEY", "HƯỚNG DẪN CHẤM"])
        has_subsequent_questions = bool(re.search(r'(?:^|\n)\s*(?:<[^>]+>\s*)*(?:Câu|Bài|Question|Q)\s*\d+[\.\:\-\/\)]', tail_text[search_offset:], re.IGNORECASE))
        if has_subsequent_questions and len(ak) == 0:
            has_clear_ak = False
        else:
            has_clear_ak = bool(ak.part1 or ak.part2 or ak.part3 or ak.part4 or len(ak) >= 2 or (is_explicit_header and not has_subsequent_questions))
        if has_clear_ak:
            return text_questions, ans_raw, ak

    if ak_blocks:
        ak = extract_answer_key_from_doc(None, blocks_ans_raw)
        return working_text, blocks_ans_raw, ak

    # Nếu không tìm thấy header rõ ràng hoặc không có đáp án thực sự trong phần đuôi
    ak = extract_answer_key_from_doc(None, full_text)
    return full_text, "", ak


def align_mcq_correct_answer(correct_ans: Any, options: List[str]) -> str:
    """
    Gán chính xác đáp án MCQ với phương án tương ứng trong options.
    Tuyệt đối không dùng startswith chữ cái đơn lẻ vì sẽ bị trùng từ ngữ (VD: "Có...", "Con...").
    """
    if not options or not correct_ans:
        return str(correct_ans or "")
    
    ca_str = str(correct_ans).strip()
    if not ca_str:
        return ""

    import html
    # 1. Trích xuất chữ cái đại diện A, B, C, D từ correct_ans
    letter = None
    if len(ca_str) == 1 and ca_str.upper() in 'ABCDEF':
        letter = ca_str.upper()
    else:
        m = re.match(r'^\*?\s*(?:<[^>]+>\s*)*([A-Fa-f])(?:[\.\:\)]|\s|$)', ca_str)
        if m and (len(ca_str) <= 4 or re.match(r'^\*?\s*(?:<[^>]+>\s*)*[A-Fa-f][\.\:\)]', ca_str)):
            letter = m.group(1).upper()

    # 2. Nếu có chữ cái đại diện (A, B, C, D...):
    if letter:
        # Cách 1: Tìm trong options phương án có prefix letter tương ứng (hỗ trợ cả thẻ HTML)
        pattern = re.compile(rf'^\*?\s*(?:<[^>]+>\s*)*{letter}[\.\:\)]', re.IGNORECASE)
        for opt in options:
            if pattern.match(opt.strip()):
                return opt
        
        # Cách 2: Tìm theo chỉ số thứ tự tương ứng (A -> 0, B -> 1, C -> 2, D -> 3)
        idx = ord(letter) - ord('A')
        if 0 <= idx < len(options):
            return options[idx]

    # 3. So khớp theo nội dung văn bản (bỏ qua tiền tố A, B, C, D và thẻ HTML)
    def clean_text(s):
        s = html.unescape(str(s))
        s = re.sub(r'<[^>]+>', '', s)
        s = re.sub(r'^\*?\s*[a-fA-F][\.\:\)]\s*', '', s)
        s = re.sub(r'[\u00a0\u200b\s]+', ' ', s)
        return s.strip().lower()

    target_clean = clean_text(ca_str)
    if target_clean:
        for opt in options:
            if clean_text(opt) == target_clean:
                return opt

    return ca_str


def reconcile_quiz_with_answer_key(quiz_data: List[Dict[str, Any]], answer_key: AnswerKeyMap) -> List[Dict[str, Any]]:
    """
    Đối chiếu và áp đặt Bảng đáp án chuẩn (Source of Truth) lên toàn bộ danh sách câu hỏi:
    1. Câu hỏi Đúng / Sai: Gán đúng dict {"a": bool, "b": bool, "c": bool, "d": bool} từ bảng đáp án.
    2. Câu hỏi Trả lời ngắn: Gán đúng chuỗi đáp số từ bảng đáp án.
    3. Câu hỏi MCQ: Tìm phương án khớp với chữ cái đáp án trong bảng đáp án (A, B, C, D...).
    TUYỆT ĐỐI không để AI tự bịa hay thay đổi đáp án khi đã có Bảng đáp án chính thức.
    """
    if not quiz_data or not answer_key:
        return quiz_data

    if not isinstance(answer_key, AnswerKeyMap):
        ak_obj = AnswerKeyMap()
        if isinstance(answer_key, dict):
            for k, v in answer_key.items():
                ak_obj[k] = v
        answer_key = ak_obj

    part_counters = {'mcq': 0, 'true_false': 0, 'short_answer': 0, 'essay': 0}

    def _extract_raw_num(q_it: Dict[str, Any]):
        rn = q_it.get("question_number")
        if rn is None:
            rqid = q_it.get("question_id") or q_it.get("id") or q_it.get("stt")
            if rqid is not None:
                try:
                    rn = int(re.search(r'\d+', str(rqid)).group(0))
                except Exception:
                    pass
        if rn is None:
            qt = q_it.get('question', '')
            nm = re.search(r'^(?:(?:\[|\()?\s*(?:Câu|Bài|Question|Q)\s*(\d+)|\s*(\d+)[\.\:\)])', qt, re.IGNORECASE)
            if nm:
                rn = int(nm.group(1) or nm.group(2))
        return rn

    raw_num_counts: Dict[Tuple[str, int], int] = {}
    for q_it in quiz_data:
        if not isinstance(q_it, dict):
            continue
        qt_bucket = q_it.get('type', 'mcq')
        rn = _extract_raw_num(q_it)
        if rn is not None:
            raw_num_counts[(qt_bucket, rn)] = raw_num_counts.get((qt_bucket, rn), 0) + 1

    for idx, q_item in enumerate(quiz_data):
        if not isinstance(q_item, dict):
            continue

        q_type = q_item.get('type', 'mcq')
        linear_num = idx + 1

        # Cố gắng tìm số thứ tự gốc trong đề bài nếu có
        raw_num = _extract_raw_num(q_item)

        # Rà soát bảo vệ tối cao: Nếu options chứa các phương án chữ in hoa A, B, C, D -> 100% là MCQ
        opts = q_item.get('options', [])
        if opts:
            mcq_opt_count = sum(1 for o in opts if re.match(r'^\s*(?:<[^>]+>\s*)*\*?[A-F][\.\:\)]', str(o).strip()))
            tf_opt_count = sum(1 for o in opts if re.match(r'^\s*(?:<[^>]+>\s*)*\*?[a-d][\)\.\:\-]', str(o).strip()))
            if mcq_opt_count >= 2 and mcq_opt_count >= tf_opt_count:
                q_type = 'mcq'
                q_item['type'] = 'mcq'
            elif tf_opt_count >= 2 and tf_opt_count > mcq_opt_count:
                q_type = 'true_false'
                q_item['type'] = 'true_false'

        # Tự động cứu hộ: Nếu câu hỏi bị gán nhầm là short_answer nhưng thực chất chứa phương án
        if q_type == 'short_answer':
            from services.ai_service import extract_mcq_options_from_text, extract_sub_statements_from_text
            stem_mcq, opts_mcq = extract_mcq_options_from_text(q_item.get('question', ''))
            if len(opts_mcq) >= 2:
                q_type = 'mcq'
                q_item['type'] = 'mcq'
                q_item['question'] = stem_mcq
                q_item['options'] = opts_mcq
            else:
                stem_tf, opts_tf = extract_sub_statements_from_text(q_item.get('question', ''))
                if len(opts_tf) >= 3:
                    q_type = 'true_false'
                    q_item['type'] = 'true_false'
                    q_item['question'] = stem_tf
                    q_item['options'] = opts_tf

        # Nếu là câu Đúng/Sai nhưng options bị thiếu, tự trích xuất lại từ nội dung câu hỏi
        if q_type == 'true_false' and len(q_item.get('options', [])) <= 1:
            from services.ai_service import extract_mcq_options_from_text, extract_sub_statements_from_text
            stem_mcq, opts_mcq = extract_mcq_options_from_text(q_item.get('question', ''))
            if len(opts_mcq) >= 2:
                q_type = 'mcq'
                q_item['type'] = 'mcq'
                q_item['question'] = stem_mcq
                q_item['options'] = opts_mcq
            else:
                stem, opts = extract_sub_statements_from_text(q_item.get('question', ''))
                if len(opts) >= 3:
                    q_item['question'] = stem
                    q_item['options'] = opts

        # Đếm số thứ tự con trong phần tương ứng
        if q_type == 'true_false':
            part_counters['true_false'] += 1
            part_num = part_counters['true_false']
        elif q_type == 'short_answer':
            part_counters['short_answer'] += 1
            part_num = part_counters['short_answer']
        elif q_type == 'essay':
            part_counters['essay'] += 1
            part_num = part_counters['essay']
        else:
            part_counters['mcq'] += 1
            part_num = part_counters['mcq']

        official_ans = answer_key.get_answer(
            q_type=q_type,
            linear_num=linear_num,
            part_num=part_num,
            raw_num=raw_num
        )

        has_duplicate_raw_num = raw_num is not None and raw_num_counts.get((q_type, raw_num), 0) > 1
        existing_ca = q_item.get('correct_answer')
        has_existing_direct_ans = (
            not q_item.get('is_ai_suggested')
            and (
                (isinstance(existing_ca, dict) and len(existing_ca) > 0)
                or (isinstance(existing_ca, str) and len(existing_ca.strip()) > 0)
            )
        )
        if has_duplicate_raw_num and has_existing_direct_ans:
            continue

        if official_ans is not None:
            q_item['is_ai_suggested'] = False
            q_item['ai_suggestion_note'] = ''
            if q_type == 'true_false':
                if isinstance(official_ans, dict):
                    q_item['correct_answer'] = official_ans
                elif isinstance(official_ans, str) and len(official_ans) >= 2:
                    from services.ai_service import parse_tf_answer
                    q_item['correct_answer'] = parse_tf_answer(official_ans)
            elif q_type == 'short_answer':
                q_item['correct_answer'] = str(official_ans).strip()
            elif q_type == 'essay':
                q_item['correct_answer'] = str(official_ans).strip()
            else: # MCQ
                if isinstance(official_ans, dict):
                    continue
                opts = q_item.get('options', [])
                if opts:
                    aligned = align_mcq_correct_answer(official_ans, opts)
                    if aligned in opts or not (isinstance(existing_ca, str) and existing_ca.strip()):
                        q_item['correct_answer'] = aligned
                else:
                    q_item['correct_answer'] = str(official_ans).strip()

    return quiz_data

