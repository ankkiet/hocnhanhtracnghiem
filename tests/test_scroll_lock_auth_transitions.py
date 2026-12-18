import re
import subprocess
from pathlib import Path


def test_stage_js_synced_and_has_unsmooth_lifecycle():
    static_stage = Path("static/scenes/stage.js")
    tpl_stage = Path("templates/scenes/stage.js")
    assert static_stage.exists() and tpl_stage.exists()

    s_text = static_stage.read_text(encoding="utf-8")
    t_text = tpl_stage.read_text(encoding="utf-8")
    assert s_text == t_text, "static/scenes/stage.js and templates/scenes/stage.js must be synced"

    assert "_lenisTick: null" in s_text
    assert "Stage.unsmooth = () =>" in s_text
    assert "gsap.ticker.remove(Stage._lenisTick)" in s_text
    assert "Stage.lenis.destroy()" in s_text
    assert "'is-smooth', 'lenis', 'lenis-smooth', 'lenis-stopped', 'lenis-scrolling'" in s_text


def test_landing_scenes_uses_unsmooth_and_watches_html_and_modals():
    static_ls = Path("static/scenes/landing-scenes.js")
    tpl_ls = Path("templates/scenes/landing-scenes.js")
    assert static_ls.exists() and tpl_ls.exists()

    s_text = static_ls.read_text(encoding="utf-8")
    t_text = tpl_ls.read_text(encoding="utf-8")
    assert s_text == t_text, "static/scenes/landing-scenes.js and templates/scenes/landing-scenes.js must be synced"

    assert ".lenis.stop(" not in s_text, "Must never call lenis.stop() which blocks wheel events"
    assert "window.Stage.unsmooth()" in s_text
    assert "hntn-is-auth-route" in s_text
    assert "legalInfoModal" in s_text
    assert "!auth.classList.contains('hidden')" in s_text
    assert "obs.observe(document.documentElement" in s_text
    assert "window.Stage.syncHomeScroll" in s_text
    assert "addEventListener('pageshow'" in s_text


def test_script_source_and_minified_synced_for_auth_scroll_fix():
    static_src = Path("static/js/script.source.js")
    tpl_src = Path("templates/script.source.js")
    static_min = Path("static/js/script.js")
    tpl_min = Path("templates/script.js")

    for p in (static_src, tpl_src, static_min, tpl_min):
        assert p.exists(), f"{p} must exist"

    src_text = static_src.read_text(encoding="utf-8")
    assert src_text == tpl_src.read_text(encoding="utf-8"), "script.source.js must be synced to templates/"
    min_text = static_min.read_text(encoding="utf-8")
    assert min_text == tpl_min.read_text(encoding="utf-8"), "script.js must be synced to templates/"

    assert "function ensureNativeScrollUnlocked()" in src_text
    assert "window.ensureNativeScrollUnlocked = ensureNativeScrollUnlocked;" in src_text
    assert "ensureNativeScrollUnlocked" in min_text

    # openAuthPage, checkAuthState, logout, startDemoQuiz must unlock native scroll
    for fn_pattern in (
        r"function openAuthPage\([\s\S]*?ensureNativeScrollUnlocked\(\)",
        r"function closeAuthPage\([\s\S]*?ensureNativeScrollUnlocked\(\)",
        r"function checkAuthState\([\s\S]*?ensureNativeScrollUnlocked\(\)",
        r"function logout\([\s\S]*?ensureNativeScrollUnlocked\(\)",
        r"function startDemoQuiz\([\s\S]*?ensureNativeScrollUnlocked\(\)",
    ):
        assert re.search(fn_pattern, src_text), f"Missing ensureNativeScrollUnlocked() in {fn_pattern}"

    # closeAuthPage restores landing only when !isExam && !authToken and clears route classes
    assert "if (!isExam && !authToken)" in src_text
    assert "'hntn-is-student-route'" in src_text

    # logout redirects protected routes to '/'
    assert "path === '/giao-vien' || path.startsWith('/giao-vien/') || path === '/lich-su' || path === '/admin' || path.startsWith('/ket-qua/')" in src_text


