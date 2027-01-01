import subprocess
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

from core.state import QUIZ_CACHE
from main import app

client = TestClient(app)


def test_publish_page_has_practice_lives_options():
    """Kiểm tra trang /publish có đầy đủ tùy chọn chế độ số mạng (1, 2, 3, 5) và tuân thủ Sentence case."""
    res = client.get("/publish")
    assert res.status_code == 200
    html = res.text

    assert 'id="practiceLivesConfigBox"' in html
    assert 'id="chkPracticeResetOnWrong"' in html
    assert 'id="practiceLivesSelectWrap"' in html
    assert 'id="selPracticeMaxLives"' in html
    assert 'value="1"' in html
    assert 'value="2"' in html
    assert 'value="3"' in html
    assert 'value="5"' in html
    assert 'togglePracticeLivesSelect' in html
    assert 'practice_reset_on_wrong' in html
    assert 'practice_max_lives' in html

    # Đúng quy tắc viết hoa Sentence case tiếng Việt
    assert "Làm lại từ đầu khi trả lời sai (chế độ số mạng)" in html
    assert "Số mạng tối đa trước khi làm lại từ đầu" in html

    # Thiết kế nền trắng tinh tế và cache-bust cho hc-select.js
    assert 'id="practiceLivesConfigBox" style="display: none; margin-top: 12px; padding: 14px 16px; border-radius: 12px; background: #ffffff;' in html
    assert "hc-select.js?v=20270101_practice_lives" in html

    for hc_path in ["static/js/hc-select.js", "templates/hc-select.js"]:
        with open(hc_path, "r", encoding="utf-8") as f:
            hc_code = f.read()
        assert "PRACTICE_LIVES_META" in hc_code, f"{hc_path} thiếu PRACTICE_LIVES_META"
        assert "selPracticeMaxLives" in hc_code, f"{hc_path} thiếu đăng ký selPracticeMaxLives"


def test_publish_html_synced_between_templates_and_static():
    """Đảm bảo templates/publish.html và static/publish.html giống hệt nhau."""
    with open("templates/publish.html", "r", encoding="utf-8") as f1:
        tpl_html = f1.read()
    with open("static/publish.html", "r", encoding="utf-8") as f2:
        static_html = f2.read()
    assert tpl_html == static_html


def test_save_and_get_quiz_practice_lives_settings_and_override_to_exam():
    """Đảm bảo settings.practice_reset_on_wrong và practice_max_lives được lưu, trả về và ghi đè khi chuyển sang exam."""
    quiz_id = "TEST_PRACTICE_LIVES_001"
    QUIZ_CACHE.pop(quiz_id, None)

    stored_doc = {}
    mock_db = MagicMock()

    def _fake_get():
        doc = MagicMock()
        doc.exists = bool(stored_doc)
        doc.to_dict.return_value = dict(stored_doc)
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
             patch("app.services.quiz_service.get_user_from_token", return_value={"id": "teacher_lives", "role": "teacher"}):
            # 1. Lưu đề luyện tập có bật chế độ 3 mạng
            save_prac = client.post("/api/save_quiz", json={
                "quiz_id": quiz_id,
                "title": "Đề luyện tập thử thách 3 mạng",
                "data": [
                    {
                        "question": "Câu 1: 2 + 2 = ?",
                        "type": "mcq",
                        "options": ["A. 3", "B. 4", "C. 5", "D. 6"],
                        "correct_answer": "B. 4",
                    }
                ],
                "mode": "practice",
                "time_limit": 0,
                "is_shuffle": True,
                "creator_id": "teacher_lives",
                "status": "published",
                "settings": {
                    "practice_reset_on_wrong": True,
                    "practice_max_lives": 3,
                },
            })
            assert save_prac.status_code == 200
            assert save_prac.json().get("status") == "success"

            get_prac = client.get(f"/api/get_quiz/{quiz_id}")
            assert get_prac.status_code == 200
            prac_settings = get_prac.json().get("settings", {})
            assert prac_settings.get("practice_reset_on_wrong") is True
            assert prac_settings.get("practice_max_lives") == 3

            # 2. Chuyển sang chế độ thi thử (exam) phải ghi đè về false / 0
            save_exam = client.post("/api/save_quiz", json={
                "quiz_id": quiz_id,
                "title": "Đề chuyển sang thi thử",
                "data": [
                    {
                        "question": "Câu 1: 2 + 2 = ?",
                        "type": "mcq",
                        "options": ["A. 3", "B. 4", "C. 5", "D. 6"],
                        "correct_answer": "B. 4",
                    }
                ],
                "mode": "exam",
                "time_limit": 45,
                "is_shuffle": True,
                "creator_id": "teacher_lives",
                "status": "published",
                "settings": {
                    "practice_reset_on_wrong": False,
                    "practice_max_lives": 0,
                },
            })
            assert save_exam.status_code == 200

            get_exam = client.get(f"/api/get_quiz/{quiz_id}")
            assert get_exam.status_code == 200
            exam_settings = get_exam.json().get("settings", {})
            assert exam_settings.get("practice_reset_on_wrong") is False
            assert exam_settings.get("practice_max_lives") == 0
    finally:
        QUIZ_CACHE.pop(quiz_id, None)


