# -*- coding: utf-8 -*-
"""
Kiểm thử hồi quy: khi tải lên hoặc nhập đề thi chưa có đáp án:
1. Không tự nhận đáp án mặc định (như tự chọn A, tự gán 4 ý Sai, hoặc AI tự giải đoán khi upload).
2. Phát hiện chính xác câu chưa có đáp án và hiển thị cảnh báo "Câu này chưa có đáp án, cần thêm ngay!".
3. Đồng bộ mã nguồn và quy tắc chính tả tiếng Việt (Sentence case).
"""

import hashlib
import inspect
import json
import subprocess
from pathlib import Path

from docx import Document

from app.api.routes.document import process_document_background
from core.docx_parser import evaluate_correct_answer, extract_formatting_from_docx
from core.state import active_tasks
from core.text_parser import extract_questions_from_text_bulletproof
from services.ai_service import (
    generate_mcq_with_gemini,
    normalize_question_data,
    process_image_with_ocr,
    process_pdf_with_ocr,
)

BASE_DIR = Path(__file__).resolve().parent.parent


def _extract_js_function(content: str, func_name: str) -> str:
    start = content.find(f"function {func_name}(")
    assert start != -1, f"Không tìm thấy {func_name}"
    brace_start = content.find("{", start)
    depth = 0
    for idx in range(brace_start, len(content)):
        ch = content[idx]
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return content[start : idx + 1]
    raise AssertionError(f"Không tìm thấy dấu đóng của {func_name}")


def _run_js_parse_editor_text(js_path: Path, raw_text: str, existing_data=None):
    content = js_path.read_text(encoding="utf-8")
    deps = [
        _extract_js_function(content, "getRealQuestionType"),
        _extract_js_function(content, "cleanEditorClosingTags"),
        _extract_js_function(content, "parseEditorText"),
    ]
    if "function isLineInsideMath(" in content:
        deps.insert(0, _extract_js_function(content, "isLineInsideMath"))
    else:
        deps.insert(0, "function isLineInsideMath() { return false; }")

    script = (
        "let globalEditorImageStorage = {};\n"
        + "\n".join(deps)
        + f"\nconst existing = {json.dumps(existing_data, ensure_ascii=False)};\n"
        + f"const result = parseEditorText({json.dumps(raw_text, ensure_ascii=False)}, existing);\n"
        + "console.log(JSON.stringify(result));\n"
    )
    proc = subprocess.run(
        ["node"],
        input=script,
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=True,
    )
    return json.loads(proc.stdout.strip())


def _run_js_audit(path: Path, questions: list[dict]):
    content = path.read_text(encoding="utf-8")
    type_fn = (
        _extract_js_function(content, "getRealQuestionType")
        if "function getRealQuestionType(" in content
        else _extract_js_function(content, "getQuestionType")
    )
    audit_fn = _extract_js_function(content, "analyzeQuestionAudit")
    script = (
        type_fn
        + "\n"
        + audit_fn
        + f"\nconst qs = {json.dumps(questions, ensure_ascii=False)};\n"
        + "console.log(JSON.stringify(qs.map(q => analyzeQuestionAudit(q))));\n"
    )
    proc = subprocess.run(
        ["node"],
        input=script,
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=True,
    )
    return json.loads(proc.stdout.strip())


def test_normalize_question_data_never_auto_picks_answer():
    for use_ai in (False, True):
        mcq = normalize_question_data(
            {
                "type": "mcq",
                "question": "Thủ đô của Việt Nam là gì?",
                "options": ["A. Hà Nội", "B. Huế", "C. Đà Nẵng", "D. Cần Thơ"],
            },
            use_ai=use_ai,
        )
        assert mcq["correct_answer"] == ""
        assert mcq["is_ai_suggested"] is False

        tf = normalize_question_data(
            {
                "type": "true_false",
                "question": "Xét các mệnh đề sau:",
                "options": ["a) Ý 1", "b) Ý 2", "c) Ý 3", "d) Ý 4"],
            },
            use_ai=use_ai,
        )
        assert tf["correct_answer"] == {}
        assert tf["is_ai_suggested"] is False

        tf_statements = normalize_question_data(
            {
                "type": "true_false",
                "question": "Xét các nhận định:",
                "statements": [
                    {"id": "a", "content": "Ý 1"},
                    {"id": "b", "content": "Ý 2"},
                    {"id": "c", "content": "Ý 3"},
                    {"id": "d", "content": "Ý 4"},
                ],
            },
            use_ai=use_ai,
        )
        assert tf_statements["correct_answer"] == {}
        assert tf_statements["is_ai_suggested"] is False

        sa = normalize_question_data(
            {
                "type": "short_answer",
                "question": "Tính 12 + 8.",
                "options": [],
            },
            use_ai=use_ai,
        )
        assert sa["correct_answer"] == ""
        assert sa["is_ai_suggested"] is False


