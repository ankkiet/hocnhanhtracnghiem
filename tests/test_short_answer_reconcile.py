from docx import Document

from core.answer_key_extractor import extract_answer_key_from_doc, reconcile_quiz_with_answer_key
from core.docx_parser import parse_docx_to_marked_text
from core.text_parser import extract_questions_from_text_bulletproof
from services.ai_service import normalize_question_data


SA_ITEMS = [
    (1, "Tập hợp A = {x ∈ ℕ | 12 < x ≤ 25} có bao nhiêu phần tử?", "13"),
    (2, "Giá trị trong hệ thập phân của số La Mã XXIX là bao nhiêu?", "29"),
    (3, "Tính giá trị của biểu thức 120 - [5*(20 - 2*9)].", "110"),
    (4, "Cần thuê ít nhất bao nhiêu xe để chở hết đoàn khách?", "8"),
    (5, "Tìm chữ số x để số 45x chia hết cho cả 2 và 9.", "0"),
    (6, "Hỏi cô có thể chia được nhiều nhất bao nhiêu phần thưởng?", "24"),
    (7, "Hỏi sau ít nhất bao nhiêu ngày thì cả ba bạn lại cùng đến thư viện?", "24"),
    (8, "Có bao nhiêu số nguyên tố nhỏ hơn 30?", "10"),
    (9, "Nhiệt độ vào buổi tối là bao nhiêu độ C?", "-4"),
    (10, "Tính tổng tất cả các số nguyên x thỏa mãn -8 <= x < 6.", "-21"),
    (11, "Tìm số nguyên x biết 3(x - 4) - 2(x + 5) = -17.", "5"),
    (12, "Tính giá trị của biểu thức (-25)*37 + 25*(-63) + 500.", "-2000"),
    (13, "Tìm số tự nhiên có 2 chữ số...", "15"),
    (14, "Tìm số tự nhiên n lớn nhất có 3 chữ số...", "959"),
    (15, "Tính giá trị của tổng S...", "2027"),
]


