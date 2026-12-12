# -*- coding: utf-8 -*-
"""
Kiểm thử chống nhảy/lan in đậm (bold leak) khi bóc tách Word/AI và khi sửa đề trong Editor.
"""

import hashlib
import json
import re
import subprocess
from pathlib import Path

from services.ai_service import (
    balance_inline_html_tags,
    clean_question_prefix,
    normalize_question_data,
    strip_outer_whole_bold,
)


BASE_DIR = Path(__file__).resolve().parent.parent


def _extract_js_function(js_path: Path, func_name: str) -> str:
    content = js_path.read_text(encoding="utf-8")
    start = content.find(f"function {func_name}(")
    assert start != -1, f"Không tìm thấy {func_name} trong {js_path}"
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
    raise AssertionError(f"Không tìm thấy dấu đóng của {func_name} trong {js_path}")


def _run_js_clean_editor_closing_tags(js_path: Path, inputs):
    fn_src = _extract_js_function(js_path, "cleanEditorClosingTags")
    payload = json.dumps(inputs, ensure_ascii=False)
    script = (
        f"{fn_src}\n"
        f"const inputs = {payload};\n"
        f"console.log(JSON.stringify(inputs.map(x => cleanEditorClosingTags(x))));\n"
    )
    proc = subprocess.run(
        ["node", "-e", script],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=True,
    )
    return json.loads(proc.stdout.strip())


def test_backend_strip_outer_bold_and_balance_tags():
    # 1. Toàn câu hỏi in đậm từ Word (<b>Câu 1. ...</b>) -> gỡ <b> bọc ngoài, giữ <u>không phải</u>
    q1 = clean_question_prefix("<b>Câu 1. Đâu <u>không phải</u> là thành phần trong cấu trúc?</b>")
    assert q1 == "Đâu <u>không phải</u> là thành phần trong cấu trúc?"

    # 2. Câu hỏi có từ nhấn mạnh in đậm ở giữa -> giữ nguyên <b>không phải</b>
    q2 = clean_question_prefix("Câu 2. Đâu <b>không phải</b> là thành phần?")
    assert q2 == "Đâu <b>không phải</b> là thành phần?"

    # 3. Công thức có chữ in đậm riêng lẻ ở đầu -> giữ nguyên <b>Fe</b>
    q3 = clean_question_prefix("Câu 3. <b>Fe</b> + 2HCl -> FeCl2 + H2?")
    assert q3 == "<b>Fe</b> + 2HCl -> FeCl2 + H2?"

    # 4. Cắt <b>Câu 5. </b> để lại </b> mồ côi -> không tự thêm <b> vào đầu câu
    q4 = clean_question_prefix("<b>Câu 5. </b>Acid linoleic (LA)</b>")
    assert q4 == "Acid linoleic (LA)"

    # 5. Hai đoạn bold tách rời ở đầu và cuối -> không bị ghép nhầm
    assert strip_outer_whole_bold("<b>A</b> và <b>B</b>") == "<b>A</b> và <b>B</b>"

    # 6. Tự đóng thẻ hở và xóa thẻ đóng mồ côi
    assert balance_inline_html_tags("<b>Nội dung chưa đóng") == "<b>Nội dung chưa đóng</b>"
    assert balance_inline_html_tags("Nội dung mồ côi</b>") == "Nội dung mồ côi"
    assert balance_inline_html_tags("<b><u>Mệnh đề</b>") == "<b><u>Mệnh đề</u></b>"


def test_normalize_question_data_prevents_bold_leak():
    item = {
        "type": "true_false",
        "question": "<b>Câu 1. Cho mạch điện <i>như hình</i>:</b>",
        "options": [
            "a) <b>Mệnh đề 1 chưa đóng",
            "b) Mệnh đề 2 mồ côi</b>",
            "c) Mệnh đề 3 bình thường",
            "d) Mệnh đề 4 <b>nhấn mạnh</b>",
        ],
        "correct_answer": {"a": True, "b": False, "c": False, "d": True},
        "explain": "<b>Giải thích chưa đóng",
    }
    norm = normalize_question_data(item, use_ai=False)
    assert norm["question"] == "Cho mạch điện <i>như hình</i>:"
    assert norm["options"][0] == "a) <b>Mệnh đề 1 chưa đóng</b>"
    assert norm["options"][1] == "b) Mệnh đề 2 mồ côi"
    assert norm["options"][3] == "d) Mệnh đề 4 <b>nhấn mạnh</b>"
    assert norm["explain"] == "<b>Giải thích chưa đóng</b>"


def test_js_clean_editor_closing_tags_no_bold_leak():
    test_cases = [
        "<b>Nội dung câu hỏi</b>",
        "<b>Nội dung chưa đóng",
        "Nội dung mồ côi</b>",
        "Đâu <b>không phải</b> là thành phần?",
        "<b>Đoạn hở</div>",
    ]
    expected = [
        "<b>Nội dung câu hỏi</b>",
        "<b>Nội dung chưa đóng</b>",
        "Nội dung mồ côi",
        "Đâu <b>không phải</b> là thành phần?",
        "<b>Đoạn hở</b>",
    ]
    for js_rel in ["static/js/editor.js", "static/js/script.source.js"]:
        actual = _run_js_clean_editor_closing_tags(BASE_DIR / js_rel, test_cases)
        assert actual == expected, f"Sai lệch ở {js_rel}: {actual}"


def test_js_files_synced_with_templates():
    pairs = [
        ("static/js/editor.js", "templates/editor.js"),
        ("static/js/script.source.js", "templates/script.source.js"),
        ("static/js/script.js", "templates/script.js"),
    ]
    for src_rel, dst_rel in pairs:
        src_hash = hashlib.sha256((BASE_DIR / src_rel).read_bytes()).hexdigest()
        dst_hash = hashlib.sha256((BASE_DIR / dst_rel).read_bytes()).hexdigest()
        assert src_hash == dst_hash, f"{src_rel} chưa được đồng bộ sang {dst_rel}!"
