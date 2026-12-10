import asyncio
import io
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import pymupdf as fitz
from PIL import Image

from app.schemas.quiz import SaveQuizRequest
from app.schemas.student import SubmitExamRequest
from app.services.quiz_service import QuizService
from app.services.student_service import StudentService
from app.utils.helpers import evaluate_mcq_answer
from core.pdf_parser import extract_questions_from_pdf_locally
from core.state import QUIZ_CACHE


class _FakeSnap:
    def __init__(self, doc_id: str, data):
        self.id = doc_id
        self._data = data
        self.exists = data is not None

    def to_dict(self):
        return dict(self._data) if self._data is not None else None


class _FakeSubDocRef:
    def __init__(self, store: dict, doc_id: str):
        self.id = doc_id
        self._store = store

    def set(self, data: dict, merge: bool = False):
        if merge and self.id in self._store:
            self._store[self.id].update(data)
        else:
            self._store[self.id] = dict(data)


class _FakeSubCollection:
    def __init__(self, store: dict):
        self._store = store
        self._counter = 0

    def document(self, doc_id: str = None):
        if not doc_id:
            self._counter += 1
            doc_id = f"sub_{self._counter}"
        return _FakeSubDocRef(self._store, doc_id)

    def where(self, *args, **kwargs):
        return self

    def get(self):
        return [_FakeSnap(k, v) for k, v in self._store.items()]


class _FakeQuizDocRef:
    def __init__(self, quizzes: dict, submissions: dict, doc_id: str):
        self.id = doc_id
        self._quizzes = quizzes
        self._submissions = submissions

    def get(self):
        return _FakeSnap(self.id, self._quizzes.get(self.id))

    def set(self, data: dict, merge: bool = False):
        if merge and self.id in self._quizzes:
            merged = dict(self._quizzes[self.id])
            for k, v in data.items():
                # Bỏ qua sentinel Increment/SERVER_TIMESTAMP khi giả lập
                if type(v).__name__ in ("Increment", "Sentinel"):
                    if k == "total_submissions":
                        merged[k] = merged.get(k, 0) + 1
                    continue
                merged[k] = v
            self._quizzes[self.id] = merged
        else:
            clean = {
                k: (0 if type(v).__name__ in ("Increment", "Sentinel") else v)
                for k, v in data.items()
            }
            self._quizzes[self.id] = clean

    def collection(self, name: str):
        if name == "submissions":
            return _FakeSubCollection(self._submissions.setdefault(self.id, {}))
        return _FakeSubCollection({})


class _FakeCollection:
    def __init__(self, quizzes: dict, submissions: dict):
        self._quizzes = quizzes
        self._submissions = submissions

    def document(self, doc_id: str):
        return _FakeQuizDocRef(self._quizzes, self._submissions, doc_id)


class _FakeUserCollection:
    def document(self, uid: str):
        return _FakeQuizDocRef({}, {}, uid)


class _FakeFirestoreDB:
    def __init__(self):
        self.quizzes = {}
        self.submissions = {}

    def collection(self, name: str):
        if name == "quizzes":
            return _FakeCollection(self.quizzes, self.submissions)
        return _FakeUserCollection()


def _create_png_bytes(color=(10, 110, 210)) -> bytes:
    img = Image.new("RGB", (120, 80), color=color)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