def test_docx_multirow_short_answer_key_table(tmp_path):
    doc = Document()
    doc.add_paragraph("PHẦN I. Câu trắc nghiệm nhiều phương án lựa chọn.")
    for i in range(1, 31):
        doc.add_paragraph(f"Câu {i}. Câu hỏi {i}?")
        doc.add_paragraph("A. 1")
        doc.add_paragraph("B. 2")
        doc.add_paragraph("C. 3")
        doc.add_paragraph("D. 4")

    doc.add_paragraph("PHẦN II. Câu trắc nghiệm đúng sai.")
    for i in range(1, 11):
        doc.add_paragraph(f"Câu {i}. Mệnh đề {i}:")
        doc.add_paragraph("a) Đúng [ĐÚNG]")
        doc.add_paragraph("b) Sai [SAI]")
        doc.add_paragraph("c) Đúng [ĐÚNG]")
        doc.add_paragraph("d) Sai [SAI]")

    doc.add_paragraph("PHẦN III. Câu trắc nghiệm trả lời ngắn.")
    for num, q, ans in SA_ITEMS:
        doc.add_paragraph(f"Câu {num}. {q}")
        doc.add_paragraph(f"Đáp án: {ans}")
        doc.add_paragraph("Lời giải: Giải thích chi tiết.")

    doc.add_paragraph("BẢNG ĐÁP ÁN THAM KHẢO TOÀN BỘ ĐỀ THI")
    doc.add_paragraph("1. ĐÁP ÁN PHẦN I (TRẮC NGHIỆM NHIỀU LỰA CHỌN):")
    t1 = doc.add_table(rows=6, cols=11)
    for b_idx, start_q in enumerate([1, 11, 21]):
        r_top = t1.rows[b_idx * 2].cells
        r_bot = t1.rows[b_idx * 2 + 1].cells
        r_top[0].text = "Câu"
        r_bot[0].text = "Chọn"
        for k in range(10):
            r_top[k + 1].text = str(start_q + k)
            r_bot[k + 1].text = "C"

    doc.add_paragraph("2. ĐÁP ÁN PHẦN II (TRẮC NGHIỆM ĐÚNG SAI):")
    t2 = doc.add_table(rows=11, cols=6)
    for j, h in enumerate(["Câu", "Lệnh hỏi a", "Lệnh hỏi b", "Lệnh hỏi c", "Lệnh hỏi d", "Ghi chú"]):
        t2.rows[0].cells[j].text = h
    for i in range(1, 11):
        t2.rows[i].cells[0].text = f"Câu {i}"
        t2.rows[i].cells[1].text = "Đ"
        t2.rows[i].cells[2].text = "S"
        t2.rows[i].cells[3].text = "Đ"
        t2.rows[i].cells[4].text = "S"
        t2.rows[i].cells[5].text = "Chương I"

    doc.add_paragraph("3. ĐÁP ÁN PHẦN III (TRẢ LỜI NGẮN):")
    t3 = doc.add_table(rows=6, cols=6)
    p3_rows = [
        (["Câu", "1", "2", "3", "4", "5"], ["Đáp án", "13", "29", "110", "8", "0"]),
        (["Câu", "6", "7", "8", "9", "10"], ["Đáp án", "24", "24", "10", "-4", "-21"]),
        (["Câu", "11", "12", "13", "14", "15"], ["Đáp án", "5", "-2000", "15", "959", "2027"]),
    ]
    for b_i, (top_vals, bot_vals) in enumerate(p3_rows):
        for j, val in enumerate(top_vals):
            t3.rows[b_i * 2].cells[j].text = val
        for j, val in enumerate(bot_vals):
            t3.rows[b_i * 2 + 1].cells[j].text = val

    docx_path = tmp_path / "full_math6_sa.docx"
    doc.save(str(docx_path))

    d = Document(str(docx_path))
    mt, im = parse_docx_to_marked_text(str(docx_path))
    ak = extract_answer_key_from_doc(d, mt)
    assert ak.part3 == {num: ans for num, _, ans in SA_ITEMS}

    qs = extract_questions_from_text_bulletproof(mt, im)
    qs = reconcile_quiz_with_answer_key(qs, ak)
    qs = [normalize_question_data(q, use_ai=False) for q in qs]
    sa_qs = [q for q in qs if q["type"] == "short_answer"]
    assert len(sa_qs) == 15
    for idx, (num, _, expected_ans) in enumerate(SA_ITEMS):
        assert sa_qs[idx]["correct_answer"] == expected_ans, f"Q{num} mismatch"


def test_short_answer_with_explain_and_pipe_table():
    text = """PHẦN I. Câu trắc nghiệm nhiều phương án lựa chọn.
Câu 1. Tập M = {3; 5}?
A. 1
B. 2
C. 3
D. 4
PHẦN III. Câu trắc nghiệm trả lời ngắn.
Câu 1. Tính kết quả của biểu thức 120 - [5*(20 - 18)].
Lời giải: Thực hiện phép tính được 110.
Câu 2. Nhiệt độ buổi tối giảm 7 độ từ 3 độ C là bao nhiêu?
Lời giải: 3 - 7 = -4. Đáp án: -4
BẢNG ĐÁP ÁN THAM KHẢO TOÀN BỘ ĐỀ THI
1. ĐÁP ÁN PHẦN I:
| Câu | 1 |
| Chọn | C |
3. ĐÁP ÁN PHẦN III (TRẢ LỜI NGẮN):
| Câu | 1 | 2 | 3 | 4 | 5 |
| Đáp án | 110 | -4 | 15 | 8 | 0 |
| Câu | 6 | 7 | 8 | 9 | 10 |
| Đáp án | 24 | 24 | 10 | -4 | -21 |
"""
    qs = extract_questions_from_text_bulletproof(text)
    sa_qs = [q for q in qs if q["type"] == "short_answer"]
    assert len(sa_qs) == 2
    assert "Tính kết quả của biểu thức" in sa_qs[0]["question"]
    assert sa_qs[0]["correct_answer"] == "110"
    assert sa_qs[1]["correct_answer"] == "-4"
