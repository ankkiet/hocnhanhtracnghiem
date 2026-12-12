# -*- coding: utf-8 -*-
"""
Kiểm thử bóc tách file Word (.docx) dạng ngân hàng câu hỏi chia nhiều chương (PHẦN 1-4),
nhãn (Đ) màu đỏ / (S) màu xanh dương, tiêu đề mức độ nhận thức tô màu,
bảng đáp án nằm giữa tệp, Text Box mc:AlternateContent/mc:Fallback, và kiểm tra không hồi quy.
"""

from docx import Document
from docx.oxml import parse_xml
from docx.shared import RGBColor

from core.answer_key_extractor import extract_answer_key_from_doc
from core.docx_parser import is_answer_key_table, parse_docx_to_marked_text
from core.text_parser import extract_questions_from_text_bulletproof
from services.ai_service import chunk_marked_text, normalize_question_data


RED = RGBColor(255, 0, 0)
BLUE = RGBColor(0, 112, 192)


def _add_colored_para(doc: Document, segments):
    """Thêm paragraph với danh sách (text, color_rgb, bold, underline)."""
    p = doc.add_paragraph()
    for text, color, bold, underline in segments:
        r = p.add_run(text)
        if color is not None:
            r.font.color.rgb = color
        if bold:
            r.bold = True
        if underline:
            r.underline = True
    return p


def _parse_docx_pipeline(docx_path: str):
    file_ak = extract_answer_key_from_doc(docx_path)
    marked_text, image_mapping = parse_docx_to_marked_text(docx_path)
    questions = extract_questions_from_text_bulletproof(marked_text, image_mapping)
    if file_ak:
        from core.answer_key_extractor import reconcile_quiz_with_answer_key
        questions = reconcile_quiz_with_answer_key(questions, file_ak)
    return [normalize_question_data(q, use_ai=False) for q in questions]


