"""
Kiểm thử toàn diện cơ chế giới hạn số lượt làm bài (max_attempts),
cấp lại phiên thi khi làm lại đề, và kích hoạt lại bảo mật phòng thi ở lượt làm lại.
"""

import hashlib
import os
import sys
from unittest.mock import patch

from fastapi.testclient import TestClient

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), '..')))

from core.rate_limiter import clear_rate_limits
from core.security import create_access_token
from core.state import EXAM_SESSIONS, LEADERBOARD_CACHE, QUIZ_CACHE, SUBMISSIONS_CACHE, USER_CACHE
from main import app


class _InMemoryDocSnapshot:
    def __init__(self, doc_id, data):
        self.id = doc_id
        self._data = data
        self.exists = data is not None

    def to_dict(self):
        return dict(self._data) if self._data is not None else {}


class _InMemoryQuery:
    def __init__(self, docs_dict, filters=None):
        self._docs = docs_dict
        self._filters = filters or []

    def where(self, field, op, value):
        return _InMemoryQuery(self._docs, self._filters + [(field, op, value)])

    def limit(self, n):
        return self

    def order_by(self, *args, **kwargs):
        return self

    def get(self):
        matched = []
        for doc_id, data in self._docs.items():
            ok = True
            for field, op, value in self._filters:
                if op == '==' and data.get(field) != value:
                    ok = False
                    break
            if ok:
                matched.append(_InMemoryDocSnapshot(doc_id, data))
        return matched


class _InMemorySubCollection:
    def __init__(self, docs_dict):
        self._docs = docs_dict
        self._counter = 0

    def document(self, doc_id=None):
        if not doc_id:
            self._counter += 1
            doc_id = f"sub_auto_{len(self._docs) + self._counter}"
        return _InMemoryDocRef(self._docs, doc_id)

    def where(self, field, op, value):
        return _InMemoryQuery(self._docs, [(field, op, value)])

    def get(self):
        return [_InMemoryDocSnapshot(k, v) for k, v in self._docs.items()]


class _InMemoryDocRef:
    def __init__(self, store_dict, doc_id, subcollections_map=None):
        self._store = store_dict
        self.id = doc_id
        self._subcollections_map = subcollections_map if subcollections_map is not None else {}

    def get(self):
        return _InMemoryDocSnapshot(self.id, self._store.get(self.id))

    def set(self, data, merge=False):
        clean = {}
        for k, v in data.items():
            # Xử lý firestore.Increment hoặc Sentinel trong test in-memory
            if type(v).__name__ == 'Increment':
                curr = self._store.get(self.id, {}).get(k, 0) or 0
                clean[k] = curr + getattr(v, 'value', 1)
            elif 'Sentinel' in type(v).__name__:
                clean[k] = 0
            else:
                clean[k] = v
        if merge and self.id in self._store:
            merged = dict(self._store[self.id])
            merged.update(clean)
            self._store[self.id] = merged
        else:
            self._store[self.id] = clean

    def collection(self, name):
        doc_subs = self._subcollections_map.setdefault(self.id, {})
        col_docs = doc_subs.setdefault(name, {})
        return _InMemorySubCollection(col_docs)


class _InMemoryCollection:
    def __init__(self, store_dict, subcollections_map):
        self._store = store_dict
        self._subs = subcollections_map

    def document(self, doc_id):
        return _InMemoryDocRef(self._store, doc_id, self._subs)


class _InMemoryFirestore:
    def __init__(self):
        self.collections = {}
        self.subcollections = {}

    def collection(self, name):
        store = self.collections.setdefault(name, {})
        subs = self.subcollections.setdefault(name, {})
        return _InMemoryCollection(store, subs)


def _reset_caches():
    USER_CACHE.clear()
    QUIZ_CACHE.clear()
    EXAM_SESSIONS.clear()
    SUBMISSIONS_CACHE.clear()
    LEADERBOARD_CACHE.clear()
    clear_rate_limits()


def _seed_quiz(db: _InMemoryFirestore, quiz_id: str, max_attempts: int):
    db.collections.setdefault('quizzes', {})[quiz_id] = {
        "title": f"Đề kiểm tra {quiz_id}",
        "mode": "exam",
        "time_limit": 15,
        "status": "published",
        "settings": {
            "max_attempts": max_attempts,
            "full_screen": True,
            "detect_tab": True,
            "anti_copy": True,
            "max_tab_violations": 3,
        },
        "data": [
            {
                "question": "Câu 1: 2 + 2 = ?",
                "options": ["A. 3", "B. 4", "C. 5", "D. 6"],
                "correct_answer": "B. 4",
                "type": "mcq",
            }
        ],
    }


