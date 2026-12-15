# -*- coding: utf-8 -*-
"""
Kiểm thử hồi quy cho các lỗi:
1. parseEditorText không tách chữ cái cuối dòng (b., d.) hay cụm từ trong Lời giải thành ý Đúng/Sai.
2. fix_json_latex_escapes bảo toàn \\n, \\t hợp lệ trong JSON đồng thời sửa lệnh LaTeX chưa escape.
3. docx_parser giải mã ký hiệu <w:sym> và run dùng font Symbol (ví dụ μ).
"""

import json
import subprocess
from pathlib import Path

from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn

from core.docx_parser import extract_formatting_from_docx, parse_docx_to_marked_text
from services.ai_service import fix_json_latex_escapes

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


def _run_js_parse_editor_text(js_path: Path, raw_text: str):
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
        + f"\nconst result = parseEditorText({json.dumps(raw_text, ensure_ascii=False)});\n"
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


def test_parse_editor_text_cau90_mcq_with_abcd_steps_and_explain():
    sample = (
        "Câu 90: Khi dùng nhiệt kế để đo nhiệt độ của chính cơ thể mình, người ta phải thực hiện các thao tác sau "
        "(chưa được sắp xếp theo đúng thứ tự)\n"
        "a) Đặt nhiệt kế vào nách trái, rồi kẹp cánh tay lại để giữ nhiệt kế.\n"
        "b) Lấy nhiệt kế ra khỏi nách để đọc nhiệt độ.\n"
        "c) Dùng bông lau sạch thân và bầu nhiệt kế.\n"
        "d) Kiểm tra xem thuỷ ngân đã tụt hết xuống bầu nhiệt kế chưa, nếu chưa thì vẩy nhiệt kế cho thuỷ ngân tụt xuống.\n"
        "Sắp xếp các thao tác trên theo thứ tự hợp lí nhất là\n"
        "*A. d, c, a, b.\n"
        "B. a, b, c, d.\n"
        "C. b, a, c, d.\n"
        "D. d, c, b, d.\n"
        "Lời giải: Các bước đúng để đo nhiệt độ cơ thể bằng nhiệt kế y tế là:\n"
        "1. Kiểm tra nhiệt kế: ứng với ý (d).\n"
        "2. Vệ sinh nhiệt kế: ứng với ý (c) rồi lau khô.\n"
        "3. Đặt nhiệt kế: đặt (a) trước khi đọc kết quả b. Tuy nhiên cần giữ khoảng 5 phút.\n"
        "4. Vậy thứ tự đúng là d, c, a, b. Tuy nhiên, nếu xét b. Có thể hiểu c) là bước vệ sinh.\n"
    )
    for js_rel in ["static/js/editor.js", "static/js/script.source.js"]:
        parsed = _run_js_parse_editor_text(BASE_DIR / js_rel, sample)
        assert len(parsed) == 1, f"Sai số câu ở {js_rel}: {parsed}"
        q = parsed[0]
        assert q["type"] == "mcq", f"Bị nhận nhầm sang {q['type']} ở {js_rel}"
        assert q["options"] == [
            "A. d, c, a, b.",
            "B. a, b, c, d.",
            "C. b, a, c, d.",
            "D. d, c, b, d.",
        ], f"Options sai ở {js_rel}: {q['options']}"
        assert q["correct_answer"] == "A. d, c, a, b."
        assert "Tuy nhiên, nếu xét b. Có thể hiểu c)" in q["explain"]