def test_multichapter_true_false_red_blue_and_mid_table(tmp_path):
    """Ca 1: Đúng/Sai chia PHẦN 1-4, (Đ) đỏ, (S) xanh dương, xuống dòng và bảng đáp án giữa tệp."""
    doc = Document()

    _add_colored_para(doc, [("PHẦN 1. HỆ THỐNG ĐIỆN TRONG GIA ĐÌNH", BLUE, True, False)])
    _add_colored_para(doc, [("Câu 1. Bạn Tuấn và Minh thảo luận về sơ đồ:", None, True, False)])
    _add_colored_para(doc, [("a) Hình bên là sơ đồ nguyên lí hệ thống điện gia đình có 1 phòng. ", None, False, False), ("(Đ)", RED, True, False)])
    _add_colored_para(doc, [("b) Trong sơ đồ nguyên lí trên thì aptomat tổng lấy điện từ công tơ\nvà cấp cho 2 aptomat nhánh.", None, False, False)])
    _add_colored_para(doc, [("(Đ)", RED, True, False)])
    _add_colored_para(doc, [("c) Sơ đồ nguyên lí chỉ thể hiện vị trí lắp đặt,\nkhông thể hiện kết nối giữa các thiết bị. ", None, False, False), ("(S)", BLUE, True, False)])
    _add_colored_para(doc, [("d) Aptomat nhánh chỉ dùng để bảo vệ hệ thống chính. ", None, False, False), ("(S)", BLUE, True, False)])

    _add_colored_para(doc, [("PHẦN 2. THIẾT BỊ ĐIỆN TRONG HỆ THỐNG ĐIỆN GIA ĐÌNH", BLUE, True, False)])
    _add_colored_para(doc, [("Câu 31. Nhận định đúng/sai khi nói về công tơ điện", None, True, False)])
    _add_colored_para(doc, [("a) Công tơ điện dùng để đo điện năng tiêu thụ. ", None, False, False), ("(Đ)", RED, True, False)])
    _add_colored_para(doc, [("b) Iđm là dòng điện lớn nhất công tơ chịu được. ", None, False, False), ("(S)", BLUE, True, False)])
    _add_colored_para(doc, [("c) Cấp chính xác cho biết sai số của công tơ điện. ", None, False, False), ("(Đ)", RED, True, False)])
    _add_colored_para(doc, [("d) Đơn vị của công tơ điện là kilowatt. ", None, False, False), ("(S)", BLUE, True, False)])

    _add_colored_para(doc, [("Câu 40. Chọn tiết diện dây dẫn chính:", None, True, False)])
    _add_colored_para(doc, [("a) Chọn dây dẫn 2mm2. ", None, False, False), ("(S)", BLUE, True, False)])
    _add_colored_para(doc, [("b) Tính toán tổng công suất để chọn tiết diện phù hợp. ", None, False, False), ("(Đ)", RED, True, False)])
    _add_colored_para(doc, [("c) Chọn dây dẫn có tiết diện 6mm2. ", None, False, False), ("(Đ)", RED, True, False)])
    _add_colored_para(doc, [("d) Mời kĩ sư điện thiết kế hệ thống điện trong nhà. ", None, False, False), ("(Đ)", RED, True, False)])

    # Bảng đáp án Đúng - Sai nằm giữa tệp, khuyết tiêu đề cột 0
    _add_colored_para(doc, [("ĐÁP ÁN LỰA CHỌN ĐÚNG – SAI (PHẦN 2)", BLUE, True, False)])
    tbl = doc.add_table(rows=3, cols=5)
    headers = ["", "a", "b", "c", "d"]
    row_31 = ["31", "Đ", "S", "Đ", "S"]
    row_40 = ["40", "S", "Đ", "Đ", "Đ"]
    for idx, val in enumerate(headers):
        tbl.rows[0].cells[idx].text = val
    for idx, val in enumerate(row_31):
        tbl.rows[1].cells[idx].text = val
    for idx, val in enumerate(row_40):
        tbl.rows[2].cells[idx].text = val

    _add_colored_para(doc, [("PHẦN 3. THIẾT KẾ VÀ LẮP ĐẶT MẠCH ĐIỆN", BLUE, True, False)])
    _add_colored_para(doc, [("Câu 1. Một nhóm học sinh lắp mạch đèn cầu thang:", None, True, False)])
    _add_colored_para(doc, [("a) Mạch điện có thể dùng công tắc hai cực hoặc 3 cực. ", None, False, False), ("(S)", BLUE, True, False)])
    _add_colored_para(doc, [("b) Phải vẽ cả hai sơ đồ trước khi lắp mạch điện. ", None, False, False), ("(Đ)", RED, True, False)])
    _add_colored_para(doc, [("c) Sơ đồ nguyên lí mạch điều khiển đèn cầu thang. ", None, False, False), ("(Đ)", RED, True, False)])
    _add_colored_para(doc, [("d) Sơ đồ lắp đặt mạch điều khiển đèn cầu thang. ", None, False, False), ("(Đ)", RED, True, False)])

    _add_colored_para(doc, [("PHẦN 4. AN TOÀN ĐIỆN VÀ TIẾT KIỆM ĐIỆN NĂNG", BLUE, True, False)])
    _add_colored_para(doc, [("Câu 1. Nhà bạn Trang có 1 chiếc máy giặt:", None, True, False)])
    _add_colored_para(doc, [("a) Máy giặt sẽ không hoạt động ở điện áp 220V. ", None, False, False), ("(S)", BLUE, True, False)])
    _add_colored_para(doc, [("b) Nguyên nhân mất nguồn có thể do hỏng ổ cắm. ", None, False, False), ("(Đ)", RED, True, False)])
    _add_colored_para(doc, [("c) Khi có hiện tượng rò vỏ phải gọi thợ chuyên môn.\n", None, False, False), ("(Đ)", RED, True, False)])
    _add_colored_para(doc, [("d) Máy có mùi khét có thể do tụ của động cơ hỏng. ", None, False, False), ("(Đ)", RED, True, False)])

    fpath = tmp_path / "tf_multichapter.docx"
    doc.save(str(fpath))

    questions = _parse_docx_pipeline(str(fpath))
    assert len(questions) == 5
    for q in questions:
        assert q["type"] == "true_false", f"Câu bị nhận sai type: {q}"
        assert len(q["options"]) == 4

    # Kiểm tra ý nhiều dòng không bị cắt cụt dòng cuối
    assert "cấp cho 2 aptomat nhánh" in questions[0]["options"][1]
    assert "không thể hiện kết nối giữa các thiết bị" in questions[0]["options"][2]

    # Kiểm tra đáp án không bị lật (S) -> True
    assert questions[0]["correct_answer"] == {"a": True, "b": True, "c": False, "d": False}
    assert questions[1]["correct_answer"] == {"a": True, "b": False, "c": True, "d": False}
    assert questions[2]["correct_answer"] == {"a": False, "b": True, "c": True, "d": True}
    assert questions[3]["correct_answer"] == {"a": False, "b": True, "c": True, "d": True}
    assert questions[4]["correct_answer"] == {"a": False, "b": True, "c": True, "d": True}

    # Kiểm tra bảng đáp án giữa tệp không dính thành <table> vào Câu 40
    assert "<table" not in questions[2]["options"][3]
    assert "ĐÁP ÁN" not in questions[2]["options"][3]