def _seed_student(db: _InMemoryFirestore, uid: str, username: str):
    db.collections.setdefault('users', {})[uid] = {
        "username": username,
        "role": "student",
        "status": "approved",
        "full_name": "Học sinh Test",
    }
    return create_access_token({"sub": uid, "username": username, "role": "student"})


def test_max_attempts_two_logged_in_student_blocks_third_attempt():
    _reset_caches()
    db = _InMemoryFirestore()
    quiz_id = "QUIZ_MAX2_USER"
    _seed_quiz(db, quiz_id, max_attempts=2)
    token = _seed_student(db, "stu_max2_1", "stu_max2@test.com")
    client = TestClient(app)

    with patch("services.firebase_service.get_db", return_value=db):
        # Lượt 1
        s1 = client.post("/api/student/start_exam", json={
            "quiz_id": quiz_id,
            "student_name": "Nguyễn Văn A",
            "student_token": token,
        })
        assert s1.status_code == 200
        sess1 = s1.json()["data"]["session_id"]
        assert s1.json()["data"]["attempts_used"] == 0
        assert s1.json()["data"]["max_attempts"] == 2

        sub1 = client.post("/api/student/submit_exam", json={
            "quiz_id": quiz_id,
            "session_id": sess1,
            "student_name": "Nguyễn Văn A",
            "student_token": token,
            "answers": {"0": "B. 4"},
            "time_elapsed": 30,
        })
        assert sub1.status_code == 200
        assert sub1.json()["attempts_used"] == 1

        # Lượt 2 (làm lại với session mới)
        s2 = client.post("/api/student/start_exam", json={
            "quiz_id": quiz_id,
            "student_name": "Nguyễn Văn A",
            "student_token": token,
        })
        assert s2.status_code == 200
        sess2 = s2.json()["data"]["session_id"]
        assert sess2 != sess1
        assert s2.json()["data"]["attempts_used"] == 1

        sub2 = client.post("/api/student/submit_exam", json={
            "quiz_id": quiz_id,
            "session_id": sess2,
            "student_name": "Nguyễn Văn A",
            "student_token": token,
            "answers": {"0": "B. 4"},
            "time_elapsed": 25,
        })
        assert sub2.status_code == 200
        assert sub2.json()["attempts_used"] == 2

        # Lượt 3 -> phải bị chặn ở cả start_exam và submit_exam
        s3 = client.post("/api/student/start_exam", json={
            "quiz_id": quiz_id,
            "student_name": "Nguyễn Văn A",
            "student_token": token,
        })
        assert s3.status_code == 403
        assert "hết số lượt" in s3.json()["detail"].lower()

        sub3 = client.post("/api/student/submit_exam", json={
            "quiz_id": quiz_id,
            "student_name": "Nguyễn Văn A",
            "student_token": token,
            "answers": {"0": "B. 4"},
            "time_elapsed": 20,
        })
        assert sub3.status_code == 403
        assert "hết số lượt" in sub3.json()["detail"].lower()


def test_max_attempts_two_guest_student_blocks_third_attempt_even_with_whitespace_case():
    _reset_caches()
    db = _InMemoryFirestore()
    quiz_id = "QUIZ_MAX2_GUEST"
    _seed_quiz(db, quiz_id, max_attempts=2)
    client = TestClient(app)

    with patch("services.firebase_service.get_db", return_value=db):
        for idx in range(2):
            s = client.post("/api/student/start_exam", json={
                "quiz_id": quiz_id,
                "student_name": "Trần Thị Bình",
                "class_name": "12A1",
            })
            assert s.status_code == 200
            sub = client.post("/api/student/submit_exam", json={
                "quiz_id": quiz_id,
                "session_id": s.json()["data"]["session_id"],
                "student_name": "Trần Thị Bình",
                "class_name": "12A1",
                "answers": {"0": "B. 4"},
                "time_elapsed": 40 + idx,
            })
            assert sub.status_code == 200

        # Thí sinh khách gõ lệch hoa thường/khoảng trắng vẫn bị nhận diện cùng thí sinh và chặn ở lần 3
        s3 = client.post("/api/student/start_exam", json={
            "quiz_id": quiz_id,
            "student_name": "  trần  thị  bình ",
            "class_name": "12a1",
        })
        assert s3.status_code == 403

        sub3 = client.post("/api/student/submit_exam", json={
            "quiz_id": quiz_id,
            "student_name": "  trần  thị  bình ",
            "class_name": "12a1",
            "answers": {"0": "B. 4"},
            "time_elapsed": 15,
        })
        assert sub3.status_code == 403


