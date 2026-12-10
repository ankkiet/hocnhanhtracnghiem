import hashlib
import re
import subprocess
import tempfile
from pathlib import Path
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

from core.state import QUIZ_CACHE
from main import app

client = TestClient(app)


def test_save_and_get_quiz_invalidates_cache_and_sets_no_store_headers():
    """Đảm bảo sửa đề qua /api/save_quiz xóa sạch QUIZ_CACHE và /api/get_quiz trả về dữ liệu mới kèm Cache-Control: no-store."""
    quiz_id = "TEST_EDIT_PUB_001"
    QUIZ_CACHE.pop(quiz_id, None)

    stored_doc = {
        "title": "Đề gốc ban đầu",
        "data": [
            {
                "question": "1 + 1 = ?",
                "type": "mcq",
                "options": ["A. 1", "B. 2", "C. 3", "D. 4"],
                "correct_answer": "B. 2",
            }
        ],
        "mode": "exam",
        "time_limit": 45,
        "is_shuffle": True,
        "creator_id": "teacher_001",
        "status": "published",
        "description": "Lời dặn giữ nguyên",
        "password": "matkhaucu",
        "settings": {
            "max_attempts": 2,
            "show_score": "immediate",
            "req_class": True,
        },
    }

    mock_db = MagicMock()

    def _fake_get():
        doc = MagicMock()
        doc.exists = True
        doc.to_dict.return_value = stored_doc
        return doc

    def _fake_set(data, merge=False):
        if merge:
            stored_doc.update(data)
        else:
            stored_doc.clear()
            stored_doc.update(data)

    mock_doc_ref = MagicMock()
    mock_doc_ref.get.side_effect = _fake_get
    mock_doc_ref.set.side_effect = _fake_set
    mock_db.collection.return_value.document.return_value = mock_doc_ref

    try:
        with patch("app.services.quiz_service._get_db", return_value=mock_db), \
             patch("app.services.quiz_service.get_user_from_token", return_value={"id": "teacher_001", "role": "teacher"}):
            # 1. Lấy đề lần đầu để nạp vào QUIZ_CACHE
            res1 = client.get(f"/api/get_quiz/{quiz_id}?teacher_token=teacher_001")
            assert res1.status_code == 200
            assert "no-store" in res1.headers.get("cache-control", "")
            assert "no-cache" in res1.headers.get("cache-control", "")
            assert res1.json()["title"] == "Đề gốc ban đầu"
            assert res1.json()["data"][0]["question"] == "1 + 1 = ?"
            assert quiz_id in QUIZ_CACHE

            # 2. Studio lưu bản sửa (không gửi description/password để bảo toàn cấu hình cũ)
            edit_payload = {
                "quiz_id": quiz_id,
                "title": "Đề đã sửa mới nhất",
                "data": [
                    {
                        "question": "2 + 3 = ?",
                        "type": "mcq",
                        "options": ["A. 4", "B. 5", "C. 6", "D. 7"],
                        "correct_answer": "B. 5",
                        "points": 10.0,
                    }
                ],
                "mode": "exam",
                "time_limit": 30,
                "is_shuffle": False,
                "creator_id": "teacher_001",
                "status": "published",
                "settings": {"scoring": {"mode": "auto", "total_score": 10.0}},
            }
            save_res = client.post("/api/save_quiz", json=edit_payload)
            assert save_res.status_code == 200
            assert save_res.json()["status"] == "success"
            assert quiz_id not in QUIZ_CACHE

            # 3. Truy vấn lại ngay lập tức phải trả về đề đã sửa và vẫn giữ mật khẩu/lời dặn/max_attempts cũ
            res2 = client.get(f"/api/get_quiz/{quiz_id}?teacher_token=teacher_001")
            assert res2.status_code == 200
            assert "no-store" in res2.headers.get("cache-control", "")
            body2 = res2.json()
            assert body2["title"] == "Đề đã sửa mới nhất"
            assert body2["data"][0]["question"] == "2 + 3 = ?"
            assert body2["data"][0]["correct_answer"] == "B. 5"
            assert body2["description"] == "Lời dặn giữ nguyên"
            assert body2["password"] == "matkhaucu"
            assert body2["settings"]["max_attempts"] == 2
            assert body2["settings"]["scoring"]["mode"] == "auto"
    finally:
        QUIZ_CACHE.pop(quiz_id, None)


