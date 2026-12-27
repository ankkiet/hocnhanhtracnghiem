import re
from pathlib import Path

def test_index_html_has_exam_submit_modal():
    index_path = Path("templates/index.html")
    assert index_path.exists(), "templates/index.html must exist"
    content = index_path.read_text(encoding="utf-8")

    assert 'id="examSubmitConfirmModal"' in content
    assert 'id="examSubmitConfirmTitle"' in content
    assert 'id="examSubmitStatsContainer"' in content
    assert 'id="examSubmitConfirmPromptText"' in content
    assert 'id="btnConfirmSubmitExamFinal"' in content
    assert 'closeExamSubmitModal()' in content
    assert 'confirmAndExecuteSubmit()' in content


def test_script_source_has_submit_modal_and_guards():
    script_path = Path("templates/script.source.js")
    assert script_path.exists(), "templates/script.source.js must exist"
    content = script_path.read_text(encoding="utf-8")

    # Kiểm tra các hàm điều khiển modal
    assert "function showExamSubmitConfirmModal" in content
    assert "function closeExamSubmitModal" in content
    assert "function confirmAndExecuteSubmit" in content

    # Kiểm tra submitExam gọi showExamSubmitConfirmModal
    assert "showExamSubmitConfirmModal({" in content

    # Kiểm tra các guard bảo vệ Anti-cheat không kích hoạt khi modal đang mở
    assert "examSubmitConfirmModal" in content
    # handleExamViolation bỏ qua khi modal nộp bài đang mở
    assert "const submitModal = document.getElementById('examSubmitConfirmModal');" in content

    # Phím Escape đóng modal
    assert "key === 'Escape'" in content


def test_css_has_submit_modal_styles():
    css_path = Path("templates/style.source.css")
    assert css_path.exists(), "templates/style.source.css must exist"
    content = css_path.read_text(encoding="utf-8")

    assert ".exam-submit-modal-overlay" in content
    assert ".exam-submit-modal-card" in content
    assert ".btn-exam-modal-cancel" in content
    assert ".btn-exam-modal-confirm" in content
    assert "z-index: 9999999;" in content


def test_minified_and_static_synced():
    for f in ["templates/script.js", "static/js/script.source.js", "static/js/script.js"]:
        p = Path(f)
        assert p.exists(), f"{f} must exist"
        txt = p.read_text(encoding="utf-8")
        assert "examSubmitConfirmModal" in txt, f"{f} must contain examSubmitConfirmModal"


def test_cookie_consent_disappears_permanently_on_accept():
    index_content = Path("templates/index.html").read_text(encoding="utf-8")
    # Không tự ý add class is-fab khi savedConsent tồn tại
    assert "if (isQuizRoute || savedConsent) {\n    root.style.display = 'none';\n    return;\n  }" in index_content
    # Khi saveAndDone hoàn tất, ẩn hoàn toàn root và không add is-fab
    assert "root.style.display = 'none';" in index_content

    script_content = Path("templates/script.source.js").read_text(encoding="utf-8")
    assert "banner.style.display = 'none';" in script_content


def _extract_exit_minimal_mode_js(script_text: str) -> str:
    start = script_text.index("function exitMinimalMode() {")
    end = script_text.index("\n// Hàm hỗ trợ chèn nhanh text vào khung Code Editor", start)
    return script_text[start:end]


def test_exam_exit_requires_submit_source_guards():
    content = Path("static/js/script.source.js").read_text(encoding="utf-8")
    assert "function buildExamSubmitSummaryItems()" in content
    assert "function restoreExamSecurityAfterSubmitFailure()" in content
    assert "const isActiveExamUnload = !window.allowExamExitWithoutPrompt" in content
    assert "const conflictModal = document.getElementById('examSessionConflictModal');" in content

    exit_fn = _extract_exit_minimal_mode_js(content)
    assert "if (currentMode === 'exam')" in exit_fn
    assert "submitExam(false, true);" in exit_fn
    assert "Cần nộp bài trước khi thoát" in exit_fn
    assert "Tạm dừng & thoát bài luyện tập" in exit_fn


