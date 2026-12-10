import io
import os
import tempfile
import unittest

import docx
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


if __name__ == "__main__":
    unittest.main()
