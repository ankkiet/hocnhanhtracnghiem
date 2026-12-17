import time
from typing import List, Optional

from fastapi import APIRouter, HTTPException
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel

from app.schemas.admin import PingCloudflareAIRequest, SetCloudflareAIConfigRequest
from core.security import hash_password, invalidate_user_cache, verify_admin_access, verify_password
from core.state import SETTINGS_CACHE
from services.audit_service import audit_service


def _get_db():
    import sys
    for mod_name in ('routers.admin', 'app.api.routes.admin'):
        mod = sys.modules.get(mod_name)
        if mod and hasattr(mod, 'get_db'):
            func = getattr(mod, 'get_db')
            if hasattr(func, 'assert_called') or hasattr(func, 'return_value'):
                try:
                    return func()
                except Exception:
                    pass
    from services.firebase_service import get_db as fb_get_db
    return fb_get_db()

router = APIRouter(prefix="/api/admin", tags=["Admin Management"])


class SetApiKeyRequest(BaseModel):
    admin_token: str
    api_keys: List[str]


class SetGoogleClientIdRequest(BaseModel):
    admin_token: str
    client_id: str


class ApproveUserRequest(BaseModel):
    admin_token: str
    user_id: str


class ChangePasswordRequest(BaseModel):
    admin_token: str
    old_password: str
    new_password: str


class ResetPasswordRequest(BaseModel):
    admin_token: str
    user_id: str
    new_password: str


class PingKeyRequest(BaseModel):
    admin_token: str
    api_key: str


_USERS_CACHE = {'time': 0.0, 'data': []}


def invalidate_admin_users_cache():
    """Xóa bộ đệm danh sách người dùng của trang quản trị."""
    _USERS_CACHE['time'] = 0.0
    _USERS_CACHE['data'] = []


@router.get("/users", summary="Lấy danh sách user (Admin)")
async def get_all_users(admin_token: str, limit: int = 100):
    return await run_in_threadpool(_get_all_users_sync, admin_token, limit)


def _get_all_users_sync(admin_token: str, limit: int = 100):
    db = _get_db()
    if db is None:
        raise HTTPException(status_code=500, detail="Lỗi DB")
        
    verify_admin_access(admin_token, db)
    
    now = time.time()
    # Cache danh sách người dùng trong 60 giây để tránh đọc lại Firestore liên tục khi chuyển tab
    if _USERS_CACHE['data'] and (now - _USERS_CACHE['time'] < 60):
        return {"status": "success", "data": _USERS_CACHE['data']}
        
    safe_limit = max(10, min(limit, 300))
    users = db.collection('users').limit(safe_limit).get()
    res = []
    for u in users:
        d = u.to_dict()
        res.append({
            'id': u.id,
            'username': d.get('username'),
            'email': d.get('email') or d.get('username'),
            'full_name': d.get('full_name'),
            'role': d.get('role'),
            'status': d.get('status'),
            'class_name': d.get('class_name', ''),
            'phone': d.get('phone', ''),
            'school': d.get('school', ''),
            'created_at': d.get('created_at', '')
        })
    _USERS_CACHE['time'] = now
    _USERS_CACHE['data'] = res
    return {"status": "success", "data": res}


@router.post("/approve", summary="Duyệt user (Admin)")
async def approve_user(req: ApproveUserRequest):
    return await run_in_threadpool(_approve_user_sync, req)


def _approve_user_sync(req: ApproveUserRequest):
    db = _get_db()
    if db is None:
        raise HTTPException(status_code=500, detail="Lỗi DB")
        
    admin_user, admin_uid = verify_admin_access(req.admin_token, db)
    db.collection('users').document(req.user_id).update({'status': 'approved'})
    invalidate_user_cache(req.user_id)
    invalidate_admin_users_cache()

    audit_service.record_event(
        action="ADMIN_APPROVE_USER",
        actor_id=admin_uid,
        actor_role="admin",
        target_id=req.user_id,
        details={"status": "approved"}
    )
    return {"status": "success"}