def test_max_attempts_one_blocks_second_attempt():
    _reset_caches()
    db = _InMemoryFirestore()
    quiz_id = "QUIZ_MAX1"
    _seed_quiz(db, quiz_id, max_attempts=1)
    token = _seed_student(db, "stu_max1", "stu1@test.com")
    client = TestClient(app)

    with patch("services.firebase_service.get_db", return_value=db):
        s1 = client.post("/api/student/start_exam", json={
            "quiz_id": quiz_id,
            "student_name": "Lê Minh",
            "student_token": token,
        })
        assert s1.status_code == 200
        sub1 = client.post("/api/student/submit_exam", json={
            "quiz_id": quiz_id,
            "session_id": s1.json()["data"]["session_id"],
            "student_name": "Lê Minh",
            "student_token": token,
            "answers": {"0": "B. 4"},
            "time_elapsed": 20,
        })
        assert sub1.status_code == 200

        s2 = client.post("/api/student/start_exam", json={
            "quiz_id": quiz_id,
            "student_name": "Lê Minh",
            "student_token": token,
        })
        assert s2.status_code == 403

        sub2 = client.post("/api/student/submit_exam", json={
            "quiz_id": quiz_id,
            "student_name": "Lê Minh",
            "student_token": token,
            "answers": {"0": "B. 4"},
            "time_elapsed": 20,
        })
        assert sub2.status_code == 403


def test_max_attempts_zero_unlimited_allows_multiple_attempts():
    _reset_caches()
    db = _InMemoryFirestore()
    quiz_id = "QUIZ_UNLIMITED"
    _seed_quiz(db, quiz_id, max_attempts=0)
    token = _seed_student(db, "stu_unlim", "stu_unlim@test.com")
    client = TestClient(app)

    with patch("services.firebase_service.get_db", return_value=db):
        for i in range(3):
            s = client.post("/api/student/start_exam", json={
                "quiz_id": quiz_id,
                "student_name": "Phạm C",
                "student_token": token,
            })
            assert s.status_code == 200
            sub = client.post("/api/student/submit_exam", json={
                "quiz_id": quiz_id,
                "session_id": s.json()["data"]["session_id"],
                "student_name": "Phạm C",
                "student_token": token,
                "answers": {"0": "B. 4"},
                "time_elapsed": 10 + i,
            })
            assert sub.status_code == 200


def test_replay_old_session_id_still_rejected_400():
    _reset_caches()
    db = _InMemoryFirestore()
    quiz_id = "QUIZ_REPLAY_CHECK"
    _seed_quiz(db, quiz_id, max_attempts=2)
    token = _seed_student(db, "stu_replay", "stu_replay@test.com")
    client = TestClient(app)

    with patch("services.firebase_service.get_db", return_value=db):
        s1 = client.post("/api/student/start_exam", json={
            "quiz_id": quiz_id,
            "student_name": "Hoàng D",
            "student_token": token,
        })
        assert s1.status_code == 200
        sess1 = s1.json()["data"]["session_id"]

        sub1 = client.post("/api/student/submit_exam", json={
            "quiz_id": quiz_id,
            "session_id": sess1,
            "student_name": "Hoàng D",
            "student_token": token,
            "answers": {"0": "B. 4"},
            "time_elapsed": 15,
        })
        assert sub1.status_code == 200

        # Gửi lại chính session_id cũ vẫn bị chặn Anti-Replay 400
        replay = client.post("/api/student/submit_exam", json={
            "quiz_id": quiz_id,
            "session_id": sess1,
            "student_name": "Hoàng D",
            "student_token": token,
            "answers": {"0": "B. 4"},
            "time_elapsed": 15,
        })
        assert replay.status_code == 400
        assert "đã được nộp trước đó" in replay.json()["detail"]