def test_multichapter_mcq_colored_subheadings_and_4row_answer_table(tmp_path):
    """Ca 2: MCQ chia PHẦN 1-4, đánh số câu lặp lại, tiêu đề mức độ màu xanh, bảng đáp án 4 hàng."""
    doc = Document()

    _add_colored_para(doc, [("PHẦN 1. HỆ THỐNG ĐIỆN TRONG GIA ĐÌNH", BLUE, True, False)])
    _add_colored_para(doc, [("1.1 Biết", BLUE, True, False)])
    _add_colored_para(doc, [("Câu 1. Hệ thống điện có nhiệm vụ phân phối điện từ:", None, True, False)])
    _add_colored_para(doc, [("A.", RED, False, True), (" mạng điện hạ áp.", None, False, False)])
    _add_colored_para(doc, [("B. điện lưới cao áp.", None, False, False)])
    _add_colored_para(doc, [("C. từ máy phát điện.", None, False, False)])
    _add_colored_para(doc, [("D. từ máy biến dòng.", None, False, False)])

    _add_colored_para(doc, [("1.2 Thông hiểu", BLUE, True, False)])
    _add_colored_para(doc, [("Câu 1. Tủ điện tổng có nhiệm vụ bảo vệ từ:", None, True, False)])
    _add_colored_para(doc, [("A.", RED, False, True), (" công tơ điện cấp cho hệ thống.", None, False, False)])
    _add_colored_para(doc, [("B. mạch nhánh chiếu sáng.", None, False, False)])
    _add_colored_para(doc, [("C. tủ điện nhánh cấp cho tải.", None, False, False)])
    _add_colored_para(doc, [("D. nguồn điện đến tải tiêu thụ.", None, False, False)])

    _add_colored_para(doc, [("PHẦN 2. THIẾT BỊ ĐIỆN TRONG HỆ THỐNG ĐIỆN GIA ĐÌNH", BLUE, True, False)])
    _add_colored_para(doc, [("Câu 1. Các thiết bị điện phổ biến trong gia đình:", None, True, False)])
    _add_colored_para(doc, [("A. công tơ, cầu chì.", None, False, False)])
    _add_colored_para(doc, [("B. quạt điện, bóng đèn.", None, False, False)])
    _add_colored_para(doc, [("C. công tơ, aptomat, cầu dao, công tắc, ổ cắm, dây dẫn điện.", None, False, False)])
    _add_colored_para(doc, [("D. bàn là, nồi cơm điện.", None, False, False)])

    _add_colored_para(doc, [("B. Thông hiểu", BLUE, True, False)])
    _add_colored_para(doc, [("Câu 2. Công tơ điện một pha có công dụng:", None, True, False)])
    _add_colored_para(doc, [("A. đo công suất một chiều.", None, False, False)])
    _add_colored_para(doc, [("B. đo công suất xoay chiều.", None, False, False)])
    _add_colored_para(doc, [("C. đo điện năng một chiều.", None, False, False)])
    _add_colored_para(doc, [("D. đo điện năng tiêu thụ trong mạch xoay chiều 1 pha.", None, False, False)])

    _add_colored_para(doc, [("C. Vận dụng", BLUE, True, False)])
    _add_colored_para(doc, [("Câu 30. Trên tủ lạnh ghi 900W - 220V có nghĩa là:", None, True, False)])
    _add_colored_para(doc, [("A. Công suất định mức 900W, điện áp định mức 220V.", None, False, False)])
    _add_colored_para(doc, [("B. Dòng điện định mức 900W.", None, False, False)])
    _add_colored_para(doc, [("C. Điện áp định mức 200V.", None, False, False)])
    _add_colored_para(doc, [("D. Dòng điện định mức Cos = 0,8.", None, False, False)])

    _add_colored_para(doc, [("ĐÁP ÁN TRẮC NGHIỆM (PHẦN 2)", BLUE, True, False)])
    tbl = doc.add_table(rows=4, cols=3)
    rows_data = [
        ["1", "2", "3"],
        ["C", "D", "B"],
        ["28", "29", "30"],
        ["A", "A", "A"],
    ]
    for r_i, row in enumerate(rows_data):
        for c_i, val in enumerate(row):
            tbl.rows[r_i].cells[c_i].text = val

    _add_colored_para(doc, [("PHẦN 3. THIẾT KẾ VÀ LẮP ĐẶT MẠCH ĐIỆN", BLUE, True, False)])
    _add_colored_para(doc, [("Câu 1. Chức năng của công tắc 3 cực?", None, True, False)])
    _add_colored_para(doc, [("A.", RED, False, True), (" Điều khiển bật/tắt thiết bị từ 2 vị trí.", None, False, False)])
    _add_colored_para(doc, [("B. Điều khiển từ 1 vị trí.", None, False, False)])
    _add_colored_para(doc, [("C. Tiết kiệm năng lượng.", None, False, False)])
    _add_colored_para(doc, [("D. Điều chỉnh điện áp.", None, False, False)])

    _add_colored_para(doc, [("PHẦN 4. AN TOÀN ĐIỆN VÀ TIẾT KIỆM ĐIỆN NĂNG", BLUE, True, False)])
    _add_colored_para(doc, [("Câu 1. Những quy định về an toàn điện nhằm đảm bảo:", None, True, False)])
    _add_colored_para(doc, [("A. an toàn cho con người.", None, False, False)])
    _add_colored_para(doc, [("B. an toàn cho thiết bị.", None, False, False)])
    _add_colored_para(doc, [("C. an toàn cho lưới điện.", None, False, False)])
    _add_colored_para(doc, [("D.", RED, False, True), (" an toàn cho con người, thiết bị và hệ thống lưới điện.", None, False, False)])

    fpath = tmp_path / "mcq_multichapter.docx"
    doc.save(str(fpath))

    questions = _parse_docx_pipeline(str(fpath))
    assert len(questions) == 7
    for q in questions:
        assert q["type"] == "mcq"

    # Phần 1.1 & 1.2 & 3 & 4 giữ nguyên đáp án đánh dấu trực tiếp, không bị bảng đáp án Phần 2 (1->C) ghi đè
    assert questions[0]["correct_answer"].startswith("A.")
    assert questions[1]["correct_answer"].startswith("A.")
    assert questions[5]["correct_answer"].startswith("A.")
    assert questions[6]["correct_answer"].startswith("D.")

    # Phần 2 lấy đúng từ bảng đáp án 4 hàng
    assert questions[2]["correct_answer"].startswith("C.")
    assert questions[3]["correct_answer"].startswith("D.")
    assert questions[4]["correct_answer"].startswith("A.")

    # Tiêu đề mức độ và bảng đáp án không bị nuốt vào phương án D của câu trước
    assert "1.2 Thông hiểu" not in questions[0]["options"][3]
    assert "B. Thông hiểu" not in questions[2]["options"][3]
    assert "C. Vận dụng" not in questions[3]["options"][3]
    assert "ĐÁP ÁN" not in questions[4]["options"][3]
    assert "<table" not in questions[4]["options"][3]


