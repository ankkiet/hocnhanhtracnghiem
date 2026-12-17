import json
import os
import subprocess

from app.config.settings import settings


BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _run_node_worker_harness(script_body: str) -> dict:
    """Chạy kịch bản kiểm thử ESM trên Node.js cho templates/_worker.js."""
    worker_path = os.path.join(settings.TEMPLATES_DIR, "_worker.js").replace("\\", "/")
    harness = f"""
import worker from 'file:///{worker_path}';

const cacheStore = new Map();
globalThis.caches = {{
  default: {{
    async match(req) {{
      const k = typeof req === 'string' ? req : req.url;
      const entry = cacheStore.get(k);
      if (!entry) return undefined;
      return new Response(entry.body, {{ status: entry.status, statusText: entry.statusText, headers: new Headers(entry.headers) }});
    }},
    async put(req, res) {{
      const k = typeof req === 'string' ? req : req.url;
      const text = await res.clone().text();
      cacheStore.set(k, {{
        status: res.status,
        statusText: res.statusText,
        headers: Array.from(res.headers.entries()),
        body: text
      }});
    }},
    async delete(req) {{
      const k = typeof req === 'string' ? req : req.url;
      return cacheStore.delete(k);
    }}
  }}
}};

class MockHTMLRewriter {{
  constructor() {{ this.handlers = []; }}
  on(selector, handler) {{ this.handlers.push({{ selector, handler }}); return this; }}
  transform(response) {{
    let title = 'HocNhanhTN';
    for (const h of this.handlers) {{
      if (h.selector === 'title' && typeof h.handler.element === 'function') {{
        h.handler.element({{ setInnerContent(v) {{ title = v; }} }});
      }}
    }}
    return new Response(`<html><title>${{title}}</title></html>`, {{
      status: response.status,
      headers: new Headers({{ 'content-type': 'text/html; charset=utf-8' }})
    }});
  }}
}}
globalThis.HTMLRewriter = MockHTMLRewriter;

const backendCalls = [];
let quizFetchCount = 0;
let retryAttemptCount = 0;

globalThis.fetch = async (input, init = {{}}) => {{
  const reqObj = input instanceof Request ? input : new Request(input, init);
  const url = reqObj.url;
  backendCalls.push({{ url, method: reqObj.method }});

  if (url.includes('/api/get_quiz/QUIZ1')) {{
    quizFetchCount += 1;
    return new Response(JSON.stringify({{
      status: 'success',
      title: `Đề thi Toán v${{quizFetchCount}}`,
      data: [{{ question: '1+1=?', options: ['1', '2'], correct_answer: 'B' }}],
      time_limit: 45
    }}), {{ status: 200, headers: {{ 'Content-Type': 'application/json' }} }});
  }}

  if (url.includes('/api/get_quiz/NET_ERR') || url.includes('/api/student/submit_exam')) {{
    throw new TypeError('Simulated network outage');
  }}

  if (url.includes('/api/get_quiz/QUIZ_RETRY')) {{
    retryAttemptCount += 1;
    if (retryAttemptCount === 1) {{
      return new Response('Service Unavailable', {{ status: 503 }});
    }}
    return new Response(JSON.stringify({{ status: 'success', title: 'Recovered', data: [] }}), {{
      status: 200,
      headers: {{ 'Content-Type': 'application/json' }}
    }});
  }}

  if (url.includes('/api/leaderboard/QUIZ1')) {{
    return new Response(JSON.stringify({{ status: 'success', data: [{{ student_name: 'An', score: 10 }}] }}), {{
      status: 200,
      headers: {{ 'Content-Type': 'application/json' }}
    }});
  }}

  if (url.includes('/api/save_quiz')) {{
    return new Response(JSON.stringify({{ status: 'success', quiz_id: 'QUIZ1' }}), {{
      status: 200,
      headers: {{ 'Content-Type': 'application/json' }}
    }});
  }}

  return new Response(JSON.stringify({{ status: 'ok' }}), {{
    status: 200,
    headers: {{ 'Content-Type': 'application/json' }}
  }});
}};

const pendingPromises = [];
const env = {{
  ASSETS: {{
    async fetch(req) {{
      return new Response('<html><title>Default</title></html>', {{
        status: 200,
        headers: {{ 'Content-Type': 'text/html; charset=utf-8' }}
      }});
    }}
  }}
}};
const ctx = {{
  waitUntil(p) {{ pendingPromises.push(Promise.resolve(p)); }}
}};
async function flushWaitUntil() {{
  while (pendingPromises.length > 0) {{
    const p = pendingPromises.shift();
    await p;
  }}
}}

{script_body}
"""
    res = subprocess.run(
        ["node", "--input-type=module", "-e", harness],
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert res.returncode == 0, f"Node harness failed:\nSTDOUT: {res.stdout}\nSTDERR: {res.stderr}"
    return json.loads(res.stdout.strip())


def test_worker_and_pages_function_syntax():
    """Kiểm tra cú pháp hợp lệ cho cả templates/_worker.js và functions/[[path]].js."""
    worker_path = os.path.join(settings.TEMPLATES_DIR, "_worker.js")
    pages_fn_path = os.path.join(BASE_DIR, "functions", "[[path]].js")

    for target in (worker_path, pages_fn_path):
        assert os.path.exists(target), f"Thiếu file {target}"
        res = subprocess.run(["node", "-c", target], capture_output=True, text=True)
        assert res.returncode == 0, f"Lỗi cú pháp tại {target}: {res.stderr}"


def test_worker_human_vs_bot_html_and_edge_cache_behavior():
    """Kiểm tra toàn bộ luồng Edge Cache, Bot OG meta, Bypass giáo viên, Purge và Retry 503."""
    output = _run_node_worker_harness("""
    // 1. Người dùng thật mở /thi/QUIZ1 -> 0 lần gọi backend
    const humanRes = await worker.fetch(
      new Request('https://hocnhanhtn.online/thi/QUIZ1', {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0' }
      }),
      env,
      ctx
    );
    await flushWaitUntil();
    const humanHtml = await humanRes.text();
    const callsAfterHuman = backendCalls.length;

    // 2. Học sinh gọi GET /api/get_quiz/QUIZ1 lần 1 (MISS) và lần 2 (HIT dù khác _t)
    const stuRes1 = await worker.fetch(
      new Request('https://hocnhanhtn.online/api/get_quiz/QUIZ1?teacher_token=&_t=111'),
      env,
      ctx
    );
    await flushWaitUntil();
    const stuBody1 = await stuRes1.json();

    const stuRes2 = await worker.fetch(
      new Request('https://hocnhanhtn.online/api/get_quiz/QUIZ1?teacher_token=&_t=222'),
      env,
      ctx
    );
    await flushWaitUntil();
    const stuBody2 = await stuRes2.json();
    const quizCallsAfterStudentHit = quizFetchCount;

    // 3. Bot mạng xã hội mở /thi/QUIZ1 -> tận dụng Edge Cache (không gọi lại backend) & gắn title đề thi
    const botRes = await worker.fetch(
      new Request('https://hocnhanhtn.online/thi/QUIZ1', {
        headers: { 'User-Agent': 'facebookexternalhit/1.1' }
      }),
      env,
      ctx
    );
    await flushWaitUntil();
    const botHtml = await botRes.text();
    const quizCallsAfterBot = quizFetchCount;

    // 4. Giáo viên có teacher_token -> BYPASS cache, gọi thẳng backend
    const teacherRes = await worker.fetch(
      new Request('https://hocnhanhtn.online/api/get_quiz/QUIZ1?teacher_token=secret123&_t=333'),
      env,
      ctx
    );
    await flushWaitUntil();
    const quizCallsAfterTeacher = quizFetchCount;

    // 5. Giáo viên lưu đề POST /api/save_quiz -> purge cache Edge, học sinh gọi lại phải MISS và nhận v mới
    const saveRes = await worker.fetch(
      new Request('https://hocnhanhtn.online/api/save_quiz', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ quiz_id: 'QUIZ1', title: 'Đề mới' })
      }),
      env,
      ctx
    );
    await flushWaitUntil();

    const stuRes3 = await worker.fetch(
      new Request('https://hocnhanhtn.online/api/get_quiz/QUIZ1'),
      env,
      ctx
    );
    await flushWaitUntil();
    const stuBody3 = await stuRes3.json();

    // 6. Bảng xếp hạng /api/leaderboard/QUIZ1 -> MISS rồi HIT
    const lbRes1 = await worker.fetch(new Request('https://hocnhanhtn.online/api/leaderboard/QUIZ1'), env, ctx);
    await flushWaitUntil();
    const lbRes2 = await worker.fetch(new Request('https://hocnhanhtn.online/api/leaderboard/QUIZ1'), env, ctx);
    await flushWaitUntil();

    // 7. Retry khi backend trả 503 ở lần đầu
    const retryRes = await worker.fetch(new Request('https://hocnhanhtn.online/api/get_quiz/QUIZ_RETRY'), env, ctx);
    await flushWaitUntil();
    const retryBody = await retryRes.json();

    // 8. Lỗi mạng ở nhánh BYPASS (giáo viên) và POST submit_exam phải trả JSON 503 gọn gàng
    const bypassErrRes = await worker.fetch(
      new Request('https://hocnhanhtn.online/api/get_quiz/NET_ERR?teacher_token=tok123'),
      env,
      ctx
    );
    const bypassErrBody = await bypassErrRes.json();

    const submitErrRes = await worker.fetch(
      new Request('https://hocnhanhtn.online/api/student/submit_exam', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ quiz_id: 'QUIZ1', answers: {} })
      }),
      env,
      ctx
    );
    const submitErrBody = await submitErrRes.json();

    console.log(JSON.stringify({
      humanStatus: humanRes.status,
      humanHtml,
      callsAfterHuman,
      stuCache1: stuRes1.headers.get('X-Edge-Cache'),
      stuCache2: stuRes2.headers.get('X-Edge-Cache'),
      stuTitle1: stuBody1.title,
      stuTitle2: stuBody2.title,
      quizCallsAfterStudentHit,
      botHtml,
      quizCallsAfterBot,
      teacherCache: teacherRes.headers.get('X-Edge-Cache'),
      quizCallsAfterTeacher,
      saveStatus: saveRes.status,
      stuCache3: stuRes3.headers.get('X-Edge-Cache'),
      stuTitle3: stuBody3.title,
      lbCache1: lbRes1.headers.get('X-Edge-Cache'),
      lbCache2: lbRes2.headers.get('X-Edge-Cache'),
      retryStatus: retryRes.status,
      retryTitle: retryBody.title,
      retryAttemptCount,
      bypassErrStatus: bypassErrRes.status,
      bypassErrCache: bypassErrRes.headers.get('X-Edge-Cache'),
      bypassErrStatusField: bypassErrBody.status,
      submitErrStatus: submitErrRes.status,
      submitErrCache: submitErrRes.headers.get('X-Edge-Cache'),
      submitErrStatusField: submitErrBody.status
    }));
    """)

    assert output["humanStatus"] == 200
    assert output["callsAfterHuman"] == 0, "Người dùng thật không được gọi backend khi tải HTML trang đề thi"
    assert output["stuCache1"] == "MISS"
    assert output["stuCache2"] == "HIT"
    assert output["stuTitle1"] == output["stuTitle2"] == "Đề thi Toán v1"
    assert output["quizCallsAfterStudentHit"] == 1
    assert "Đề thi Toán v1 - HocNhanhTN" in output["botHtml"]
    assert output["quizCallsAfterBot"] == 1, "Bot nên tái sử dụng dữ liệu đang có trong Edge Cache"
    assert output["teacherCache"] == "BYPASS"
    assert output["quizCallsAfterTeacher"] == 2
    assert output["saveStatus"] == 200
    assert output["stuCache3"] == "MISS"
    assert output["stuTitle3"] == "Đề thi Toán v3"
    assert output["lbCache1"] == "MISS"
    assert output["lbCache2"] == "HIT"
    assert output["retryStatus"] == 200
    assert output["retryTitle"] == "Recovered"
    assert output["retryAttemptCount"] == 2
    assert output["bypassErrStatus"] == 503
    assert output["bypassErrCache"] == "ERROR"
    assert output["bypassErrStatusField"] == "error"
    assert output["submitErrStatus"] == 503
    assert output["submitErrCache"] == "ERROR"
    assert output["submitErrStatusField"] == "error"


def test_frontend_edge_routing_retry_jitter_and_sync():
    """Kiểm tra frontend script.source.js đã có Edge routing, fetchWithRetry, jitter và đồng bộ 4 file."""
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

    assert src_code == tpl_src_code, "static/js/script.source.js và templates/script.source.js phải đồng bộ 100%"
    assert min_code == tpl_min_code, "static/js/script.js và templates/script.js phải đồng bộ 100%"
    assert "currentHost.includes('hocnhanhtn.online') || currentHost.includes('pages.dev')" in src_code
    assert "async function fetchWithRetry(" in src_code
    assert "function buildQuizApiUrl(" in src_code
    assert "window._autoSubmitScheduled" in src_code
    assert "Math.floor(Math.random() * 2500)" in src_code

    for js_file in (static_src, static_min):
        res = subprocess.run(["node", "-c", js_file], capture_output=True, text=True)
        assert res.returncode == 0, f"Lỗi cú pháp tại {js_file}: {res.stderr}"
