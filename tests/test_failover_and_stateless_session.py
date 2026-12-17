import json
import os
import subprocess

import pytest
from fastapi import HTTPException

from app.config.settings import settings
from core.state import EXAM_SESSIONS
from services.exam_session_service import exam_session_service


BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def test_worker_failover_primary_to_backup_on_get_and_post_json():
    """Kiểm tra templates/_worker.js tự failover sang BACKUP_BACKEND_HOST cho GET/POST JSON, không failover cho 403 hoặc stateful task."""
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

const callLog = [];
globalThis.fetch = async (input, init = {{}}) => {{
  const reqObj = input instanceof Request ? input : new Request(input, init);
  const url = reqObj.url;
  const method = reqObj.method;
  let bodyStr = '';
  if (method !== 'GET' && method !== 'HEAD') {{
    try {{ bodyStr = await reqObj.clone().text(); }} catch (e) {{}}
  }}
  callLog.push({{ url, method, bodyStr }});

  if (url.startsWith('https://primary.koyeb.app/api/get_quiz/Q_FO')) {{
    return new Response('Primary Overloaded', {{ status: 503 }});
  }}
  if (url.startsWith('https://backup-asia.a.run.app/api/get_quiz/Q_FO')) {{
    return new Response(JSON.stringify({{ status: 'success', title: 'Đề từ Cloud Run Backup', data: [] }}), {{
      status: 200,
      headers: {{ 'Content-Type': 'application/json' }}
    }});
  }}

  if (url.startsWith('https://primary.koyeb.app/api/student/submit_exam')) {{
    throw new TypeError('Primary network timeout');
  }}
  if (url.startsWith('https://backup-asia.a.run.app/api/student/submit_exam')) {{
    const parsed = bodyStr ? JSON.parse(bodyStr) : {{}};
    return new Response(JSON.stringify({{ status: 'success', score: 9.5, echoed_quiz: parsed.quiz_id }}), {{
      status: 200,
      headers: {{ 'Content-Type': 'application/json' }}
    }});
  }}

  if (url.startsWith('https://primary.koyeb.app/api/get_quiz/Q_403')) {{
    return new Response(JSON.stringify({{ detail: 'Đề thi đã bị khóa' }}), {{
      status: 403,
      headers: {{ 'Content-Type': 'application/json' }}
    }});
  }}

  if (url.startsWith('https://primary.koyeb.app/api/task_status/task_abc')) {{
    return new Response('Task temporarily unavailable', {{ status: 503 }});
  }}

  return new Response('Unexpected URL: ' + url, {{ status: 500 }});
}};

const pending = [];
const env = {{
  PRIMARY_BACKEND_HOST: 'primary.koyeb.app',
  BACKUP_BACKEND_HOST: 'https://backup-asia.a.run.app/',
  ASSETS: {{ async fetch() {{ return new Response('<html></html>', {{ status: 200 }}); }} }}
}};
const ctx = {{ waitUntil(p) {{ pending.push(Promise.resolve(p)); }} }};
async function flush() {{ while (pending.length) await pending.shift(); }}

// 1. GET /api/get_quiz/Q_FO -> primary 503 -> failover sang backup -> cache Edge -> lần 2 HIT
const qRes1 = await worker.fetch(new Request('https://hocnhanhtn.online/api/get_quiz/Q_FO'), env, ctx);
await flush();
const qBody1 = await qRes1.json();

const qRes2 = await worker.fetch(new Request('https://hocnhanhtn.online/api/get_quiz/Q_FO'), env, ctx);
await flush();
const qBody2 = await qRes2.json();

// 2. POST /api/student/submit_exam -> primary lỗi mạng -> failover sang backup giữ nguyên JSON body
const subRes = await worker.fetch(new Request('https://hocnhanhtn.online/api/student/submit_exam', {{
  method: 'POST',
  headers: {{ 'Content-Type': 'application/json' }},
  body: JSON.stringify({{ quiz_id: 'Q_FO', answers: {{ '0': 'A' }} }})
}}), env, ctx);
const subBody = await subRes.json();

// 3. GET /api/get_quiz/Q_403 -> primary 403 -> KHÔNG failover
const q403Res = await worker.fetch(new Request('https://hocnhanhtn.online/api/get_quiz/Q_403'), env, ctx);

// 4. GET /api/task_status/task_abc -> primary 503 -> KHÔNG failover sang backup
const taskRes = await worker.fetch(new Request('https://hocnhanhtn.online/api/task_status/task_abc'), env, ctx);

const backupCallsFor403OrTask = callLog.filter(
  c => c.url.includes('backup-asia.a.run.app') && (c.url.includes('Q_403') || c.url.includes('task_abc'))
).length;

