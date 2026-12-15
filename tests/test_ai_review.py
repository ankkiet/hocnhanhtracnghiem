import json
import os
import unittest
from unittest.mock import MagicMock, patch


class TestAIReviewLogic(unittest.TestCase):
    def test_heuristic_explanation_reclassification(self):
        # Giả lập logic chuẩn hóa feedback
        valid_cats = ["explanation", "latex", "knowledge", "answer", "grammar_typo", "format", "restructure", "delete"]
        cat_names = {
            "explanation": "Bổ sung lời giải",
            "latex": "Lỗi công thức LaTeX",
            "knowledge": "Sai kiến thức",
            "answer": "Sai đáp án",
            "grammar_typo": "Chính tả & Diễn đạt",
            "format": "Lỗi định dạng",
            "restructure": "Thay đổi kết cấu",
            "delete": "Yêu cầu xóa câu"
        }

        # Case 1: AI nhầm lẫn gán category là grammar_typo hoặc latex nhưng thực chất là thiếu lời giải
        item = {
            "question_index": 0,
            "action": "modify",
            "category": "latex", # AI nhầm gán là latex
            "category_name": "Lỗi công thức LaTeX",
            "reason": "Câu hỏi môn Toán thiếu lời giải thích chi tiết từng bước",
            "corrected_data": {
                "question": "Tính tích phân I",
                "options": ["A. 1", "B. 2", "C. 3", "D. 4"],
                "correct_answer": "A. 1",
                "explain": "Áp dụng công thức nguyên hàm cơ bản ta có..."
            }
        }

        reason_lower = str(item.get("reason", "")).lower()
        cat_name_lower = str(item.get("category_name", "")).lower()

        is_explain_related = any(k in reason_lower or k in cat_name_lower for k in [
            "lời giải", "giải thích", "hướng dẫn giải", "explain", "hdg", "thiếu giải", "chưa có giải", "bổ sung giải", "chưa giải", "cần giải"
        ])
        is_actual_latex_error = any(k in reason_lower for k in [
            "cú pháp latex", "thẻ $", "kí tự latex", "lỗi latex", "mathjax", "công thức hỏng", "ngoặc nhọn", "\\frac", "\\sqrt", "chưa đóng $"
        ]) and not is_explain_related

        cat = item["category"]
        if is_explain_related and not is_actual_latex_error:
            cat = "explanation"
            item["category"] = "explanation"
            item["category_name"] = "Bổ sung lời giải"

        self.assertEqual(item["category"], "explanation")
        self.assertEqual(item["category_name"], "Bổ sung lời giải")

    def test_actual_latex_error(self):
        item = {
            "question_index": 1,
            "action": "modify",
            "category": "grammar_typo",
            "reason": "Lỗi cú pháp LaTeX: thẻ $ chưa đóng trong công thức $x^2 + 1",
            "corrected_data": {"explain": ""}
        }

        reason_lower = str(item.get("reason", "")).lower()
        cat_name_lower = str(item.get("category_name", "")).lower()

        is_explain_related = any(k in reason_lower or k in cat_name_lower for k in [
            "lời giải", "giải thích", "hướng dẫn giải", "explain", "hdg", "thiếu giải", "chưa có giải", "bổ sung giải", "chưa giải", "cần giải"
        ])
        is_actual_latex_error = any(k in reason_lower for k in [
            "cú pháp latex", "thẻ $", "kí tự latex", "lỗi latex", "mathjax", "công thức hỏng", "ngoặc nhọn", "\\frac", "\\sqrt", "chưa đóng $"
        ]) and not is_explain_related

        if is_explain_related and not is_actual_latex_error:
            item["category"] = "explanation"
            item["category_name"] = "Bổ sung lời giải"
        elif is_actual_latex_error:
            item["category"] = "latex"
            item["category_name"] = "Lỗi công thức LaTeX"

        self.assertEqual(item["category"], "latex")
        self.assertEqual(item["category_name"], "Lỗi công thức LaTeX")