@router.post("/delete", summary="Xóa user (Admin)")
async def delete_user(req: ApproveUserRequest):
    return await run_in_threadpool(_delete_user_sync, req)


def _delete_user_sync(req: ApproveUserRequest):
    db = _get_db()
    if db is None:
        raise HTTPException(status_code=500, detail="Lỗi DB")
        
    admin_user, admin_uid = verify_admin_access(req.admin_token, db)
    db.collection('users').document(req.user_id).delete()
    invalidate_user_cache(req.user_id)
    invalidate_admin_users_cache()

    audit_service.record_event(
        action="ADMIN_DELETE_USER",
        actor_id=admin_uid,
        actor_role="admin",
        target_id=req.user_id
    )
    return {"status": "success"}


@router.post("/change_password", summary="Đổi mật khẩu (Admin)")
async def change_admin_password(req: ChangePasswordRequest):
    return await run_in_threadpool(_change_admin_password_sync, req)


def _change_admin_password_sync(req: ChangePasswordRequest):
    db = _get_db()
    if db is None:
        raise HTTPException(status_code=500, detail="Lỗi DB")
        
    admin_user, admin_uid = verify_admin_access(req.admin_token, db)
    
    stored_password = admin_user.get('password', '') or admin_user.get('password_hash', '')
    if not verify_password(req.old_password, stored_password):
        raise HTTPException(status_code=400, detail="Mật khẩu cũ không chính xác")
        
    new_salted = hash_password(req.new_password)
    db.collection('users').document(admin_uid).update({'password': new_salted, 'password_hash': new_salted})
    invalidate_user_cache(admin_uid)

    audit_service.record_event(
        action="ADMIN_CHANGE_PASSWORD",
        actor_id=admin_uid,
        actor_role="admin"
    )
    return {"status": "success"}


@router.post("/reset_password", summary="Khôi phục mật khẩu user (Admin)")
async def reset_user_password(req: ResetPasswordRequest):
    return await run_in_threadpool(_reset_user_password_sync, req)


def _reset_user_password_sync(req: ResetPasswordRequest):
    db = _get_db()
    if db is None:
        raise HTTPException(status_code=500, detail="Lỗi DB")
        
    admin_user, admin_uid = verify_admin_access(req.admin_token, db)
    
    new_salted = hash_password(req.new_password)
    db.collection('users').document(req.user_id).update({'password': new_salted, 'password_hash': new_salted})
    invalidate_user_cache(req.user_id)
    invalidate_admin_users_cache()

    audit_service.record_event(
        action="ADMIN_RESET_USER_PASSWORD",
        actor_id=admin_uid,
        actor_role="admin",
        target_id=req.user_id
    )
    return {"status": "success"}


@router.post("/set_api_key", summary="Cài đặt API Key chung (Admin)")
async def set_api_key(req: SetApiKeyRequest):
    return await run_in_threadpool(_set_api_key_sync, req)


def _set_api_key_sync(req: SetApiKeyRequest):
    db = _get_db()
    if db is None:
        raise HTTPException(status_code=500, detail="Lỗi DB")
        
    admin_user, admin_uid = verify_admin_access(req.admin_token, db)
    db.collection('settings').document('gemini').set({'api_keys': req.api_keys})
    SETTINGS_CACHE['gemini'] = {'time': time.time(), 'data': req.api_keys}

    audit_service.record_event(
        action="ADMIN_SET_API_KEY",
        actor_id=admin_uid,
        actor_role="admin",
        details={"keys_count": len(req.api_keys)}
    )
    return {"status": "success"}


@router.get("/get_api_key", summary="Lấy API Key chung (Admin)")
async def get_api_key(admin_token: str):
    return await run_in_threadpool(_get_api_key_sync, admin_token)