def test_get_student_progress_returns_attempts_used_and_max_attempts():
    _reset_caches()
    db = _InMemoryFirestore()
    quiz_id = "QUIZ_PROG_ATTEMPTS"
    _seed_quiz(db, quiz_id, max_attempts=2)
    token = _seed_student(db, "stu_prog", "stu_prog@test.com")
    client = TestClient(app)

    with patch("services.firebase_service.get_db", return_value=db):
        for _ in range(2):
            s = client.post("/api/student/start_exam", json={
                "quiz_id": quiz_id,
                "student_name": "Ngô E",
                "student_token": token,
            })
            client.post("/api/student/submit_exam", json={
                "quiz_id": quiz_id,
                "session_id": s.json()["data"]["session_id"],
                "student_name": "Ngô E",
                "student_token": token,
                "answers": {"0": "B. 4"},
                "time_elapsed": 12,
            })

        prog = client.get(f"/api/student/get_progress/{quiz_id}?student_token={token}")
        assert prog.status_code == 200
        body = prog.json()
        assert body["status"] == "success"
        assert body["attempts_used"] == 2
        assert body["max_attempts"] == 2


def test_frontend_retry_session_security_and_sync():
    def _sha256(path):
        with open(path, "rb") as f:
            return hashlib.sha256(f.read()).hexdigest()

    assert _sha256("static/js/script.source.js") == _sha256("templates/script.source.js")
    assert _sha256("static/js/script.js") == _sha256("templates/script.js")
    assert _sha256("static/css/style.source.css") == _sha256("templates/style.source.css")
    assert _sha256("static/css/style.css") == _sha256("templates/style.css")

    with open("static/js/script.source.js", "r", encoding="utf-8") as f:
        src = f.read()

    for fn_name in [
        "function getMaxAttemptsLimit",
        "function getCompletedAttemptsCount",
        "function hasRemainingAttempts",
        "function shouldEnforceExamFullscreen",
        "function shouldActivateExamSecurity",
        "function createFreshServerExamSession",
        "function syncProgressToCloudNow",
    ]:
        assert fn_name in src, f"Thiếu {fn_name} trong script.source.js"

    # Kiểm tra watermark hiển thị thêm dòng tên đề / mã đề
    wm_idx = src.index("function initExamWatermark()")
    wm_block = src[wm_idx:src.index("function destroyExamWatermark()", wm_idx)]
    assert "exam-wm-line1" in wm_block
    assert "exam-wm-line2" in wm_block
    assert "currentQuizTitle" in wm_block
    assert "getCurrentQuizId" in wm_block

    with open("static/css/style.source.css", "r", encoding="utf-8") as f:
        css_src = f.read()
    assert ".exam-wm-line2" in css_src
    assert "flex-direction: column;" in css_src

    with open("static/css/style.css", "r", encoding="utf-8") as f:
        css_min = f.read()
    assert css_min.startswith(":root{") or ":root{" in css_min
    assert "--primary:#2563eb" in css_min or "--primary: #2563eb" in css_min
    assert css_min.count("{") > 1000
    assert css_min.count("{") == css_min.count("}")
    assert ".azota-brand-img" in css_min
    assert ".exam-wm-line2" in css_min

    with open("templates/index.html", "r", encoding="utf-8") as f:
        index_html = f.read()
    assert "/script.js?v=20261228_login_reliability_v1" in index_html
    assert "/style.css?v=20261228_login_reliability_v1" in index_html
    assert "script.js?v=20261117_submissions_v1" not in index_html

    # Kiểm tra fetchLatestDataAndRestart cấp phiên mới, bật lại bảo mật, kiểm tra hết lượt
    restart_idx = src.index("async function fetchLatestDataAndRestart")
    restart_block = src[restart_idx:src.index("function reviewHistory()", restart_idx)]
    assert "createFreshServerExamSession(quizId)" in restart_block
    assert "requestExamFullscreenIfNeeded(mode)" in restart_block
    assert "initExamAntiCheat()" in restart_block
    assert "initExamSessionUnique(quizId)" in restart_block
    assert "attemptsUsed >= maxAttemptsLimit" in restart_block

    # Kiểm tra submitExam xóa sessionId cũ sau khi nộp và đẩy history trước renderSubmissionReview
    submit_idx = src.index("async function submitExam(")
    submit_block = src[submit_idx:src.index("function exitMinimalMode()", submit_idx)]
    assert "window.currentExamSessionId = null;" in submit_block
    assert "serverBusinessError" in submit_block
    assert submit_block.index("quizProgress.history.push(") < submit_block.index("renderSubmissionReview(")