class TestAICheckNoopFiltering(unittest.TestCase):
    def _make_client(self):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from app.api.routes.teacher import SETTINGS_CACHE, router as teacher_router

        SETTINGS_CACHE.pop("gemini", None)
        app = FastAPI()
        app.include_router(teacher_router)
        return TestClient(app)

    @patch("app.api.routes.teacher._get_db")
    @patch("app.api.routes.teacher.call_gemini_with_fallback")
    def test_filters_noop_feedback_when_question_already_has_full_explanation(self, mock_gemini, mock_get_db):
        mock_get_db.return_value = None
        explain_text = "Năng lượng nhiệt truyền tự phát từ vật có nhiệt độ cao hơn sang vật có nhiệt độ thấp hơn."
        question_item = {
            "question": "Năng lượng nhiệt truyền tự phát từ",
            "options": [
                "A. vật có khối lượng lớn hơn sang vật có khối lượng nhỏ hơn.",
                "B. vật có nhiệt độ thấp hơn sang vật có nhiệt độ cao hơn.",
                "C. vật có nội năng lớn hơn sang vật có nội năng nhỏ hơn.",
                "D. vật có nhiệt độ cao hơn sang vật có nhiệt độ thấp hơn.",
            ],
            "correct_answer": "D. vật có nhiệt độ cao hơn sang vật có nhiệt độ thấp hơn.",
            "explain": explain_text,
            "type": "mcq",
        }

        resp_mock = MagicMock()
        resp_mock.text = json.dumps(
            {
                "summary": "Câu hỏi đã có lời giải.",
                "feedback": [
                    {
                        "question_index": 0,
                        "action": "modify",
                        "category": "explanation",
                        "category_name": "Bổ sung lời giải",
                        "reason": "Câu hỏi này thuộc dạng trắc nghiệm (mcq) và đã có lời giải thích đầy đủ, không cần chỉnh sửa.",
                        "corrected_data": dict(question_item),
                    }
                ],
            },
            ensure_ascii=False,
        )
        mock_gemini.return_value = resp_mock

        client = self._make_client()
        with patch.dict(os.environ, {"GEMINI_API_KEY": "test-key-ai"}):
            resp = client.post(
                "/api/teacher/check_quiz_ai",
                json={"teacher_token": None, "quiz_data": [question_item], "custom_prompt": ""},
            )

        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(data["status"], "success")
        self.assertEqual(data["feedback"], [])
        self.assertEqual(data["stats"]["error_count"], 0)
        self.assertEqual(data["stats"]["valid_questions"], 1)
        self.assertEqual(data["stats"]["accuracy_rate"], 100.0)
        self.assertIn("không cần chỉnh sửa", data["summary"].lower())

    @patch("app.api.routes.teacher._get_db")
    @patch("app.api.routes.teacher.call_gemini_with_fallback")
    def test_filters_noop_actions_and_whitespace_only_diffs(self, mock_gemini, mock_get_db):
        mock_get_db.return_value = None
        quiz = [
            {
                "question": "1 + 1 = ?",
                "options": ["A. 1", "B. 2", "C. 3", "D. 4"],
                "correct_answer": "B. 2",
                "explain": "Vì 1 + 1 = 2.",
                "type": "mcq",
            },
            {
                "question": "2 + 2 = ?",
                "options": ["A. 2", "B. 3", "C. 4", "D. 5"],
                "correct_answer": "C. 4",
                "explain": "",
                "type": "mcq",
            },
            {
                "question": "3 + 3 = ?",
                "options": ["A. 5", "B. 6", "C. 7", "D. 8"],
                "correct_answer": "B. 6",
                "explain": "Vì 3 + 3 = 6.",
                "type": "mcq",
            },
        ]

        resp_mock = MagicMock()
        resp_mock.text = json.dumps(
            {
                "summary": "Kiểm tra hoàn tất.",
                "feedback": [
                    {
                        "question_index": 0,
                        "action": "keep",
                        "category": "explanation",
                        "reason": "Cần giữ nguyên câu này.",
                        "corrected_data": dict(quiz[0]),
                    },
                    {
                        "question_index": 1,
                        "action": "modify",
                        "category": "explanation",
                        "reason": "Câu hỏi đã đạt chuẩn, không cần chỉnh sửa.",
                        "corrected_data": {
                            "question": "2 + 2 = ?",
                            "options": ["A. 2", "B. 3", "C. 4", "D. 5"],
                            "correct_answer": "C. 4",
                            "explain": "",
                        },
                    },
                    {
                        "question_index": 2,
                        "action": "modify",
                        "category": "grammar_typo",
                        "reason": "Kiểm tra lại khoảng trắng.",
                        "corrected_data": {
                            "question": "3 + 3 = ?",
                            "options": ["A. 5", "B. 6", "C. 7", "D. 8"],
                            "correct_answer": "B. 6",
                            "explain": "  Vì   3 + 3 = 6.  ",
                        },
                    },
                ],
            },
            ensure_ascii=False,
        )
        mock_gemini.return_value = resp_mock

        client = self._make_client()
        with patch.dict(os.environ, {"GEMINI_API_KEY": "test-key-ai"}):
            resp = client.post(
                "/api/teacher/check_quiz_ai",
                json={"teacher_token": None, "quiz_data": quiz, "custom_prompt": ""},
            )

        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(data["feedback"], [])
        self.assertEqual(data["new_quiz_data"][1]["explain"], "")

    @patch("app.api.routes.teacher._get_db")
    @patch("app.api.routes.teacher.call_gemini_with_fallback")
    def test_missing_explain_quick_prompt_prefilters_and_skips_ai_when_all_explained(self, mock_gemini, mock_get_db):
        mock_get_db.return_value = None
        quiz_all_explained = [
            {
                "question": "Thủ đô của Việt Nam là gì?",
                "options": ["A. Hà Nội", "B. Đà Nẵng", "C. Huế", "D. Cần Thơ"],
                "correct_answer": "A. Hà Nội",
                "explain": "Hà Nội là thủ đô của nước Cộng hòa Xã hội Chủ nghĩa Việt Nam.",
                "type": "mcq",
            }
        ]

        client = self._make_client()
        with patch.dict(os.environ, {"GEMINI_API_KEY": "test-key-ai"}):
            resp = client.post(
                "/api/teacher/check_quiz_ai",
                json={
                    "teacher_token": None,
                    "quiz_data": quiz_all_explained,
                    "custom_prompt": "Bổ sung lời giải chi tiết cho tất cả các câu hỏi chưa có lời giải",
                },
            )

        self.assertEqual(resp.status_code, 200)
        mock_gemini.assert_not_called()
        data = resp.json()
        self.assertEqual(data["feedback"], [])
        self.assertEqual(data["stats"]["accuracy_rate"], 100.0)

    @patch("app.api.routes.teacher._get_db")
    @patch("app.api.routes.teacher.call_gemini_with_fallback")
    def test_missing_explain_quick_prompt_only_sends_unexplained_questions(self, mock_gemini, mock_get_db):
        mock_get_db.return_value = None
        quiz_mixed = [
            {
                "question": "Câu đã có lời giải",
                "options": ["A. 1", "B. 2", "C. 3", "D. 4"],
                "correct_answer": "A. 1",
                "explain": "Đã có giải thích đầy đủ.",
                "type": "mcq",
            },
            {
                "question": "Câu chưa có lời giải",
                "options": ["A. 5", "B. 6", "C. 7", "D. 8"],
                "correct_answer": "B. 6",
                "explain": "",
                "type": "mcq",
            },
        ]

        captured_prompts = []

        async def fake_call(prompt, api_keys, system_instruction=None, thinking_budget=0, timeout=30.0):
            captured_prompts.append(str(prompt))
            resp_mock = MagicMock()
            resp_mock.text = json.dumps(
                {
                    "summary": "Đã bổ sung lời giải cho câu 2.",
                    "feedback": [
                        {
                            "question_index": 1,
                            "action": "modify",
                            "category": "explanation",
                            "category_name": "Bổ sung lời giải chi tiết",
                            "reason": "Câu hỏi chưa có lời giải thích chi tiết.",
                            "corrected_data": {
                                "question": "Câu chưa có lời giải",
                                "options": ["A. 5", "B. 6", "C. 7", "D. 8"],
                                "correct_answer": "B. 6",
                                "explain": "Đáp án đúng là B vì 6 là kết quả chính xác.",
                            },
                        }
                    ],
                },
                ensure_ascii=False,
            )
            return resp_mock

        mock_gemini.side_effect = fake_call

        client = self._make_client()
        with patch.dict(os.environ, {"GEMINI_API_KEY": "test-key-ai"}):
            resp = client.post(
                "/api/teacher/check_quiz_ai",
                json={
                    "teacher_token": None,
                    "quiz_data": quiz_mixed,
                    "custom_prompt": "Bổ sung lời giải chi tiết cho tất cả các câu hỏi chưa có lời giải",
                },
            )

        self.assertEqual(resp.status_code, 200)
        self.assertEqual(len(captured_prompts), 1)
        self.assertNotIn("Câu đã có lời giải", captured_prompts[0])
        self.assertIn("Câu chưa có lời giải", captured_prompts[0])
        data = resp.json()
        self.assertEqual(len(data["feedback"]), 1)
        self.assertEqual(data["feedback"][0]["question_index"], 1)
        self.assertEqual(data["feedback"][0]["category_name"], "Bổ sung lời giải")

    @patch("app.api.routes.teacher._get_db")
    @patch("app.api.routes.teacher.call_gemini_with_fallback")
    def test_legitimate_explanation_upgrade_typo_override_and_delete_are_preserved(self, mock_gemini, mock_get_db):
        mock_get_db.return_value = None
        quiz = [
            {
                "question": "Nước sôi ở bao nhiêu độ C (áp suất chuẩn)?",
                "options": ["A. 50", "B. 80", "C. 100", "D. 120"],
                "correct_answer": "C. 100",
                "explain": "Chọn C.",
                "type": "mcq",
            },
            {
                "question": "Đâu là kim loai dẫn điện tốt nhất?",
                "options": ["A. Bạc", "B. Đồng", "C. Vàng", "D. Nhôm"],
                "correct_answer": "A. Bạc",
                "explain": "Bạc có độ dẫn điện cao nhất trong các kim loại.",
                "type": "mcq",
            },
            {
                "question": "Câu bị yêu cầu xóa",
                "options": ["A. 1", "B. 2", "C. 3", "D. 4"],
                "correct_answer": "A. 1",
                "explain": "",
                "type": "mcq",
            },
        ]

        resp_mock = MagicMock()
        resp_mock.text = json.dumps(
            {
                "summary": "Đã nâng cấp lời giải, sửa chính tả và xóa 1 câu.",
                "feedback": [
                    {
                        "question_index": 0,
                        "action": "modify",
                        "category": "explanation",
                        "reason": "Lời giải hiện tại quá sơ sài, cần bổ sung chi tiết hơn.",
                        "corrected_data": {
                            "question": "Nước sôi ở bao nhiêu độ C (áp suất chuẩn)?",
                            "options": ["A. 50", "B. 80", "C. 100", "D. 120"],
                            "correct_answer": "C. 100",
                            "explain": "Ở áp suất 1 atm, nước tinh khiết sôi ở 100 độ C, nên chọn C.",
                        },
                    },
                    {
                        "question_index": 1,
                        "action": "modify",
                        "category": "grammar_typo",
                        "reason": "Đáp án không cần sửa nhưng cần sửa lỗi chính tả 'kim loai' -> 'kim loại' ở câu hỏi.",
                        "corrected_data": {
                            "question": "Đâu là kim loại dẫn điện tốt nhất?",
                            "options": ["A. Bạc", "B. Đồng", "C. Vàng", "D. Nhôm"],
                            "correct_answer": "A. Bạc",
                            "explain": "Bạc có độ dẫn điện cao nhất trong các kim loại.",
                        },
                    },
                    {
                        "question_index": 2,
                        "action": "delete",
                        "category": "delete",
                        "reason": "Xóa câu 3 theo yêu cầu.",
                        "corrected_data": None,
                    },
                ],
            },
            ensure_ascii=False,
        )
        mock_gemini.return_value = resp_mock

        client = self._make_client()
        with patch.dict(os.environ, {"GEMINI_API_KEY": "test-key-ai"}):
            resp = client.post(
                "/api/teacher/check_quiz_ai",
                json={"teacher_token": None, "quiz_data": quiz, "custom_prompt": ""},
            )

        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(len(data["feedback"]), 3)
        self.assertEqual(data["feedback"][0]["category"], "explanation")
        self.assertEqual(data["feedback"][0]["category_name"], "Cập nhật lời giải")
        self.assertEqual(data["feedback"][1]["category"], "grammar_typo")
        self.assertEqual(data["feedback"][2]["action"], "delete")
        self.assertEqual(len(data["new_quiz_data"]), 2)

if __name__ == '__main__':
    unittest.main()