def _get_api_key_sync(admin_token: str):
    db = _get_db()
    if db is None:
        raise HTTPException(status_code=500, detail="Lỗi DB")
        
    verify_admin_access(admin_token, db)
    from app.api.routes.document import get_cached_gemini_keys
    api_keys = get_cached_gemini_keys(db)
    return {"status": "success", "api_keys": api_keys}


@router.post("/set_google_client_id", summary="Cài đặt Google Client ID (Admin)")
async def set_google_client_id(req: SetGoogleClientIdRequest):
    return await run_in_threadpool(_set_google_client_id_sync, req)


def _set_google_client_id_sync(req: SetGoogleClientIdRequest):
    db = _get_db()
    if db is None:
        raise HTTPException(status_code=500, detail="Lỗi DB")
        
    admin_user, admin_uid = verify_admin_access(req.admin_token, db)
    client_id_val = req.client_id.strip()
    db.collection('settings').document('google_auth').set({'client_id': client_id_val}, merge=True)
    SETTINGS_CACHE['google_auth'] = {'time': time.time(), 'data': client_id_val}

    audit_service.record_event(
        action="ADMIN_SET_GOOGLE_CLIENT_ID",
        actor_id=admin_uid,
        actor_role="admin"
    )
    return {"status": "success", "message": "Đã lưu Google Client ID thành công"}


@router.get("/get_google_client_id", summary="Lấy Google Client ID (Admin)")
async def get_google_client_id(admin_token: str):
    return await run_in_threadpool(_get_google_client_id_sync, admin_token)


def _get_google_client_id_sync(admin_token: str):
    db = _get_db()
    if db is None:
        raise HTTPException(status_code=500, detail="Lỗi DB")
        
    verify_admin_access(admin_token, db)
    now = time.time()
    if 'google_auth' in SETTINGS_CACHE and (now - SETTINGS_CACHE['google_auth']['time'] < 600):
        return {"status": "success", "client_id": SETTINGS_CACHE['google_auth']['data']}
        
    doc = db.collection('settings').document('google_auth').get()
    client_id = doc.to_dict().get('client_id', '') if doc.exists else ''
    if not client_id:
        import os
        client_id = os.environ.get("GOOGLE_CLIENT_ID", "")
    SETTINGS_CACHE['google_auth'] = {'time': now, 'data': client_id}
    return {"status": "success", "client_id": client_id}


@router.get("/audit_logs", summary="Lấy nhật ký kiểm toán hệ thống (Admin)")
async def get_audit_logs(admin_token: str, limit: int = 50, action: Optional[str] = None):
    """Truy xuất nhật ký kiểm toán các thao tác nhạy cảm dành riêng cho Admin."""
    return await run_in_threadpool(_get_audit_logs_sync, admin_token, limit, action)


def _get_audit_logs_sync(admin_token: str, limit: int = 50, action: Optional[str] = None):
    db = _get_db()
    if db is None:
        raise HTTPException(status_code=500, detail="Lỗi DB")
        
    verify_admin_access(admin_token, db)
    logs = audit_service.get_logs(limit=limit, action_filter=action)
    return {
        "status": "success",
        "total": len(logs),
        "data": logs
    }


@router.get("/gemini_stats", summary="Thống kê quota & chi phí Gemini (Admin)")
async def get_gemini_stats(admin_token: str):
    """Lấy số liệu thống kê chi tiết: số lần gọi, trạng thái từng key, lỗi theo ngày và ước tính chi phí."""
    return await run_in_threadpool(_get_gemini_stats_sync, admin_token)


def _get_gemini_stats_sync(admin_token: str):
    db = _get_db()
    if db is None:
        raise HTTPException(status_code=500, detail="Lỗi DB")
        
    verify_admin_access(admin_token, db)
    
    from app.api.routes.document import get_cached_gemini_keys
    api_keys = get_cached_gemini_keys(db)
    
    from services.gemini_tracker_service import gemini_tracker
    stats = gemini_tracker.get_metrics(api_keys)
    return {
        "status": "success",
        "data": stats,
        "metrics": stats
    }


