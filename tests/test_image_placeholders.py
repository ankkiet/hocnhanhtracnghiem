import io
import os
import tempfile
import unittest

import docx
from docx.oxml import parse_xml
from docx.shared import Inches
from PIL import Image

from core.docx_parser import (
    extract_formatting_from_docx,
    parse_docx_to_marked_text,
    replace_placeholders,
)
from core.image_placeholders import (
    extract_placeholder_index,
    make_image_placeholder,
    replace_image_placeholders,
    restore_image_placeholders,
)
from core.text_parser import extract_questions_from_text_bulletproof
from services.ai_service import (
    apply_image_mapping_to_data,
    chunk_marked_text,
    clean_subscripts_and_formulas,
    reinject_missing_image_placeholders,
)


def _create_tiny_png_bytes(color=(20, 120, 220)) -> bytes:
    img = Image.new("RGB", (100, 80), color=color)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


class TestImagePlaceholders(unittest.TestCase):
    def test_prose_hinh_5_and_hinh_5_3_never_replaced_with_10_images(self):
        """
        Đề có 10 ảnh ({{HNTN_IMG_1}}..{{HNTN_IMG_10}}): câu khác nhắc 'xem hình 5.3', 'hình 5',
        '[Hình 5]', '[5]', '[Ảnh 5]', '[Image 5]', 'Ảnh 5', 'Image 5', 'IMG 5' tuyệt đối không bị chèn ảnh 5.
        """
        mapping = {
            make_image_placeholder(i): f"<img src='/api/images/img_{i}.png' class='quiz-image' />"
            for i in range(1, 11)
        }
        questions = [
            {
                "question_number": 5,
                "type": "mcq",
                "question": f"Quan sát hình vẽ dưới đây:\n{make_image_placeholder(5)}",
                "options": ["A. 1", "B. 2", "C. 3", "D. 4"],
                "correct_answer": "A. 1",
            },
            {
                "question_number": 9,
                "type": "mcq",
                "question": (
                    "Xem hình 5.3 bên dưới để trả lời. Quan sát hình 5. "
                    "Ở Hình 5, Hình 5.3 và Hình 10 có nêu: (hình 5), [Hình 5], [Ảnh 5], [Image 5], [5], "
                    "Ảnh 5, Image 5, IMG 5."
                ),
                "options": ["A. Đúng", "B. Sai", "C. Hình 5", "D. Hình 5.3"],
                "correct_answer": "A. Đúng",
            },
        ]

        replaced = replace_placeholders(questions, mapping)
        q5 = replaced[0]
        q9 = replaced[1]

        self.assertIn("img_5.png", q5["question"])
        self.assertNotIn("HNTN_IMG_5", q5["question"])

        self.assertNotIn("<img", q9["question"])
        self.assertIn("Xem hình 5.3 bên dưới", q9["question"])
        self.assertIn("Quan sát hình 5.", q9["question"])
        self.assertIn("Ở Hình 5, Hình 5.3 và Hình 10", q9["question"])
        self.assertIn("[Hình 5]", q9["question"])
        self.assertIn("[5]", q9["question"])
        self.assertIn("IMG 5", q9["question"])
        for opt in q9["options"]:
            self.assertNotIn("<img", opt)

        # apply_image_mapping_to_data phải cho kết quả đồng nhất
        applied = apply_image_mapping_to_data(questions, mapping)
        self.assertEqual(applied, replaced)

    def test_docx_end_to_end_10_images_with_hinh_5_3_prose(self):
        """
        Kiểm tra thực tế với file .docx có 10 ảnh ở 10 câu: Câu 10 nhắc 'hình 5.3 và hình 5'
        vẫn giữ nguyên chữ, không bị nhảy ảnh câu 5 xuống.
        """
        doc = docx.Document()
        png_bytes = _create_tiny_png_bytes()

        for i in range(1, 11):
            if i == 10:
                doc.add_paragraph(
                    f"Câu {i}. Dựa vào hình 5.3 và hình 5, chọn phương án đúng cho hình dưới đây:"
                )
            else:
                doc.add_paragraph(f"Câu {i}. Cho đồ thị minh họa như sau:")

            p_img = doc.add_paragraph()
            p_img.add_run().add_picture(io.BytesIO(png_bytes), width=Inches(1.5))

            doc.add_paragraph("*A. Đáp án A")
            doc.add_paragraph("B. Đáp án B")
            doc.add_paragraph("C. Đáp án C")
            doc.add_paragraph("D. Đáp án D")

        with tempfile.NamedTemporaryFile(suffix=".docx", delete=False) as tmp:
            temp_path = tmp.name

        try:
            doc.save(temp_path)

            # Đường 1: parse_docx_to_marked_text + extract_questions_from_text_bulletproof
            marked_text, image_mapping = parse_docx_to_marked_text(temp_path)
            self.assertEqual(len(image_mapping), 10)
            for idx in range(1, 11):
                self.assertIn(make_image_placeholder(idx), image_mapping)

            parsed_bp = extract_questions_from_text_bulletproof(marked_text, image_mapping)
            self.assertEqual(len(parsed_bp), 10)

            q5_bp = next(q for q in parsed_bp if q["question_number"] == 5)
            q10_bp = next(q for q in parsed_bp if q["question_number"] == 10)

            self.assertEqual(q5_bp["question"].count("<img"), 1)
            self.assertIn("hình 5.3 và hình 5", q10_bp["question"])
            self.assertEqual(q10_bp["question"].count("<img"), 1)
            # Ảnh ở Câu 5 và Câu 10 phải là 2 ảnh khác nhau (không nhầm ảnh 5 vào vị trí chữ 'hình 5')
            self.assertNotEqual(
                q5_bp["question"][q5_bp["question"].find("<img"):],
                q10_bp["question"][q10_bp["question"].find("<img"):],
            )

            # Đường 2: extract_formatting_from_docx
            parsed_fmt = extract_formatting_from_docx(temp_path)
            self.assertEqual(len(parsed_fmt), 10)
            q5_fmt = parsed_fmt[4]
            q10_fmt = parsed_fmt[9]
            self.assertEqual(q5_fmt["question"].count("<img"), 1)
            self.assertIn("hình 5.3 và hình 5", q10_fmt["question"])
            self.assertEqual(q10_fmt["question"].count("<img"), 1)
        finally:
            if os.path.exists(temp_path):
                os.remove(temp_path)

    def test_multidigit_boundary_safety(self):
        """{{HNTN_IMG_1}} không được thay nhầm một phần của {{HNTN_IMG_10}}."""
        mapping = {
            make_image_placeholder(1): "<img src='img1.png' />",
            make_image_placeholder(10): "<img src='img10.png' />",
        }
        text = f"Một: {make_image_placeholder(1)} và Mười: {make_image_placeholder(10)}"
        res = replace_image_placeholders(text, mapping)
        self.assertIn("img1.png", res)
        self.assertIn("img10.png", res)
        self.assertNotIn("img1.png0", res)

    def test_restore_image_placeholders_strictness(self):
        """Chỉ chuẩn hóa mã bọc code HNTN_IMG_X và [IMG_X] cũ, bỏ qua hoàn toàn văn xuôi."""
        self.assertEqual(restore_image_placeholders("`{{HNTN_IMG_5}}`"), "{{HNTN_IMG_5}}")
        self.assertEqual(restore_image_placeholders("{{ HNTN_IMG_5 }}"), "{{HNTN_IMG_5}}")
        self.assertEqual(restore_image_placeholders("{HNTN_IMG_5}"), "{{HNTN_IMG_5}}")
        self.assertEqual(restore_image_placeholders(r"\{\{HNTN_IMG_5\}\}"), "{{HNTN_IMG_5}}")
        self.assertEqual(restore_image_placeholders("[HNTN_IMG_5]"), "{{HNTN_IMG_5}}")
        self.assertEqual(restore_image_placeholders("HNTN_IMG_5"), "{{HNTN_IMG_5}}")
        self.assertEqual(restore_image_placeholders(r"\[IMG_5\]"), "[IMG_5]")

        prose = "Xem hình 5.3 và hình 5, hoặc [Hình 5], [Ảnh 5], [Image 5], [5], Ảnh 5, Image 5, IMG 5."
        self.assertEqual(restore_image_placeholders(prose), prose)

    def test_clean_subscripts_preserves_code_wrapped_placeholder(self):
        """clean_subscripts_and_formulas không được biến _5 trong {{HNTN_IMG_5}} thành <sub>5</sub>."""
        text = f"Chất béo và hình {make_image_placeholder(5)} với H2SO4."
        cleaned = clean_subscripts_and_formulas(text)
        self.assertIn("{{HNTN_IMG_5}}", cleaned)
        self.assertNotIn("<sub>5</sub>", cleaned)
        self.assertIn("H<sub>2</sub>SO<sub>4</sub>", cleaned)

    def test_reinject_missing_image_placeholders_ignores_prose_and_supports_multiple(self):
        """
        reinject_missing_image_placeholders vẫn khôi phục {{HNTN_IMG_5}} và {{HNTN_IMG_6}}
        dù văn bản câu hỏi có nhắc 'hình 5' hoặc '[5]'.
        """
        chunk = (
            f"Câu 5. Quan sát hình 5.3 và [5]:\n"
            f"{make_image_placeholder(5)}\n"
            f"{make_image_placeholder(6)}\n"
            "A. 1\nB. 2\nC. 3\nD. 4"
        )
        ai_qs = [
            {
                "question_number": 5,
                "type": "mcq",
                "question": "Quan sát hình 5.3 và [5]:",
                "options": ["A. 1", "B. 2", "C. 3", "D. 4"],
                "correct_answer": "A. 1",
            }
        ]
        fixed = reinject_missing_image_placeholders(chunk, ai_qs)
        self.assertIn("{{HNTN_IMG_5}}", fixed[0]["question"])
        self.assertIn("{{HNTN_IMG_6}}", fixed[0]["question"])

    def test_legacy_img_key_compatibility_without_prose_collision(self):
        """Mapping dạng cũ [IMG_5] vẫn thay thế được [IMG_5] nhưng không đụng 'hình 5' hay '[Hình 5]'."""
        mapping = {"[IMG_5]": "<img src='legacy5.png' />"}
        text = "Xem hình 5, hình 5.3, [Hình 5], [5] và ảnh thật [IMG_5]."
        res = replace_image_placeholders(text, mapping)
        self.assertEqual(res, "Xem hình 5, hình 5.3, [Hình 5], [5] và ảnh thật <img src='legacy5.png' />.")
        self.assertEqual(extract_placeholder_index("{{HNTN_IMG_10}}"), "10")
        self.assertEqual(extract_placeholder_index("[IMG_3]"), "3")
        self.assertIsNone(extract_placeholder_index("[Hình 5]"))
        self.assertIsNone(extract_placeholder_index("hình 5"))

    def test_reinject_does_not_duplicate_when_image_before_next_question(self):
        """Ảnh nằm ngay trước tiêu đề Câu 5 và AI đã đặt đúng vào Câu 5 thì Câu 4 không được bị nhân đôi ảnh."""
        chunk = (
            "Câu 4. Tính giá trị biểu thức:\n"
            "A. 1\nB. 2\nC. 3\nD. 4\n"
            f"{make_image_placeholder(3)}\n"
            "Câu 5. Cho đồ thị như hình trên:\n"
            "A. Đúng\nB. Sai\nC. 0\nD. 1"
        )
        ai_qs = [
            {
                "question_number": 4,
                "type": "mcq",
                "question": "Tính giá trị biểu thức:",
                "options": ["A. 1", "B. 2", "C. 3", "D. 4"],
                "correct_answer": "A. 1",
            },
            {
                "question_number": 5,
                "type": "mcq",
                "question": f"Cho đồ thị như hình trên:\n{make_image_placeholder(3)}",
                "options": ["A. Đúng", "B. Sai", "C. 0", "D. 1"],
                "correct_answer": "A. Đúng",
            },
        ]
        fixed = reinject_missing_image_placeholders(chunk, ai_qs)
        self.assertNotIn("HNTN_IMG_3", fixed[0]["question"])
        self.assertEqual(fixed[1]["question"].count("{{HNTN_IMG_3}}"), 1)

    def test_reinject_multipart_gdpt2018_no_cross_part_duplication(self):
        """Chunk có PHẦN I Câu 1 và PHẦN II Câu 1: AI giữ ảnh ở PHẦN II Câu 1 thì PHẦN I Câu 1 không bị nhân đôi."""
        chunk = (
            "PHẦN I. Câu trắc nghiệm nhiều phương án lựa chọn.\n"
            "Câu 1. Nội dung câu 1 phần I.\n"
            "A. 1\nB. 2\nC. 3\nD. 4\n"
            "Câu 2. Nội dung câu 2 phần I.\n"
            "A. 1\nB. 2\nC. 3\nD. 4\n"
            "PHẦN II. Câu trắc nghiệm đúng sai.\n"
            "Câu 1. Quan sát sơ đồ mạch điện sau:\n"
            f"{make_image_placeholder(1)}\n"
            "a) Mạch kín.\nb) Đèn sáng.\nc) Ampe kế đo dòng.\nd) Vôn kế đo áp."
        )
        ai_qs = [
            {
                "question_number": 1,
                "type": "mcq",
                "question": "Nội dung câu 1 phần I.",
                "options": ["A. 1", "B. 2", "C. 3", "D. 4"],
                "correct_answer": "A. 1",
            },
            {
                "question_number": 2,
                "type": "mcq",
                "question": "Nội dung câu 2 phần I.",
                "options": ["A. 1", "B. 2", "C. 3", "D. 4"],
                "correct_answer": "A. 1",
            },
            {
                "question_number": 1,
                "type": "true_false",
                "group_title": "PHẦN II. Câu trắc nghiệm đúng sai.",
                "question": f"Quan sát sơ đồ mạch điện sau:\n{make_image_placeholder(1)}",
                "options": ["a) Mạch kín.", "b) Đèn sáng.", "c) Ampe kế đo dòng.", "d) Vôn kế đo áp."],
                "correct_answer": {"a": True, "b": True, "c": False, "d": False},
            },
        ]
        fixed = reinject_missing_image_placeholders(chunk, ai_qs)
        self.assertNotIn("HNTN_IMG_1", fixed[0]["question"])
        self.assertNotIn("HNTN_IMG_1", fixed[1]["question"])
        self.assertEqual(fixed[2]["question"].count("{{HNTN_IMG_1}}"), 1)

    def test_reinject_multipart_gdpt2018_recovers_into_correct_part(self):
        """Chunk có PHẦN I Câu 1 và PHẦN II Câu 1: nếu AI bỏ sót ảnh ở PHẦN II Câu 1 thì chỉ khôi phục đúng vào PHẦN II Câu 1."""
        chunk = (
            "PHẦN I. Trắc nghiệm.\n"
            "Câu 1. Phương trình nào sau đây là bậc nhất?\n"
            "A. x + 1 = 0\nB. x^2 = 0\nC. 1/x = 0\nD. x^3 = 0\n"
            "PHẦN II. Đúng sai.\n"
            "Câu 1. Cho đồ thị hàm số và bảng biến thiên mạch thí nghiệm:\n"
            f"{make_image_placeholder(1)}\n"
            "a) Đồng biến.\nb) Nghịch biến.\nc) Có cực đại.\nd) Có cực tiểu."
        )
        ai_qs = [
            {
                "question_number": 1,
                "type": "mcq",
                "question": "Phương trình nào sau đây là bậc nhất?",
                "options": ["A. x + 1 = 0", "B. x^2 = 0", "C. 1/x = 0", "D. x^3 = 0"],
                "correct_answer": "A. x + 1 = 0",
            },
            {
                "question_number": 1,
                "type": "true_false",
                "group_title": "PHẦN II. Đúng sai.",
                "question": "Cho đồ thị hàm số và bảng biến thiên mạch thí nghiệm:",
                "options": ["a) Đồng biến.", "b) Nghịch biến.", "c) Có cực đại.", "d) Có cực tiểu."],
                "correct_answer": {"a": True, "b": False, "c": True, "d": False},
            },
        ]
        fixed = reinject_missing_image_placeholders(chunk, ai_qs)
        self.assertNotIn("HNTN_IMG_1", fixed[0]["question"])
        self.assertIn("{{HNTN_IMG_1}}", fixed[1]["question"])

    def test_reinject_numbered_list_inside_question_no_jump_up(self):
        """Danh sách 1. 2. 3. bên trong Câu 6 không được làm ảnh của Câu 6 nhảy lên Câu 3."""
        chunk = (
            "Câu 3. Nội dung câu 3.\nA. 1\nB. 2\nC. 3\nD. 4\n"
            "Câu 6. Cho các phát biểu sau về thí nghiệm:\n"
            "1. Bước một đun nóng.\n"
            "2. Bước hai thêm dung dịch.\n"
            "3. Bước ba quan sát kết tủa.\n"
            f"{make_image_placeholder(4)}\n"
            "A. 1\nB. 2\nC. 3\nD. 4"
        )
        ai_kept = [
            {"question_number": 3, "type": "mcq", "question": "Nội dung câu 3.", "options": ["A. 1", "B. 2", "C. 3", "D. 4"], "correct_answer": "A. 1"},
            {"question_number": 6, "type": "mcq", "question": f"Cho các phát biểu sau về thí nghiệm:\n1. Bước một.\n2. Bước hai.\n3. Bước ba.\n{make_image_placeholder(4)}", "options": ["A. 1", "B. 2", "C. 3", "D. 4"], "correct_answer": "A. 1"},
        ]
        fixed_kept = reinject_missing_image_placeholders(chunk, ai_kept)
        self.assertNotIn("HNTN_IMG_4", fixed_kept[0]["question"])
        self.assertEqual(fixed_kept[1]["question"].count("{{HNTN_IMG_4}}"), 1)

        ai_dropped = [
            {"question_number": 3, "type": "mcq", "question": "Nội dung câu 3.", "options": ["A. 1", "B. 2", "C. 3", "D. 4"], "correct_answer": "A. 1"},
            {"question_number": 6, "type": "mcq", "question": "Cho các phát biểu sau về thí nghiệm:\n1. Bước một.\n2. Bước hai.\n3. Bước ba.", "options": ["A. 1", "B. 2", "C. 3", "D. 4"], "correct_answer": "A. 1"},
        ]
        fixed_dropped = reinject_missing_image_placeholders(chunk, ai_dropped)
        self.assertNotIn("HNTN_IMG_4", fixed_dropped[0]["question"])
        self.assertIn("{{HNTN_IMG_4}}", fixed_dropped[1]["question"])

    def test_reinject_cau_hoi_and_matrix_prefix_headers(self):
        """Nhận diện đúng tiêu đề 'Câu hỏi 5:' và '[VD] Câu 5.' để không nhảy ảnh lên Câu 4."""
        chunk = (
            "Câu hỏi 4: Nội dung câu 4.\nA. 1\nB. 2\nC. 3\nD. 4\n"
            f"[VD] Câu 5. Hình vẽ minh họa:\n{make_image_placeholder(5)}\n"
            "A. 1\nB. 2\nC. 3\nD. 4"
        )
        ai_dropped = [
            {"question_number": 4, "type": "mcq", "question": "Nội dung câu 4.", "options": ["A. 1", "B. 2", "C. 3", "D. 4"], "correct_answer": "A. 1"},
            {"question_number": 5, "type": "mcq", "question": "Hình vẽ minh họa:", "options": ["A. 1", "B. 2", "C. 3", "D. 4"], "correct_answer": "A. 1"},
        ]
        fixed = reinject_missing_image_placeholders(chunk, ai_dropped)
        self.assertNotIn("HNTN_IMG_5", fixed[0]["question"])
        self.assertIn("{{HNTN_IMG_5}}", fixed[1]["question"])

    def test_reinject_respects_explain_and_group_title_images(self):
        """Ảnh AI đặt trong explain hoặc group_title được tính là đã có, không nhân đôi vào question."""
        chunk = (
            f"Câu 1. Đọc đoạn thông tin:\n{make_image_placeholder(1)}\nA. 1\nB. 2\nC. 3\nD. 4\n"
            f"Câu 2. Giải thích có hình:\n{make_image_placeholder(2)}\nA. 1\nB. 2\nC. 3\nD. 4"
        )
        ai_qs = [
            {
                "question_number": 1,
                "type": "mcq",
                "group_title": f"Đọc đoạn thông tin {make_image_placeholder(1)}",
                "question": "Nội dung câu 1.",
                "options": ["A. 1", "B. 2", "C. 3", "D. 4"],
                "correct_answer": "A. 1",
            },
            {
                "question_number": 2,
                "type": "mcq",
                "question": "Giải thích có hình:",
                "options": ["A. 1", "B. 2", "C. 3", "D. 4"],
                "correct_answer": "A. 1",
                "explain": f"Xem hình {make_image_placeholder(2)}",
            },
        ]
        fixed = reinject_missing_image_placeholders(chunk, ai_qs)
        self.assertNotIn("HNTN_IMG_1", fixed[0]["question"])
        self.assertNotIn("HNTN_IMG_2", fixed[1]["question"])

    def test_chunk_marked_text_does_not_split_on_inner_numbered_list(self):
        """chunk_marked_text không cắt vụn Câu 2 chỉ vì bên trong có danh sách 1. 2. 3."""
        text = (
            "Câu 1. Hỏi 1?\nA. 1\nB. 2\n"
            "Câu 2. Xét các ý sau:\n1. Ý một.\n2. Ý hai.\n3. Ý ba.\nA. 1\nB. 2\n"
            "Câu 3. Hỏi 3?\nA. 1\nB. 2\n"
            "Câu 4. Hỏi 4?\nA. 1\nB. 2\n"
            "Câu 5. Hỏi 5?\nA. 1\nB. 2\n"
        )
        chunks = chunk_marked_text(text, questions_per_chunk=3)
        self.assertEqual(len(chunks), 2)
        self.assertIn("Câu 2.", chunks[0])
        self.assertIn("3. Ý ba.", chunks[0])
        self.assertIn("Câu 4.", chunks[1])

    def test_docx_nested_drawing_textbox_and_fallback_no_duplicate(self):
        """DOCX có drawing chứa mc:Fallback và textbox lồng drawing con: không nhân đôi ảnh và không đẩy ảnh lên trước chữ."""
        doc = docx.Document()
        png1 = _create_tiny_png_bytes((20, 120, 220))
        png2 = _create_tiny_png_bytes((220, 80, 20))

        # Tạo 2 image parts hợp lệ thông qua add_picture tạm rồi gỡ paragraph tạm
        p_tmp1 = doc.add_paragraph()
        p_tmp1.add_run().add_picture(io.BytesIO(png1), width=Inches(1.2))
        rid1 = p_tmp1._element.xpath('.//*[local-name()="blip"]/@*[local-name()="embed"]')[0]
        p_tmp1._element.getparent().remove(p_tmp1._element)

        p_tmp2 = doc.add_paragraph()
        p_tmp2.add_run().add_picture(io.BytesIO(png2), width=Inches(1.2))
        rid2 = p_tmp2._element.xpath('.//*[local-name()="blip"]/@*[local-name()="embed"]')[0]
        p_tmp2._element.getparent().remove(p_tmp2._element)

        doc.add_paragraph("Câu 1. Nội dung câu 1.")
        doc.add_paragraph("A. 1")
        doc.add_paragraph("B. 2")

        # Paragraph 1: drawing chứa mc:AlternateContent (Choice + Fallback dùng khác rId để dễ phát hiện trùng)
        p_fb = doc.add_paragraph()
        fb_xml = (
            '<w:drawing xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
            'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" '
            'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
            'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" '
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
            'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">'
            '<mc:AlternateContent>'
            '<mc:Choice Requires="a14">'
            '<wp:inline><wp:extent cx="914400" cy="914400"/>'
            '<a:graphic><a:graphicData><pic:pic><pic:blipFill>'
            f'<a:blip r:embed="{rid1}"/>'
            '</pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline>'
            '</mc:Choice>'
            '<mc:Fallback>'
            '<wp:inline><wp:extent cx="914400" cy="914400"/>'
            '<a:graphic><a:graphicData><pic:pic><pic:blipFill>'
            f'<a:blip r:embed="{rid2}"/>'
            '</pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline>'
            '</mc:Fallback>'
            '</mc:AlternateContent>'
            '</w:drawing>'
        )
        p_fb.add_run()._r.append(parse_xml(fb_xml))

        # Paragraph 2: outer w:drawing chứa textbox (w:txbxContent) có chữ Câu 2 và inner w:drawing chứa rid2
        p_tb = doc.add_paragraph()
        tb_xml = (
            '<w:drawing xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
            'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" '
            'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
            'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" '
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
            'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">'
            '<wp:inline><wp:extent cx="1828800" cy="1828800"/>'
            '<a:graphic><a:graphicData><wps:wsp><wps:txbx><w:txbxContent>'
            '<w:p><w:r><w:t>Câu 2. Đọc hình bên trong hộp:</w:t></w:r></w:p>'
            '<w:p><w:r><w:drawing>'
            '<wp:inline><wp:extent cx="914400" cy="914400"/>'
            '<a:graphic><a:graphicData><pic:pic><pic:blipFill>'
            f'<a:blip r:embed="{rid2}"/>'
            '</pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline>'
            '</w:drawing></w:r></w:p>'
            '</w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:inline>'
            '</w:drawing>'
        )
        p_tb.add_run()._r.append(parse_xml(tb_xml))

        with tempfile.NamedTemporaryFile(suffix=".docx", delete=False) as tmp:
            temp_path = tmp.name

        try:
            doc.save(temp_path)
            marked_text, image_mapping = parse_docx_to_marked_text(temp_path)
            self.assertEqual(len(image_mapping), 2)
            ph1 = make_image_placeholder(1)
            ph2 = make_image_placeholder(2)
            self.assertEqual(marked_text.count(ph1), 1)
            self.assertEqual(marked_text.count(ph2), 1)
            # Ảnh trong textbox phải nằm SAU chữ 'Câu 2. Đọc hình bên trong hộp:' (không nhảy lên trước)
            pos_q2 = marked_text.find("Câu 2. Đọc hình bên trong hộp:")
            pos_ph2 = marked_text.find(ph2)
            self.assertGreater(pos_q2, -1)
            self.assertGreater(pos_ph2, pos_q2)
        finally:
            if os.path.exists(temp_path):
                os.remove(temp_path)


if __name__ == "__main__":
    unittest.main()