class TestEndToEndCreatePublishGrade(unittest.TestCase):
    def setUp(self):
        QUIZ_CACHE.clear()
        self.fake_db = _FakeFirestoreDB()
        self.quiz_service = QuizService()
        self.student_service = StudentService()

    def tearDown(self):
        QUIZ_CACHE.clear()

    def test_create_from_local_pdf_preserves_image_and_prose_hinh_5_3(self):
        """Tạo đề từ PDF cục bộ: giữ được ảnh thật ở đúng câu và không chèn nhầm vào chữ 'xem hình 5.3'."""
        doc = fitz.open()
        page = doc.new_page()
        page.insert_text((72, 72), "Câu 1. Quan sát đồ thị bên dưới:")
        page.insert_image(fitz.Rect(72, 90, 220, 170), stream=_create_png_bytes())
        page.insert_text((72, 195), "*A. Lựa chọn 1")
        page.insert_text((72, 215), "B. Lựa chọn 2")
        page.insert_text((72, 235), "C. Lựa chọn 3")
        page.insert_text((72, 255), "D. Lựa chọn 4")
        page.insert_text((72, 290), "Câu 2. Xem hình 5.3 và hình 5 trong sách giáo khoa, chọn ý đúng:")
        page.insert_text((72, 315), "A. Phương án A")
        page.insert_text((72, 335), "*B. Phương án B")
        page.insert_text((72, 355), "C. Phương án C")
        page.insert_text((72, 375), "D. Phương án D")

        with tempfile.NamedTemporaryFile(suffix=".pdf", delete=False) as tmp:
            pdf_path = tmp.name

        try:
            doc.save(pdf_path)
            doc.close()

            with patch("core.pdf_parser.upload_image_to_r2", return_value="/api/images/pdf_q1.png"):
                questions = extract_questions_from_pdf_locally(pdf_path)

            self.assertEqual(len(questions), 2)
            self.assertIn("pdf_q1.png", questions[0]["question"])
            self.assertNotIn("<img", questions[1]["question"])
            self.assertIn("hình 5.3", questions[1]["question"])
        finally:
            if os.path.exists(pdf_path):
                os.remove(pdf_path)

    def test_publish_save_quiz_clears_password_and_merges_settings(self):
        """Xuất bản: cập nhật từ Studio không xóa cài đặt phòng thi; xóa mật khẩu ở trang xuất bản có hiệu lực."""
        sample_questions = [
            {
                "question_number": 1,
                "type": "mcq",
                "question": "Thủ đô của Việt Nam là?",
                "options": ["A. Hà Nội", "B. TP.HCM", "C. Đà Nẵng", "D. Huế"],
                "correct_answer": "A. Hà Nội",
            }
        ]

        with patch("app.services.quiz_service._get_db", return_value=self.fake_db), patch(
            "app.services.quiz_service.get_user_from_token", return_value={"id": "teacher_1", "role": "teacher"}
        ):
            # 1. Xuất bản lần đầu có mật khẩu, mô tả và cấu hình phòng thi
            res1 = self.quiz_service.save_quiz(
                title="Đề kiểm tra 1",
                data=sample_questions,
                mode="exam",
                time_limit=45,
                is_shuffle=True,
                creator_id="teacher_1",
                status="published",
                description="Đề thi thử học kỳ",
                password="secret123",
                settings={
                    "max_attempts": 2,
                    "show_answers": "never",
                    "scoring": {"mode": "auto", "total_score": 10.0},
                },
            )
            qid = res1["quiz_id"]
            self.assertEqual(self.fake_db.quizzes[qid]["password"], "secret123")
            self.assertEqual(self.fake_db.quizzes[qid]["description"], "Đề thi thử học kỳ")

            # 2. Lưu nhanh từ Studio (chỉ gửi settings.scoring, không gửi password/description)
            studio_req = SaveQuizRequest(
                quiz_id=qid,
                title="Đề kiểm tra 1 (đã sửa)",
                data=sample_questions,
                mode="exam",
                time_limit=45,
                is_shuffle=True,
                creator_id="teacher_1",
                status="published",
                settings={"scoring": {"mode": "gdpt2018", "total_score": 10.0}},
            )
            self.quiz_service.save_quiz(
                title=studio_req.title,
                data=studio_req.data,
                mode=studio_req.mode,
                time_limit=studio_req.time_limit,
                is_shuffle=studio_req.is_shuffle,
                creator_id=studio_req.creator_id,
                status=studio_req.status,
                quiz_id=studio_req.quiz_id,
                description=studio_req.description,
                password=studio_req.password,
                settings=studio_req.settings,
            )
            saved = self.fake_db.quizzes[qid]
            self.assertEqual(saved["password"], "secret123")
            self.assertEqual(saved["description"], "Đề thi thử học kỳ")
            self.assertEqual(saved["settings"]["max_attempts"], 2)
            self.assertEqual(saved["settings"]["show_answers"], "never")
            self.assertEqual(saved["settings"]["scoring"]["mode"], "gdpt2018")

            # 3. Giáo viên xóa mật khẩu và mô tả (truyền chuỗi rỗng "")
            self.quiz_service.save_quiz(
                title=studio_req.title,
                data=sample_questions,
                mode="exam",
                time_limit=45,
                is_shuffle=True,
                creator_id="teacher_1",
                status="published",
                quiz_id=qid,
                description="",
                password="",
                settings=saved["settings"],
            )
            self.assertEqual(self.fake_db.quizzes[qid]["password"], "")
            self.assertEqual(self.fake_db.quizzes[qid]["description"], "")
            verify_res = self.quiz_service.verify_password(qid, "")
            self.assertTrue(verify_res["valid"])

    def test_base64_image_options_not_falsely_matched_by_slash_suffix(self):
        """Hai ảnh Base64 khác nhau có chung đoạn cuối sau dấu '/' không được chấm nhầm là giống nhau."""
        opt_a = "A. <img src='data:image/png;base64,AAAA1111/COMMONSUFFIX==' />"
        opt_b = "B. <img src='data:image/png;base64,BBBB2222/COMMONSUFFIX==' />"
        opts = [opt_a, opt_b]

        self.assertTrue(evaluate_mcq_answer(opt_a, opt_a, opts))
        self.assertFalse(evaluate_mcq_answer(opt_b, opt_a, opts))

    def test_end_to_end_create_publish_and_grade_mixed_exam_and_60q_scaling(self):
        """Kiểm tra xuyên suốt Tạo đề -> Xuất bản -> Học sinh lấy đề thi -> Chấm điểm chính xác."""
        mixed_questions = [
            {
                "question_number": 1,
                "type": "mcq",
                "question": "Câu 1. Chọn đáp án đúng:",
                "options": ["A. Một", "B. Hai", "C. Ba", "D. Bốn"],
                "correct_answer": "B. Hai",
                "points": 2.0,
            },
            {
                "question_number": 2,
                "type": "true_false",
                "question": "Câu 2. Đánh giá các mệnh đề sau:",
                "options": ["a) Ý a", "b) Ý b", "c) Ý c", "d) Ý d"],
                "correct_answer": {"a": True, "b": False, "c": True, "d": False},
                "points": 4.0,
            },
            {
                "question_number": 3,
                "type": "short_answer",
                "question": "Câu 3. Tính giá trị 1/2:",
                "options": [],
                "correct_answer": "0.5",
                "points": 4.0,
            },
        ]

        with patch("app.services.quiz_service._get_db", return_value=self.fake_db), patch(
            "app.services.quiz_service.get_user_from_token", return_value={"id": "teacher_1", "role": "teacher"}
        ), patch.object(self.student_service, "get_db", return_value=self.fake_db):
            pub = self.quiz_service.save_quiz(
                title="Đề tổng hợp",
                data=mixed_questions,
                mode="exam",
                time_limit=30,
                is_shuffle=True,
                creator_id="teacher_1",
                status="published",
            )
            qid = pub["quiz_id"]

            # Học sinh lấy đề ở chế độ exam: không được lộ đáp án đúng
            student_quiz = self.quiz_service.get_quiz(qid)
            self.assertEqual(len(student_quiz["data"]), 3)
            for sq in student_quiz["data"]:
                self.assertNotIn("correct_answer", sq)

            # Học sinh nộp bài: Câu 1 đúng (2đ), Câu 2 đúng 3/4 ý (0.5 * 4 = 2đ), Câu 3 ghi "1/2" đúng (4đ) -> 8.0/10.0
            req = SubmitExamRequest(
                quiz_id=qid,
                student_name="Nguyễn Văn An",
                answers={
                    "0": "Hai",
                    "1": {"a": True, "b": False, "c": False, "d": False},
                    "2": "1/2",
                },
                time_elapsed=120,
            )
            res = asyncio.run(self.student_service.submit_exam(req))
            self.assertEqual(res["status"], "success")
            self.assertEqual(res["score"], 8.0)
            self.assertEqual(res["max_score"], 10.0)
            self.assertTrue(res["results"][0]["is_correct"])
            self.assertFalse(res["results"][1]["is_correct"])
            self.assertEqual(res["results"][1]["earned"], 2.0)
            self.assertTrue(res["results"][2]["is_correct"])

            # Kiểm tra đề 60 câu chế độ auto: 60/60 câu đúng phải chốt max_score = 10.0 và score = 10.0
            questions_60 = [
                {
                    "question_number": i + 1,
                    "type": "mcq",
                    "question": f"Câu {i + 1}",
                    "options": ["A. Đúng", "B. Sai", "C. Khác", "D. Bỏ"],
                    "correct_answer": "A. Đúng",
                    "points": 0.17 if i < 40 else 0.16,
                }
                for i in range(60)
            ]
            pub_60 = self.quiz_service.save_quiz(
                title="Đề 60 câu",
                data=questions_60,
                mode="exam",
                creator_id="teacher_1",
                status="published",
                settings={"scoring": {"mode": "auto", "total_score": 10.0}},
            )
            req_60 = SubmitExamRequest(
                quiz_id=pub_60["quiz_id"],
                student_name="Trần Thị Bình",
                answers={str(i): "A. Đúng" for i in range(60)},
                time_elapsed=600,
            )
            res_60 = asyncio.run(self.student_service.submit_exam(req_60))
            self.assertEqual(res_60["score"], 10.0)
            self.assertEqual(res_60["max_score"], 10.0)

    def test_frontend_review_uses_verified_max_score_and_preserves_base64(self):
        """Frontend renderSubmissionReview phải dùng verifiedMaxScore và không cắt cụt data:image Base64."""
        src = Path("static/js/script.source.js").read_text(encoding="utf-8")
        self.assertIn(
            "function renderSubmissionReview(score, totalQues, totalTimeElapsed, userAnswers, resultsList, verifiedMaxScore = null)",
            src,
        )
        self.assertIn(
            "renderSubmissionReview(score, currentData.length, totalTimeElapsed, userAnswers, backendResults, verifiedMaxScore)",
            src,
        )
        self.assertIn("/^data:/i.test(src) ? src : (src.split('/').pop() || 'image')", src)


if __name__ == "__main__":
    unittest.main()