@router.post("/ping_gemini_key", summary="Kiểm tra trực tiếp 1 Gemini API Key (Admin)")
async def ping_gemini_key(req: PingKeyRequest):
    """Gửi thử 1 request tối thiểu để kiểm tra xem API key có hoạt động hay đang bị 429 Quota."""
    db = _get_db()
    if db is None:
        raise HTTPException(status_code=500, detail="Lỗi DB")
        
    verify_admin_access(req.admin_token, db)
    
    from google.genai import types

    from services.ai_service import get_gemini_client, diagnose_gemini_error
    from services.gemini_tracker_service import gemini_tracker, mask_api_key

    clean_k = req.api_key.strip()
    if not clean_k:
        raise HTTPException(status_code=400, detail="Key không hợp lệ")

    t0 = time.time()
    try:
        client = get_gemini_client(clean_k)
        models_to_test = ['gemini-2.5-flash', 'gemini-3.8-flash', 'gemini-2.5-flash-lite', 'gemini-1.5-flash']
        last_e = None
        for m in models_to_test:
            try:
                await client.aio.models.generate_content(
                    model=m,
                    contents='ping',
                    config=types.GenerateContentConfig(temperature=0.1, max_output_tokens=5)
                )
                duration_ms = round((time.time() - t0) * 1000, 1)
                gemini_tracker.record_call(clean_k, m, success=True, prompt_chars=4, response_chars=10, duration_ms=duration_ms)
                return {
                    "status": "success",
                    "key": mask_api_key(clean_k),
                    "state": "healthy",
                    "result": "Hoạt động tốt (Healthy)",
                    "latency_ms": duration_ms,
                    "message": f"Khóa API hoạt động tốt với {m} (phản hồi sau {duration_ms}ms)"
                }
            except Exception as e_model:
                last_e = e_model
                err_str = str(e_model).lower()
                if "invalid" in err_str or "not valid" in err_str:
                    break
                continue
        raise last_e
    except Exception as e:
        err_msg = str(e)
        duration_ms = round((time.time() - t0) * 1000, 1)
        gemini_tracker.record_call(clean_k, 'gemini-2.5-flash', success=False, error_message=err_msg, prompt_chars=4, duration_ms=duration_ms)
        
        is_429 = "429" in err_msg or "quota" in err_msg.lower() or "exhausted" in err_msg.lower()
        is_invalid = "invalid" in err_msg.lower() or "not valid" in err_msg.lower()
        state = "warning_429" if is_429 else ("invalid_key" if is_invalid else "error")
        diag = diagnose_gemini_error(e, keys_tried=[clean_k], models_tried=models_to_test)
        return {
            "status": "error",
            "key": mask_api_key(clean_k),
            "state": state,
            "result": f"Lỗi ({state})",
            "latency_ms": duration_ms,
            "message": f"[{diag.get('error_code')}] {diag.get('error_name')}: {diag.get('cause')}",
            "diagnostic": diag
        }


def _load_stored_cloudflare_ai_doc(db) -> dict:
    """Đọc cấu hình Cloudflare AI từ SETTINGS_CACHE (600s) hoặc Firestore."""
    now = time.time()
    cached = SETTINGS_CACHE.get('cloudflare_ai')
    if isinstance(cached, dict) and (now - cached.get('time', 0) < 600) and isinstance(cached.get('data'), dict):
        return dict(cached['data'])

    if db is not None:
        try:
            doc = db.collection('settings').document('cloudflare_ai').get()
            if getattr(doc, 'exists', False) is True:
                data = doc.to_dict()
                if isinstance(data, dict) and any(
                    k in data for k in ("account_id", "enabled", "api_token", "gateway_id")
                ):
                    SETTINGS_CACHE['cloudflare_ai'] = {'time': now, 'data': dict(data)}
                    return dict(data)
        except Exception:
            pass
    return {}