def test_text_parser_multi_part_without_answers_keeps_empty_answers():
    raw_text = """PHẦN I. Câu trắc nghiệm nhiều phương án lựa chọn
Câu 1: Kết quả của 2 + 3 bằng bao nhiêu?
A. 4
B. 5
C. 6
D. 7

PHẦN II. Câu trắc nghiệm đúng sai
Câu 2: Xét tính đúng sai của các mệnh đề sau:
a) Số 2 là số nguyên tố chẵn duy nhất.
b) Số 9 là số nguyên tố.
c) Tổng hai số lẻ là số chẵn.
d) Số 1 là hợp số.

PHẦN III. Câu trắc nghiệm trả lời ngắn
Câu 3: Tìm giá trị của x biết 2x = 14.
"""
    extracted = extract_questions_from_text_bulletproof(raw_text)
    normalized = [normalize_question_data(q, use_ai=False) for q in extracted]
    assert len(normalized) == 3

    assert normalized[0]["type"] == "mcq"
    assert normalized[0]["correct_answer"] == ""

    assert normalized[1]["type"] == "true_false"
    assert normalized[1]["correct_answer"] == {}

    assert normalized[2]["type"] == "short_answer"
    assert normalized[2]["correct_answer"] == ""


def test_docx_parser_no_answer_and_tie_bold_returns_empty(tmp_path):
    # 1. File Word trơn không tô đậm/gạch chân/bảng đáp án
    doc_plain = Document()
    doc_plain.add_paragraph("Câu 1: Kết quả của 1 + 1 là?")
    doc_plain.add_paragraph("A. 1")
    doc_plain.add_paragraph("B. 2")
    doc_plain.add_paragraph("C. 3")
    doc_plain.add_paragraph("D. 4")
    plain_path = tmp_path / "plain_no_answer.docx"
    doc_plain.save(str(plain_path))

    res_plain = extract_formatting_from_docx(str(plain_path))
    assert len(res_plain) == 1
    assert not res_plain[0].get("correct_answer")

    # 2. File Word mà cả 4 phương án đều in đậm như nhau -> hòa điểm -> không tự chọn A
    doc_all_bold = Document()
    doc_all_bold.add_paragraph("Câu 1: Thủ đô của Pháp là?")
    for opt_text in ("A. Paris", "B. Lyon", "C. Nice", "D. Marseille"):
        p = doc_all_bold.add_paragraph()
        run = p.add_run(opt_text)
        run.bold = True
    bold_path = tmp_path / "all_bold_tie.docx"
    doc_all_bold.save(str(bold_path))

    res_bold = extract_formatting_from_docx(str(bold_path))
    assert len(res_bold) == 1
    assert not res_bold[0].get("correct_answer")

    # 3. File Word chỉ có duy nhất phương án C in đậm -> vẫn nhận đúng C
    doc_only_c = Document()
    doc_only_c.add_paragraph("Câu 1: Thủ đô của Nhật Bản là?")
    for opt_text in ("A. Osaka", "B. Kyoto", "C. Tokyo", "D. Sapporo"):
        p = doc_only_c.add_paragraph()
        run = p.add_run(opt_text)
        if opt_text.startswith("C."):
            run.bold = True
    only_c_path = tmp_path / "only_c_bold.docx"
    doc_only_c.save(str(only_c_path))

    res_c = extract_formatting_from_docx(str(only_c_path))
    assert len(res_c) == 1
    assert res_c[0].get("correct_answer", "").startswith("C.")


def test_evaluate_correct_answer_tie_returns_none():
    opts = [
        {"char": "A", "start_idx": 0, "marker_end": 3, "end_idx": 8, "text_raw": "Opt1", "is_asterisk": False},
        {"char": "B", "start_idx": 9, "marker_end": 12, "end_idx": 17, "text_raw": "Opt2", "is_asterisk": False},
        {"char": "C", "start_idx": 18, "marker_end": 21, "end_idx": 26, "text_raw": "Opt3", "is_asterisk": False},
        {"char": "D", "start_idx": 27, "marker_end": 30, "end_idx": 35, "text_raw": "Opt4", "is_asterisk": False},
    ]
    full_text = "A. Opt1\nB. Opt2\nC. Opt3\nD. Opt4"
    weights = [1] * len(full_text)
    assert evaluate_correct_answer(opts, full_text, weights) is None