def test_index_and_scripts_synced_for_practice_lives():
    """Đảm bảo index.html có thanh số mạng và các bản JS/CSS đã được đồng bộ đầy đủ."""
    with open("templates/index.html", "r", encoding="utf-8") as f:
        index_html = f.read()
    assert 'id="practiceLivesBarDesktop"' in index_html
    assert 'id="practiceLivesBarMobile"' in index_html
    assert '/script.js?v=20270101_practice_lives' in index_html
    assert '/style.css?v=20270101_practice_lives' in index_html

    for js_path in [
        "static/js/script.source.js",
        "templates/script.source.js",
        "static/js/script.js",
        "templates/script.js",
    ]:
        with open(js_path, "r", encoding="utf-8") as f:
            code = f.read()
        assert "getPracticeMaxLives" in code, f"{js_path} thiếu getPracticeMaxLives"
        assert "getPracticeLivesState" in code, f"{js_path} thiếu getPracticeLivesState"
        assert "restartPracticeAfterLivesDepleted" in code, f"{js_path} thiếu restartPracticeAfterLivesDepleted"

    for css_path in [
        "static/css/style.source.css",
        "templates/style.source.css",
        "static/css/style.css",
        "templates/style.css",
    ]:
        with open(css_path, "r", encoding="utf-8") as f:
            css = f.read()
        assert "practice-lives-bar" in css, f"{css_path} thiếu .practice-lives-bar"
        assert "btn-practice-retry-lives" in css, f"{css_path} thiếu .btn-practice-retry-lives"


def test_practice_lives_logic_simulation_in_node():
    """Mô phỏng logic đếm mạng bằng Node.js (MCQ, TF, Short Answer trừ mạng; Essay không trừ mạng; reset khôi phục đủ mạng)."""
    node_script = r"""
const fs = require('fs');
const code = fs.readFileSync('static/js/script.source.js', 'utf8');

function extractFn(name) {
    const start = code.indexOf(`function ${name}(`);
    if (start === -1) throw new Error(`Missing function ${name}`);
    let i = code.indexOf('{', start);
    let depth = 0;
    for (; i < code.length; i++) {
        if (code[i] === '{') depth++;
        else if (code[i] === '}') {
            depth--;
            if (depth === 0) return code.slice(start, i + 1);
        }
    }
    throw new Error(`Unclosed function ${name}`);
}

let currentMode = 'practice';
let currentDataMode = 'practice';
let currentData = [];
let quizProgress = { practiceResults: {}, practiceOutOfLives: false };
let window = { currentQuizSettings: { practice_reset_on_wrong: true, practice_max_lives: 3 } };
function getRealQuestionType(q) { return q.type || 'mcq'; }

eval(extractFn('getPracticeMaxLives'));
eval(extractFn('getPracticeWrongCount'));
eval(extractFn('getPracticeLivesState'));

const assert = require('assert');

// 1. Chưa làm sai câu nào -> còn đủ 3/3 mạng
currentData = [
    { type: 'mcq' },
    { type: 'true_false' },
    { type: 'short_answer' },
    { type: 'essay' }
];
let st = getPracticeLivesState();
assert.strictEqual(st.enabled, true);
assert.strictEqual(st.maxLives, 3);
assert.strictEqual(st.remainingLives, 3);
assert.strictEqual(st.isDepleted, false);

// 2. Sai 1 câu MCQ -> mất 1 mạng (còn 2)
currentData[0]._practiceStatus = 'wrong';
st = getPracticeLivesState();
assert.strictEqual(st.wrongCount, 1);
assert.strictEqual(st.remainingLives, 2);
assert.strictEqual(st.isDepleted, false);

// 3. Sai 1 câu TF (sai 1/4 ý -> _practiceStatus = 'wrong') -> còn 1 mạng
currentData[1]._practiceStatus = 'wrong';
st = getPracticeLivesState();
assert.strictEqual(st.wrongCount, 2);
assert.strictEqual(st.remainingLives, 1);
assert.strictEqual(st.isDepleted, false);

// 4. Câu tự luận không bị trừ mạng dù status là wrong
currentData[3]._practiceStatus = 'wrong';
st = getPracticeLivesState();
assert.strictEqual(st.wrongCount, 2);
assert.strictEqual(st.remainingLives, 1);
assert.strictEqual(st.isDepleted, false);

// 5. Sai thêm câu trả lời ngắn -> hết mạng (0/3, isDepleted = true)
currentData[2]._practiceStatus = 'wrong';
st = getPracticeLivesState();
assert.strictEqual(st.wrongCount, 3);
assert.strictEqual(st.remainingLives, 0);
assert.strictEqual(st.isDepleted, true);

// 6. Kiểm tra cờ forcedDepleted (chống F5 lách luật)
currentData.forEach(q => { delete q._practiceStatus; });
quizProgress.practiceOutOfLives = true;
st = getPracticeLivesState();
assert.strictEqual(st.remainingLives, 0);
assert.strictEqual(st.isDepleted, true);

// 7. Reset tiến trình -> khôi phục đủ mạng
quizProgress.practiceOutOfLives = false;
quizProgress.practiceResults = {};
st = getPracticeLivesState();
assert.strictEqual(st.wrongCount, 0);
assert.strictEqual(st.remainingLives, 3);
assert.strictEqual(st.isDepleted, false);

// 8. Khi chuyển sang exam -> tắt hoàn toàn
currentMode = 'exam';
st = getPracticeLivesState();
assert.strictEqual(st.enabled, false);
assert.strictEqual(st.maxLives, 0);
assert.strictEqual(st.isDepleted, false);

// 9. Khi chỉ có practice_reset_on_wrong: true (không truyền max_lives) -> mặc định 1 mạng
currentMode = 'practice';
window.currentQuizSettings = { practice_reset_on_wrong: true };
assert.strictEqual(getPracticeMaxLives(), 1);

console.log('ALL_NODE_SIMULATION_CHECKS_PASSED');
"""
    res = subprocess.run(["node", "-e", node_script], capture_output=True, text=True)
    assert res.returncode == 0, f"Node simulation failed:\nSTDOUT: {res.stdout}\nSTDERR: {res.stderr}"
    assert "ALL_NODE_SIMULATION_CHECKS_PASSED" in res.stdout
