import io

from docx import Document
from docx.shared import RGBColor

from core.answer_key_extractor import extract_answer_key_from_doc, reconcile_quiz_with_answer_key
from core.docx_parser import parse_docx_to_marked_text, recursive_unescape
from core.text_parser import extract_questions_from_text_bulletproof
from services.ai_service import detect_html_code_document, normalize_question_data


def _add_runs(paragraph, parts):
    """Thêm danh sách tuple (text, bold, underline, color) vào đoạn văn Word."""
    for text, bold, underline, color in parts:
        run = paragraph.add_run(text)
        run.bold = bool(bold)
        run.underline = bool(underline)
        if color is not None:
            run.font.color.rgb = color


def _run_pipeline(doc: Document):
    buf = io.BytesIO()
    doc.save(buf)
    buf.seek(0)
    file_ak = extract_answer_key_from_doc(doc)
    marked, img_map = parse_docx_to_marked_text(buf)
    extracted = extract_questions_from_text_bulletproof(marked, img_map)
    extracted = recursive_unescape(extracted)
    if file_ak:
        extracted = reconcile_quiz_with_answer_key(extracted, file_ak)
    is_html_doc = detect_html_code_document(extracted) or detect_html_code_document(marked)
    normalized = [
        normalize_question_data(q, use_ai=False, is_html_doc=is_html_doc)
        for q in extracted
        if isinstance(q, dict)
    ]
    return marked, normalized


def test_user_pronunciation_3x5_layout_table_no_raw_table_tags_and_preserves_phonetic_underline():
    """Bảng 3x5 Question 1-3 không tiêu đề phải tách thành 3 câu MCQ sạch, giữ gạch chân phát âm và không nhận nhầm đáp án."""
    doc = Document()
    doc.add_paragraph(
        "Mark the letter A, B, C, or D on your answer sheet to indicate the word whose underlined part differs from the other three in pronunciation."
    )
    tbl = doc.add_table(rows=3, cols=5)

    rows_spec = [
        [
            [("Question 1.", True, False, None)],
            [("A. ", True, False, None), ("p", False, False, None), ("i", False, True, None), ("lot", False, False, None)],
            [("B. ", True, False, None), ("d", False, False, None), ("i", False, True, None), ("agnose", False, False, None)],
            [("C. ", True, False, None), ("m", False, False, None), ("i", False, True, None), ("litary", False, False, None)],
            [("D. ", True, False, None), ("d", False, False, None), ("i", False, True, None), ("ary", False, False, None)],
        ],
        [
            [("Question 2.", True, False, None)],
            [("A. ", True, False, None), ("w", False, False, None), ("i", False, True, None), ("lling", False, False, None)],
            [("B. ", True, False, None), ("b", False, False, None), ("i", False, True, None), ("ll", False, False, None)],
            [("C. ", True, False, None), ("sh", False, False, None), ("i", False, True, None), ("ft", False, False, None)],
            [("D. ", True, False, None), ("cl", False, False, None), ("i", False, True, None), ("ent", False, False, None)],
        ],
        [
            [("Question 3.", True, False, None)],
            [("A. ", True, False, None), ("soc", False, False, None), ("i", False, True, None), ("ety", False, False, None)],
            [("B. ", True, False, None), ("l", False, False, None), ("i", False, True, None), ("festyle", False, False, None)],
            [("C. ", True, False, None), ("i", False, True, None), ("dentify", False, False, None)],
            [("D. ", True, False, None), ("m", False, False, None), ("i", False, True, None), ("nor", False, False, None)],
        ],
    ]

    for r_i, row in enumerate(rows_spec):
        for c_i, cell_parts in enumerate(row):
            p = tbl.rows[r_i].cells[c_i].paragraphs[0]
            _add_runs(p, cell_parts)

    _, questions = _run_pipeline(doc)

    assert len(questions) == 3
    for q in questions:
        assert q["type"] == "mcq"
        assert len(q["options"]) == 4
        combined = " ".join([q.get("question", "")] + q["options"]).lower()
        for bad_tag in ("<table", "<th", "<td", "<tr", "border: 1px solid"):
            assert bad_tag not in combined

    assert "p<u>i</u>lot" in questions[0]["options"][0]
    assert "d<u>i</u>agnose" in questions[0]["options"][1]
    assert "m<u>i</u>litary" in questions[0]["options"][2]
    assert "d<u>i</u>ary" in questions[0]["options"][3]

    assert "w<u>i</u>lling" in questions[1]["options"][0]
    assert "cl<u>i</u>ent" in questions[1]["options"][3]

    assert "soc<u>i</u>ety" in questions[2]["options"][0]
    assert "l<u>i</u>festyle" in questions[2]["options"][1]
    assert "<u>i</u>dentify" in questions[2]["options"][2]
    assert "m<u>i</u>nor" in questions[2]["options"][3]
    # Không được hiểu nhầm chữ <u>i</u> ở đầu từ identify là đáp án đúng
    assert questions[2]["correct_answer"] == ""