def test_non_regression_blue_answer_data_table_fallback_and_chunks(tmp_path):
    """Ca 3: Giữ nguyên các nhu cầu khác: đáp án tô xanh dương, bảng số liệu, Text Box, chunking."""
    # 3a. Giáo viên tô đáp án đúng MCQ và Đúng/Sai bằng màu xanh dương (không có (S))
    doc = Document()
    _add_colored_para(doc, [("Câu 1. Thủ đô của Pháp là:", None, True, False)])
    _add_colored_para(doc, [("A. Berlin", None, False, False)])
    _add_colored_para(doc, [("B. Paris", BLUE, False, False)])
    _add_colored_para(doc, [("C. Rome", None, False, False)])
    _add_colored_para(doc, [("D. Madrid", None, False, False)])

    _add_colored_para(doc, [("PHẦN II. TRẮC NGHIỆM ĐÚNG SAI", None, True, False)])
    _add_colored_para(doc, [("Câu 2. Xét các phát biểu sau:", None, True, False)])
    _add_colored_para(doc, [("a) Trái Đất quay quanh Mặt Trời.", BLUE, False, False)])
    _add_colored_para(doc, [("b) Nước sôi ở 50 độ C.", None, False, False)])
    _add_colored_para(doc, [("c) 1 giờ có 60 phút.", BLUE, False, False)])
    _add_colored_para(doc, [("d) 1 ngày có 12 giờ.", None, False, False)])

    # 3b. Bảng số liệu thí nghiệm 4 hàng không phải bảng đáp án
    exp_tbl = doc.add_table(rows=4, cols=4)
    exp_rows = [
        ["1", "2", "3", "4"],
        ["2.5 V", "5.0 V", "7.5 V", "10.0 V"],
        ["5", "10", "15", "20"],
        ["0.5 A", "1.0 A", "1.5 A", "2.0 A"],
    ]
    for r_i, row in enumerate(exp_rows):
        for c_i, val in enumerate(row):
            exp_tbl.rows[r_i].cells[c_i].text = val

    assert is_answer_key_table(exp_tbl) is False

    # 3c. Đoạn văn có mc:AlternateContent (Choice + Fallback) không bị lặp chữ
    p = doc.add_paragraph()
    alt_xml = (
        '<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" '
        'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        '<mc:Choice Requires="wps"><w:r><w:t>20A 220V</w:t></w:r></mc:Choice>'
        '<mc:Fallback><w:r><w:t>20A 220V</w:t></w:r></mc:Fallback>'
        '</mc:AlternateContent>'
    )
    p._p.append(parse_xml(alt_xml))

    fpath = tmp_path / "non_regression.docx"
    doc.save(str(fpath))

    marked_text, _ = parse_docx_to_marked_text(str(fpath))
    assert marked_text.count("20A 220V") == 1

    questions = _parse_docx_pipeline(str(fpath))
    assert questions[0]["type"] == "mcq"
    assert questions[0]["correct_answer"].startswith("B.")
    assert questions[1]["type"] == "true_false"
    assert questions[1]["correct_answer"] == {"a": True, "b": False, "c": True, "d": False}

    # 3d. chunk_marked_text không cắt nhầm tại tiêu đề 1.1, 1.2
    sample_chunks = chunk_marked_text(
        "1.1 Biết\nCâu 1. A?\nA. 1\nB. 2\n1.2 Thông hiểu\nCâu 2. B?\nA. 3\nB. 4\n",
        questions_per_chunk=1,
    )
    assert len(sample_chunks) == 2
    assert "1.1 Biết" in sample_chunks[0]
    assert "1.2 Thông hiểu" in sample_chunks[0] or "1.2 Thông hiểu" in sample_chunks[1]
    assert not any(c.strip().startswith("1 Biết") for c in sample_chunks)