console.log(JSON.stringify({{
  qStatus1: qRes1.status,
  qOrigin1: qRes1.headers.get('X-Backend-Origin'),
  qCache1: qRes1.headers.get('X-Edge-Cache'),
  qTitle1: qBody1.title,
  qCache2: qRes2.headers.get('X-Edge-Cache'),
  qTitle2: qBody2.title,
  subStatus: subRes.status,
  subOrigin: subRes.headers.get('X-Backend-Origin'),
  subScore: subBody.score,
  subEchoedQuiz: subBody.echoed_quiz,
  q403Status: q403Res.status,
  q403Origin: q403Res.headers.get('X-Backend-Origin'),
  taskStatus: taskRes.status,
  taskOrigin: taskRes.headers.get('X-Backend-Origin'),
  backupCallsFor403OrTask
}}));
"""
    res = subprocess.run(
        ["node", "--input-type=module", "-e", harness],
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert res.returncode == 0, f"Node failover harness failed:\nSTDOUT: {res.stdout}\nSTDERR: {res.stderr}"
    out = json.loads(res.stdout.strip())

    assert out["qStatus1"] == 200
    assert out["qOrigin1"] == "backup"
    assert out["qCache1"] == "MISS"
    assert out["qTitle1"] == "Đề từ Cloud Run Backup"
    assert out["qCache2"] == "HIT"
    assert out["qTitle2"] == "Đề từ Cloud Run Backup"
    assert out["subStatus"] == 200
    assert out["subOrigin"] == "backup"
    assert out["subScore"] == 9.5
    assert out["subEchoedQuiz"] == "Q_FO"
    assert out["q403Status"] == 403
    assert out["q403Origin"] == "primary"
    assert out["taskStatus"] == 503
    assert out["taskOrigin"] == "primary"
    assert out["backupCallsFor403OrTask"] == 0


def test_stateless_hmac_session_works_across_servers_and_blocks_tampering():
    """Phiên thi tạo trên máy chủ A (Koyeb) xác thực thành công trên máy chủ B (Cloud Run) và chặn giả mạo."""
    EXAM_SESSIONS.clear()
    session_info = exam_session_service.start_session("Q1", "An", time_limit_minutes=15)
    session_id = session_info["session_id"]
    assert session_id.startswith("sess_")

    # Giả lập request nộp bài rơi sang máy chủ dự phòng không chung RAM
    EXAM_SESSIONS.clear()
    res = exam_session_service.verify_and_complete_session(session_id, "Q1", student_name="An")
    assert res["valid"] is True
    assert res["server_verified"] is True

    # Nộp lại lần 2 trên chính máy chủ dự phòng phải bị chặn Anti-Replay 400
    with pytest.raises(HTTPException) as replay_exc:
        exam_session_service.verify_and_complete_session(session_id, "Q1", student_name="An")
    assert replay_exc.value.status_code == 400

    # Sai mã đề khi chưa có trong RAM -> bị chặn 400
    EXAM_SESSIONS.clear()
    with pytest.raises(HTTPException) as wrong_quiz_exc:
        exam_session_service.verify_and_complete_session(session_id, "Q_KHAC", student_name="An")
    assert wrong_quiz_exc.value.status_code == 400

    # Giả mạo started_at trong session_id -> bị chặn 400
    parts = session_id.split(".")
    tampered_id = f"{parts[0]}.{int(parts[1]) + 3600}.{parts[2]}.{parts[3]}"
    with pytest.raises(HTTPException) as tampered_exc:
        exam_session_service.verify_and_complete_session(tampered_id, "Q1", student_name="An")
    assert tampered_exc.value.status_code == 400

    EXAM_SESSIONS.clear()


def test_dockerfile_multistage_and_dockerignore_lean():
    """Kiểm tra Dockerfile đa tầng tối ưu dung lượng (<0.5 GB Artifact Registry) và .dockerignore sạch."""
    dockerfile_path = os.path.join(BASE_DIR, "Dockerfile")
    dockerignore_path = os.path.join(BASE_DIR, ".dockerignore")

    with open(dockerfile_path, "r", encoding="utf-8") as f:
        df_content = f.read()
    with open(dockerignore_path, "r", encoding="utf-8") as f:
        di_content = f.read()

    assert "AS builder" in df_content
    assert "AS runtime" in df_content
    runtime_section = df_content.split("AS runtime", 1)[1]
    assert "build-essential" not in runtime_section
    assert "gcc" not in runtime_section
    assert "USER appuser" in runtime_section
    assert "PORT:-8000" in runtime_section

    for ignored_pattern in (".venv*", ".edge_*", "*firebase-adminsdk*.json", "backup_bgd_feature/", "tests/"):
        assert ignored_pattern in di_content