def test_pronunciation_layout_table_detects_red_and_underlined_label_answers():
    """Khi có đáp án tô đỏ hoặc gạch chân nhãn B., parser phải nhận đúng đáp án mà vẫn giữ <u> phát âm."""
    RED = RGBColor(255, 0, 0)
    doc = Document()
    tbl = doc.add_table(rows=2, cols=5)

    q1_parts = [
        [("Question 1.", True, False, None)],
        [("A. ", True, False, None), ("p", False, False, None), ("i", False, True, None), ("lot", False, False, None)],
        [("B. ", True, False, None), ("d", False, False, None), ("i", False, True, None), ("agnose", False, False, None)],
        [("C. ", True, False, RED), ("m", False, False, RED), ("i", False, True, RED), ("litary", False, False, RED)],
        [("D. ", True, False, None), ("d", False, False, None), ("i", False, True, None), ("ary", False, False, None)],
    ]
    q2_parts = [
        [("Question 2.", True, False, None)],
        [("A. ", True, False, None), ("w", False, False, None), ("i", False, True, None), ("lling", False, False, None)],
        [("B. ", True, True, None), ("b", False, False, None), ("i", False, True, None), ("ll", False, False, None)],
        [("C. ", True, False, None), ("sh", False, False, None), ("i", False, True, None), ("ft", False, False, None)],
        [("D. ", True, False, None), ("cl", False, False, None), ("i", False, True, None), ("ent", False, False, None)],
    ]
    for r_i, row in enumerate((q1_parts, q2_parts)):
        for c_i, cell_parts in enumerate(row):
            _add_runs(tbl.rows[r_i].cells[c_i].paragraphs[0], cell_parts)

    _, questions = _run_pipeline(doc)
    assert len(questions) == 2
    assert questions[0]["correct_answer"].startswith("C.")
    assert "m<u>i</u>litary" in questions[0]["correct_answer"]
    assert questions[1]["correct_answer"].startswith("B.")
    assert "b<u>i</u>ll" in questions[1]["correct_answer"]


