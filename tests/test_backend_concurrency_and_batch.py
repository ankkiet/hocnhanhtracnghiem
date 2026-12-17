import asyncio
import concurrent.futures
import os
import time
from unittest.mock import MagicMock, patch

from fastapi.middleware.gzip import GZipMiddleware
from fastapi.testclient import TestClient

from app.config.settings import settings
from app.core.app_factory import create_app
from app.schemas.student import SubmitExamRequest
from app.services.quiz_service import QuizService
from app.services.student_service import StudentService
from core.state import QUIZ_CACHE, STUDENT_HISTORY_CACHE, SUBMISSIONS_CACHE, LEADERBOARD_CACHE


BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def test_gzip_middleware_compresses_large_json_response():
    """Đảm bảo GZipMiddleware đã được bật và nén phản hồi JSON > 500 bytes."""
    QUIZ_CACHE.pop("GZIP_TEST", None)
    with patch("app.core.app_factory.init_firebase", return_value=None):
        app = create_app()

    has_gzip = any(m.cls is GZipMiddleware for m in app.user_middleware)
    assert has_gzip, "app.user_middleware phải có GZipMiddleware"

    mock_doc = MagicMock()
    mock_doc.exists = True
    mock_doc.to_dict.return_value = {
        "title": "Đề kiểm tra GZip",
        "mode": "exam",
        "status": "published",
        "time_limit": 45,
        "data": [
            {
                "question": f"Câu hỏi trắc nghiệm mẫu số {i} chuẩn GDPT 2018",
                "options": ["A. Đáp án 1", "B. Đáp án 2", "C. Đáp án 3", "D. Đáp án 4"],
                "correct_answer": "A",
            }
            for i in range(25)
        ],
    }
    mock_db = MagicMock()
    mock_db.collection.return_value.document.return_value.get.return_value = mock_doc

    client = TestClient(app)
    with patch("app.services.quiz_service._get_db", return_value=mock_db):
        res = client.get("/api/get_quiz/GZIP_TEST", headers={"Accept-Encoding": "gzip"})

    assert res.status_code == 200
    assert res.headers.get("content-encoding") == "gzip"
    assert res.json()["status"] == "success"
    assert len(res.json()["data"]) == 25
    QUIZ_CACHE.pop("GZIP_TEST", None)


def test_quiz_service_single_flight_prevents_cache_stampede():
    """Khi nhiều luồng cùng chạm cache miss cho 1 quiz_id, chỉ 1 lượt đọc Firestore được thực thi."""
    quiz_id = "SF_QUIZ_1"
    QUIZ_CACHE.pop(quiz_id, None)

    mock_doc = MagicMock()
    mock_doc.exists = True
    mock_doc.to_dict.return_value = {
        "title": "Đề Single-Flight",
        "mode": "exam",
        "status": "published",
        "time_limit": 45,
        "data": [{"question": "1+1=?", "options": ["A. 1", "B. 2"], "correct_answer": "B"}],
    }

    mock_doc_ref = MagicMock()

    def slow_get():
        time.sleep(0.15)
        return mock_doc

    mock_doc_ref.get.side_effect = slow_get
    mock_db = MagicMock()
    mock_db.collection.return_value.document.return_value = mock_doc_ref

    svc = QuizService(cache_ttl=900)

    with patch("app.services.quiz_service._get_db", return_value=mock_db):
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as executor:
            futures = [executor.submit(svc.get_quiz, quiz_id) for _ in range(8)]
            results = [f.result() for f in futures]

    assert len(results) == 8
    assert all(r["status"] == "success" and r["title"] == "Đề Single-Flight" for r in results)
    assert mock_doc_ref.get.call_count == 1
    QUIZ_CACHE.pop(quiz_id, None)


def test_async_routes_do_not_block_event_loop():
    """Các route gọi Firestore đồng bộ được đẩy sang ThreadPool nên chạy song song không khóa event loop."""
    from fastapi import Response
    from app.api.routes.quiz import get_quiz

    quiz_ids = [f"TP_QUIZ_{i}" for i in range(4)]
    for qid in quiz_ids:
        QUIZ_CACHE.pop(qid, None)

    def fake_get_quiz(quiz_id: str, teacher_token=None):
        time.sleep(0.2)
        return {"status": "success", "title": quiz_id, "data": []}

    async def _run_concurrent():
        light_ticks = 0

        async def _light_async_task():
            nonlocal light_ticks
            for _ in range(3):
                await asyncio.sleep(0.02)
                light_ticks += 1

        t0 = time.perf_counter()
        results = await asyncio.gather(
            *(get_quiz(qid, Response()) for qid in quiz_ids),
            _light_async_task(),
        )
        elapsed = time.perf_counter() - t0
        return results, light_ticks, elapsed

    with patch("app.api.routes.quiz.quiz_service.get_quiz", side_effect=fake_get_quiz):
        results, light_ticks, elapsed = asyncio.run(_run_concurrent())

    assert light_ticks == 3
    assert elapsed < 0.65, f"Event loop bị chặn tuần tự, thời gian chạy {elapsed:.3f}s >= 0.65s"
    assert [r["title"] for r in results[:4]] == quiz_ids