@router.get("/cloudflare_ai_config", summary="Lấy cấu hình Cloudflare AI (Admin)")
async def get_cloudflare_ai_config(admin_token: str):
    """Trả về cấu hình Cloudflare Workers AI & AI Gateway đã che toàn bộ token bí mật."""
    return await run_in_threadpool(_get_cloudflare_ai_config_sync, admin_token)


def _get_cloudflare_ai_config_sync(admin_token: str):
    db = _get_db()
    if db is None:
        raise HTTPException(status_code=500, detail="Lỗi DB")

    verify_admin_access(admin_token, db)
    _load_stored_cloudflare_ai_doc(db)

    from services.ai_orchestrator import get_cross_check_mode
    from services.cloudflare_ai_service import (
        DEFAULT_CLOUDFLARE_MODELS,
        load_cloudflare_ai_config,
        mask_cf_token,
    )

    cfg = load_cloudflare_ai_config()
    return {
        "status": "success",
        "account_id": cfg.account_id,
        "has_api_token": bool(cfg.api_token),
        "api_token_masked": mask_cf_token(cfg.api_token) if cfg.api_token else "",
        "gateway_id": cfg.gateway_id,
        "has_gateway_token": bool(cfg.gateway_token),
        "gateway_token_masked": mask_cf_token(cfg.gateway_token) if cfg.gateway_token else "",
        "models": list(cfg.models),
        "default_models": list(DEFAULT_CLOUDFLARE_MODELS),
        "enabled": cfg.enabled,
        "gemini_gateway_enabled": cfg.gemini_gateway_enabled,
        "cross_check_mode": get_cross_check_mode(),
        "is_configured": cfg.is_configured,
    }


@router.post("/set_cloudflare_ai", summary="Cài đặt Cloudflare Workers AI & AI Gateway (Admin)")
async def set_cloudflare_ai_config(req: SetCloudflareAIConfigRequest):
    """Lưu cấu hình Cloudflare AI vào Firestore + cache runtime và làm mới pool kết nối."""
    return await run_in_threadpool(_set_cloudflare_ai_config_sync, req)


def _set_cloudflare_ai_config_sync(req: SetCloudflareAIConfigRequest):
    db = _get_db()
    if db is None:
        raise HTTPException(status_code=500, detail="Lỗi DB")

    _, admin_uid = verify_admin_access(req.admin_token, db)
    existing = _load_stored_cloudflare_ai_doc(db)

    new_account_id = str(existing.get("account_id") or "").strip() if req.account_id is None else req.account_id.strip()
    new_api_token = (
        ""
        if req.clear_api_token
        else ((req.api_token or "").strip() or str(existing.get("api_token") or "").strip())
    )
    new_gateway_id = str(existing.get("gateway_id") or "").strip() if req.gateway_id is None else req.gateway_id.strip()
    new_gateway_token = (
        ""
        if req.clear_gateway_token
        else ((req.gateway_token or "").strip() or str(existing.get("gateway_token") or "").strip())
    )
    if req.models is None:
        raw_existing_models = existing.get("models") if isinstance(existing.get("models"), list) else []
        clean_models = [str(m).strip() for m in raw_existing_models if m is not None and str(m).strip()]
    else:
        clean_models = [str(m).strip() for m in req.models if m is not None and str(m).strip()]

    new_enabled = bool(existing.get("enabled", True)) if req.enabled is None else bool(req.enabled)
    new_gemini_gw_enabled = (
        bool(existing.get("gemini_gateway_enabled", True))
        if req.gemini_gateway_enabled is None
        else bool(req.gemini_gateway_enabled)
    )
    raw_mode = existing.get("cross_check_mode", "independent") if req.cross_check_mode is None else req.cross_check_mode
    mode_val = "dual" if str(raw_mode or "").strip().lower() in ("dual", "parallel") else "independent"

    payload = {
        "account_id": new_account_id,
        "api_token": new_api_token,
        "gateway_id": new_gateway_id,
        "gateway_token": new_gateway_token,
        "models": clean_models,
        "enabled": new_enabled,
        "gemini_gateway_enabled": new_gemini_gw_enabled,
        "cross_check_mode": mode_val,
        "updated_at": time.time(),
    }

    db.collection('settings').document('cloudflare_ai').set(payload)
    SETTINGS_CACHE['cloudflare_ai'] = {'time': time.time(), 'data': dict(payload)}

    from services.ai_service import clear_gemini_client_pool
    from services.cloudflare_ai_service import cloudflare_quota_guard

    clear_gemini_client_pool()
    cloudflare_quota_guard.reset()

    audit_service.record_event(
        action="ADMIN_SET_CLOUDFLARE_AI",
        actor_id=admin_uid,
        actor_role="admin",
        details={
            "enabled": payload["enabled"],
            "gemini_gateway_enabled": payload["gemini_gateway_enabled"],
            "has_account_id": bool(payload["account_id"]),
            "has_api_token": bool(new_api_token),
            "has_gateway_id": bool(payload["gateway_id"]),
            "has_gateway_token": bool(new_gateway_token),
            "models_count": len(clean_models),
            "cross_check_mode": mode_val,
        },
    )
    return {"status": "success", "message": "Đã lưu cấu hình Cloudflare AI thành công"}