def test_index_html_cache_busters_updated():
    index_text = Path("templates/index.html").read_text(encoding="utf-8")
    assert '/script.js?v=20261218_unslop_missing_ui_v1' in index_text
    assert '/scenes/stage.js?v=20261210_scroll_fix_v1' in index_text
    assert '/scenes/landing-scenes.js?v=20261210_scroll_fix_v1' in index_text


def test_js_syntax_valid_and_stage_unsmooth_behavior():
    for js_file in (
        "static/scenes/stage.js",
        "static/scenes/landing-scenes.js",
        "static/js/script.source.js",
        "static/js/script.js",
    ):
        res = subprocess.run(["node", "--check", js_file], capture_output=True, text=True)
        assert res.returncode == 0, f"node --check failed for {js_file}: {res.stderr}"

    # Runtime verification of Stage.smooth() and Stage.unsmooth() with stubbed DOM/Lenis/gsap
    node_script = """
const fs = require('fs');
const vm = require('vm');

let destroyed = false;
let removedTick = false;
let wheelPrevented = true;
const tickerCallbacks = new Set();

function makeClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...cls) => cls.forEach(c => set.add(c)),
    remove: (...cls) => cls.forEach(c => set.delete(c)),
    contains: (c) => set.has(c),
    _set: set,
  };
}

const htmlEl = {
  classList: makeClassList(['js']),
  style: {
    overflow: '',
    removeProperty(k) { if (k === 'overflow') this.overflow = ''; }
  }
};

const sandbox = {
  console,
  window: null,
  document: {
    documentElement: htmlEl,
    querySelectorAll: () => [],
  },
  gsap: {
    registerPlugin: () => {},
    ticker: {
      add: (fn) => tickerCallbacks.add(fn),
      remove: (fn) => { removedTick = tickerCallbacks.delete(fn); },
      lagSmoothing: () => {},
    },
    matchMedia: () => ({ add: () => {} }),
    timeline: () => ({ duration: () => 1, to: () => {} }),
  },
  ScrollTrigger: { update: () => {}, refresh: () => {} },
  Lenis: class {
    constructor() { this.isStopped = false; }
    on() {}
    raf() {}
    stop() { this.isStopped = true; wheelPrevented = true; }
    destroy() { destroyed = true; wheelPrevented = false; }
  },
};
sandbox.window = sandbox;
sandbox.window.matchMedia = () => ({ matches: false });
sandbox.window.addEventListener = () => {};

vm.runInNewContext(fs.readFileSync('static/scenes/stage.js', 'utf8'), sandbox);
sandbox.Stage.smooth({ lerp: 0.12 });
if (!sandbox.Stage.lenis || !htmlEl.classList.contains('is-smooth') || tickerCallbacks.size !== 1) {
  throw new Error('Stage.smooth failed to initialize Lenis and ticker');
}

htmlEl.classList.add('lenis', 'lenis-stopped');
htmlEl.style.overflow = 'clip';
sandbox.Stage.unsmooth();

if (sandbox.Stage.lenis !== null) throw new Error('Stage.lenis should be null after unsmooth');
if (!destroyed || !removedTick || wheelPrevented) throw new Error('Lenis or ticker was not cleaned up');
if (htmlEl.classList.contains('is-smooth') || htmlEl.classList.contains('lenis-stopped')) {
  throw new Error('Lenis classes were not removed from html');
}
if (htmlEl.style.overflow !== '') throw new Error('html overflow was not cleared');
console.log('STAGE_UNSMOOTH_OK');
"""
    res = subprocess.run(["node", "-e", node_script], capture_output=True, text=True)
    assert res.returncode == 0, f"Node runtime verification failed: {res.stderr}"
    assert "STAGE_UNSMOOTH_OK" in res.stdout