def test_exit_minimal_mode_behaviors_in_node():
    import json
    import subprocess

    script_text = Path("static/js/script.source.js").read_text(encoding="utf-8")
    exit_fn = _extract_exit_minimal_mode_js(script_text)

    node_test = r"""
const assert = require('assert');
const exitSource = JSON.parse(process.argv[1]);

function makeEnv(opts = {}) {
    const classSet = new Set(opts.classes || ['minimal-mode']);
    const calls = {
        submitExam: [],
        destroyAntiCheat: 0,
        destroySessionUnique: 0,
        closeConflict: 0,
        broadcastClosed: 0,
        clearHeartbeat: 0,
        savedLocal: 0,
        reload: 0,
        exitFullscreen: 0,
        mobileNavToggled: [],
        confirmMsgs: [],
    };
    let lastModalOptions = null;
    const conflictModal = { style: { display: opts.conflictOpen ? 'flex' : 'none' } };
    const mobileBar = { style: { display: 'flex' } };

    const env = {
        currentMode: opts.mode || 'exam',
        quizProgress: opts.quizProgress || { completed: false, paused: false, answers: {} },
        window: {
            allowExamExitWithoutPrompt: false,
            _examSessionHeartbeat: 123,
            examBroadcastChannel: { close() { calls.broadcastClosed++; } },
            location: { href: '/quiz/abc', reload() { calls.reload++; } },
        },
        document: {
            body: {
                classList: {
                    contains: (c) => classSet.has(c),
                    remove: (c) => classSet.delete(c),
                    add: (c) => classSet.add(c),
                },
            },
            fullscreenElement: opts.fullscreen ? {} : null,
            exitFullscreen: () => { calls.exitFullscreen++; return Promise.resolve(); },
            getElementById: (id) => {
                if (id === 'examSessionConflictModal') return conflictModal;
                if (id === 'azotaMobileExamBar') return mobileBar;
                return null;
            },
        },
        destroyExamAntiCheat: () => { calls.destroyAntiCheat++; },
        destroyExamSessionUnique: () => { calls.destroySessionUnique++; },
        closeExamSessionConflictModal: () => { calls.closeConflict++; conflictModal.style.display = 'none'; },
        clearInterval: () => { calls.clearHeartbeat++; },
        toggleMobileNavSheet: (v) => { calls.mobileNavToggled.push(v); },
        saveProgressToLocal: () => { calls.savedLocal++; },
        buildExamSubmitSummaryItems: () => ({
            items: [{ type: 'warning', icon: 'ri-alert-fill', html: 'Còn 1 câu chưa làm' }],
            confirmParts: ['⚠️ Còn 1 câu chưa làm'],
        }),
        showExamSubmitConfirmModal: (options) => {
            lastModalOptions = options;
            return opts.modalAvailable !== false;
        },
        submitExam: (isReview, forceSubmit) => {
            calls.submitExam.push({ isReview, forceSubmit });
        },
        confirm: (msg) => {
            calls.confirmMsgs.push(msg);
            return Boolean(opts.confirmResult);
        },
        console,
    };

    const fn = new Function(
        'env',
        `with (env) { ${exitSource}; return exitMinimalMode; }`
    )(env);

    return { env, calls, classSet, getModal: () => lastModalOptions, run: fn };
}

// 1. Exam mode (not completed): must NOT pause/exit/disable anti-cheat; must prompt submit
{
    const ctx = makeEnv({ mode: 'exam', classes: ['minimal-mode'], fullscreen: true });
    ctx.run();
    assert.strictEqual(ctx.env.quizProgress.paused, false);
    assert.strictEqual(ctx.env.window.allowExamExitWithoutPrompt, false);
    assert.strictEqual(ctx.calls.destroyAntiCheat, 0);
    assert.strictEqual(ctx.calls.destroySessionUnique, 0);
    assert.strictEqual(ctx.calls.reload, 0);
    assert.strictEqual(ctx.env.window.location.href, '/quiz/abc');
    const modal = ctx.getModal();
    assert.ok(modal, 'Modal must open in exam mode');
    assert.strictEqual(modal.title, 'Cần nộp bài trước khi thoát');
    assert.strictEqual(modal.subtitle, 'Chế độ thi yêu cầu nộp bài trước khi rời phòng thi');
    assert.strictEqual(modal.items[0].type, 'alert');
    assert.ok(modal.items.length >= 2, 'Summary items should be preserved');
    modal.onConfirm();
    assert.deepStrictEqual(ctx.calls.submitExam, [{ isReview: false, forceSubmit: true }]);
    assert.strictEqual(ctx.env.quizProgress.paused, false);
    assert.strictEqual(ctx.calls.reload, 0);
}

// 1b. Exam mode fallback when modal unavailable
{
    const ctxNo = makeEnv({ mode: 'exam', classes: ['minimal-mode'], modalAvailable: false, confirmResult: false });
    ctxNo.run();
    assert.strictEqual(ctxNo.calls.confirmMsgs.length, 1);
    assert.strictEqual(ctxNo.calls.submitExam.length, 0);
    assert.strictEqual(ctxNo.env.quizProgress.paused, false);
    assert.strictEqual(ctxNo.calls.destroyAntiCheat, 0);
    assert.strictEqual(ctxNo.calls.reload, 0);

    const ctxYes = makeEnv({ mode: 'exam', classes: ['minimal-mode'], modalAvailable: false, confirmResult: true });
    ctxYes.run();
    assert.strictEqual(ctxYes.calls.confirmMsgs.length, 1);
    assert.deepStrictEqual(ctxYes.calls.submitExam, [{ isReview: false, forceSubmit: true }]);
    assert.strictEqual(ctxYes.env.quizProgress.paused, false);
    assert.strictEqual(ctxYes.calls.reload, 0);
}

// 2. Completed quiz: cleans up and redirects to '/'
{
    const ctx = makeEnv({ mode: 'exam', classes: ['minimal-mode', 'quiz-completed'], fullscreen: true });
    ctx.run();
    assert.strictEqual(ctx.env.window.allowExamExitWithoutPrompt, true);
    assert.strictEqual(ctx.calls.destroyAntiCheat, 1);
    assert.strictEqual(ctx.calls.destroySessionUnique, 1);
    assert.strictEqual(ctx.calls.exitFullscreen, 1);
    assert.strictEqual(ctx.classSet.has('minimal-mode'), false);
    assert.strictEqual(ctx.classSet.has('quiz-completed'), false);
    assert.strictEqual(ctx.env.window.location.href, '/');
}

// 3. Duplicate tab conflict modal open: exits cleanly without submitting, pausing, or clearing main tab lock
{
    const ctx = makeEnv({ mode: 'exam', classes: ['minimal-mode'], conflictOpen: true, fullscreen: true });
    ctx.run();
    assert.strictEqual(ctx.env.window.allowExamExitWithoutPrompt, true);
    assert.strictEqual(ctx.calls.destroyAntiCheat, 1);
    assert.strictEqual(ctx.calls.clearHeartbeat, 1);
    assert.strictEqual(ctx.calls.broadcastClosed, 1);
    assert.strictEqual(ctx.env.window.examBroadcastChannel, null);
    assert.strictEqual(ctx.calls.closeConflict, 1);
    assert.strictEqual(ctx.calls.destroySessionUnique, 0);
    assert.strictEqual(ctx.calls.submitExam.length, 0);
    assert.strictEqual(ctx.env.quizProgress.paused, false);
    assert.strictEqual(ctx.env.window.location.href, '/');
}

// 4. Practice mode (not completed): allows pause and reload on confirm
{
    const ctx = makeEnv({ mode: 'practice', classes: ['minimal-mode'], fullscreen: false });
    ctx.run();
    const modal = ctx.getModal();
    assert.ok(modal, 'Modal must open in practice mode');
    assert.strictEqual(modal.title, 'Tạm dừng & thoát bài luyện tập');
    modal.onConfirm();
    assert.strictEqual(ctx.env.window.allowExamExitWithoutPrompt, true);
    assert.strictEqual(ctx.env.quizProgress.paused, true);
    assert.strictEqual(ctx.calls.savedLocal, 1);
    assert.strictEqual(ctx.calls.destroyAntiCheat, 1);
    assert.strictEqual(ctx.calls.destroySessionUnique, 1);
    assert.strictEqual(ctx.calls.reload, 1);
    assert.strictEqual(ctx.calls.submitExam.length, 0);
}

console.log('ALL_EXIT_MODE_TESTS_PASSED');
"""

    res = subprocess.run(
        ["node", "-e", node_test, json.dumps(exit_fn)],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ALL_EXIT_MODE_TESTS_PASSED" in res.stdout