def test_process_document_background_docx_without_answers(tmp_path):
    doc = Document()
    doc.add_paragraph("PHẦN I. Câu trắc nghiệm nhiều phương án lựa chọn")
    doc.add_paragraph("Câu 1: Giá trị của 5 + 5 là?")
    doc.add_paragraph("A. 8")
    doc.add_paragraph("B. 9")
    doc.add_paragraph("C. 10")
    doc.add_paragraph("D. 11")
    doc.add_paragraph("PHẦN II. Câu trắc nghiệm đúng sai")
    doc.add_paragraph("Câu 2: Xét các khẳng định sau:")
    doc.add_paragraph("a) Khẳng định 1")
    doc.add_paragraph("b) Khẳng định 2")
    doc.add_paragraph("c) Khẳng định 3")
    doc.add_paragraph("d) Khẳng định 4")
    doc.add_paragraph("PHẦN III. Câu trắc nghiệm trả lời ngắn")
    doc.add_paragraph("Câu 3: Tính 3 nhân 4.")

    fpath = tmp_path / "upload_no_answers.docx"
    doc.save(str(fpath))

    task_id = "test-no-answers-upload"
    active_tasks.pop(task_id, None)
    process_document_background(
        task_id=task_id,
        temp_file_path=str(fpath),
        ext=".docx",
        use_ai=False,
        api_keys=[],
        filename="upload_no_answers.docx",
        user_requested_ai=False,
    )

    task_result = active_tasks.pop(task_id)
    assert task_result["status"] == "success"
    data = task_result["data"]
    assert len(data) == 3
    assert data[0]["type"] == "mcq"
    assert data[0]["correct_answer"] == ""
    assert data[1]["type"] == "true_false"
    assert data[1]["correct_answer"] == {}
    assert data[2]["type"] == "short_answer"
    assert data[2]["correct_answer"] == ""


def test_ai_extraction_prompts_allow_generating_answers_and_preserve_unmarked_guard():
    # 1. Khi AI giải và trả về đáp án (is_ai_suggested=True), normalize_question_data(use_ai=True) phải giữ nguyên đáp án và cờ đề xuất
    ai_mcq = normalize_question_data(
        {
            "type": "mcq",
            "question": "Thủ đô của Việt Nam là gì?",
            "options": ["A. Huế", "B. Hà Nội", "C. Đà Nẵng", "D. Cần Thơ"],
            "correct_answer": "B. Hà Nội",
            "is_ai_suggested": True,
        },
        use_ai=True,
    )
    assert ai_mcq["correct_answer"] == "B. Hà Nội"
    assert ai_mcq["is_ai_suggested"] is True
    assert "AI đề xuất" in ai_mcq["ai_suggestion_note"]

    # 2. Nhưng nếu chưa có đáp án (rỗng), dù use_ai=True cũng tuyệt đối không tự chọn A
    empty_mcq = normalize_question_data(
        {
            "type": "mcq",
            "question": "Thủ đô của Việt Nam là gì?",
            "options": ["A. Huế", "B. Hà Nội", "C. Đà Nẵng", "D. Cần Thơ"],
            "correct_answer": "",
        },
        use_ai=True,
    )
    assert empty_mcq["correct_answer"] == ""
    assert empty_mcq["is_ai_suggested"] is False

    # 3. Các prompt AI bóc tách (DOCX/PDF text, PDF OCR, Ảnh OCR) đều hướng dẫn AI tự giải cho câu chưa có đáp án
    for fn in (generate_mcq_with_gemini, process_pdf_with_ocr, process_image_with_ocr):
        src = inspect.getsource(fn)
        assert "is_ai_suggested" in src
        assert "AI đề xuất, cần giáo viên xác nhận" in src