def test_submit_exam_uses_firestore_write_batch_when_supported():
    """Kiểm tra submit_exam gom ghi submission, total_submissions và history thành 1 WriteBatch và có fallback an toàn."""
    quiz_id = "BATCH_QUIZ_1"
    QUIZ_CACHE.pop(quiz_id, None)
    SUBMISSIONS_CACHE.pop(quiz_id, None)
    LEADERBOARD_CACHE.pop(quiz_id, None)
    STUDENT_HISTORY_CACHE.pop("stu_01", None)

    class FakeDocSnap:
        exists = True

        def to_dict(self):
            return {
                "title": "Đề WriteBatch",
                "status": "published",
                "mode": "exam",
                "data": [
                    {"question": "1+1=?", "type": "mcq", "options": ["A. 1", "B. 2"], "correct_answer": "B"}
                ],
            }

    class FakeDocRef:
        def __init__(self, doc_id="sub_auto_1"):
            self.id = doc_id
            self.set_calls = []

        def get(self):
            return FakeDocSnap()

        def set(self, data, merge=False):
            self.set_calls.append((data, merge))

        def collection(self, name):
            return FakeSubCollection(name)

    class FakeSubCollection:
        def __init__(self, name):
            self.name = name
            self.created_refs = []

        def document(self, doc_id=None):
            ref = FakeDocRef(doc_id or f"{self.name}_doc_1")
            self.created_refs.append(ref)
            return ref

    class FakeRootCollection:
        def __init__(self, name):
            self.name = name
            self.refs = {}

        def document(self, doc_id):
            if doc_id not in self.refs:
                self.refs[doc_id] = FakeDocRef(doc_id)
            return self.refs[doc_id]

    class FakeBatch:
        def __init__(self, should_fail=False):
            self.ops = []
            self.committed = 0
            self.should_fail = should_fail

        def set(self, ref, data, merge=False):
            self.ops.append((ref, data, merge))

        def commit(self):
            if self.should_fail:
                raise RuntimeError("Simulated batch failure")
            self.committed += 1

    class FakeFirestoreDB:
        _supports_write_batch = True

        def __init__(self, fail_batch=False):
            self.fail_batch = fail_batch
            self.batches = []
            self.collections = {}

        def collection(self, name):
            if name not in self.collections:
                self.collections[name] = FakeRootCollection(name)
            return self.collections[name]

        def batch(self):
            b = FakeBatch(should_fail=self.fail_batch)
            self.batches.append(b)
            return b

    svc = StudentService()
    fake_user = {"id": "stu_01", "role": "student", "full_name": "An"}

    # Case 1: Batch commit thành công -> 1 commit chứa 3 thao tác set
    db_ok = FakeFirestoreDB(fail_batch=False)
    req = SubmitExamRequest(
        quiz_id=quiz_id,
        student_name="An",
        student_token="tok_stu_01",
        answers={"0": "B"},
        time_elapsed=30,
    )
    with patch.object(svc, "get_db", return_value=db_ok), patch.object(svc, "get_user", return_value=fake_user):
        res = asyncio.run(svc.submit_exam(req))

    assert res["status"] == "success"
    assert res["score"] == 1.0
    assert len(db_ok.batches) == 1
    assert db_ok.batches[0].committed == 1
    assert len(db_ok.batches[0].ops) == 3

    # Case 2: Batch commit lỗi -> fallback ghi tuần tự qua ref.set()
    QUIZ_CACHE.pop(quiz_id, None)
    db_fb = FakeFirestoreDB(fail_batch=True)
    with patch.object(svc, "get_db", return_value=db_fb), patch.object(svc, "get_user", return_value=fake_user):
        res_fb = asyncio.run(svc.submit_exam(req))

    assert res_fb["status"] == "success"
    assert len(db_fb.batches) == 1
    assert db_fb.batches[0].committed == 0
    quiz_ref = db_fb.collections["quizzes"].refs[quiz_id]
    assert len(quiz_ref.set_calls) == 1
    assert "total_submissions" in quiz_ref.set_calls[0][0]

    QUIZ_CACHE.pop(quiz_id, None)


def test_frontend_cloud_sync_debounce_35s_and_beacon():
    """Kiểm tra script.source.js giãn debounce cloud sync lên 35s, có sendBeacon và đồng bộ 4 file."""
    static_src = os.path.join(BASE_DIR, "static", "js", "script.source.js")
    static_min = os.path.join(BASE_DIR, "static", "js", "script.js")
    tpl_src = os.path.join(settings.TEMPLATES_DIR, "script.source.js")
    tpl_min = os.path.join(settings.TEMPLATES_DIR, "script.js")

    with open(static_src, "r", encoding="utf-8") as f:
        src_code = f.read()
    with open(tpl_src, "r", encoding="utf-8") as f:
        tpl_src_code = f.read()
    with open(static_min, "r", encoding="utf-8") as f:
        min_code = f.read()
    with open(tpl_min, "r", encoding="utf-8") as f:
        tpl_min_code = f.read()

    assert src_code == tpl_src_code
    assert min_code == tpl_min_code
    assert "35000" in src_code
    assert "function flushPendingCloudSync(" in src_code
    assert "navigator.sendBeacon" in src_code
    assert "visibilitychange" in src_code
    assert "pagehide" in src_code