def test_frontend_files_synced_and_valid_js_syntax():
    """Đảm bảo cặp file static/templates đồng bộ byte-for-byte và không có lỗi cú pháp JS."""
    sync_pairs = [
        ("static/js/editor.js", "templates/editor.js"),
        ("static/js/script.source.js", "templates/script.source.js"),
        ("static/js/script.js", "templates/script.js"),
        ("templates/publish.html", "static/publish.html"),
    ]
    for path_a, path_b in sync_pairs:
        hash_a = hashlib.sha256(Path(path_a).read_bytes()).hexdigest()
        hash_b = hashlib.sha256(Path(path_b).read_bytes()).hexdigest()
        assert hash_a == hash_b, f"File {path_a} và {path_b} chưa đồng bộ!"

    for js_file in [
        "static/js/editor.js",
        "templates/editor.js",
        "static/js/script.source.js",
        "static/js/script.js",
    ]:
        check = subprocess.run(["node", "-c", js_file], capture_output=True, text=True)
        assert check.returncode == 0, f"Lỗi cú pháp JS trong {js_file}: {check.stderr}"

    publish_html = Path("templates/publish.html").read_text(encoding="utf-8")
    scripts = re.findall(r"<script\b[^>]*>([\s\S]*?)</script>", publish_html, flags=re.IGNORECASE)
    inline_scripts = [s for s in scripts if s.strip() and "currentQuiz" in s]
    assert inline_scripts, "Không tìm thấy script chính trong templates/publish.html"
    with tempfile.NamedTemporaryFile("w", suffix=".js", encoding="utf-8", delete=False) as tmp:
        tmp.write(inline_scripts[0])
        tmp_path = tmp.name
    try:
        check_pub = subprocess.run(["node", "-c", tmp_path], capture_output=True, text=True)
        assert check_pub.returncode == 0, f"Lỗi cú pháp JS trong publish.html: {check_pub.stderr}"
    finally:
        Path(tmp_path).unlink(missing_ok=True)


def test_edit_publish_regression_contracts():
    """Khóa các hợp đồng mã nguồn chống tái diễn lỗi sửa đề không lưu khi xuất bản."""
    editor_js = Path("static/js/editor.js").read_text(encoding="utf-8")
    assert "function flushPendingEditorChanges()" in editor_js
    assert "function pruneStalePublishSessionStorage" in editor_js
    assert "async function proceedToPublishPage()" in editor_js
    assert editor_js.count("flushPendingEditorChanges();") >= 4
    assert "cache: 'no-store'" in editor_js
    assert "${API_BASE_URL}/api/save_quiz" in editor_js

    script_src = Path("static/js/script.source.js").read_text(encoding="utf-8")
    assert "function syncEditedCurrentDataToServerData()" in script_src
    assert "function flushInlineCodeEditorIfNeeded()" in script_src
    assert "function getLatestUnshuffledQuizDataForPublish()" in script_src
    assert script_src.count("getLatestUnshuffledQuizDataForPublish()") >= 3
    assert "serverData.length > 0) ? serverData : ((typeof currentData" not in script_src

    publish_html = Path("templates/publish.html").read_text(encoding="utf-8")
    assert "function readMatchingSessionQuiz" in publish_html
    assert "function pruneStalePublishSessionStorage" in publish_html
    assert "if (loadedFromSession && currentQuiz.questions && currentQuiz.questions.length > 0)" in publish_html
    assert "currentQuiz._hasSessionTimeLimit" in publish_html
    assert "currentQuiz._hasSessionShuffle" in publish_html
    assert "sessionStorage.setItem('editor_quiz_data', JSON.stringify(currentQuiz.questions))" in publish_html
    assert "if (hasPendingPublishChanges)" in publish_html

    editor_html = Path("templates/editor.html").read_text(encoding="utf-8")
    assert "/editor.js?v=20261210_fix_publish_save_v2" in editor_html
