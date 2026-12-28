# -*- coding: utf-8 -*-
"""
Kiểm thử chuẩn hóa escape thẻ HTML và định dạng mã nguồn <code> toàn luồng
cho đề thi Tin học (HTML, XML, C++, Java...) trên HocNhanhTN.
"""

import hashlib
import io
import json
import subprocess
from pathlib import Path

from docx import Document

from app.utils.helpers import evaluate_mcq_answer, evaluate_short_answer
from core.docx_exporter import export_quiz_to_docx
from core.docx_parser import parse_docx_to_marked_text
from services.ai_service import balance_inline_html_tags, clean_subscripts_and_formulas


BASE_DIR = Path(__file__).resolve().parent.parent


def _extract_js_function(js_path: Path, func_name: str) -> str:
    content = js_path.read_text(encoding="utf-8")
    start = content.find(f"function {func_name}(")
    assert start != -1, f"Không tìm thấy {func_name} trong {js_path}"
    # Sử dụng Node/state machine nhỏ hoặc lấy tới hàm cấp cao kế tiếp nếu có regex chứa dấu '}'
    brace_start = content.find("{", start)
    depth = 0
    in_squote = False
    in_dquote = False
    in_btick = False
    in_line_comment = False
    in_block_comment = False
    in_regex = False
    in_regex_class = False
    prev_non_ws = ""
    i = brace_start
    n = len(content)
    while i < n:
        ch = content[i]
        nxt = content[i + 1] if i + 1 < n else ""
        if in_line_comment:
            if ch == "\n":
                in_line_comment = False
        elif in_block_comment:
            if ch == "*" and nxt == "/":
                in_block_comment = False
                i += 1
        elif in_squote:
            if ch == "\\":
                i += 1
            elif ch == "'":
                in_squote = False
        elif in_dquote:
            if ch == "\\":
                i += 1
            elif ch == '"':
                in_dquote = False
        elif in_btick:
            if ch == "\\":
                i += 1
            elif ch == "`":
                in_btick = False
        elif in_regex:
            if ch == "\\":
                i += 1
            elif ch == "[":
                in_regex_class = True
            elif ch == "]":
                in_regex_class = False
            elif ch == "/" and not in_regex_class:
                in_regex = False
        else:
            if ch == "/" and nxt == "/":
                in_line_comment = True
                i += 1
            elif ch == "/" and nxt == "*":
                in_block_comment = True
                i += 1
            elif ch == "'":
                in_squote = True
            elif ch == '"':
                in_dquote = True
            elif ch == "`":
                in_btick = True
            elif ch == "/" and prev_non_ws in ("", "(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "n"):
                in_regex = True
                in_regex_class = False
            elif ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    return content[start : i + 1]
        if not ch.isspace() and not in_line_comment and not in_block_comment:
            prev_non_ws = ch
        i += 1
    raise AssertionError(f"Không tìm thấy dấu đóng của {func_name} trong {js_path}")


def _extract_const_line(js_path: Path, const_name: str) -> str:
    content = js_path.read_text(encoding="utf-8")
    start = content.find(f"const {const_name} = ")
    assert start != -1, f"Không tìm thấy const {const_name} trong {js_path}"
    end = content.find(";", start)
    assert end != -1, f"Không tìm thấy dấu ';' của {const_name} trong {js_path}"
    return content[start : end + 1]


def _run_node(script: str):
    proc = subprocess.run(
        ["node", "-"],
        input=script,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    if proc.returncode != 0:
        raise AssertionError(f"Node.js failed (rc={proc.returncode}):\n{proc.stderr}\n{proc.stdout}")
    return json.loads(proc.stdout.strip())


def test_editor_js_helpers_and_code_escaping():
    ed_path = BASE_DIR / "static/js/editor.js"
    ed_src = ed_path.read_text(encoding="utf-8")
    # Lấy các hằng cần cho formatSubscriptsAndFormulas
    parts = [
        _extract_const_line(ed_path, "HNTN_SAFE_EDITOR_TAGS_SET"),
        _extract_js_function(ed_path, "escapeEditorTextNode"),
        _extract_js_function(ed_path, "unescapeHtmlEntities"),
        _extract_js_function(ed_path, "escapeUnknownHtmlTags"),
        _extract_js_function(ed_path, "cleanEditorClosingTags"),
        _extract_js_function(ed_path, "getRichEditorText"),
        _extract_js_function(ed_path, "highlightFormulasInHtml"),
        "function escapeHtml(s){return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\"/g,'&quot;');}",
        "function isSyntaxHighlightColor(){return false;}",
        "function renderMarkdownTables(s){return s;}",
    ]
    # Lấy các hằng hóa học / đơn vị để chạy formatSubscriptsAndFormulas thật
    for cname in [
        "UNICODE_SUB_MAP",
        "UNICODE_SUP_MAP",
        "HNTN_CHEM_ELEMENTS",
        "HNTN_CHEM_FORMULA_REGEX",
        "HNTN_CHEM_REPLACE_REGEX",
        "HNTN_UNITS_REGEX",
    ]:
        if f"const {cname} = " in ed_src:
            parts.append(_extract_const_line(ed_path, cname))
    parts.append(_extract_js_function(ed_path, "formatSubscriptsAndFormulas"))

    script = "\n".join(parts) + r"""
const Node = { TEXT_NODE: 3, ELEMENT_NODE: 1 };
const mockDoc = {
    nodeType: 1,
    tagName: 'DIV',
    childNodes: [
        { nodeType: 3, nodeValue: 'Dùng thẻ <b> và <p> hoặc &nbsp; và ' },
        {
            nodeType: 1, tagName: 'CODE', classList: { contains: () => false },
            childNodes: [{ nodeType: 3, nodeValue: '<a href="#">Link</a>' }]
        },
        {
            nodeType: 1, tagName: 'B', classList: { contains: () => false },
            childNodes: [{ nodeType: 3, nodeValue: 'đậm' }]
        },
        {
            nodeType: 1, tagName: 'IMG', classList: { contains: () => false },
            outerHTML: '<img src="a.png">'
        }
    ]
};

const result = {
    richText: getRichEditorText(mockDoc),
    hlCode: highlightFormulasInHtml('<code>$x = 1; $y = 2;</code> và $x+1$'),
    fmtEntity: formatSubscriptsAndFormulas('Thẻ &lt;H1&gt;, &lt;div id="x1"&gt;, &lt;img src="a_1.png"&gt;, H2SO4'),
    fmtCode: formatSubscriptsAndFormulas('<code>$x=1;$y=2;H2O</code> và H2O'),
    fmtLegacyScript: formatSubscriptsAndFormulas('Ví dụ <script>alert(1)</script> và <b>OK</b>'),
    cleanCode: cleanEditorClosingTags('<code>&lt;b&gt;'),
};
console.log(JSON.stringify(result));
"""
    res = _run_node(script)
    assert res["richText"] == 'Dùng thẻ &lt;b&gt; và &lt;p&gt; hoặc &amp;nbsp; và <code>&lt;a href="#"&gt;Link&lt;/a&gt;</code><b>đậm</b><img src="a.png">'
    assert '<code>$x = 1; $y = 2;</code>' in res["hlCode"]
    assert '<span class="editor-formula"' in res["hlCode"]
    assert '&lt;H1&gt;' in res["fmtEntity"]
    assert '&lt;div id="x1"&gt;' in res["fmtEntity"]
    assert '&lt;img src="a_1.png"&gt;' in res["fmtEntity"]
    assert 'H<sub>2</sub>SO<sub>4</sub>' in res["fmtEntity"]
    assert '<code>$x=1;$y=2;H2O</code>' in res["fmtCode"]
    assert 'và H<sub>2</sub>O' in res["fmtCode"]
    assert '&lt;script&gt;alert(1)&lt;/script&gt;' in res["fmtLegacyScript"]
    assert '<b>OK</b>' in res["fmtLegacyScript"]
    assert res["cleanCode"] == '<code>&lt;b&gt;</code>'


def test_editor_roundtrip_data_to_text_and_parse():
    ed_path = BASE_DIR / "static/js/editor.js"
    parts = [
        _extract_const_line(ed_path, "HNTN_SAFE_EDITOR_TAGS_SET"),
        _extract_js_function(ed_path, "escapeEditorTextNode"),
        _extract_js_function(ed_path, "unescapeHtmlEntities"),
        _extract_js_function(ed_path, "escapeUnknownHtmlTags"),
        _extract_js_function(ed_path, "cleanEditorClosingTags"),
        _extract_js_function(ed_path, "highlightFormulasInHtml"),
        _extract_js_function(ed_path, "getRealQuestionType"),
        _extract_js_function(ed_path, "dataToEditorText"),
        _extract_js_function(ed_path, "isLineInsideMath"),
        _extract_js_function(ed_path, "parseEditorText"),
        "function escapeHtml(s){return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\"/g,'&quot;');}",
        "function renderMarkdownTables(s){return s;}",
        "let globalEditorImageStorage = {}; let globalEditorImageCounter = 0;",
    ]
    script = "\n".join(parts) + r"""
const sample = [
    {
        type: 'mcq',
        question: 'Thẻ HTML nào dùng để tạo liên kết? <a href="x">',
        options: ['A. &lt;p&gt;', 'B. &lt;a&gt;', 'C. &lt;b&gt;', 'D. &lt;table&gt;'],
        correct_answer: 'B. &lt;a&gt;',
        explain: 'Dùng <code>&lt;a&gt;</code> để tạo liên kết.'
    },
    {
        type: 'short_answer',
        question: 'Thẻ xuống dòng trong HTML là gì?',
        options: [],
        correct_answer: '<br>',
        explain: ''
    },
    {
        type: 'essay',
        question: 'Giải thích thẻ &lt;head&gt;.',
        options: [],
        correct_answer: '<code>&lt;head&gt;</code> chứa metadata.',
        explain: ''
    }
];
const htmlOut = dataToEditorText(sample);
// Giả lập bóc tách từ editor text sau khi đã chuyển <div>/<br> -> newline và bỏ span prefix
const plainLines = htmlOut
    .replace(/<span[^>]*class=["']editor-(?:prefix|group-prefix)["'][^>]*>([\s\S]*?)<\/span>/gi, '$1')
    .replace(/<div[^>]*>/gi, '\n')
    .replace(/<\/div>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n');
const parsed = parseEditorText(plainLines);
console.log(JSON.stringify({ htmlOut, parsed }));
"""
    res = _run_node(script)
    assert '&lt;a href="x"&gt;' in res["htmlOut"]
    assert '&lt;br&gt;' in res["htmlOut"]
    assert len(res["parsed"]) == 3
    q0, q1, q2 = res["parsed"]
    assert '&lt;a href="x"&gt;' in q0["question"]
    assert q0["options"][1] == "B. &lt;a&gt;"
    assert q0["correct_answer"] == "B. &lt;a&gt;"
    assert '<code>&lt;a&gt;</code>' in q0["explain"]
    assert q1["type"] == "short_answer"
    assert q1["correct_answer"] == "<br>"
    assert q2["type"] == "essay"
    assert '<code>&lt;head&gt;</code>' in q2["correct_answer"]


def test_student_view_format_rich_content_and_grading():
    sc_path = BASE_DIR / "static/js/script.source.js"
    parts = [
        _extract_js_function(sc_path, "renderMarkdownTables"),
        _extract_js_function(sc_path, "formatRichContent"),
        _extract_js_function(sc_path, "normalizeOptionCompareText"),
        _extract_js_function(sc_path, "matchOptionToTarget"),
        _extract_js_function(sc_path, "evaluateShortAnswerJS"),
        _extract_js_function(sc_path, "cleanEditorClosingTags"),
        "let globalEditorImageStorage = {};",
    ]
    script = "\n".join(parts) + r"""
const out = {
    tagsKeptEscaped: formatRichContent('Các thẻ &lt;b&gt;, &lt;p&gt;, &lt;table&gt;, &lt;img src="a_1.png"&gt;, &lt;H1&gt; và <b>in đậm thật</b>, H2SO4'),
    codeKeptSafe: formatRichContent('<code>&lt;script&gt;alert(1)&lt;/script&gt;</code> và <code>$x=1; H2O</code>'),
    legacyUnescapedInCode: formatRichContent('<code><script>alert(1)</script></code>'),
    normOpt1: normalizeOptionCompareText('<code>&lt;b&gt;</code>'),
    normOpt2: normalizeOptionCompareText('<b>&lt;p&gt;</b>'),
    normLegacyP: normalizeOptionCompareText('<p>'),
    normLegacyDiv: normalizeOptionCompareText('<div>'),
    matchShuffled: matchOptionToTarget('A. &lt;p&gt;', 0, 'D. &lt;p&gt;'),
    saBr1: evaluateShortAnswerJS('<br>', '<br>'),
    saBr2: evaluateShortAnswerJS('<br>', '&lt;br&gt;'),
    saBr3: evaluateShortAnswerJS('<br>', '<code>&lt;br&gt;</code>'),
    saDiffTag: evaluateShortAnswerJS('<b>Hello</b>', '<i>Hello</i>'),
    saSameTag: evaluateShortAnswerJS('<b>Hello</b>', '&lt;b&gt;Hello&lt;/b&gt;'),
    saNum: evaluateShortAnswerJS('0.5', '1/2'),
    saMulti: evaluateShortAnswerJS('<b>', '&lt;b&gt;|&lt;strong&gt;'),
    cleanCode: cleanEditorClosingTags('<code>&lt;a&gt;'),
};
console.log(JSON.stringify(out));
"""
    res = _run_node(script)
    kept = res["tagsKeptEscaped"]
    assert '&lt;b&gt;' in kept
    assert '&lt;p&gt;' in kept
    assert '&lt;table&gt;' in kept
    assert '&lt;img src="a_1.png"&gt;' in kept
    assert '&lt;H1&gt;' in kept
    assert '<b>in đậm thật</b>' in kept
    assert 'H<sub>2</sub>SO<sub>4</sub>' in kept
    assert res["codeKeptSafe"] == '<code>&lt;script&gt;alert(1)&lt;/script&gt;</code> và <code>$x=1; H2O</code>'
    assert res["legacyUnescapedInCode"] == '<code>&lt;script&gt;alert(1)&lt;/script&gt;</code>'
    assert res["normOpt1"] == '<b>'
    assert res["normOpt2"] == '<p>'
    assert res["normLegacyP"] == '<p>'
    assert res["normLegacyDiv"] == '<div>'
    assert res["matchShuffled"] is True
    assert res["saBr1"] is True
    assert res["saBr2"] is True
    assert res["saBr3"] is True
    assert res["saDiffTag"] is False
    assert res["saSameTag"] is True
    assert res["saNum"] is True
    assert res["saMulti"] is True
    assert res["cleanCode"] == '<code>&lt;a&gt;</code>'


def test_backend_grading_and_ai_normalization():
    # MCQ xáo trộn chứa thẻ HTML escaped
    opts = ["A. &lt;p&gt;", "B. &lt;b&gt;", "C. &lt;i&gt;", "D. &lt;u&gt;"]
    assert evaluate_mcq_answer("A. &lt;p&gt;", "D. &lt;p&gt;", opts) is True
    assert evaluate_mcq_answer("B. &lt;b&gt;", "D. &lt;p&gt;", opts) is False
    assert evaluate_mcq_answer("A. <code>&lt;p&gt;</code>", "C. &lt;p&gt;", opts) is True
    # Legacy unescaped MCQ tags
    assert evaluate_mcq_answer("A. <p>", "B. <p>", ["A. <p>", "B. <div>"]) is True
    assert evaluate_mcq_answer("A. <p>", "B. <div>", ["A. <p>", "B. <div>"]) is False

    # Short answer chứa thẻ HTML
    assert evaluate_short_answer("<br>", "<br>") is True
    assert evaluate_short_answer("<br>", "&lt;br&gt;") is True
    assert evaluate_short_answer("<br>", "<code>&lt;br&gt;</code>") is True
    assert evaluate_short_answer("<b>Hello</b>", "<i>Hello</i>") is False
    assert evaluate_short_answer("<b>Hello</b>", "&lt;b&gt;Hello&lt;/b&gt;") is True
    assert evaluate_short_answer("<b>", "&lt;b&gt;|&lt;strong&gt;") is True
    # Vẫn giữ nguyên chấm công thức hóa học / số
    assert evaluate_short_answer("H₂O", "H<sub>2</sub>O") is True
    assert evaluate_short_answer("1/2", "0.5") is True

    # AI normalization không phá hỏng thẻ HTML escaped hoặc code block
    norm = clean_subscripts_and_formulas(
        'Thẻ &lt;H1&gt;, &lt;div id="x1"&gt;, <code>H2O</code> và nước H2O'
    )
    assert "&lt;H1&gt;" in norm
    assert '&lt;div id="x1"&gt;' in norm
    assert "<code>H2O</code>" in norm
    assert "và nước H<sub>2</sub>O" in norm

    assert balance_inline_html_tags("<code>&lt;p&gt;") == "<code>&lt;p&gt;</code>"


def test_docx_parser_and_exporter_preserve_html_code():
    # 1. Tạo file docx có thẻ HTML dạng chữ + chữ in đậm thật + entity &nbsp;
    doc = Document()
    p = doc.add_paragraph()
    p.add_run("Câu 1: Thẻ ")
    r_bold = p.add_run("in đậm")
    r_bold.bold = True
    p.add_run(' dùng <b>, <p>, <a href="#"> và &nbsp; là gì?')
    buf = io.BytesIO()
    doc.save(buf)
    buf.seek(0)

    marked_text, _ = parse_docx_to_marked_text(buf)
    assert "<b>in đậm</b>" in marked_text
    assert "&lt;b&gt;" in marked_text
    assert "&lt;p&gt;" in marked_text
    assert '&lt;a href="#"&gt;' in marked_text
    assert "&amp;nbsp;" in marked_text

    # 2. Export đề Tin học sang Word (.docx)
    quiz_data = {
        "title": "Đề kiểm tra Tin học HTML",
        "questions": [
            {
                "type": "mcq",
                "question": "Thẻ nào dùng để xuống dòng và tạo bảng?",
                "options": [
                    "A. &lt;br&gt;",
                    "B. <code>&lt;table&gt;</code>",
                    "C. &lt;head&gt;",
                    "D. &lt;p&gt;",
                ],
                "correct_answer": "A. &lt;br&gt;",
                "explain": "Dùng &lt;br&gt; để xuống dòng và <code>&lt;table&gt;</code> để tạo bảng.",
            }
        ],
    }
    exported = export_quiz_to_docx(quiz_data, {"show_answers": True, "show_explains": True})
    exported_buf = exported if isinstance(exported, io.BytesIO) else io.BytesIO(exported)
    out_doc = Document(exported_buf)
    all_paras = list(out_doc.paragraphs)
    for tbl in out_doc.tables:
        for row in tbl.rows:
            for cell in row.cells:
                all_paras.extend(cell.paragraphs)
    full_text = "\n".join(par.text for par in all_paras)
    assert "<br>" in full_text
    assert "<table>" in full_text
    assert "<head>" in full_text

    # Kiểm tra font Consolas cho đoạn chạy bên trong <code>
    consolas_runs = [
        run.text
        for par in all_paras
        for run in par.runs
        if run.font and run.font.name == "Consolas" and "<table>" in run.text
    ]
    assert consolas_runs, "Không tìm thấy run font Consolas cho <code>&lt;table&gt;</code>!"


def test_all_modified_static_and_templates_synced():
    pairs = [
        ("static/js/editor.js", "templates/editor.js"),
        ("static/js/script.source.js", "templates/script.source.js"),
        ("static/js/script.js", "templates/script.js"),
        ("static/js/export.js", "templates/export.js"),
        ("static/css/editor.css", "templates/editor.css"),
        ("static/css/style.source.css", "templates/style.source.css"),
        ("static/css/style.css", "templates/style.css"),
        ("static/css/export.css", "templates/export.css"),
    ]
    for src_rel, dst_rel in pairs:
        src_hash = hashlib.sha256((BASE_DIR / src_rel).read_bytes()).hexdigest()
        dst_hash = hashlib.sha256((BASE_DIR / dst_rel).read_bytes()).hexdigest()
        assert src_hash == dst_hash, f"{src_rel} chưa được đồng bộ sang {dst_rel}!"


def test_full_docx_upload_pipeline_without_ai_preserves_html_tags():
    from core.docx_parser import recursive_unescape
    from core.text_parser import extract_questions_from_text_bulletproof
    from services.ai_service import normalize_question_data

    doc = Document()
    doc.add_paragraph("Câu 1: Trong HTML, thẻ nào dùng để in đậm văn bản?")
    doc.add_paragraph("*A. <b>")
    doc.add_paragraph("B. <p>")
    doc.add_paragraph("C. <table>")
    doc.add_paragraph('D. <a href="#">')

    doc.add_paragraph("Câu 2: Xét các phát biểu về HTML sau:")
    doc.add_paragraph("*a) Thẻ <br> dùng để xuống dòng.")
    doc.add_paragraph("b) Thẻ <h1> tạo bảng dữ liệu.")
    doc.add_paragraph("c) Thẻ <img> là thẻ cặp.")
    doc.add_paragraph("d) Điều kiện 0 < x < 5 và công thức toán là OK.")

    buf = io.BytesIO()
    doc.save(buf)
    buf.seek(0)

    marked_text, image_mapping = parse_docx_to_marked_text(buf)
    extracted = extract_questions_from_text_bulletproof(marked_text, image_mapping)
    extracted = recursive_unescape(extracted)
    normalized = [normalize_question_data(q, use_ai=False) for q in extracted]

    assert len(normalized) == 2
    q1 = normalized[0]
    assert q1["type"] == "mcq"
    assert q1["options"][0] == "A. <code>&lt;b&gt;</code>"
    assert q1["options"][1] == "B. <code>&lt;p&gt;</code>"
    assert q1["options"][2] == "C. <code>&lt;table&gt;</code>"
    assert q1["options"][3] == 'D. <code>&lt;a href="#"&gt;</code>'

    q2 = normalized[1]
    assert q2["type"] == "true_false"
    assert "<code>&lt;br&gt;</code>" in q2["options"][0]
    assert "<code>&lt;h1&gt;</code>" in q2["options"][1]
    assert "<code>&lt;img&gt;</code>" in q2["options"][2]
    assert "0 < x < 5" in q2["options"][3]

    # LaTeX math inequality must be unescaped properly
    assert recursive_unescape(r"\(x &lt; 5\)") == r"\(x < 5\)"
    # Plain escaped HTML tag must stay escaped
    assert recursive_unescape("Thẻ &lt;b&gt; và &lt;p&gt; và &amp;nbsp;") == "Thẻ &lt;b&gt; và &lt;p&gt; và &amp;nbsp;"


def test_ai_pipeline_escapes_raw_html_tags_and_keeps_real_formatting():
    from core.docx_parser import recursive_unescape
    from services.ai_service import normalize_question_data

    # Giả lập JSON thô từ Gemini trả về chưa escape cho đề Tin học
    ai_raw = [
        {
            "type": "mcq",
            "question": "Thẻ <b> và cặp thẻ <p> và </p> dùng để làm gì? Lưu ý: <b>quan trọng</b>.",
            "options": [
                "A. <b>",
                "B. <i>",
                "C. <u>",
                "D. <img src='anh.jpg'>",
            ],
            "correct_answer": "A. <b>",
            "explain": "Thẻ <b> dùng để in đậm, thẻ <table> đứng riêng để tạo bảng.",
        },
        {
            "type": "mcq",
            "question": "Chọn đáp án có ảnh thật:",
            "options": [
                "A. <img src='https://cdn.example.com/a.png' />",
                "B. <b>Nội dung đậm thật</b>",
                "C. <table>",
                "D. <br>",
            ],
            "correct_answer": "B. <b>Nội dung đậm thật</b>",
        },
    ]
    unescaped = recursive_unescape(ai_raw)
    normalized = [normalize_question_data(q, use_ai=True) for q in unescaped]

    q0 = normalized[0]
    assert "<code>&lt;b&gt;</code>" in q0["question"]
    assert "<code>&lt;p&gt;</code>" in q0["question"]
    assert "<code>&lt;/p&gt;</code>" in q0["question"]
    assert "<b>quan trọng</b>" in q0["question"]
    assert q0["options"] == [
        "A. <code>&lt;b&gt;</code>",
        "B. <code>&lt;i&gt;</code>",
        "C. <code>&lt;u&gt;</code>",
        "D. <code>&lt;img src='anh.jpg'&gt;</code>",
    ]
    assert "<code>&lt;b&gt;</code>" in q0["explain"]
    assert "<code>&lt;table&gt;</code>" in q0["explain"]

    q1 = normalized[1]
    assert "<img src='https://cdn.example.com/a.png' />" in q1["options"][0]
    assert q1["options"][1] == "B. <code>&lt;b&gt;Nội dung đậm thật&lt;/b&gt;</code>"
    assert q1["options"][2] == "C. <code>&lt;table&gt;</code>"
    assert q1["options"][3] == "D. <code>&lt;br&gt;</code>"


def test_pdf_local_escape_helper():
    from core.pdf_parser import _escape_pdf_text

    out = _escape_pdf_text('A. <b>  B. <a href="#">  C. &nbsp;')
    assert out == 'A. &lt;b&gt;  B. &lt;a href="#"&gt;  C. &amp;nbsp;'


def test_card_editor_ui_and_cache_busting():
    editor_html = (BASE_DIR / "templates/editor.html").read_text(encoding="utf-8")
    index_html = (BASE_DIR / "templates/index.html").read_text(encoding="utf-8")
    export_html = (BASE_DIR / "templates/export.html").read_text(encoding="utf-8")

    assert 'id="cardEditorContainer"' in editor_html
    assert 'id="btnEditorModeCards"' in editor_html
    assert 'id="btnEditorModeRaw"' in editor_html
    assert '20261222_html_autodetect_v3' in editor_html
    assert '20261228_login_reliability_v1' in index_html
    assert '20261222_html_autodetect_v3' in export_html

    ed_path = BASE_DIR / "static/js/editor.js"
    parts = [
        _extract_const_line(ed_path, "HNTN_SAFE_EDITOR_TAGS_SET"),
        _extract_js_function(ed_path, "escapeEditorTextNode"),
        _extract_js_function(ed_path, "unescapeHtmlEntities"),
        _extract_js_function(ed_path, "escapeUnknownHtmlTags"),
        _extract_js_function(ed_path, "cleanEditorClosingTags"),
        _extract_js_function(ed_path, "getRichEditorText"),
        _extract_js_function(ed_path, "serializeCardFieldHtml"),
        "function isSyntaxHighlightColor(){return false;}",
    ]
    script = "\n".join(parts) + r"""
const Node = { TEXT_NODE: 3, ELEMENT_NODE: 1 };
const mockCardField = {
    nodeType: 1,
    tagName: 'DIV',
    childNodes: [
        { nodeType: 3, nodeValue: 'Thẻ <b> và <p>' },
        { nodeType: 1, tagName: 'BR', classList: { contains: () => false }, childNodes: [] },
        { nodeType: 1, tagName: 'CODE', classList: { contains: () => false }, childNodes: [{ nodeType: 3, nodeValue: '<a href="#">' }] }
    ]
};
console.log(JSON.stringify({ serialized: serializeCardFieldHtml(mockCardField) }));
"""
    res = _run_node(script)
    assert res["serialized"] == 'Thẻ &lt;b&gt; và &lt;p&gt;<br><code>&lt;a href="#"&gt;</code>'


def test_real_tin_hoc_12_html_autodetect_and_code_boxes():
    from core.docx_parser import recursive_unescape
    from core.text_parser import extract_questions_from_text_bulletproof
    from services.ai_service import (
        detect_html_code_document,
        detect_html_code_question,
        normalize_question_data,
    )

    # 1. File Word có khung code 1x1 (bảng 1 ô) + các thẻ <b/>, <a href="http://a.vn"> dễ bị split nhầm
    doc = Document()
    doc.add_paragraph("Câu 1: Cho đoạn mã HTML sau:")
    code_tbl = doc.add_table(rows=1, cols=1)
    cell = code_tbl.cell(0, 0)
    cell.text = "<!DOCTYPE html>"
    cell.add_paragraph("<html>")
    cell.add_paragraph("<body><h1>Xin chào</h1></body>")
    cell.add_paragraph("</html>")
    doc.add_paragraph("Đoạn mã nào sau đây tạo liên kết đúng?")
    doc.add_paragraph('*A. <a href="http://a.vn">Trang chủ</a>')
    doc.add_paragraph("B. <b/>Chữ in đậm")
    doc.add_paragraph("C. <table><tr><td>Ô 1</td><td>Ô 2</td></tr></table>")
    doc.add_paragraph('D. <p style="color: red">Đoạn văn</p>')

    buf = io.BytesIO()
    doc.save(buf)
    buf.seek(0)

    marked_text, img_map = parse_docx_to_marked_text(buf)
    assert "<pre><code>" in marked_text
    assert "<th " not in marked_text  # Không biến khung code 1x1 thành bảng tiêu đề <th>

    extracted = extract_questions_from_text_bulletproof(marked_text, img_map)
    extracted = recursive_unescape(extracted)
    is_html_doc = detect_html_code_document(extracted) or detect_html_code_document(marked_text)
    assert is_html_doc is True
    normalized = [normalize_question_data(q, use_ai=False, is_html_doc=is_html_doc) for q in extracted]

    assert len(normalized) == 1
    q = normalized[0]
    assert q["type"] == "mcq"
    assert "<pre><code>" in q["question"]
    assert "&lt;!DOCTYPE html&gt;" in q["question"]
    assert len(q["options"]) == 4
    assert 'A. <code>&lt;a href="http://a.vn"&gt;Trang chủ&lt;/a&gt;</code>' == q["options"][0]
    assert "B. <code>&lt;b/&gt;</code>Chữ in đậm" == q["options"][1]
    assert "C. <code>&lt;table&gt;&lt;tr&gt;&lt;td&gt;Ô 1&lt;/td&gt;&lt;td&gt;Ô 2&lt;/td&gt;&lt;/tr&gt;&lt;/table&gt;</code>" == q["options"][2]
    assert 'D. <code>&lt;p style="color: red"&gt;Đoạn văn&lt;/p&gt;</code>' == q["options"][3]
    assert q["correct_answer"] == q["options"][0]

    # 2. Giả lập AI (Gemini) trả về đề Tin học 12 chứa thẻ định dạng lồng nội dung thật
    ai_tin_hoc = [
        {
            "type": "mcq",
            "question": "Đoạn mã HTML nào sau đây tạo chữ in đậm?",
            "options": [
                "A. <b>Tin học 12</b>",
                "B. <i>Tin học 12</i>",
                "C. <u>Tin học 12</u>",
                "D. <sub>Tin học 12</sub>",
            ],
            "correct_answer": "A. <b>Tin học 12</b>",
        },
        {
            "type": "mcq",
            "question": "Để tạo bảng gồm 1 hàng 2 ô trong HTML, ta viết:",
            "options": [
                "A. <table><tr><td>Ô 1</td><td>Ô 2</td></tr></table>",
                "B. <span style=\"color:red\">Chữ đỏ</span>",
                "C. <font color=\"red\">Chữ đỏ</font>",
                "D. <div style=\"color:red\">Chữ đỏ</div>",
            ],
            "correct_answer": "A. <table><tr><td>Ô 1</td><td>Ô 2</td></tr></table>",
        },
    ]
    assert detect_html_code_document(ai_tin_hoc) is True
    ai_norm = [normalize_question_data(q_i, use_ai=True, is_html_doc=True) for q_i in ai_tin_hoc]
    assert ai_norm[0]["options"] == [
        "A. <code>&lt;b&gt;Tin học 12&lt;/b&gt;</code>",
        "B. <code>&lt;i&gt;Tin học 12&lt;/i&gt;</code>",
        "C. <code>&lt;u&gt;Tin học 12&lt;/u&gt;</code>",
        "D. <code>&lt;sub&gt;Tin học 12&lt;/sub&gt;</code>",
    ]
    assert ai_norm[0]["correct_answer"] == "A. <code>&lt;b&gt;Tin học 12&lt;/b&gt;</code>"
    assert ai_norm[1]["options"][0] == "A. <code>&lt;table&gt;&lt;tr&gt;&lt;td&gt;Ô 1&lt;/td&gt;&lt;td&gt;Ô 2&lt;/td&gt;&lt;/tr&gt;&lt;/table&gt;</code>"
    assert ai_norm[1]["options"][1] == 'B. <code>&lt;span style="color:red"&gt;Chữ đỏ&lt;/span&gt;</code>'
    assert ai_norm[1]["options"][2] == 'C. <code>&lt;font color="red"&gt;Chữ đỏ&lt;/font&gt;</code>'
    assert ai_norm[1]["options"][3] == 'D. <code>&lt;div style="color:red"&gt;Chữ đỏ&lt;/div&gt;</code>'

    # 3. Bảo vệ đề Hóa học / Toán học KHÔNG bị nhận nhầm là đề mã HTML
    chem_q = {
        "type": "mcq",
        "question": "Chất nào sau đây <b>không phải</b> là axit mạnh?",
        "options": ["A. H<sub>2</sub>SO<sub>4</sub>", "B. HCl", "C. CH<sub>3</sub>COOH", "D. HNO<sub>3</sub>"],
        "correct_answer": "C. CH<sub>3</sub>COOH",
    }
    assert detect_html_code_question(chem_q, is_html_doc=False) is False
    chem_norm = normalize_question_data(dict(chem_q), use_ai=True, is_html_doc=False)
    assert "<b>không phải</b>" in chem_norm["question"]
    assert "<code>" not in chem_norm["question"]
    assert chem_norm["options"][0] == "A. H<sub>2</sub>SO<sub>4</sub>"

    # 4. Xuất Word cho <pre><code> phải giữ nguyên text và dùng Consolas
    exported_pre = export_quiz_to_docx(
        {"title": "Đề HTML Pre", "questions": normalized},
        {"show_answers": True, "show_explains": False},
    )
    doc_pre = Document(exported_pre)
    pre_consolas = [
        run.text
        for par in doc_pre.paragraphs
        for run in par.runs
        if run.font and run.font.name == "Consolas" and "<!DOCTYPE html>" in run.text
    ]
    assert pre_consolas, "Xuất Word <pre><code> phải giữ nguyên <!DOCTYPE html> với font Consolas!"


def test_ai_tin_hoc_html_question_and_explain_raw_tags_escaped():
    """Hồi quy lỗi thực tế: AI trả về <table>/<tr>/<th>/<td>/<b>/<i>/<u>/<br>/<sup>/<sub> thô trong question & explain đề Tin học."""
    from core.docx_parser import recursive_unescape
    from services.ai_service import detect_html_code_document, normalize_question_data

    ai_raw = [
        {
            "question_number": 3,
            "type": "true_false",
            "question": (
                "Cho đoạn mã HTML:\n"
                "<p>Em yêu thích <b>Tin học</b>.</p>\n"
                "<p>Môn học rất <i>thú vị</i>.</p>\n"
                "<p>Học tập chăm chỉ là điều <strong>quan trọng</strong>.</p>"
            ),
            "options": [
                "a) Thẻ <b> thường hiển thị chữ in đậm.",
                "b) Thẻ <i> thường hiển thị chữ in nghiêng.",
                "c) Thẻ <strong> biểu thị nội dung quan trọng.",
                "d) Thẻ <p> có chức năng tạo chữ in đậm.",
            ],
            "correct_answer": {"a": True, "b": True, "c": True, "d": False},
            "explain": (
                "a) Đúng. <b> thường được trình duyệt hiển thị đậm.\n"
                "b) Đúng. <i> thường được trình duyệt hiển thị nghiêng.\n"
                "c) Đúng. <strong> biểu thị tầm quan trọng cao, mặc định thường đậm.\n"
                "d) Sai. <p> tạo đoạn văn chữ không in đậm."
            ),
        },
        {
            "question_number": 4,
            "type": "true_false",
            "question": "Một học sinh sử dụng các thẻ HTML để định dạng văn bản:",
            "options": [
                "a) Thẻ <u> dùng để gạch chân văn bản.",
                "b) Thẻ <br> dùng để tạo đường kẻ ngang.",
                "c) Thẻ <sup> dùng để hiển thị chỉ số trên.",
                "d) Thẻ <sub> dùng để hiển thị chỉ số dưới.",
            ],
            "correct_answer": {"a": True, "b": False, "c": True, "d": True},
            "explain": (
                "a) Đúng. <u> thường hiển thị gạch chân.\n"
                "b) Sai. <br> ngắt dòng, còn <hr> thường tạo đường kẻ ngang.\n"
                "c) Đúng. <sup> tạo chỉ số trên, ví dụ x².\n"
                "d) Đúng. <sub> tạo chỉ số dưới, ví dụ H₂O."
            ),
        },
        {
            "question_number": 6,
            "type": "true_false",
            "question": (
                'Cho đoạn mã HTML tạo bảng:\n'
                '<table border="1">\n'
                '<tr>\n'
                '<th>Tên môn</th>\n'
                '<th>Số tiết</th>\n'
                '</tr>\n'
                '<tr>\n'
                '<td>Tin học</td>\n'
                '<td>2</td>\n'
                '</tr>\n'
                '</table>'
            ),
            "options": [
                "a) Thẻ <table> dùng để tạo bảng.",
                "b) Thẻ <tr> dùng để tạo một hàng trong bảng.",
                "c) Thẻ <th> dùng để tạo ô dữ liệu thông thường.",
                "d) Thẻ <td> dùng để tạo ô dữ liệu trong bảng.",
            ],
            "correct_answer": {"a": True, "b": True, "c": False, "d": True},
            "explain": (
                "a) Đúng. <table> bao quanh nội dung bảng.\n"
                "b) Đúng. Mỗi <tr> biểu diễn một hàng.\n"
                "c) Sai. <th> tạo ô tiêu đề; <td> tạo ô dữ liệu thông thường.\n"
                "d) Đúng. <td> chứa dữ liệu của một ô."
            ),
        },
    ]

    ai_unesc = recursive_unescape(ai_raw)
    is_html_doc = detect_html_code_document(ai_unesc)
    assert is_html_doc is True
    norm = [normalize_question_data(q, use_ai=True, is_html_doc=is_html_doc) for q in ai_unesc]

    # Câu 3: dòng mã HTML <p>...<b>Tin học</b>...</p> phải escape cả <b>, <i>, <strong>
    q3 = norm[0]
    assert "<pre><code>" in q3["question"]
    assert "&lt;p&gt;Em yêu thích &lt;b&gt;Tin học&lt;/b&gt;.&lt;/p&gt;" in q3["question"]
    assert "&lt;i&gt;thú vị&lt;/i&gt;" in q3["question"]
    assert "&lt;strong&gt;quan trọng&lt;/strong&gt;" in q3["question"]
    assert "<code>&lt;b&gt;</code>" in q3["explain"]
    assert "<code>&lt;i&gt;</code>" in q3["explain"]
    assert "<code>&lt;strong&gt;</code>" in q3["explain"]
    assert "<code>&lt;p&gt;</code>" in q3["explain"]
    assert "<b>" not in q3["explain"] and "<i>" not in q3["explain"] and "<strong>" not in q3["explain"]

    # Câu 4: <u>, <br>, <hr>, <sup>, <sub> đơn lẻ trong lời giải phải được escape
    q4 = norm[1]
    assert "<code>&lt;u&gt;</code>" in q4["explain"]
    assert "<code>&lt;br&gt;</code>" in q4["explain"]
    assert "<code>&lt;hr&gt;</code>" in q4["explain"]
    assert "<code>&lt;sup&gt;</code>" in q4["explain"]
    assert "<code>&lt;sub&gt;</code>" in q4["explain"]
    assert "<u>" not in q4["explain"] and "<br>" not in q4["explain"]

    # Câu 6: đoạn mã <table border="1">...</table> trong đề HTML phải thành <pre><code>, KHÔNG render thành bảng thật
    q6 = norm[2]
    assert "<pre><code>" in q6["question"]
    assert '&lt;table border="1"&gt;' in q6["question"]
    assert "<table" not in q6["question"].lower()
    # Lời giải Câu 6 tuyệt đối KHÔNG còn thẻ <table>, <tr>, <th>, <td> thô gây nuốt DOM Câu 7
    assert "<table" not in q6["explain"].lower()
    assert "<tr" not in q6["explain"].lower()
    assert "<th" not in q6["explain"].lower()
    assert "<td" not in q6["explain"].lower()
    assert "<code>&lt;table&gt;</code>" in q6["explain"]
    assert "<code>&lt;tr&gt;</code>" in q6["explain"]
    assert "<code>&lt;th&gt;</code>" in q6["explain"]
    assert "<code>&lt;td&gt;</code>" in q6["explain"]


def test_docx_word_upload_without_ai_inline_red_tf_explanations():
    """File Word Tin học có dòng 'Đúng. ...' / 'Sai. ...' tô đỏ bên dưới mỗi ý a) b) c) d) phải bóc đúng đáp án và tách lời giải."""
    from docx.shared import RGBColor
    from core.docx_parser import recursive_unescape
    from core.text_parser import extract_questions_from_text_bulletproof
    from services.ai_service import detect_html_code_document, normalize_question_data

    RED = RGBColor(255, 0, 0)
    doc = Document()

    def _add(parts):
        p = doc.add_paragraph()
        for txt, color, bold in parts:
            r = p.add_run(txt)
            if color:
                r.font.color.rgb = color
            if bold:
                r.bold = True

    _add([("Câu 6. Cho đoạn mã HTML tạo bảng:", None, True)])
    tbl = doc.add_table(rows=1, cols=1)
    tbl.rows[0].cells[0].text = '<table border="1">\n<tr>\n<th>Tên môn</th>\n</tr>\n</table>'
    _add([("a) Thẻ <table> dùng để tạo bảng.", None, False)])
    _add([("Đúng.", RED, True), (" <table> bao quanh nội dung bảng.", None, False)])
    _add([("b) Thẻ <tr> dùng để tạo một hàng trong bảng.", None, False)])
    _add([("Đúng.", RED, True), (" Mỗi <tr> biểu diễn một hàng.", None, False)])
    _add([("c) Thẻ <th> dùng để tạo ô dữ liệu thông thường.", None, False)])
    _add([("Sai.", RED, True), (" <th> tạo ô tiêu đề; <td> tạo ô dữ liệu thông thường.", None, False)])
    _add([("d) Thẻ <td> dùng để tạo ô dữ liệu trong bảng.", None, False)])
    _add([("Đúng.", RED, True), (" <td> chứa dữ liệu của một ô.", None, False)])

    buf = io.BytesIO()
    doc.save(buf)
    buf.seek(0)

    marked, img_map = parse_docx_to_marked_text(buf)
    extracted = extract_questions_from_text_bulletproof(marked, img_map)
    extracted = recursive_unescape(extracted)
    is_html_doc = detect_html_code_document(extracted) or detect_html_code_document(marked)
    norm = [normalize_question_data(q, use_ai=False, is_html_doc=is_html_doc) for q in extracted]

    assert len(norm) == 1
    q6 = norm[0]
    assert q6["type"] == "true_false"
    assert q6["correct_answer"] == {"a": True, "b": True, "c": False, "d": True}
    assert q6["options"][0] == "a) Thẻ <code>&lt;table&gt;</code> dùng để tạo bảng."
    assert q6["options"][2] == "c) Thẻ <code>&lt;th&gt;</code> dùng để tạo ô dữ liệu thông thường."
    assert "Đúng." not in q6["options"][0]
    assert "Sai." not in q6["options"][2]
    assert "<code>&lt;table&gt;</code> bao quanh nội dung bảng." in q6["explain"]
    assert "<code>&lt;th&gt;</code> tạo ô tiêu đề" in q6["explain"]


def test_frontend_orphaned_table_tags_escaped_in_editor_student_and_export():
    """Phòng thủ đa tầng phía frontend: thẻ <table>/<tr>/<th>/<td> mồ côi không đóng PHẢI bị escape để không bao giờ nuốt DOM thẻ câu sau."""
    ed_path = BASE_DIR / "static/js/editor.js"
    sc_path = BASE_DIR / "static/js/script.source.js"
    ex_path = BASE_DIR / "static/js/export.js"

    ed_parts = [
        _extract_const_line(ed_path, "HNTN_SAFE_EDITOR_TAGS_SET"),
        _extract_js_function(ed_path, "escapeUnknownHtmlTags"),
    ]
    sc_parts = [
        _extract_js_function(sc_path, "renderMarkdownTables"),
        _extract_js_function(sc_path, "formatRichContent"),
        "let globalEditorImageStorage = {};",
    ]
    ex_parts = [
        _extract_js_function(ex_path, "escapeUnknownExportTags"),
    ]

    broken_explain = (
        "a) Đúng. <table> bao quanh nội dung bảng.\n"
        "b) Đúng. Mỗi <tr> biểu diễn một hàng.\n"
        "c) Sai. <th> tạo ô tiêu đề; <td> tạo ô dữ liệu thông thường.\n"
        "d) Đúng. <td> chứa dữ liệu của một ô."
    )
    real_table = '<table class="quiz-table"><tbody><tr><th>x</th><td>1</td></tr></tbody></table>'

    res_ed = _run_node(
        "\n".join(ed_parts)
        + f"\nconsole.log(JSON.stringify({{broken: escapeUnknownHtmlTags({json.dumps(broken_explain)}), real: escapeUnknownHtmlTags({json.dumps(real_table)})}}));"
    )
    assert "&lt;table&gt;" in res_ed["broken"]
    assert "&lt;tr&gt;" in res_ed["broken"]
    assert "&lt;th&gt;" in res_ed["broken"]
    assert "&lt;td&gt;" in res_ed["broken"]
    assert "<table" not in res_ed["broken"].lower()
    assert '<table class="quiz-table">' in res_ed["real"]

    res_sc = _run_node(
        "\n".join(sc_parts)
        + f"\nconsole.log(JSON.stringify({{broken: formatRichContent({json.dumps(broken_explain)}), real: formatRichContent({json.dumps(real_table)})}}));"
    )
    assert "&lt;table&gt;" in res_sc["broken"]
    assert "&lt;tr&gt;" in res_sc["broken"]
    assert "&lt;th&gt;" in res_sc["broken"]
    assert "&lt;td&gt;" in res_sc["broken"]
    assert "<table" not in res_sc["broken"].lower()
    assert '<table class="quiz-table">' in res_sc["real"]

    res_ex = _run_node(
        "\n".join(ex_parts)
        + f"\nconsole.log(JSON.stringify({{broken: escapeUnknownExportTags({json.dumps(broken_explain)}), real: escapeUnknownExportTags({json.dumps(real_table)})}}));"
    )
    assert "&lt;table&gt;" in res_ex["broken"]
    assert "&lt;tr&gt;" in res_ex["broken"]
    assert "&lt;th&gt;" in res_ex["broken"]
    assert "&lt;td&gt;" in res_ex["broken"]
    assert "<table" not in res_ex["broken"].lower()
    assert '<table class="quiz-table">' in res_ex["real"]