def test_text_parser_leaked_bold_closing_tag_in_option_a_does_not_auto_pick_a():
    # Khi tiêu đề câu hỏi in đậm làm rò thẻ đóng </b> sang phương án A (không có thẻ mở <b>), không được nhận nhầm A là đáp án đúng
    raw_leaked = (
        "Câu 1: <b>Cho biết phát biểu nào đúng?\n"
        "A. Phương án một</b>\n"
        "B. Phương án hai\n"
        "C. Phương án ba\n"
        "D. Phương án bốn\n"
    )
    res_leaked = extract_questions_from_text_bulletproof(raw_leaked)
    assert len(res_leaked) == 1
    assert res_leaked[0]["correct_answer"] == ""

    # Khi cả 4 chữ cái đầu A., B., C., D. đều in đậm như nhau (format chung của đề), không được tự chọn A
    raw_all_bold_markers = (
        "Câu 1: Cho biết phát biểu nào đúng?\n"
        "<b>A.</b> Phương án một\n"
        "<b>B.</b> Phương án hai\n"
        "<b>C.</b> Phương án ba\n"
        "<b>D.</b> Phương án bốn\n"
    )
    res_all_bold = extract_questions_from_text_bulletproof(raw_all_bold_markers)
    assert len(res_all_bold) == 1
    assert res_all_bold[0]["correct_answer"] == ""

    # Khi phương án B thực sự được in đậm cả nội dung -> vẫn nhận đúng B
    raw_bold_b = (
        "Câu 1: Thủ đô của Việt Nam là gì?\n"
        "A. Huế\n"
        "<b>B. Hà Nội</b>\n"
        "C. Đà Nẵng\n"
        "D. Cần Thơ\n"
    )
    res_bold_b = extract_questions_from_text_bulletproof(raw_bold_b)
    assert len(res_bold_b) == 1
    assert res_bold_b[0]["correct_answer"] == "B. Hà Nội"


def test_editor_change_question_type_never_defaults_to_option_a():
    editor_js = (BASE_DIR / "static/js/editor.js").read_text(encoding="utf-8")
    start = editor_js.find("window.changeQuestionType = function(")
    assert start != -1, "Không tìm thấy window.changeQuestionType"
    brace_start = editor_js.find("{", start)
    depth = 0
    change_fn = ""
    for idx in range(brace_start, len(editor_js)):
        ch = editor_js[idx]
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                change_fn = editor_js[start : idx + 1]
                break
    assert change_fn
    assert "q.options[0]" not in change_fn
    assert "q.correct_answer = '';" in change_fn


def test_js_parse_editor_text_never_auto_assigns_missing_answers():
    raw_exam = (
        "Câu 1: Thủ đô của Việt Nam là gì?\n"
        "A. Hà Nội\n"
        "B. Huế\n"
        "C. Đà Nẵng\n"
        "D. Cần Thơ\n\n"
        "Câu 2: Xét các mệnh đề sau:\n"
        "a) Ý 1\n"
        "b) Ý 2\n"
        "c) Ý 3\n"
        "d) Ý 4\n\n"
        "Câu 3: Tính 2 + 3.\n"
        "Đáp án:\n\n"
        "Câu 4: Xét các nhận định có đánh dấu:\n"
        "*a) Đúng 1\n"
        "b) Sai 2\n"
        "*c) Đúng 3\n"
        "d) Sai 4\n\n"
        "Câu 5: Tất cả đều sai rõ ràng:\n"
        "a) Ý 1 (Sai)\n"
        "b) Ý 2 (Sai)\n"
        "c) Ý 3 (Sai)\n"
        "d) Ý 4 (Sai)\n"
    )
    for js_rel in ("static/js/editor.js", "static/js/script.source.js"):
        parsed = _run_js_parse_editor_text(BASE_DIR / js_rel, raw_exam)
        assert len(parsed) == 5, f"Sai số câu ở {js_rel}: {parsed}"

        assert parsed[0]["type"] == "mcq"
        assert parsed[0]["correct_answer"] == "", f"{js_rel} tự gán đáp án MCQ: {parsed[0]['correct_answer']}"

        assert parsed[1]["type"] == "true_false"
        assert parsed[1]["correct_answer"] == {}, f"{js_rel} tự gán đáp án Đ/S: {parsed[1]['correct_answer']}"

        assert parsed[2]["type"] == "short_answer"
        assert parsed[2]["correct_answer"] == ""

        assert parsed[3]["type"] == "true_false"
        assert parsed[3]["correct_answer"] == {"a": True, "b": False, "c": True, "d": False}

        assert parsed[4]["type"] == "true_false"
        assert parsed[4]["correct_answer"] == {"a": False, "b": False, "c": False, "d": False}

        # Đảm bảo khi mọi ý đều là false đã chọn trên UI, gõ thêm text ở câu không làm mất 4 ý Sai
        preserved = _run_js_parse_editor_text(
            BASE_DIR / js_rel,
            "Câu 1: Xét mệnh đề:\na) Ý 1\nb) Ý 2\nc) Ý 3\nd) Ý 4\n",
            existing_data=[
                {
                    "type": "true_false",
                    "question": "Xét mệnh đề:",
                    "options": ["a) Ý 1", "b) Ý 2", "c) Ý 3", "d) Ý 4"],
                    "correct_answer": {"a": False, "b": False, "c": False, "d": False},
                }
            ],
        )
        assert preserved[0]["correct_answer"] == {"a": False, "b": False, "c": False, "d": False}