def test_layout_table_4col_bare_number_and_two_row_variants():
    """Hỗ trợ bảng 4 cột, bảng đánh số trần 1 / 1. và bảng 2 hàng cho mỗi câu kèm hàng tiêu đề gộp ô."""
    # 1. Bảng 4 cột (Question 1. A. ... | B. ... | C. ... | D. ...)
    doc_4col = Document()
    t4 = doc_4col.add_table(rows=2, cols=4)
    for r_i, row in enumerate([
        ["Question 1. A. pilot", "B. diagnose", "C. military", "D. diary"],
        ["Question 2. A. willing", "B. bill", "C. shift", "D. client"],
    ]):
        for c_i, txt in enumerate(row):
            t4.rows[r_i].cells[c_i].text = txt
    _, qs_4 = _run_pipeline(doc_4col)
    assert len(qs_4) == 2
    assert all(q["type"] == "mcq" and len(q["options"]) == 4 for q in qs_4)
    assert all("<table" not in " ".join(q["options"]).lower() for q in qs_4)

    # 2. Bảng 5 cột số trần (1 | A. ... | ...) và (2. | A. ... | ...)
    doc_num = Document()
    tn = doc_num.add_table(rows=2, cols=5)
    for r_i, row in enumerate([
        ["1", "A. alpha", "B. beta", "C. gamma", "D. delta"],
        ["2.", "A. one", "B. two", "C. three", "D. four"],
    ]):
        for c_i, txt in enumerate(row):
            tn.rows[r_i].cells[c_i].text = txt
    _, qs_num = _run_pipeline(doc_num)
    assert len(qs_num) == 2
    assert all(q["type"] == "mcq" and len(q["options"]) == 4 for q in qs_num)

    # 3. Bảng có dòng chỉ dẫn gộp ô + layout 2 dòng mỗi câu
    doc_2row = Document()
    t2 = doc_2row.add_table(rows=3, cols=4)
    instr_cell = t2.rows[0].cells[0].merge(t2.rows[0].cells[3])
    instr_cell.text = "Choose the best answer."
    q_cell = t2.rows[1].cells[0].merge(t2.rows[1].cells[3])
    q_cell.text = "Question 1. What is the capital of Vietnam?"
    for c_i, txt in enumerate(["A. Hanoi", "B. Hue", "C. Da Nang", "D. Can Tho"]):
        t2.rows[2].cells[c_i].text = txt
    _, qs_2r = _run_pipeline(doc_2row)
    assert len(qs_2r) == 1
    assert qs_2r[0]["type"] == "mcq"
    assert len(qs_2r[0]["options"]) == 4
    assert "capital of Vietnam" in qs_2r[0]["question"]
    assert "<table" not in qs_2r[0]["question"].lower()


def test_legitimate_data_table_stays_intact_and_uncorrupted():
    """Bảng dữ liệu thật có ô bắt đầu bằng '1. Tên chất' hoặc 'Câu 1' hay chứa '; A. ' phải giữ nguyên <table> hoàn chỉnh."""
    doc = Document()
    doc.add_paragraph("Câu 1. Quan sát bảng số liệu sau và chọn đáp án đúng:")
    tbl = doc.add_table(rows=3, cols=2)
    tbl.rows[0].cells[0].text = "1. Tên chất"
    tbl.rows[0].cells[1].text = "Ghi chú"
    tbl.rows[1].cells[0].text = "Câu 1 mẫu"
    tbl.rows[1].cells[1].text = "Giá trị cao; A. nhóm đối chứng"
    tbl.rows[2].cells[0].text = "Nước"
    tbl.rows[2].cells[1].text = "100 °C"
    doc.add_paragraph("A. Đúng theo thí nghiệm 1")
    doc.add_paragraph("B. Đúng theo thí nghiệm 2")
    doc.add_paragraph("C. Đúng theo thí nghiệm 3")
    doc.add_paragraph("D. Không đủ dữ liệu")

    marked, questions = _run_pipeline(doc)

    assert "Giá trị cao; A. nhóm đối chứng" in marked
    assert "Giá trị cao;\nA. nhóm đối chứng" not in marked
    assert len(questions) == 1
    q = questions[0]
    assert q["type"] == "mcq"
    assert len(q["options"]) == 4
    assert "<table class='quiz-table'" in q["question"]
    assert "</table>" in q["question"]
    assert "1. Tên chất" in q["question"]
    assert "Câu 1 mẫu" in q["question"]
    assert "Giá trị cao; A. nhóm đối chứng" in q["question"]


def test_section_header_inside_data_table_is_not_split():
    """Tiêu đề 'PHẦN I. ...' nằm trong ô bảng dữ liệu thật không được cắt làm đôi thẻ <table>."""
    raw = (
        "Câu 1. Quan sát bảng sau:\n"
        "<table class='quiz-table'><tbody>"
        "<tr><th>PHẦN I. Thông số</th><th>Giá trị</th></tr>"
        "<tr><td>Câu 2. Thử nghiệm</td><td>10</td></tr>"
        "</tbody></table>\n"
        "A. 5\nB. 10\nC. 15\nD. 20\n"
    )
    qs = extract_questions_from_text_bulletproof(raw)
    assert len(qs) == 1
    assert "<table class='quiz-table'>" in qs[0]["question"]
    assert "</table>" in qs[0]["question"]
    assert "PHẦN I. Thông số" in qs[0]["question"]
    assert "Câu 2. Thử nghiệm" in qs[0]["question"]