def test_parse_editor_text_inline_mcq_and_inline_tf():
    inline_mcq = (
        "Câu 1: Thứ tự nào đúng?\n"
        "*A. d, c, a, b. B. a, b, c, d. C. b, a, c, d. D. d, c, b, d.\n"
    )
    inline_tf = (
        "Câu 2: Xét tính đúng sai:\n"
        "*a) Đúng 1. b) Sai 2. c) Đúng 3. d) Sai 4.\n"
    )
    for js_rel in ["static/js/editor.js", "static/js/script.source.js"]:
        res_mcq = _run_js_parse_editor_text(BASE_DIR / js_rel, inline_mcq)
        assert len(res_mcq) == 1
        assert res_mcq[0]["type"] == "mcq"
        assert len(res_mcq[0]["options"]) == 4
        assert res_mcq[0]["correct_answer"] == "A. d, c, a, b."

        res_tf = _run_js_parse_editor_text(BASE_DIR / js_rel, inline_tf)
        assert len(res_tf) == 1
        assert res_tf[0]["type"] == "true_false"
        assert len(res_tf[0]["options"]) == 4


def test_fix_json_latex_escapes_preserves_json_newlines_and_tabs():
    raw = (
        '{"question": "Câu 90:\\nĐọc nhiệt độ\\na) Đặt nhiệt kế\\nb) Lấy ra\\n\\tSắp xếp", '
        '"explain": "Công thức \\frac{1}{2}, \\tau_M, \\nu_0, \\rho_1, \\neq, \\text{hằng số}, '
        '\\int_{0}^{1}, \\sqrt{4}, \\mu, 35^\\circ C.\\nVậy đáp án là A.\\nTối ưu hóa \\tôi ưu."}'
    )
    fixed = fix_json_latex_escapes(raw)
    parsed = json.loads(fixed)
    assert "\nĐọc nhiệt độ\na) Đặt nhiệt kế\nb) Lấy ra\n\tSắp xếp" in parsed["question"]
    assert "\\na)" not in parsed["question"]
    assert "\\tSắp" not in parsed["question"]
    assert "\nVậy đáp án là A." in parsed["explain"]
    assert "\tôi ưu." in parsed["explain"]
    assert "\\frac{1}{2}" in parsed["explain"]
    assert "\\tau_M" in parsed["explain"]
    assert "\\nu_0" in parsed["explain"]
    assert "\\rho_1" in parsed["explain"]
    assert "\\neq" in parsed["explain"]
    assert "\\text{hằng số}" in parsed["explain"]
    assert "\\int_{0}^{1}" in parsed["explain"]
    assert "\\sqrt{4}" in parsed["explain"]
    assert "\\mu" in parsed["explain"]
    assert "\\circ" in parsed["explain"]


def test_docx_parser_decodes_w_sym_and_symbol_font_runs(tmp_path):
    doc = Document()
    p1 = doc.add_paragraph("Câu 1: Một lượng khí lí tưởng có khối lượng mol ")
    # Run với <w:sym w:font="Symbol" w:char="F06D"/>
    r_sym = OxmlElement("w:r")
    sym = OxmlElement("w:sym")
    sym.set(qn("w:font"), "Symbol")
    sym.set(qn("w:char"), "F06D")
    r_sym.append(sym)
    p1._p.append(r_sym)
    p1.add_run(", áp suất p.")

    p2 = doc.add_paragraph("A. pV = nRT.")
    p2.runs[0].underline = True

    p_b = doc.add_paragraph("B. pV = ")
    r_font_sym = p_b.add_run("m")
    rPr = r_font_sym._r.get_or_add_rPr()
    rFonts = OxmlElement("w:rFonts")
    rFonts.set(qn("w:ascii"), "Symbol")
    rFonts.set(qn("w:hAnsi"), "Symbol")
    rPr.append(rFonts)
    p_b.add_run("RT.")

    doc.add_paragraph("C. pV = mRT.")
    doc.add_paragraph("D. pV = RT.")

    fpath = tmp_path / "symbol_font.docx"
    doc.save(str(fpath))

    extracted = extract_formatting_from_docx(str(fpath))
    assert len(extracted) == 1
    assert "khối lượng mol μ, áp suất p." in extracted[0]["question"]
    assert "B. pV = μRT." in extracted[0]["options"][1]

    marked_text, _ = parse_docx_to_marked_text(str(fpath))
    assert "khối lượng mol μ, áp suất p." in marked_text
    assert "B. pV = μRT." in marked_text