def test_js_analyze_question_audit_flags_missing_answers_and_ui_warnings():
    test_cases = [
        {"type": "mcq", "question": "Câu 1", "options": ["A. 1", "B. 2", "C. 3", "D. 4"], "correct_answer": ""},
        {"type": "true_false", "question": "Câu 2", "options": ["a) 1", "b) 2", "c) 3", "d) 4"], "correct_answer": {}},
        {"type": "true_false", "question": "Câu 3", "options": ["a) 1", "b) 2", "c) 3", "d) 4"], "correct_answer": {"a": True}},
        {"type": "short_answer", "question": "Câu 4", "options": [], "correct_answer": ""},
        {"type": "mcq", "question": "Câu 5", "options": ["A. 1", "B. 2", "C. 3", "D. 4"], "correct_answer": "B. 2"},
        {"type": "true_false", "question": "Câu 6", "options": ["a) 1", "b) 2", "c) 3", "d) 4"], "correct_answer": {"a": False, "b": False, "c": False, "d": False}},
        {"type": "short_answer", "question": "Câu 7", "options": [], "correct_answer": "42"},
        {"type": "essay", "question": "Câu 8: Chứng minh...", "options": [], "correct_answer": ""},
    ]

    for rel in ("static/js/editor.js", "static/js/script.source.js", "templates/publish.html"):
        audits = _run_js_audit(BASE_DIR / rel, test_cases)
        assert audits[0]["hasMissingAnswer"] is True and audits[0]["isAbnormal"] is True
        assert audits[1]["hasMissingAnswer"] is True and audits[1]["isAbnormal"] is True
        assert audits[2]["hasMissingAnswer"] is True and audits[2]["missingTfCount"] == 3
        assert audits[3]["hasMissingAnswer"] is True and audits[3]["isAbnormal"] is True

        assert audits[4]["hasMissingAnswer"] is False
        assert audits[5]["hasMissingAnswer"] is False
        assert audits[6]["hasMissingAnswer"] is False
        assert audits[7]["hasMissingAnswer"] is False

    editor_js = (BASE_DIR / "static/js/editor.js").read_text(encoding="utf-8")
    assert "Câu này chưa có đáp án, cần thêm ngay" in editor_js
    assert "Câu này chưa có đáp án, cần thêm ngay!" not in editor_js
    assert "preview-missing-progress-row" in editor_js
    assert "missing-status-dot" in editor_js
    assert "ri-alarm-warning-fill" not in editor_js
    assert "Chưa có đáp án" in editor_js
    assert "window.changeShortAnswer" in editor_js
    assert "cảnh báo" in editor_js.lower()

    script_src = (BASE_DIR / "static/js/script.source.js").read_text(encoding="utf-8")
    assert "Câu này chưa có đáp án, cần thêm ngay" in script_src
    assert "Câu này chưa có đáp án, cần thêm ngay!" not in script_src
    render_preview_fn = _extract_js_function(script_src, "renderPreviewAll")
    assert "ri-alarm-warning-fill" not in render_preview_fn

    publish_html = (BASE_DIR / "templates/publish.html").read_text(encoding="utf-8")
    assert "pubMissingAnswerBanner" in publish_html
    assert "pub-missing-banner" in publish_html
    assert "câu chưa có đáp án" in publish_html

    # Kiểm tra quy tắc Sentence case tiếng Việt
    for text in (editor_js, script_src, publish_html):
        assert "Chưa Có Đáp Án" not in text
        assert "Cần Thêm Ngay" not in text

    # Kiểm tra đồng bộ tất cả cặp file
    synced_pairs = [
        ("static/js/editor.js", "templates/editor.js"),
        ("static/js/script.source.js", "templates/script.source.js"),
        ("static/js/script.js", "templates/script.js"),
        ("static/css/editor.css", "templates/editor.css"),
        ("templates/publish.html", "static/publish.html"),
    ]
    for src_rel, dst_rel in synced_pairs:
        src_hash = hashlib.sha256((BASE_DIR / src_rel).read_bytes()).hexdigest()
        dst_hash = hashlib.sha256((BASE_DIR / dst_rel).read_bytes()).hexdigest()
        assert src_hash == dst_hash, f"Chưa đồng bộ {src_rel} -> {dst_rel}"
