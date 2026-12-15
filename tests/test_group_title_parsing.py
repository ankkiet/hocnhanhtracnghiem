# -*- coding: utf-8 -*-
"""
Kiểm thử nhận diện tiêu đề nhóm (group_title) chặt chẽ trên Editor JS, text_parser và docx_parser:
- Không cắt mất đoạn chữ chứa "phần", "chương", "bài tập", "part", "i.", "v.v.", "Dựa vào..." ở câu trước.
- Không biến dòng văn bản thường hay mệnh đề liệt kê thành group_title.
- Không lặp lại group_title cho mọi câu hỏi phía sau trong phần.
"""

import json
import subprocess
from pathlib import Path

from docx import Document

from core.docx_parser import extract_formatting_from_docx, split_option_and_leading_text
from core.text_parser import extract_questions_from_text_bulletproof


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


def test_js_parse_editor_text_does_not_split_common_words_into_group_title():
    sample = (
        "Câu 1: Thành phần nào không tham gia vào quá trình quang hợp? "
        "Một phần năng lượng bị tiêu hao dưới dạng nhiệt, phần còn lại tích lũy trong hợp chất.\n"
        "*A. Không khí loãng.\n"
        "B. Chất diệp lục và phần tử nước.\n"
        "C. Chương trình chuyển hóa năng lượng (v.v.).\n"
        "D. Phần lớn các sắc tố phụ trong lục lạp và bài tập thực hành.\n"
        "Lời giải: Đây là part of bài học, sử dụng hiệu điện thế 220 V.\n\n"
        "Câu 2: Cho các phát biểu sau:\n"
        "Phần tử X có số hiệu nguyên tử là 6.\n"
        "Chương trình học kỳ I đề cập đến phản ứng này.\n"
        "Làm bài tập này để tính khối lượng kết tủa.\n"
        "i. Phản ứng tỏa nhiệt mạnh.\n"
        "I. Kim loại dẫn điện tốt ở điều kiện thường.\n"
        "*A. 2\n"
        "B. 3\n"
        "C. 4\n"
        "D. 1\n"
    )
    for js_rel in ["static/js/editor.js", "static/js/script.source.js"]:
        parsed = _run_js_parse_editor_text(BASE_DIR / js_rel, sample)
        assert len(parsed) == 2, f"Số câu sai ở {js_rel}: {parsed}"
        assert parsed[0]["group_title"] == ""
        assert parsed[1]["group_title"] == ""
        assert "phần còn lại tích lũy trong hợp chất" in parsed[0]["question"]
        assert "phần tử nước" in parsed[0]["options"][1]
        assert "Chương trình chuyển hóa năng lượng (v.v.)" in parsed[0]["options"][2]
        assert "Phần lớn các sắc tố phụ" in parsed[0]["options"][3]
        assert "part of bài học" in parsed[0]["explain"]
        assert "Phần tử X có số hiệu nguyên tử là 6" in parsed[1]["question"]
        assert "Chương trình học kỳ I" in parsed[1]["question"]
        assert "Làm bài tập này" in parsed[1]["question"]
        assert "i. Phản ứng tỏa nhiệt mạnh" in parsed[1]["question"]
        assert "I. Kim loại dẫn điện tốt" in parsed[1]["question"]


def test_js_parse_editor_text_detects_real_group_titles_without_repeating():
    sample = (
        "PHẦN I. Câu trắc nghiệm nhiều phương án lựa chọn\n"
        "Câu 1: Thủ đô Việt Nam?\n"
        "*A. Hà Nội\n"
        "B. Huế\n"
        "Câu 2: Sông Hồng chảy qua tỉnh nào?\n"
        "*A. Phú Thọ\n"
        "B. Cà Mau\n\n"
        "Câu 3: Đáp án cuối. PHẦN II. Câu trắc nghiệm đúng/sai\n"
        "Câu 4: Nhận định về nước:\n"
        "*a) Nước sôi ở áp suất chuẩn.\n"
        "b) Nước không dẫn điện.\n\n"
        "II. TỰ LUẬN\n"
        "Câu 5: Trình bày vai trò của nước.\n"
        "Hướng dẫn chấm: Duy trì sự sống.\n"
    )
    for js_rel in ["static/js/editor.js", "static/js/script.source.js"]:
        parsed = _run_js_parse_editor_text(BASE_DIR / js_rel, sample)
        assert len(parsed) == 5, f"Sai số câu ở {js_rel}: {parsed}"
        assert parsed[0]["group_title"] == "PHẦN I. Câu trắc nghiệm nhiều phương án lựa chọn"
        assert parsed[1]["group_title"] == ""
        assert parsed[2]["group_title"] == ""
        assert "Đáp án cuối." in parsed[2]["question"]
        assert "PHẦN II" not in parsed[2]["question"]
        assert parsed[3]["group_title"] == "PHẦN II. Câu trắc nghiệm đúng/sai"
        assert parsed[3]["type"] == "true_false"
        assert parsed[4]["group_title"] == "II. TỰ LUẬN"
        assert parsed[4]["type"] == "essay"