def test_english_multisection_roman_headers_red_answers_and_word_s():
    """Đề tiếng Anh có tiêu đề I-VI tô xanh đậm, bảng 4x5 phát âm/trọng âm, word(s) và đáp án đỏ cuối phần phải tách chuẩn 100%."""
    NAVY = RGBColor(30, 58, 138)
    RED = RGBColor(220, 38, 38)
    doc = Document()

    def _add_hdr(text: str):
        p = doc.add_paragraph()
        _add_runs(p, [(text, True, False, NAVY)])

    _add_hdr("I. Mark the letter A, B, C, or D to indicate the word whose underlined part differs from the other three in pronunciation.")
    t1 = doc.add_table(rows=2, cols=5)
    for r_i, row in enumerate([
        [
            [("Question 1.", True, False, None)],
            [("A. ", True, False, None), ("adm", False, False, None), ("i", False, True, None), ("re", False, False, None)],
            [("B. ", True, False, None), ("d", False, False, None), ("i", False, True, None), ("agnose", False, False, None)],
            [("C. ", True, False, RED), ("m", False, False, RED), ("i", False, True, RED), ("litary", False, False, RED)],
            [("D. ", True, False, None), ("d", False, False, None), ("i", False, True, None), ("ary", False, False, None)],
        ],
        [
            [("Question 4.", True, False, None)],
            [("A. ", True, False, RED), ("cr", False, False, RED), ("i", False, True, RED), ("me", False, False, RED)],
            [("B. ", True, False, None), ("cand", False, False, None), ("i", False, True, None), ("date", False, False, None)],
            [("C. ", True, False, None), ("fac", False, False, None), ("i", False, True, None), ("lity", False, False, None)],
            [("D. ", True, False, None), ("res", False, False, None), ("i", False, True, None), ("stance", False, False, None)],
        ],
    ]):
        for c_i, parts in enumerate(row):
            _add_runs(t1.rows[r_i].cells[c_i].paragraphs[0], parts)

    _add_hdr("II. Mark the letter A, B, C, or D to indicate the word that differs from the other three in the position of the primary stress.")
    t2 = doc.add_table(rows=2, cols=5)
    for r_i, row in enumerate([
        [
            [("Question 5.", True, False, None)],
            [("A. compost", False, False, None)],
            [("B. landfill", False, False, None)],
            [("C. account", True, False, RED)],
            [("D. leftover", False, False, None)],
        ],
        [
            [("Question 8.", True, False, None)],
            [("A. cultural", False, False, None)],
            [("B. single-used", False, False, None)],
            [("C. challenging", False, False, None)],
            [("D. rewarding", True, False, RED)],
        ],
    ]):
        for c_i, parts in enumerate(row):
            _add_runs(t2.rows[r_i].cells[c_i].paragraphs[0], parts)

    _add_hdr("III. Mark the letter A, B, C, or D to indicate the word(s) CLOSEST in meaning to the underlined word in each of the following questions.")
    p9 = doc.add_paragraph()
    _add_runs(p9, [("Question 9. To ensure disposal, you should ", True, False, None), ("sort", False, True, None), (" your waste.", False, False, None)])
    p9_o = doc.add_paragraph()
    _add_runs(p9_o, [("A. categorise word(s)", True, False, RED), ("\tB. recycle\tC. contaminate\tD. decompose", False, False, None)])

    _add_hdr("IV. Mark the letter A, B, C, or D to indicate the word(s) OPPOSITE in meaning to the underlined word(s).")
    p10 = doc.add_paragraph()
    _add_runs(p10, [("Question 10. Working long hours can be ", True, False, None), ("stressful", True, True, None), (".", False, False, None)])
    p10_o = doc.add_paragraph()
    _add_runs(p10_o, [("A. tiring\tB. challenging\tC. rewarding\t", False, False, None), ("D. relaxing", True, False, RED)])

    _add_hdr("VI. Mark the letter A, B, C, or D to indicate the correct arrangement of the sentences.")
    doc.add_paragraph("Question 11.")
    doc.add_paragraph("a. Alice: Hi!")
    doc.add_paragraph("b. Mark: Hello!")
    doc.add_paragraph("c. Alice: How are you?")
    p11_o = doc.add_paragraph()
    _add_runs(p11_o, [("A. c - a - b\t", False, False, None), ("B. a - b - c", True, False, RED), ("\tC. b - c - a\tD. c - b - a", False, False, None)])

    _, qs = _run_pipeline(doc)
    assert extract_answer_key_from_doc(doc) == {}
    assert len(qs) == 7
    assert all(q["type"] == "mcq" and q["part"] == 1 and len(q["options"]) == 4 for q in qs)
    assert all(q["question"].strip() for q in qs)
    assert all("mark the letter" not in " ".join(q["options"]).lower() for q in qs)

    assert qs[0]["group_title"].startswith("I. Mark the letter")
    assert qs[2]["group_title"].startswith("II. Mark the letter")
    assert qs[4]["group_title"].startswith("III. Mark the letter")
    assert "word(s)" in qs[4]["group_title"]
    assert "word(s)" in qs[4]["options"][0]
    assert qs[5]["group_title"].startswith("IV. Mark the letter")
    assert qs[6]["group_title"].startswith("VI. Mark the letter")

    assert qs[0]["correct_answer"].startswith("C.")
    assert qs[1]["correct_answer"].startswith("A.")
    assert "cr<u>i</u>me" in qs[1]["correct_answer"]
    assert qs[2]["correct_answer"].startswith("C.")
    assert qs[3]["correct_answer"].startswith("D.")
    assert qs[4]["correct_answer"].startswith("A.")
    assert qs[5]["correct_answer"].startswith("D.")
    assert qs[6]["correct_answer"].startswith("B.")