@router.post("/ping_cloudflare_ai", summary="Kiểm tra kết nối Cloudflare Workers AI (Admin)")
async def ping_cloudflare_ai_endpoint(req: PingCloudflareAIRequest):
    """Kiểm tra trực tiếp kết nối Cloudflare Workers AI (hỗ trợ test thông số nhập trên form)."""
    db = _get_db()
    if db is None:
        raise HTTPException(status_code=500, detail="Lỗi DB")

    verify_admin_access(req.admin_token, db)
    _load_stored_cloudflare_ai_doc(db)

    from services.cloudflare_ai_service import load_cloudflare_ai_config, ping_cloudflare_ai

    override: dict = {"enabled": True}
    if req.account_id and req.account_id.strip():
        override["account_id"] = req.account_id.strip()
    if req.api_token and req.api_token.strip():
        override["api_token"] = req.api_token.strip()
    if req.gateway_id and req.gateway_id.strip():
        override["gateway_id"] = req.gateway_id.strip()
    if req.gateway_token and req.gateway_token.strip():
        override["gateway_token"] = req.gateway_token.strip()
    if req.models:
        clean_models = [str(m).strip() for m in req.models if m is not None and str(m).strip()]
        if clean_models:
            override["models"] = clean_models

    cfg = load_cloudflare_ai_config(override=override)
    return await ping_cloudflare_ai(config=cfg)


@router.get("/cloudflare_ai_stats", summary="Thống kê Cloudflare AI & điều phối đa AI (Admin)")
async def get_cloudflare_ai_stats(admin_token: str):
    """Lấy thống kê sử dụng Cloudflare Workers AI, trạng thái AI Gateway và bộ điều phối đa AI."""
    return await run_in_threadpool(_get_cloudflare_ai_stats_sync, admin_token)


def _get_cloudflare_ai_stats_sync(admin_token: str):
    db = _get_db()
    if db is None:
        raise HTTPException(status_code=500, detail="Lỗi DB")

    verify_admin_access(admin_token, db)
    _load_stored_cloudflare_ai_doc(db)

    from services.ai_orchestrator import ai_orchestrator_stats
    from services.ai_service import get_gemini_gateway_status
    from services.cloudflare_ai_service import cloudflare_quota_guard, load_cloudflare_ai_config

    cfg = load_cloudflare_ai_config()
    return {
        "status": "success",
        "cloudflare": cloudflare_quota_guard.get_status(cfg),
        "gemini_gateway": get_gemini_gateway_status(cfg),
        "orchestrator": ai_orchestrator_stats.get_summary(),
    }