def test_text_parser_does_not_split_inside_question_stem():
    raw_text = (
        "PHẦN I. Câu trắc nghiệm nhiều phương án lựa chọn\n"
        "Câu 1: Cho các nhận định sau về mạch điện:\n"
        "i. Cường độ dòng điện tỉ lệ thuận với hiệu điện thế.\n"
        "I. Điện trở phụ thuộc vào vật liệu dây dẫn.\n"
        "Phần 1 của đoạn mạch mắc nối tiếp với phần còn lại.\n"
        "Phần a có điện trở R1 = 10 ôm.\n"
        "*A. 3\n"
        "B. 2\n"
        "C. 1\n"
        "D. 4\n\n"
        "PHẦN II. Câu trắc nghiệm đúng sai\n"
        "Câu 2: Xét mạch điện gồm hai điện trở:\n"
        "*a) Điện trở tương đương lớn hơn từng điện trở thành phần.\n"
        "b) Hiệu điện thế trên các nhánh luôn bằng nhau.\n"
    )
    questions = extract_questions_from_text_bulletproof(raw_text)
    assert len(questions) == 2
    assert questions[0]["group_title"] == "PHẦN I. Câu trắc nghiệm nhiều phương án lựa chọn"
    assert len(questions[0]["options"]) == 4
    assert "i. Cường độ dòng điện" in questions[0]["question"]
    assert "I. Điện trở phụ thuộc" in questions[0]["question"]
    assert "Phần 1 của đoạn mạch" in questions[0]["question"]
    assert "Phần a có điện trở" in questions[0]["question"]
    assert questions[1]["type"] == "true_false"
    assert questions[1]["group_title"] == "PHẦN II. Câu trắc nghiệm đúng sai"


def test_docx_parser_preserves_option_d_and_does_not_leak_group_title(tmp_path):
    # 1. split_option_and_leading_text không cắt rỗng phương án D bắt đầu bằng "Phần lớn...", "Dựa vào...", "Dạng..."
    for opt_text in [
        "Phần lớn năng lượng bị mất đi.\n\nĐây là ghi chú tiếp theo của đáp án.\nLời giải: Chọn D.",
        "Dựa vào đồ thị hình bên.",
        "Dạng hình cầu đều đặn.",
    ]:
        cut = split_option_and_leading_text(opt_text)
        assert cut == len(opt_text), f"Bị cắt mất nội dung phương án: {opt_text!r} -> cut={cut}"

    # Tiêu đề phần thật ở dòng sau vẫn được tách riêng
    opt_with_next_part = "Nội dung phương án D.\nPHẦN II. Trắc nghiệm đúng/sai"
    cut_part = split_option_and_leading_text(opt_with_next_part)
    assert opt_with_next_part[:cut_part].strip() == "Nội dung phương án D."
    assert opt_with_next_part[cut_part:].strip().startswith("PHẦN II.")

    # 2. extract_formatting_from_docx không gán tiêu đề trường học trước Câu 1 và không lặp group_title
    doc = Document()
    doc.add_paragraph("SỞ GD&ĐT HÀ NỘI - ĐỀ KIỂM TRA GIỮA KỲ")
    doc.add_paragraph("Môn: Vật lí 12 - Thời gian: 45 phút")
    doc.add_paragraph("PHẦN I. TRẮC NGHIỆM KHÁCH QUAN")
    doc.add_paragraph("Câu 1: Thành phần nào quan trọng nhất?")
    p_a = doc.add_paragraph("A. ")
    p_a.add_run("Đáp án đúng").underline = True
    doc.add_paragraph("B. Đáp án sai 1")
    doc.add_paragraph("C. Đáp án sai 2")
    doc.add_paragraph("D. Phần lớn các vật đều có.")

    doc.add_paragraph("Câu 2: Chọn phương án đúng:")
    p_a2 = doc.add_paragraph("A. ")
    p_a2.add_run("Phương án A").underline = True
    doc.add_paragraph("B. Phương án B")
    doc.add_paragraph("C. Phương án C")
    doc.add_paragraph("D. Dạng sóng ngang.")

    fpath = tmp_path / "group_title_regression.docx"
    doc.save(str(fpath))

    extracted = extract_formatting_from_docx(str(fpath))
    assert len(extracted) == 2
    assert extracted[0]["group_title"] == "PHẦN I. TRẮC NGHIỆM KHÁCH QUAN"
    assert "SỞ GD&ĐT" not in extracted[0]["group_title"]
    assert "Phần lớn các vật đều có" in extracted[0]["options"][3]
    assert extracted[1]["group_title"] == ""
    assert "Dạng sóng ngang" in extracted[1]["options"][3]