def test_editor_parse_roundtrip_english_roman_phonetic_and_word_s():
    """parseEditorText trong editor.js phải giữ được tiêu đề I-VI, gạch chân phát âm <u>i</u> và cụm word(s)."""
    import json
    import re
    import subprocess
    from pathlib import Path

    editor_js = Path("static/js/editor.js").read_text(encoding="utf-8")
    m_clean = re.search(r"function cleanEditorClosingTags\([\s\S]*?\n\}", editor_js)
    m_type = re.search(r"function getRealQuestionType\([\s\S]*?\n\}", editor_js)
    m_parse = re.search(r"function parseEditorText\([\s\S]*?\n\}\r?\n", editor_js)
    assert m_clean and m_type and m_parse

    sample_text = (
        "I. Mark the letter A, B, C, or D to indicate the word(s) whose underlined part differs.\n"
        "Câu 1: Choose the odd one out.\n"
        "A. p<u>i</u>lot\n"
        "*B. d<u>i</u>agnose word(s)\n"
        "C. <u>i</u>dentify\n"
        "D. d<u>i</u>ary\n"
        "VI. Mark the letter A, B, C, or D to indicate the correct arrangement.\n"
        "Câu 2: Arrange the sentences.\n"
        "a. Hi!\n"
        "b. Hello!\n"
        "*A. a - b\n"
        "B. b - a\n"
    )
    js_script = (
        "function isLineInsideMath() { return false; }\n"
        "function escapeUnknownHtmlTags(s) { return s; }\n"
        + m_clean.group(0)
        + "\n"
        + m_type.group(0)
        + "\n"
        + m_parse.group(0)
        + f"\nconst res = parseEditorText({json.dumps(sample_text)});\n"
        + "console.log(JSON.stringify(res));\n"
    )
    proc = subprocess.run(["node"], input=js_script, capture_output=True, text=True, encoding="utf-8", check=True)
    parsed = json.loads(proc.stdout)

    assert len(parsed) == 2
    assert parsed[0]["group_title"].startswith("I. Mark the letter")
    assert "word(s)" in parsed[0]["group_title"]
    assert "p<u>i</u>lot" in parsed[0]["options"][0]
    assert "d<u>i</u>agnose word(s)" in parsed[0]["options"][1]
    assert "<u>i</u>dentify" in parsed[0]["options"][2]
    assert parsed[0]["correct_answer"].startswith("B.")
    assert parsed[1]["group_title"].startswith("VI. Mark the letter")
    assert parsed[1]["correct_answer"].startswith("A.")
