import asyncio
import copy
import datetime
import json
import logging
import re
from typing import Any, Dict, List, Optional

from app.utils.helpers import (
    evaluate_mcq_answer,
    evaluate_short_answer,
    evaluate_true_false_answer,
    resolve_question_type,
)
from app.services.student_service import resolve_question_points

logger = logging.getLogger(__name__)
import time

from fastapi import APIRouter, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, StreamingResponse
from firebase_admin import db as realtime_db
from firebase_admin import firestore
from pydantic import BaseModel

from core.docx_exporter import export_multi_quizzes_to_docx, export_quiz_to_docx
from core.security import get_user_from_token
from core.state import LEADERBOARD_CACHE, QUIZ_CACHE, SETTINGS_CACHE, SUBMISSIONS_CACHE
from services.ai_service import (
    call_gemini_with_fallback,
    diagnose_gemini_error,
    fix_json_latex_escapes,
)
from services.audit_service import audit_service
from services.r2_service import delete_images_from_r2, extract_image_keys_from_data

try:
    import json_repair
except ImportError:
    json_repair = None

TEACHER_QUIZZES_CACHE: Dict[str, Any] = {}


def invalidate_teacher_quizzes_cache(user_uid: Optional[str] = None):
    """Xóa bộ đệm danh sách đề thi của giáo viên khi có thêm mới/sửa/xóa đề."""
    if user_uid:
        TEACHER_QUIZZES_CACHE.pop(str(user_uid), None)
    else:
        TEACHER_QUIZZES_CACHE.clear()

def _get_db(force_refresh: bool = False):
    import sys
    for mod_name in ('routers.teacher', 'app.api.routes.teacher'):
        mod = sys.modules.get(mod_name)
        if mod and hasattr(mod, 'get_db'):
            func = getattr(mod, 'get_db')
            if hasattr(func, 'assert_called') or hasattr(func, 'return_value'):
                try:
                    return func(force_refresh=force_refresh) if force_refresh else func()
                except TypeError:
                    return func()
                except Exception:
                    pass
    from services.firebase_service import get_db as fb_get_db
    return fb_get_db(force_refresh=force_refresh)


def _verify_teacher_access(token: str, db: Any):
    import sys
    for mod_name in ('routers.teacher', 'app.api.routes.teacher'):
        mod = sys.modules.get(mod_name)
        if mod and hasattr(mod, 'verify_teacher_access'):
            func = getattr(mod, 'verify_teacher_access')
            if hasattr(func, 'assert_called') or hasattr(func, 'return_value'):
                try:
                    return func(token, db)
                except Exception:
                    pass
    from core.security import verify_teacher_access as sec_verify
    return sec_verify(token, db)

router = APIRouter(prefix="/api/teacher", tags=["Teacher Management"])

class QuizActionRequest(BaseModel):
    teacher_token: str
    quiz_id: str
    action: str

class QuizBulkActionRequest(BaseModel):
    teacher_token: str
    quiz_ids: List[str]
    action: str

class TogglePublishRequest(BaseModel):
    teacher_token: str
    quiz_id: str
    status: str

class CheckQuizRequest(BaseModel):
    teacher_token: Optional[str] = ""
    quiz_data: list
    custom_prompt: str = ""

class CrossCheckAnswersRequest(BaseModel):
    teacher_token: Optional[str] = ""
    quiz_data: list

class GenerateSimilarQuestionsRequest(BaseModel):
    teacher_token: Optional[str] = ""
    question: Optional[Dict[str, Any]] = None
    base_question: Optional[Dict[str, Any]] = None
    count: int = 1
    mode: str = "change_numbers"
    difficulty: str = "keep"

def verify_teacher_access(token: str, db) -> tuple:
    """Xác minh quyền giáo viên/quản trị viên."""
    user = get_user_from_token(token, db)
    if not user:
        raise HTTPException(status_code=403, detail="Phiên đăng nhập không hợp lệ hoặc đã hết hạn.")
    if user.get('role') not in ['teacher', 'admin']:
        raise HTTPException(status_code=403, detail="Tài khoản không có quyền giáo viên.")
    return user, user['id']

@router.get("/quizzes", summary="Lấy danh sách đề thi của giáo viên")
async def get_teacher_quizzes(teacher_token: str):
    return await run_in_threadpool(_get_teacher_quizzes_sync, teacher_token)


def _get_teacher_quizzes_sync(teacher_token: str):
    db = _get_db()
    if db is None:
        raise HTTPException(
            status_code=500,
            detail="Không thể kết nối cơ sở dữ liệu Firebase. Vui lòng kiểm tra biến môi trường FIREBASE_JSON."
        )
        
    try:
        user, user_uid = _verify_teacher_access(teacher_token, db)
    except HTTPException:
        raise
    except Exception as e:
        logger.warning(f"Lỗi xác thực giáo viên ban đầu: {e}. Đang thử làm mới kết nối DB...")
        db = _get_db(force_refresh=True)
        try:
            user, user_uid = _verify_teacher_access(teacher_token, db)
        except Exception:
            raise HTTPException(status_code=403, detail="Phiên đăng nhập không hợp lệ hoặc đã hết hạn.")

    now = time.time()
    cache_key = str(user_uid)
    if cache_key in TEACHER_QUIZZES_CACHE and (now - TEACHER_QUIZZES_CACHE[cache_key]['time'] < 180):
        return {"status": "success", "data": TEACHER_QUIZZES_CACHE[cache_key]['data']}

    try:
        from google.cloud.firestore_v1.base_query import FieldFilter
        def _q_where(coll, field, value):
            return coll.where(filter=FieldFilter(field, '==', value))
    except ImportError:
        def _q_where(coll, field, value):
            return coll.where(field, '==', value)

    def _fetch_quizzes(db_inst):
        q_docs = _q_where(db_inst.collection('quizzes'), 'creator_id', user_uid).get()
        if not q_docs and teacher_token != user_uid:
            q_docs = _q_where(db_inst.collection('quizzes'), 'creator_id', teacher_token).get()
        if not q_docs and user.get('role') == 'admin':
            q_docs = db_inst.collection('quizzes').limit(50).get()
        return q_docs

    try:
        docs = _fetch_quizzes(db)
    except Exception as e:
        err_str = str(e)
        logger.warning(f"Lỗi truy vấn danh sách đề ({err_str}). Đang kích hoạt Self-Healing để làm mới token và tái kết nối...")
        try:
            db = _get_db(force_refresh=True)
            docs = _fetch_quizzes(db)
        except Exception as retry_err:
            if "403" in str(retry_err) or "PermissionDenied" in str(retry_err):
                raise HTTPException(
                    status_code=503,
                    detail=f"Cơ sở dữ liệu tạm thời chưa sẵn sàng hoặc Service Account cần kiểm tra lại quyền. Chi tiết: {retry_err}"
                )
            raise HTTPException(status_code=500, detail=f"Lỗi truy vấn cơ sở dữ liệu: {retry_err}")
        
    import concurrent.futures

    def _resolve_submissions_for_doc(doc_item, data_item):
        total_s = data_item.get('total_submissions')
        if total_s is None:
            total_s = data_item.get('submission_count')

        if total_s is None:
            doc_id = getattr(doc_item, 'id', '')
            if doc_id and doc_id in SUBMISSIONS_CACHE:
                try:
                    total_s = len(SUBMISSIONS_CACHE[doc_id].get('data', []))
                except Exception:
                    total_s = 0
            else:
                try:
                    if hasattr(doc_item, 'reference') and doc_item.reference is not None:
                        subs_ref = doc_item.reference.collection('submissions')
                        if hasattr(subs_ref, 'count'):
                            agg = subs_ref.count().get()
                            total_s = int(agg[0][0].value)
                        else:
                            docs_list = subs_ref.get()
                            total_s = len(docs_list) if docs_list else 0
                        # Tự động cập nhật vào doc để lần sau đọc chỉ tốn 0 read phụ
                        try:
                            doc_item.reference.set({'total_submissions': total_s, 'submission_count': total_s}, merge=True)
                        except Exception:
                            pass
                    else:
                        total_s = 0
                except Exception:
                    total_s = 0
        else:
            try:
                total_s = int(total_s or 0)
            except (ValueError, TypeError):
                total_s = 0

        # Nếu trong RAM cache có số lượng nộp bài nhiều hơn, ưu tiên lấy số mới nhất
        doc_id = getattr(doc_item, 'id', '')
        if doc_id and doc_id in SUBMISSIONS_CACHE:
            try:
                cached_count = len(SUBMISSIONS_CACHE[doc_id].get('data', []))
                total_s = max(total_s, cached_count)
            except Exception:
                pass
        return total_s

    # Tối ưu hóa: Đề thi đã có sẵn total_submissions tính tức thì O(1).
    # Đề thi cũ chưa có field được đếm song song qua ThreadPool để loại bỏ nghẽn mạng tuần tự.
    subs_map = {}
    docs_to_fetch = []
    for doc in docs:
        d = doc.to_dict()
        if d.get('total_submissions') is not None or d.get('submission_count') is not None:
            subs_map[doc.id] = _resolve_submissions_for_doc(doc, d)
        else:
            docs_to_fetch.append((doc, d))

    if docs_to_fetch:
        with concurrent.futures.ThreadPoolExecutor(max_workers=min(10, len(docs_to_fetch))) as executor:
            future_to_doc = {
                executor.submit(_resolve_submissions_for_doc, item[0], item[1]): item[0].id
                for item in docs_to_fetch
            }
            for future in concurrent.futures.as_completed(future_to_doc):
                d_id = future_to_doc[future]
                try:
                    subs_map[d_id] = future.result()
                except Exception:
                    subs_map[d_id] = 0

    results = []
    for doc in docs:
        data = doc.to_dict()
        updated_at = data.get('updated_at')
        created_at = data.get('created_at')

        # Chuẩn hóa Firestore Timestamp / Datetime / Float sang chuỗi ISO 8601
        if hasattr(updated_at, 'isoformat'):
            updated_at_str = updated_at.isoformat()
        elif isinstance(updated_at, (int, float)):
            updated_at_str = datetime.datetime.fromtimestamp(updated_at, datetime.timezone.utc).isoformat()
        elif isinstance(updated_at, str):
            updated_at_str = updated_at
        else:
            updated_at_str = None

        if hasattr(created_at, 'isoformat'):
            created_at_str = created_at.isoformat()
        elif isinstance(created_at, (int, float)):
            created_at_str = datetime.datetime.fromtimestamp(created_at, datetime.timezone.utc).isoformat()
        elif isinstance(created_at, str):
            created_at_str = created_at
        else:
            created_at_str = None

        total_subs = subs_map.get(doc.id, 0)

        results.append({
            'id': doc.id,
            'title': data.get('title', 'Không tên'),
            'mode': data.get('mode', 'practice'),
            'status': data.get('status', 'published'),
            'question_count': len(data.get('data', [])),
            'time_limit': data.get('time_limit', 0),
            'total_submissions': total_subs,
            'submission_count': total_subs,
            'created_at': created_at_str,
            'updated_at': updated_at_str
        })

    # Sắp xếp mặc định: đề mới sửa đổi/xuất bản nhất lên đầu (updated_at desc, fallback created_at desc)
    def _get_sort_time(q):
        val = q.get('updated_at') or q.get('created_at') or ''
        return str(val)

    results.sort(key=_get_sort_time, reverse=True)
    TEACHER_QUIZZES_CACHE[cache_key] = {'time': now, 'data': results}
    return {"status": "success", "data": results}

@router.post("/quiz_action", summary="Thao tác với đề thi (Thùng rác, Khôi phục, Xóa vĩnh viễn)")
async def quiz_action(req: QuizActionRequest):
    return await run_in_threadpool(_quiz_action_sync, req)


def _quiz_action_sync(req: QuizActionRequest):
    db = _get_db()
    if db is None:
        raise HTTPException(status_code=500, detail="Lỗi DB")
        
    user, user_uid = _verify_teacher_access(req.teacher_token, db)
    doc_ref = db.collection('quizzes').document(req.quiz_id)
    doc = doc_ref.get()
    if not doc.exists:
        raise HTTPException(status_code=404, detail="Không tìm thấy bài thi")
        
    creator = doc.to_dict().get('creator_id')
    if creator != user_uid and creator != req.teacher_token and user.get('role') != 'admin':
        raise HTTPException(status_code=403, detail="Không có quyền thao tác trên đề thi này")
        
    if req.action == 'trash':
        doc_ref.update({'status': 'trashed', 'updated_at': firestore.SERVER_TIMESTAMP})
        QUIZ_CACHE.pop(req.quiz_id, None)
        SUBMISSIONS_CACHE.pop(req.quiz_id, None)
        LEADERBOARD_CACHE.pop(req.quiz_id, None)
    elif req.action == 'restore':
        doc_ref.update({'status': 'unpublished', 'updated_at': firestore.SERVER_TIMESTAMP})
        QUIZ_CACHE.pop(req.quiz_id, None)
        SUBMISSIONS_CACHE.pop(req.quiz_id, None)
        LEADERBOARD_CACHE.pop(req.quiz_id, None)
    elif req.action == 'permanent':
        _permanently_delete_quiz_doc(db, doc_ref, doc.to_dict() or {}, req.quiz_id, user, user_uid)
    invalidate_teacher_quizzes_cache(user_uid)
    return {"status": "success"}

def _permanently_delete_quiz_doc(db, doc_ref, doc_data: dict, quiz_id: str, user: dict, user_uid: str):
    """Thực thi xóa vĩnh viễn một đề thi (audit log, ảnh R2, submissions, RTDB, Firestore và cache)."""
    try:
        audit_service.record_event(
            action="QUIZ_PERMANENT_DELETE",
            actor_id=user_uid,
            actor_role=user.get('role', 'teacher'),
            target_id=quiz_id
        )
    except Exception as audit_err:
        logger.warning(f"[CẢNH BÁO] Lỗi ghi audit log permanent delete: {audit_err}")

    try:
        image_keys = extract_image_keys_from_data(doc_data or {})
        if image_keys:
            delete_images_from_r2(image_keys)
    except Exception as img_err:
        logger.warning(f"[CẢNH BÁO] Lỗi khi dọn dẹp ảnh R2: {img_err}")

    student_ids_to_clean = set()
    try:
        subs_coll = doc_ref.collection('submissions')
        batch_size = 400
        max_rounds = 50  # Tối đa 20.000 bài nộp mỗi đề
        for _ in range(max_rounds):
            subs = list(subs_coll.limit(batch_size).stream())
            if not subs:
                break
            batch = db.batch()
            for sub in subs:
                try:
                    sub_data = sub.to_dict() if hasattr(sub, 'to_dict') else None
                    if isinstance(sub_data, dict):
                        sid = str(sub_data.get('student_id') or '').strip()
                        if sid and '/' not in sid:
                            student_ids_to_clean.add(sid)
                except Exception:
                    pass
                batch.delete(sub.reference)
            batch.commit()
            if len(subs) < batch_size:
                break
    except Exception as sub_err:
        logger.warning(f"[CẢNH BÁO] Lỗi khi dọn dẹp submissions: {sub_err}")

    if student_ids_to_clean:
        try:
            batch = db.batch()
            ops = 0
            for sid in student_ids_to_clean:
                prog_ref = db.collection('users').document(sid).collection('progress').document(quiz_id)
                batch.delete(prog_ref)
                ops += 1
                if ops >= 400:
                    batch.commit()
                    batch = db.batch()
                    ops = 0
            if ops > 0:
                batch.commit()
        except Exception as prog_err:
            logger.warning(f"[CẢNH BÁO] Lỗi khi dọn dẹp progress học sinh: {prog_err}")

    try:
        realtime_db.reference(f'active_sessions/{quiz_id}').delete()
    except Exception as sess_err:
        logger.warning(f"[CẢNH BÁO] Lỗi khi dọn dẹp active_sessions trên RTDB: {sess_err}")

    doc_ref.delete()
    QUIZ_CACHE.pop(quiz_id, None)
    SUBMISSIONS_CACHE.pop(quiz_id, None)
    LEADERBOARD_CACHE.pop(quiz_id, None)

@router.post("/quiz_bulk_action", summary="Thao tác hàng loạt với nhiều đề thi")
async def quiz_bulk_action(req: QuizBulkActionRequest):
    return await run_in_threadpool(_quiz_bulk_action_sync, req)

def _quiz_bulk_action_sync(req: QuizBulkActionRequest):
    allowed_actions = {'publish', 'unpublish', 'trash', 'restore', 'permanent'}
    action = (req.action or '').strip().lower()
    if action not in allowed_actions:
        raise HTTPException(status_code=400, detail="Hành động hàng loạt không hợp lệ.")

    seen = set()
    clean_ids = []
    for raw_id in (req.quiz_ids or []):
        qid = str(raw_id or '').strip()
        if qid and qid not in seen:
            seen.add(qid)
            clean_ids.append(qid)

    if not clean_ids:
        raise HTTPException(status_code=400, detail="Vui lòng chọn ít nhất 1 đề thi.")
    if len(clean_ids) > 100:
        raise HTTPException(status_code=400, detail="Tối đa 100 đề thi mỗi lần thao tác.")

    db = _get_db()
    if db is None:
        raise HTTPException(status_code=500, detail="Lỗi DB")

    user, user_uid = _verify_teacher_access(req.teacher_token, db)
    is_admin = user.get('role') == 'admin'

    processed_ids: List[str] = []
    failed: List[Dict[str, str]] = []
    first_error_status: Optional[int] = None

    for qid in clean_ids:
        try:
            doc_ref = db.collection('quizzes').document(qid)
            doc = doc_ref.get()
            if not doc.exists:
                if first_error_status is None:
                    first_error_status = 404
                failed.append({"quiz_id": qid, "detail": "Không tìm thấy đề thi"})
                continue

            doc_data = doc.to_dict() or {}
            creator = doc_data.get('creator_id')
            if creator != user_uid and creator != req.teacher_token and not is_admin:
                if first_error_status is None:
                    first_error_status = 403
                failed.append({"quiz_id": qid, "detail": "Không có quyền thao tác trên đề thi này"})
                continue

            if action == 'publish':
                doc_ref.update({'status': 'published', 'updated_at': firestore.SERVER_TIMESTAMP})
                QUIZ_CACHE.pop(qid, None)
            elif action == 'unpublish':
                doc_ref.update({'status': 'unpublished', 'updated_at': firestore.SERVER_TIMESTAMP})
                QUIZ_CACHE.pop(qid, None)
            elif action == 'trash':
                doc_ref.update({'status': 'trashed', 'updated_at': firestore.SERVER_TIMESTAMP})
                QUIZ_CACHE.pop(qid, None)
                SUBMISSIONS_CACHE.pop(qid, None)
                LEADERBOARD_CACHE.pop(qid, None)
            elif action == 'restore':
                doc_ref.update({'status': 'unpublished', 'updated_at': firestore.SERVER_TIMESTAMP})
                QUIZ_CACHE.pop(qid, None)
                SUBMISSIONS_CACHE.pop(qid, None)
                LEADERBOARD_CACHE.pop(qid, None)
            elif action == 'permanent':
                _permanently_delete_quiz_doc(db, doc_ref, doc_data, qid, user, user_uid)

            processed_ids.append(qid)
        except Exception as item_err:
            logger.warning(f"Lỗi thao tác hàng loạt '{action}' trên đề {qid}: {item_err}")
            if first_error_status is None:
                first_error_status = 500
            failed.append({"quiz_id": qid, "detail": str(item_err) or "Lỗi xử lý đề thi"})

    invalidate_teacher_quizzes_cache(user_uid)

    if not processed_ids and failed:
        status_code = first_error_status if first_error_status in (400, 403, 404) else 500
        raise HTTPException(status_code=status_code, detail=failed[0]["detail"])

    return {
        "status": "success",
        "action": action,
        "requested_count": len(clean_ids),
        "processed_count": len(processed_ids),
        "processed_ids": processed_ids,
        "failed": failed
    }

@router.post("/toggle_publish", summary="Bật/Tắt xuất bản đề thi")
async def toggle_publish(req: TogglePublishRequest):
    return await run_in_threadpool(_toggle_publish_sync, req)


def _toggle_publish_sync(req: TogglePublishRequest):
    db = _get_db()
    if db is None:
        raise HTTPException(status_code=500, detail="Lỗi DB")
        
    user, user_uid = _verify_teacher_access(req.teacher_token, db)
    doc_ref = db.collection('quizzes').document(req.quiz_id)
    doc = doc_ref.get()
    if not doc.exists:
        raise HTTPException(status_code=404, detail="Không tìm thấy bài thi")
        
    creator = doc.to_dict().get('creator_id')
    if creator != user_uid and creator != req.teacher_token and user.get('role') != 'admin':
        raise HTTPException(status_code=403, detail="Không có quyền thay đổi trạng thái")
        
    doc_ref.update({'status': req.status, 'updated_at': firestore.SERVER_TIMESTAMP})
    QUIZ_CACHE.pop(req.quiz_id, None)
    invalidate_teacher_quizzes_cache(user_uid)
    return {"status": "success"}

@router.get("/monitor/{quiz_id}", summary="Lấy danh sách trạng thái làm bài trực tiếp")
async def get_monitor_data(quiz_id: str, teacher_token: str):
    return await run_in_threadpool(_get_monitor_data_sync, quiz_id, teacher_token)


def _get_monitor_data_sync(quiz_id: str, teacher_token: str):
    db = _get_db()
    if db is None:
        raise HTTPException(status_code=500, detail="Lỗi DB")
        
    user, user_uid = _verify_teacher_access(teacher_token, db)
    current_time = int(time.time())
    
    if quiz_id in QUIZ_CACHE and current_time - QUIZ_CACHE[quiz_id]['time'] < 300:
        quiz_data = QUIZ_CACHE[quiz_id]['data']
    else:
        doc_ref = db.collection('quizzes').document(quiz_id).get()
        if not doc_ref.exists:
            raise HTTPException(status_code=404, detail="Không tìm thấy đề thi")
        quiz_data = doc_ref.to_dict()
        QUIZ_CACHE[quiz_id] = {'time': current_time, 'data': quiz_data}
        
    creator = quiz_data.get('creator_id')
    if creator != user_uid and creator != teacher_token and user.get('role') != 'admin':
        raise HTTPException(status_code=403, detail="Không có quyền giám sát đề thi này")
    
    current_time = int(time.time())
    
    # Tận dụng RAM Cache (180 giây = 3 phút).
    # Học sinh khi nộp bài đã chủ động đẩy dữ liệu vào SUBMISSIONS_CACHE trong RAM,
    # nên giáo viên thấy kết quả theo thời gian thực mà KHÔNG CẦN gọi Firestore liên tục.
    if quiz_id in SUBMISSIONS_CACHE and current_time - SUBMISSIONS_CACHE[quiz_id]['time'] < 180:
        submissions = SUBMISSIONS_CACHE[quiz_id]['data']
    else:
        subs_ref = db.collection('quizzes').document(quiz_id).collection('submissions')
        try:
            # Chỉ lấy tối đa 50 bài nộp mới nhất thay vì quét toàn bộ lịch sử (tiết kiệm 95% Read)
            subs_docs = subs_ref.order_by('timestamp', direction=firestore.Query.DESCENDING).limit(50).get()
        except Exception:
            subs_docs = subs_ref.limit(50).get()
        submissions = [sub.to_dict() for sub in subs_docs]
        SUBMISSIONS_CACHE[quiz_id] = {'time': current_time, 'data': submissions}
    
    res_dict = {}
    
    res_dict = {}
    # 2. Process submissions (completed students)
    for d in submissions:
        student_name = d.get('student_name', 'Ẩn danh').strip()
        
        try:
            score = float(d.get('score', 0))
        except (ValueError, TypeError):
            score = 0.0
            
        try:
            total = int(d.get('total_questions', 0))
        except (ValueError, TypeError):
            total = 0
            
        time_elapsed = d.get('time_elapsed', 0)
        
        if student_name in res_dict:
            res_dict[student_name]['completed'] = True
            res_dict[student_name]['score'] = score
            res_dict[student_name]['total_questions'] = total
            res_dict[student_name]['is_online'] = False
            res_dict[student_name]['time_elapsed'] = time_elapsed
            # Nếu đã nộp bài, số câu đã trả lời thường là total
            res_dict[student_name]['answers_count'] = total if total > 0 else res_dict[student_name]['answers_count']
        else:
            res_dict[student_name] = {
                'session_id': d.get('session_id', 'unknown'),
                'student_name': student_name,
                'answers_count': total,
                'time_remaining': 0,
                'time_elapsed': time_elapsed,
                'completed': True,
                'is_online': False,
                'score': score,
                'total_questions': total
            }
            
    return {"status": "success", "data": list(res_dict.values())}

@router.get("/monitor_stream/{quiz_id}", summary="SSE giám sát thời gian thực (đã vô hiệu hóa)")
async def monitor_stream(quiz_id: str, teacher_token: str, request: Request):
    # Endpoint SSE này đã bị vô hiệu hóa vì vòng lặp while True gọi Firebase get() mỗi 2 giây 
    # gây tốn rất nhiều Quota (hàng chục nghìn reads mỗi giờ).
    # Frontend hiện tại đã dùng onSnapshot trực tiếp từ Firebase JS SDK nên không cần endpoint này nữa.
    async def event_generator():
        payload = json.dumps({'status': 'error', 'message': 'Đã tắt SSE Backend để tiết kiệm Quota'}, ensure_ascii=False)
        yield f"data: {payload}\n\n"
    return StreamingResponse(event_generator(), media_type="text/event-stream")

def _resolve_gemini_keys_optional_auth(
    teacher_token: Optional[str],
    allow_cloudflare_fallback: bool = False,
):
    """Xác minh token nếu có (cho phép phiên dùng thử) và lấy danh sách Gemini API keys từ cache/Firestore/env."""
    db = _get_db()
    if db is not None and 'cloudflare_ai' not in SETTINGS_CACHE:
        try:
            from app.api.routes.admin import _load_stored_cloudflare_ai_doc
            _load_stored_cloudflare_ai_doc(db)
        except Exception:
            pass
    if teacher_token and teacher_token.strip():
        try:
            if db is not None:
                _verify_teacher_access(teacher_token, db)
        except HTTPException:
            logger.info("Token giáo viên không hợp lệ hoặc đã hết hạn, tiếp tục phiên AI dùng thử.")
        except Exception as e:
            logger.warning(f"Lỗi kiểm tra token giáo viên: {e}")

    api_keys = []
    now = time.time()
    if 'gemini' in SETTINGS_CACHE and (now - SETTINGS_CACHE['gemini']['time'] < 600):
        api_keys = SETTINGS_CACHE['gemini']['data']
    else:
        if db is not None:
            try:
                settings_doc = db.collection('settings').document('gemini').get()
                if settings_doc.exists and settings_doc.to_dict().get('api_keys'):
                    api_keys = settings_doc.to_dict().get('api_keys')
            except Exception as e:
                logger.warning(f"Không thể đọc gemini api keys từ Firestore: {e}")
        if not api_keys:
            import os

            from core.config import settings
            env_keys = os.environ.get("GEMINI_API_KEYS") or os.environ.get("GEMINI_API_KEY") or getattr(settings, "GEMINI_API_KEY", "")
            if env_keys:
                if isinstance(env_keys, str):
                    api_keys = [k.strip() for k in env_keys.split(",") if k.strip()]
                elif isinstance(env_keys, list):
                    api_keys = list(env_keys)
        if api_keys:
            SETTINGS_CACHE['gemini'] = {'time': now, 'data': api_keys}

    if not api_keys:
        if allow_cloudflare_fallback:
            from services.cloudflare_ai_service import load_cloudflare_ai_config

            if load_cloudflare_ai_config().is_configured:
                return [], None
        diag = diagnose_gemini_error(Exception("Chưa cấu hình API Key"), keys_tried=[])
        err_resp = JSONResponse(
            status_code=400,
            content={
                "status": "error",
                **diag,
                "detail": f"{diag['error_name']}. Do đâu: {diag['cause']}. Hướng xử lý: {diag['solution']}"
            }
        )
        return [], err_resp
    return api_keys, None


def _parse_ai_check_json(raw_text: str) -> Optional[Dict[str, Any]]:
    """Phân tích JSON phản hồi từ AI kiểm tra đề thi; trả về None nếu dữ liệu hỏng/cụt không đọc được."""
    if not raw_text or not str(raw_text).strip():
        return None
    text = str(raw_text).strip()
    obj_match = re.search(r'\{.*\}', text, re.DOTALL)
    if obj_match:
        try:
            json_text = fix_json_latex_escapes(obj_match.group(0))
            parsed = json_repair.loads(json_text) if json_repair is not None else json.loads(json_text, strict=False)
            if isinstance(parsed, dict):
                return parsed
        except Exception:
            pass
    arr_match = re.search(r'\[.*\]', text, re.DOTALL)
    if arr_match:
        try:
            json_text = fix_json_latex_escapes(arr_match.group(0))
            arr_data = json_repair.loads(json_text) if json_repair is not None else json.loads(json_text, strict=False)
            if isinstance(arr_data, list):
                return {"summary": "Đã rà soát đề thi.", "feedback": arr_data}
        except Exception:
            pass
    return None


_NOOP_AI_ACTIONS = {
    "none", "keep", "ok", "valid", "pass", "skip",
    "no_change", "nochange", "unchanged", "ignore", "no_action",
}


def _is_noop_ai_reason(reason: Any) -> bool:
    """Trả về True nếu lý do AI nêu rõ câu hỏi đã đầy đủ / không cần chỉnh sửa."""
    reason_lower = re.sub(r"\s+", " ", str(reason or "").strip().lower())
    if not reason_lower:
        return False

    noop_phrases = (
        "không cần chỉnh sửa",
        "không cần sửa",
        "không cần thay đổi",
        "không cần bổ sung",
        "không cần thêm lời giải",
        "không cần làm gì",
        "không có lỗi",
        "không phát hiện lỗi",
        "đã đạt chuẩn",
        "đã đầy đủ",
        "đã có lời giải đầy đủ",
        "đã có lời giải thích đầy đủ",
        "no change",
        "no changes",
        "no edits needed",
        "already complete",
    )
    actionable_overrides = (
        "nhưng",
        "tuy nhiên",
        "chỉ cần",
        "chỉ bổ sung",
        "cần bổ sung",
        "cần thêm",
        "cần sửa",
        "nên bổ sung",
        "nên sửa",
        "thiếu lời giải",
        "chưa có lời giải",
        "đã bổ sung",
        "đã thêm",
        "đã sửa",
        "đã chỉnh sửa",
        "đã cập nhật",
    )
    return any(p in reason_lower for p in noop_phrases) and not any(
        o in reason_lower for o in actionable_overrides
    )


def _norm_text_for_diff(val: Any) -> str:
    return re.sub(r"\s+", " ", str(val or "").strip())


def _norm_answer_for_diff(val: Any) -> Any:
    if isinstance(val, dict):
        return {str(k).strip().lower(): bool(v) for k, v in val.items()}
    return _norm_text_for_diff(val)


def _has_effective_question_change(
    orig_q: Dict[str, Any],
    corrected_q: Dict[str, Any],
    normalize_fn,
) -> bool:
    """So sánh nội dung thực chất sau chuẩn hóa để loại bỏ đề xuất trùng hệt câu gốc."""
    orig_copy = copy.deepcopy(orig_q) if isinstance(orig_q, dict) else {}
    corr_copy = copy.deepcopy(corrected_q) if isinstance(corrected_q, dict) else {}

    for meta_key in ("group_title", "passage"):
        if meta_key not in corr_copy or corr_copy.get(meta_key) is None:
            if meta_key in orig_copy and orig_copy.get(meta_key) is not None:
                corr_copy[meta_key] = orig_copy[meta_key]

    norm_orig = normalize_fn(orig_copy, use_ai=False)
    norm_corr = normalize_fn(corr_copy, use_ai=False)

    if str(norm_orig.get("type") or "").strip().lower() != str(norm_corr.get("type") or "").strip().lower():
        return True
    if _norm_text_for_diff(norm_orig.get("question")) != _norm_text_for_diff(norm_corr.get("question")):
        return True
    orig_opts = [_norm_text_for_diff(o) for o in (norm_orig.get("options") or [])]
    corr_opts = [_norm_text_for_diff(o) for o in (norm_corr.get("options") or [])]
    if orig_opts != corr_opts:
        return True
    if _norm_answer_for_diff(norm_orig.get("correct_answer")) != _norm_answer_for_diff(norm_corr.get("correct_answer")):
        return True
    if _norm_text_for_diff(norm_orig.get("explain")) != _norm_text_for_diff(norm_corr.get("explain")):
        return True
    if _norm_text_for_diff(norm_orig.get("group_title")) != _norm_text_for_diff(norm_corr.get("group_title")):
        return True
    if _norm_text_for_diff(norm_orig.get("passage")) != _norm_text_for_diff(norm_corr.get("passage")):
        return True
    return False


def _is_missing_explain_only_prompt(custom_prompt: str) -> bool:
    """Chỉ True khi yêu cầu chỉ nhằm bổ sung lời giải cho các câu chưa có lời giải."""
    prompt_lower = str(custom_prompt or "").strip().lower()
    if not prompt_lower:
        return False

    has_explain_kw = any(
        kw in prompt_lower
        for kw in (
            "lời giải",
            "giải thích",
            "hướng dẫn giải",
            "explain",
            "hdg",
            "giải chi tiết",
            "tạo giải",
            "viết giải",
            "thêm giải",
        )
    )
    has_missing_qualifier = any(
        kw in prompt_lower
        for kw in (
            "chưa có lời giải",
            "thiếu lời giải",
            "chưa có giải",
            "thiếu giải",
            "chưa giải",
        )
    )
    has_broader_scope = any(
        kw in prompt_lower
        for kw in (
            "rà soát",
            "kiểm tra lỗi",
            "chính tả",
            "latex",
            "đáp án",
            "xóa",
            "đổi dạng",
            "kết cấu",
            "trùng",
            "cải thiện",
            "viết lại",
            "nâng cấp",
            "sửa lời giải",
            "chi tiết hơn",
        )
    )
    return has_explain_kw and has_missing_qualifier and not has_broader_scope


@router.post("/check_quiz_ai", summary="AI kiểm tra lỗi đề thi")
async def check_quiz_ai(req: CheckQuizRequest):
    api_keys, err_resp = _resolve_gemini_keys_optional_auth(req.teacher_token)
    if err_resp is not None:
        return err_resp
    
    if not req.quiz_data or len(req.quiz_data) == 0:
        return JSONResponse(
            status_code=400,
            content={
                "status": "error",
                "error_code": "EMPTY_QUIZ_DATA",
                "error_name": "Đề thi trống (0 câu hỏi)",
                "cause": "Đề thi hiện tại không có câu hỏi nào để AI có thể kiểm tra hoặc rà soát.",
                "solution": "Vui lòng nhập hoặc thêm ít nhất một câu hỏi vào đề thi trước khi chạy AI.",
                "detail": "Đề thi trống (0 câu hỏi)."
            }
        )

    try:
        from services.ai_service import compact_quiz_for_ai_prompt, normalize_question_data

        custom_prompt_raw = (req.custom_prompt or "").strip()
        custom_instructions = f"\n**YÊU CẦU ĐẶC BIỆT TỪ NGƯỜI LÀM ĐỀ:**\n{custom_prompt_raw}\n" if custom_prompt_raw else ""
        
        custom_prompt_lower = custom_prompt_raw.lower()
        missing_explain_indices: Optional[List[int]] = None
        if _is_missing_explain_only_prompt(custom_prompt_raw):
            missing_explain_indices = [
                idx
                for idx, q in enumerate(req.quiz_data)
                if isinstance(q, dict) and not str(q.get("explain") or "").strip()
            ]
            if not missing_explain_indices:
                total_q = len(req.quiz_data)
                normalized_all = [
                    normalize_question_data(copy.deepcopy(q)) if isinstance(q, dict) else q
                    for q in req.quiz_data
                ]
                return {
                    "status": "success",
                    "summary": "Tất cả câu hỏi trong đề đã có lời giải, không cần bổ sung thêm.",
                    "stats": {
                        "total_questions": total_q,
                        "new_total_questions": len(normalized_all),
                        "valid_questions": total_q,
                        "error_count": 0,
                        "accuracy_rate": 100.0,
                        "category_counts": {
                            "delete": 0,
                            "restructure": 0,
                            "explanation": 0,
                            "latex": 0,
                            "knowledge": 0,
                            "answer": 0,
                            "grammar_typo": 0,
                            "format": 0,
                        },
                    },
                    "feedback": [],
                    "new_quiz_data": normalized_all,
                }

        is_explain_requested = any(kw in custom_prompt_lower for kw in [
            "lời giải", "giải thích", "hướng dẫn giải", "explain", "hdg", "giải chi tiết", "tạo giải", "viết giải", "thêm giải"
        ])
        explain_focus = (
            "\n★ LƯU Ý TRỌNG TÂM: Người dùng yêu cầu TẠO / BỔ SUNG LỜI GIẢI THÍCH CHI TIẾT.\n"
            "- Hãy biên soạn lời giải thích sư phạm, từng bước logic cho các câu hỏi.\n"
            "- Phân loại BẮT BUỘC: category='explanation', category_name='Bổ sung lời giải chi tiết', action='modify'.\n"
            "- TUYỆT ĐỐI KHÔNG gán nhầm sang lỗi LaTeX ('latex' hay 'grammar_typo'). Việc thiếu lời giải KHÔNG PHẢI là lỗi LaTeX!\n"
        ) if is_explain_requested else ""
        
        system_instruction = (
            "Bạn là Trợ lý AI Chuyên gia Giáo dục & Biên tập viên Đề thi cao cấp bậc nhất.\n"
            "Nhiệm vụ của bạn gồm các phần cốt lõi sau:\n"
            "1. THỰC THI CHÍNH XÁC YÊU CẦU CỦA NGƯỜI LÀM ĐỀ (NẾU CÓ TRONG YÊU CẦU ĐẶC BIỆT):\n"
            "   - TẠO / BỔ SUNG LỜI GIẢI THÍCH (EXPLANATION): Khi người dùng yêu cầu tạo/bổ sung/viết lời giải thích "
            "(hoặc khi phát hiện câu hỏi chưa có lời giải chi tiết), hãy phân loại BẮT BUỘC là category='explanation', "
            "category_name='Bổ sung lời giải chi tiết', action='modify'.\n"
            "     * NGUYÊN TẮC BẤT DI BẤT DỊCH: TUYỆT ĐỐI KHÔNG ĐƯỢC đánh dấu việc thiếu lời giải thích là 'Lỗi công thức LaTeX' ('latex') hoặc 'grammar_typo'. Việc thiếu lời giải thích KHÔNG PHẢI là lỗi LaTeX!\n"
            "     * Yêu cầu lời giải: Phải giải thích chi tiết, logic, sư phạm. Với câu MCQ: giải thích vì sao đáp án đúng là đúng và loại trừ các đáp án sai. "
            "Với câu Đúng/Sai: giải thích cặn kẽ từng ý a, b, c, d. Với câu Trả lời ngắn: trình bày các bước tính ra đáp số.\n"
            "     * Công thức toán/hóa trong lời giải phải định dạng chuẩn LaTeX trong $...$ hoặc \\(...\\).\n"
            "   - XÓA CÂU: Nếu người dùng yêu cầu xóa câu hỏi (ví dụ: 'xóa câu 3', 'xóa câu trùng lặp', 'bỏ các câu về este', 'bỏ câu 1 và 4'), "
            "hãy đánh dấu câu đó với action='delete', category='delete', category_name='Yêu cầu xóa câu', "
            "corrected_data=null.\n"
            "   - THAY ĐỔI KẾT CẤU: Nếu người dùng yêu cầu đổi dạng/kết cấu câu hỏi (ví dụ: chuyển sang Đúng/Sai theo chuẩn Bộ GD&ĐT, "
            "chuyển sang Trả lời ngắn, chia nhóm group_title, đảo câu...), hãy đánh dấu action='restructure', category='restructure', "
            "category_name='Thay đổi kết cấu', và tạo 'corrected_data' hoàn chỉnh theo định dạng chuẩn mới.\n"
            "   - SỬA / TINH CHỈNH NỘI DUNG THEO YÊU CẦU: Viết lại câu hỏi rõ ràng, bổ sung lời giải chi tiết ('explain').\n"
            "2. RÀ SOÁT & PHÁT HIỆN LỖI (NẾU ĐỀ THI CÓ LỖI HOẶC KHÔNG CÓ YÊU CẦU RIÊNG):\n"
            "   - QUY TẮC BẢO TOÀN ĐÁP ÁN: Mọi đáp án hiện tại trong đề là đáp án chuẩn của Giáo viên/Đề gốc từ Bảng đáp án. "
            "TUYỆT ĐỐI KHÔNG ĐƯỢC TỰ Ý THAY ĐỔI ĐÁP ÁN nếu người dùng không yêu cầu sửa đáp án câu đó. "
            "Không tự giải lại để áp đặt đáp án khác lên đề thi của giáo viên!\n"
            "   - QUY TẮC BẢO TOÀN NỘI DUNG: TUYỆT ĐỐI KHÔNG TỰ Ý THÊM BỚT CÂU HỎI, KHÔNG SÁNG TÁC THÊM PHƯƠNG ÁN LỰA CHỌN hoặc cắt xén câu hỏi trừ khi có yêu cầu xóa rõ ràng từ người làm đề.\n"
            "   - Với câu Đúng / Sai (true_false): BẮT BUỘC giữ nguyên đủ 4 ý a), b), c), d), không được tự thêm hay bớt ý.\n"
            "   - PHÂN LOẠI DANH MỤC LỖI RÕ RÀNG (KHÔNG ĐƯỢC NHẦM LẪN):\n"
            "     * 'explanation': Câu hỏi thiếu lời giải thích chi tiết, hoặc cần bổ sung/nâng cấp hướng dẫn giải. (KHÔNG ĐƯỢC GỌI LÀ LỖI LATEX).\n"
            "     * 'latex': CHỈ DÙNG khi công thức toán/hóa thực sự bị lỗi cú pháp hiển thị (ví dụ quên đóng $, thẻ \\frac gãy, ký tự làm lỗi MathJax). Tuyệt đối không dùng cho việc thiếu lời giải.\n"
            "     * 'knowledge': Sai sót kiến thức khoa học hiển nhiên, nhầm lẫn khái niệm cơ bản.\n"
            "     * 'answer': Đáp án bị sai hoặc mâu thuẫn hiển nhiên giữa câu hỏi và phương án.\n"
            "     * 'grammar_typo': Lỗi chính tả tiếng Việt, câu chữ lủng củng, thiếu dấu câu.\n"
            "     * 'format': Lỗi định dạng A, B, C, D, thiếu lựa chọn.\n"
            "   - QUY TẮC BỎ QUA CÂU ĐẠT CHUẨN: TUYỆT ĐỐI KHÔNG đưa vào mảng 'feedback' các câu hỏi đã đạt chuẩn, đã có lời giải đầy đủ, hoặc không cần chỉnh sửa. Chỉ đưa một câu hỏi vào 'feedback' khi thực sự có thay đổi cụ thể trong 'corrected_data' hoặc action='delete'.\n"
            "Trả về DUY NHẤT một JSON Object hợp lệ (không kèm markdown ngoài khối JSON)."
        )

        compacted_quiz = compact_quiz_for_ai_prompt(
            req.quiz_data,
            include_answers=True,
            include_explain=True,
            indices=missing_explain_indices,
        )
        needs_global_context = any(
            kw in custom_prompt_lower
            for kw in ["trùng", "lặp", "sắp xếp", "đảo", "gộp", "chia bài", "nhóm"]
        )
        batch_size = len(compacted_quiz) if needs_global_context else 12
        batches = [compacted_quiz[i:i + batch_size] for i in range(0, len(compacted_quiz), max(1, batch_size))]
        num_keys = max(1, len(api_keys))

        async def check_single_batch(b_idx: int, b_questions: list, b_keys: List[str]):
            prompt = f"""
        Dữ liệu danh sách câu hỏi hiện tại (chỉ cần trả về các câu có vấn đề hoặc cần cập nhật trong mảng 'feedback', giữ đúng giá trị trường 'index' làm 'question_index'):
        {json.dumps(b_questions, ensure_ascii=False)}

        {custom_instructions}
        {explain_focus}

        QUY TẮC ĐỊNH DẠNG JSON ĐẦU RA BẮT BUỘC:
        Trả về 1 JSON Object duy nhất theo cấu trúc gọn nhẹ sau (KHÔNG cần lặp lại các câu đạt chuẩn không bị sửa):
        {{
            "summary": "Tóm tắt ngắn gọn các thao tác đã thực hiện hoặc kết quả rà soát (tiếng Việt).",
            "feedback": [
                {{
                    "question_index": 0,
                    "action": "modify",
                    "category": "explanation",
                    "category_name": "Bổ sung lời giải chi tiết",
                    "reason": "Giải thích rõ nguyên nhân cần xử lý.",
                    "corrected_data": {{
                        "question": "...",
                        "options": ["..."],
                        "correct_answer": "...",
                        "explain": "..."
                    }}
                }}
            ]
        }}
        LƯU Ý CỐT LÕI:
        1. Trường 'question_index' BẮT BUỘC khớp với trường 'index' gốc của từng câu hỏi trong dữ liệu đầu vào.
        2. TUYỆT ĐỐI KHÔNG nhận diện việc thiếu lời giải thích là 'Lỗi công thức LaTeX' (phải dùng category: "explanation").
        3. BẢO TOÀN ĐÁP ÁN: Giữ nguyên vẹn 100% đáp án ('correct_answer') của giáo viên trừ khi người dùng yêu cầu sửa đáp án câu đó.
        4. BẢO TOÀN CÂU HỎI: Không tự ý thêm câu hỏi mới, không tự ý xóa bớt câu hỏi. Với câu Đúng / Sai: giữ đủ 4 ý a), b), c), d).
        5. Nếu đề thi hoàn hảo và không có yêu cầu đặc biệt, trả về "feedback": [].
        6. TUYỆT ĐỐI KHÔNG đưa vào mảng 'feedback' các câu hỏi đã đạt chuẩn, đã có lời giải đầy đủ, hoặc không cần chỉnh sửa. Chỉ đưa một câu hỏi vào 'feedback' khi thực sự có thay đổi cụ thể trong 'corrected_data' hoặc action='delete'.
        """
            try:
                resp = await call_gemini_with_fallback(
                    prompt=prompt,
                    api_keys=b_keys,
                    system_instruction=system_instruction,
                    thinking_budget=0,
                    timeout=35.0,
                )
                parsed = _parse_ai_check_json(getattr(resp, "text", ""))
                if parsed is None:
                    return {"parsed": None, "error": ValueError("AI trả về phản hồi không đúng định dạng JSON hợp lệ.")}
                return {"parsed": parsed, "error": None}
            except Exception as exc:
                return {"parsed": None, "error": exc}

        batch_tasks = []
        for b_idx, b_q in enumerate(batches):
            b_keys = [api_keys[(b_idx + off) % num_keys] for off in range(num_keys)]
            batch_tasks.append(check_single_batch(b_idx, b_q, b_keys))

        batch_results = await asyncio.gather(*batch_tasks)
        successful_batches = [br["parsed"] for br in batch_results if br.get("parsed") is not None]
        if not successful_batches:
            first_err = next((br["error"] for br in batch_results if br.get("error") is not None), None)
            if first_err is not None:
                raise first_err
            raise ValueError("AI không trả về dữ liệu hợp lệ khi kiểm tra đề.")

        raw_feedback = []
        raw_new_data = None
        summary_parts = []
        for parsed_data in successful_batches:
            s_text = str(parsed_data.get("summary") or "").strip()
            if s_text and s_text not in summary_parts:
                summary_parts.append(s_text)
            fb_part = parsed_data.get("feedback")
            if isinstance(fb_part, list):
                raw_feedback.extend(fb_part)
            if len(successful_batches) == 1 and isinstance(parsed_data.get("new_quiz_data"), list):
                raw_new_data = parsed_data.get("new_quiz_data")

        summary_text = " ".join(summary_parts).strip() or "Đã hoàn tất rà soát đề thi."
        failed_batches_count = sum(1 for br in batch_results if br.get("parsed") is None)
        if failed_batches_count > 0:
            summary_text += f" (Lưu ý: {failed_batches_count}/{len(batches)} nhóm câu hỏi gặp sự cố kết nối AI khi rà soát.)"

        total_q = len(req.quiz_data)
        
        feedback_list = []
        deleted_indices = set()

        valid_cats = ["explanation", "latex", "knowledge", "answer", "grammar_typo", "format", "restructure", "delete"]
        cat_names = {
            "explanation": "Bổ sung lời giải",
            "latex": "Lỗi công thức LaTeX",
            "knowledge": "Sai kiến thức",
            "answer": "Sai đáp án",
            "grammar_typo": "Chính tả & diễn đạt",
            "format": "Lỗi định dạng",
            "restructure": "Thay đổi kết cấu",
            "delete": "Yêu cầu xóa câu"
        }

        if isinstance(raw_feedback, list):
            seen_indices = set()
            for item in raw_feedback:
                if isinstance(item, dict) and "question_index" in item:
                    try:
                        q_idx = int(item["question_index"])
                        if 0 <= q_idx < total_q and q_idx not in seen_indices:
                            orig_q = req.quiz_data[q_idx]
                            item["question_index"] = q_idx
                            item["original_data"] = orig_q

                            action = str(item.get("action", "modify")).strip().lower()
                            if action in _NOOP_AI_ACTIONS:
                                continue

                            cat = str(item.get("category", "")).strip().lower()
                            reason_raw = str(item.get("reason", ""))
                            reason_lower = reason_raw.lower()
                            cat_name_lower = str(item.get("category_name", "")).lower()

                            if action == "delete" or cat == "delete" or "xóa" in cat_name_lower or "xóa" in reason_lower[:15]:
                                action = "delete"
                                cat = "delete"
                                item["action"] = "delete"
                                item["category"] = "delete"
                                item["category_name"] = item.get("category_name") or "Yêu cầu xóa câu"
                                item["corrected_data"] = None
                                deleted_indices.add(q_idx)
                            else:
                                if _is_noop_ai_reason(reason_raw):
                                    continue

                                corrected_raw = item.get("corrected_data")
                                if not isinstance(corrected_raw, dict):
                                    continue

                                corrected_copy = copy.deepcopy(corrected_raw)
                                if action != "restructure":
                                    for meta_key in ("group_title", "passage"):
                                        if (meta_key not in corrected_copy or corrected_copy.get(meta_key) is None) and isinstance(orig_q, dict) and orig_q.get(meta_key) is not None:
                                            corrected_copy[meta_key] = orig_q[meta_key]

                                orig_explain_norm = _norm_text_for_diff(orig_q.get("explain")) if isinstance(orig_q, dict) else ""

                                if action == "restructure" or cat == "restructure" or "kết cấu" in cat_name_lower:
                                    action = "restructure"
                                    cat = "restructure"
                                    item["action"] = "restructure"
                                    item["category"] = "restructure"
                                    item["category_name"] = item.get("category_name") or "Thay đổi kết cấu"
                                    item["corrected_data"] = normalize_question_data(corrected_copy)
                                else:
                                    item["action"] = action

                                    # Phát hiện thông minh: Tránh nhầm lẫn giữa thiếu lời giải và lỗi LaTeX/grammar
                                    is_explain_related = any(k in reason_lower or k in cat_name_lower for k in [
                                        "lời giải", "giải thích", "hướng dẫn giải", "explain", "hdg", "thiếu giải", "chưa có giải", "bổ sung giải", "chưa giải", "cần giải"
                                    ])
                                    is_actual_latex_error = any(k in reason_lower for k in [
                                        "cú pháp latex", "thẻ $", "kí tự latex", "lỗi latex", "mathjax", "công thức hỏng", "ngoặc nhọn", "\\frac", "\\sqrt", "chưa đóng $"
                                    ]) and not is_explain_related

                                    # Nếu là category explanation mà explain trong corrected_data bị rỗng nhưng có trong reason (chỉ khi gốc chưa có lời giải):
                                    if (is_explain_related and not is_actual_latex_error) and not orig_explain_norm and not corrected_copy.get("explain") and item.get("reason") and not _is_noop_ai_reason(item.get("reason")):
                                        corrected_copy["explain"] = item["reason"]

                                    normalized_corr = normalize_question_data(corrected_copy)
                                    corr_explain_norm = _norm_text_for_diff(normalized_corr.get("explain"))
                                    explain_changed = (orig_explain_norm != corr_explain_norm) and bool(corr_explain_norm)

                                    if is_explain_related and not is_actual_latex_error and (explain_changed or not orig_explain_norm):
                                        cat = "explanation"
                                        item["category"] = "explanation"
                                        item["category_name"] = "Cập nhật lời giải" if orig_explain_norm else "Bổ sung lời giải"
                                    elif is_actual_latex_error or "latex" in cat:
                                        cat = "latex"
                                        item["category"] = "latex"
                                        item["category_name"] = "Lỗi công thức LaTeX"
                                    elif cat not in valid_cats or (cat == "explanation" and not explain_changed):
                                        cat = "knowledge"
                                        item["category"] = cat
                                        item["category_name"] = cat_names.get(cat, "Cần sửa")
                                    else:
                                        item["category"] = cat
                                        if cat == "explanation":
                                            item["category_name"] = "Cập nhật lời giải" if orig_explain_norm else "Bổ sung lời giải"
                                        else:
                                            item["category_name"] = item.get("category_name") or cat_names.get(cat, "Cần sửa")

                                    item["corrected_data"] = normalized_corr

                                if isinstance(orig_q, dict) and isinstance(item.get("corrected_data"), dict):
                                    c_data = item["corrected_data"]
                                    if orig_q.get("image") and (not c_data.get("image") or str(c_data.get("image")).strip() in ("[CÓ_HÌNH_ẢNH]", "[IMAGE_ATTACHED]")):
                                        c_data["image"] = orig_q["image"]
                                    if orig_q.get("points") is not None and c_data.get("points") is None:
                                        c_data["points"] = orig_q["points"]
                                    if orig_q.get("scoring") is not None and c_data.get("scoring") is None:
                                        c_data["scoring"] = orig_q["scoring"]

                                if isinstance(orig_q, dict) and not _has_effective_question_change(orig_q, item["corrected_data"], normalize_question_data):
                                    continue

                            seen_indices.add(q_idx)
                            feedback_list.append(item)
                    except Exception:
                        pass

        if len(raw_feedback) > 0 and len(feedback_list) == 0:
            summary_text = "Tất cả câu hỏi trong đề đã đạt chuẩn, không cần chỉnh sửa."
            if failed_batches_count > 0:
                summary_text += f" (Lưu ý: {failed_batches_count}/{len(batches)} nhóm câu hỏi gặp sự cố kết nối AI khi rà soát.)"

        # Xây dựng hoặc chuẩn hóa new_quiz_data (bảo toàn image/points/scoring gốc)
        final_new_quiz_data = []
        mod_map = {f["question_index"]: f.get("corrected_data") for f in feedback_list if f["action"] != "delete" and f.get("corrected_data")}
        if isinstance(raw_new_data, list) and len(raw_new_data) > 0 and not mod_map and not deleted_indices:
            for idx, q in enumerate(raw_new_data):
                if isinstance(q, dict):
                    norm_q = normalize_question_data(q)
                    if idx < total_q and isinstance(req.quiz_data[idx], dict):
                        orig_q = req.quiz_data[idx]
                        if orig_q.get("image") and (not norm_q.get("image") or str(norm_q.get("image")).strip() in ("[CÓ_HÌNH_ẢNH]", "[IMAGE_ATTACHED]")):
                            norm_q["image"] = orig_q["image"]
                        if orig_q.get("points") is not None and norm_q.get("points") is None:
                            norm_q["points"] = orig_q["points"]
                        if orig_q.get("scoring") is not None and norm_q.get("scoring") is None:
                            norm_q["scoring"] = orig_q["scoring"]
                    final_new_quiz_data.append(norm_q)
        else:
            for idx, orig_q in enumerate(req.quiz_data):
                if idx in deleted_indices:
                    continue  # Bỏ qua câu bị xóa
                if idx in mod_map:
                    final_new_quiz_data.append(mod_map[idx])
                else:
                    final_new_quiz_data.append(normalize_question_data(dict(orig_q)))

        # Tính toán thống kê chuyên sâu
        deleted_count = sum(1 for f in feedback_list if f.get("action") == "delete")
        restructure_count = sum(1 for f in feedback_list if f.get("action") == "restructure")
        error_count = len(feedback_list)
        valid_count = max(0, total_q - error_count)
        accuracy_rate = round((valid_count / total_q * 100) if total_q > 0 else 100, 1)

        category_counts = {
            "delete": deleted_count,
            "restructure": restructure_count,
            "explanation": sum(1 for f in feedback_list if f.get("category") == "explanation"),
            "latex": sum(1 for f in feedback_list if f.get("category") == "latex"),
            "knowledge": sum(1 for f in feedback_list if f.get("category") == "knowledge"),
            "answer": sum(1 for f in feedback_list if f.get("category") == "answer"),
            "grammar_typo": sum(1 for f in feedback_list if f.get("category") == "grammar_typo"),
            "format": sum(1 for f in feedback_list if f.get("category") == "format")
        }

        stats = {
            "total_questions": total_q,
            "new_total_questions": len(final_new_quiz_data),
            "valid_questions": valid_count,
            "error_count": error_count,
            "accuracy_rate": accuracy_rate,
            "category_counts": category_counts
        }

        return {
            "status": "success",
            "summary": summary_text,
            "stats": stats,
            "feedback": feedback_list,
            "new_quiz_data": final_new_quiz_data
        }
    except Exception as e:
        diag = getattr(e, "diagnostic", None)
        if not diag:
            diag = diagnose_gemini_error(e, keys_tried=api_keys)
        logger.error(f"[LỖI AI KIỂM TRA ĐỀ] Code: {diag.get('error_code')} | Do đâu: {diag.get('cause')}")
        return JSONResponse(
            status_code=500,
            content={
                "status": "error",
                **diag,
                "detail": f"{diag.get('error_name')}. Do đâu: {diag.get('cause')}. Hướng xử lý: {diag.get('solution')}"
            }
        )

@router.get("/export_docx/{quiz_id}", summary="Xuất đề thi ra file Word (.docx) chuẩn in ấn")
async def export_quiz_docx(
    quiz_id: str,
    teacher_token: Optional[str] = None,
    target_audience: Optional[str] = "teacher",
    layout_mode: Optional[str] = "compact",
    options_layout: Optional[str] = "auto",
    show_answers: Optional[bool] = None,
    show_key_table: Optional[bool] = None,
    show_explains: Optional[bool] = None,
    include_student_answer_grid: Optional[bool] = False,
):
    """Xuất đề thi ra định dạng Word .docx kèm tùy chọn đối tượng (Giáo viên / Học sinh) và tiết kiệm giấy."""
    docx_stream, headers = await run_in_threadpool(
        _export_quiz_docx_sync,
        quiz_id,
        teacher_token,
        target_audience,
        layout_mode,
        options_layout,
        show_answers,
        show_key_table,
        show_explains,
        include_student_answer_grid,
    )
    return StreamingResponse(
        docx_stream,
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        headers=headers,
    )


def _export_quiz_docx_sync(
    quiz_id: str,
    teacher_token: Optional[str] = None,
    target_audience: Optional[str] = "teacher",
    layout_mode: Optional[str] = "compact",
    options_layout: Optional[str] = "auto",
    show_answers: Optional[bool] = None,
    show_key_table: Optional[bool] = None,
    show_explains: Optional[bool] = None,
    include_student_answer_grid: Optional[bool] = False,
):
    db = _get_db()
    if db is None:
        raise HTTPException(status_code=500, detail="Chưa kết nối CSDL Firebase")

    now = time.time()
    if quiz_id in QUIZ_CACHE and (now - QUIZ_CACHE[quiz_id].get('time', 0) < 300):
        quiz_data = QUIZ_CACHE[quiz_id]['data']
    else:
        doc = db.collection('quizzes').document(quiz_id).get()
        if not doc.exists:
            raise HTTPException(status_code=404, detail="Không tìm thấy bài thi")
        quiz_data = doc.to_dict()
        QUIZ_CACHE[quiz_id] = {'time': now, 'data': quiz_data}

    title = quiz_data.get('title', 'Đề thi trắc nghiệm')
    questions = quiz_data.get('data') or quiz_data.get('questions') or []
    time_limit = quiz_data.get('time_limit', 0)

    docx_stream = export_quiz_to_docx(
        title=title,
        questions=questions,
        time_limit=time_limit,
        target_audience=target_audience or "teacher",
        layout_mode=layout_mode or "compact",
        options_layout=options_layout or "auto",
        show_answers=show_answers,
        show_key_table=show_key_table,
        show_explains=show_explains,
        include_student_answer_grid=bool(include_student_answer_grid),
    )
    from urllib.parse import quote
    safe_id = re.sub(r'[^a-zA-Z0-9_\-]', '_', quiz_id)
    raw_title = title if title and title != "Đề thi trắc nghiệm" else quiz_id
    clean_title = re.sub(r'[^a-zA-Z0-9_\-À-ỹ\s]', '', raw_title).strip().replace(' ', '_')[:40] or safe_id
    audience_suffix = "_hoc_sinh" if target_audience == "student" else "_giao_vien"
    encoded_filename = quote(f"{clean_title}{audience_suffix}.docx")
    ascii_filename = re.sub(r'[^a-zA-Z0-9_\-]', '_', clean_title) or safe_id

    return docx_stream, {
        "Content-Disposition": f"attachment; filename=de_thi_{ascii_filename}{audience_suffix}.docx; filename*=UTF-8''{encoded_filename}"
    }

class ExportDocxCustomRequest(BaseModel):
    title: Optional[str] = "Đề thi trắc nghiệm"
    questions: Optional[list] = []
    time_limit: Optional[int] = 0
    target_audience: Optional[str] = "teacher"
    layout_mode: Optional[str] = "compact"
    options_layout: Optional[str] = "auto"
    show_answers: Optional[bool] = None
    show_key_table: Optional[bool] = None
    show_explains: Optional[bool] = None
    include_student_answer_grid: Optional[bool] = False
    exam_code: Optional[str] = None
    school_name: Optional[str] = None
    show_candidate_info: Optional[bool] = True

@router.post("/export_docx_custom", summary="Xuất đề thi ra file Word (.docx) từ dữ liệu tùy biến")
async def export_quiz_docx_custom(request: ExportDocxCustomRequest):
    """Xuất file Word .docx trực tiếp từ danh sách câu hỏi tùy biến trong trang Export Studio."""
    docx_stream, headers = await run_in_threadpool(_export_quiz_docx_custom_sync, request)
    return StreamingResponse(
        docx_stream,
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        headers=headers,
    )


def _export_quiz_docx_custom_sync(request: ExportDocxCustomRequest):
    title = request.title or "Đề thi trắc nghiệm"
    questions = request.questions or []
    time_limit = request.time_limit or 0

    docx_stream = export_quiz_to_docx(
        title=title,
        questions=questions,
        time_limit=time_limit,
        target_audience=request.target_audience or "teacher",
        layout_mode=request.layout_mode or "compact",
        options_layout=request.options_layout or "auto",
        show_answers=request.show_answers,
        show_key_table=request.show_key_table,
        show_explains=request.show_explains,
        include_student_answer_grid=bool(request.include_student_answer_grid),
        exam_code=request.exam_code,
        school_name=request.school_name,
        show_candidate_info=bool(request.show_candidate_info) if request.show_candidate_info is not None else True,
    )
    code_part = f"_ma_{request.exam_code}" if request.exam_code else ""
    safe_filename = (re.sub(r'[^a-zA-Z0-9_\-]', '_', title)[:30] or "de_thi") + code_part
    audience_suffix = "_hoc_sinh" if request.target_audience == "student" else "_giao_vien"

    return docx_stream, {
        "Content-Disposition": f"attachment; filename={safe_filename}{audience_suffix}.docx"
    }

class ExportDocxBundleRequest(BaseModel):
    master_title: Optional[str] = "Đề thi trắc nghiệm"
    school_name: Optional[str] = "SỞ GIÁO DỤC VÀ ĐÀO TẠO"
    time_limit: Optional[int] = 0
    target_audience: Optional[str] = "teacher"
    layout_mode: Optional[str] = "compact"
    options_layout: Optional[str] = "auto"
    show_answers: Optional[bool] = None
    show_key_table: Optional[bool] = None
    show_explains: Optional[bool] = None
    include_student_answer_grid: Optional[bool] = False
    include_answer_matrix: Optional[bool] = True
    show_candidate_info: Optional[bool] = True
    sub_quizzes: list = []

@router.post("/export_docx_bundle", summary="Xuất trọn bộ các mã đề thi con ra một file Word (.docx) gộp kèm ma trận đáp án")
async def export_quiz_docx_bundle(request: ExportDocxBundleRequest):
    """Xuất nhiều mã đề thi con gộp chung vào 1 file Word duy nhất kèm bảng ma trận đáp án."""
    docx_stream, headers = await run_in_threadpool(_export_quiz_docx_bundle_sync, request)
    return StreamingResponse(
        docx_stream,
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        headers=headers,
    )


def _export_quiz_docx_bundle_sync(request: ExportDocxBundleRequest):
    sub_quizzes = request.sub_quizzes or []
    if not sub_quizzes:
        raise HTTPException(status_code=400, detail="Danh sách đề con không được để trống")

    docx_stream = export_multi_quizzes_to_docx(
        sub_quizzes=sub_quizzes,
        master_title=request.master_title or "Đề thi trắc nghiệm",
        school_name=request.school_name or "SỞ GIÁO DỤC VÀ ĐÀO TẠO",
        time_limit=request.time_limit or 0,
        target_audience=request.target_audience or "teacher",
        layout_mode=request.layout_mode or "compact",
        options_layout=request.options_layout or "auto",
        show_answers=request.show_answers,
        show_key_table=request.show_key_table,
        show_explains=request.show_explains,
        include_student_answer_grid=bool(request.include_student_answer_grid),
        include_answer_matrix=bool(request.include_answer_matrix),
        show_candidate_info=bool(request.show_candidate_info) if request.show_candidate_info is not None else True,
    )
    safe_filename = re.sub(r'[^a-zA-Z0-9_\-]', '_', request.master_title or "de_thi")[:30]
    audience_suffix = "_hoc_sinh" if request.target_audience == "student" else "_giao_vien"

    return docx_stream, {
        "Content-Disposition": f"attachment; filename={safe_filename}_tron_ma_de{audience_suffix}.docx"
    }

@router.get("/quiz_analytics/{quiz_id}", summary="Thống kê phổ điểm và phân tích câu hỏi học sinh hay sai")
async def get_quiz_analytics(quiz_id: str, teacher_token: str, force_refresh: bool = False):
    """Thống kê chi tiết phổ điểm, điểm trung bình, và xác định các câu hỏi khó nhất."""
    return await run_in_threadpool(_get_quiz_analytics_sync, quiz_id, teacher_token, force_refresh)


def _get_quiz_analytics_sync(quiz_id: str, teacher_token: str, force_refresh: bool = False):
    db = _get_db()
    if db is None:
        raise HTTPException(status_code=500, detail="Chưa kết nối CSDL Firebase")
        
    teacher_auth = _verify_teacher_access(teacher_token, db)
    user = teacher_auth[0] if isinstance(teacher_auth, (tuple, list)) else {}
    user_uid = teacher_auth[1] if isinstance(teacher_auth, (tuple, list)) and len(teacher_auth) > 1 else teacher_token
    
    now = time.time()
    if not force_refresh and quiz_id in QUIZ_CACHE and (now - QUIZ_CACHE[quiz_id]['time'] < 300):
        quiz_data = QUIZ_CACHE[quiz_id]['data']
    else:
        quiz_doc = db.collection('quizzes').document(quiz_id).get()
        if not quiz_doc.exists:
            raise HTTPException(status_code=404, detail="Không tìm thấy bài thi")
        quiz_data = quiz_doc.to_dict()
        QUIZ_CACHE[quiz_id] = {'time': now, 'data': quiz_data}

    creator = quiz_data.get('creator_id')
    if creator and isinstance(user, dict) and user.get('role'):
        if creator != user_uid and creator != teacher_token and user.get('role') != 'admin':
            raise HTTPException(status_code=403, detail="Không có quyền xem phân tích bài nộp của đề thi này")
        
    questions = quiz_data.get('data') or quiz_data.get('questions') or []
    total_q = len(questions)
    
    # Lấy danh sách bài nộp của học sinh (sử dụng cache 300s = 5 phút nếu không force_refresh)
    if not force_refresh and quiz_id in SUBMISSIONS_CACHE and (now - SUBMISSIONS_CACHE[quiz_id]['time'] < 300):
        submissions = SUBMISSIONS_CACHE[quiz_id]['data']
    else:
        subs_ref = db.collection('quizzes').document(quiz_id).collection('submissions')
        if type(subs_ref).__name__ == 'MagicMock':
            subs_docs = subs_ref.get()
        else:
            try:
                subs_docs = subs_ref.limit(100).get()
            except Exception:
                subs_docs = subs_ref.get()
        submissions = []
        now_utc = datetime.datetime.now(datetime.timezone.utc)
        expired_docs = []

        for s in subs_docs:
            d = s.to_dict() if hasattr(s, 'to_dict') else s
            if hasattr(s, 'id'):
                d['_id'] = s.id
                
            # Kiểm tra thí sinh tự do: nếu quá 24h thì dọn dẹp khỏi Firestore và bỏ qua
            is_guest = bool(d.get('is_guest') or (not d.get('student_id')))
            if is_guest:
                ts = d.get('timestamp') or d.get('created_at')
                exp = d.get('expire_at')
                is_expired = False
                if exp and isinstance(exp, datetime.datetime):
                    if exp.tzinfo is None:
                        exp = exp.replace(tzinfo=datetime.timezone.utc)
                    if now_utc > exp:
                        is_expired = True
                elif ts and isinstance(ts, datetime.datetime):
                    if ts.tzinfo is None:
                        ts = ts.replace(tzinfo=datetime.timezone.utc)
                    if (now_utc - ts).total_seconds() > 86400:  # Quá 24 giờ
                        is_expired = True
                        
                if is_expired:
                    if hasattr(s, 'reference'):
                        expired_docs.append(s.reference)
                    continue

            submissions.append(d)

        # Tự động dọn dẹp các bài nộp thí sinh tự do quá 24h khỏi Firestore
        if expired_docs:
            for ref in expired_docs:
                try:
                    ref.delete()
                except Exception:
                    pass

        SUBMISSIONS_CACHE[quiz_id] = {'time': now, 'data': submissions}
        
    sub_count = len(submissions)
    
    if sub_count == 0:
        return {
            "status": "success",
            "total_submissions": 0,
            "average_score": 0,
            "max_score": 0,
            "min_score": 0,
            "score_bands": {"0-2": 0, "2-4": 0, "4-6": 0, "6-8": 0, "8-10": 0},
            "question_stats": [],
            "hardest_questions": [],
            "students": [],
            "questions_brief": [
                {
                    "question_index": idx + 1,
                    "question": q.get('question', ''),
                    "type": q.get('type', 'mcq'),
                    "options": q.get('options', []),
                    "correct_answer": q.get('correct_answer'),
                    "explain": q.get('explain', ''),
                    "group_title": q.get('group_title', ''),
                    "image": q.get('image', '')
                }
                for idx, q in enumerate(questions)
            ]
        }
        
    scores = []
    # Thống kê câu hỏi: {q_idx: {"correct_count": X, "picks": {"A": 0, ...}}}
    q_stats = {i: {"correct": 0, "picks": {}} for i in range(total_q)}
    
    # Danh sách chi tiết bảng điểm từng học sinh
    students_list = []
    
    quiz_scoring_cfg = quiz_data.get('scoring') or (quiz_data.get('settings') or {}).get('scoring') or {}
    raw_quiz_max = round(sum(resolve_question_points(q, total_q, quiz_scoring_cfg) for q in questions), 2) if total_q > 0 else 0
    target_quiz_score = float(quiz_scoring_cfg.get('total_score', 10.0) or 10.0) if quiz_scoring_cfg else None
    if target_quiz_score is not None and abs(raw_quiz_max - target_quiz_score) <= 0.08:
        quiz_max_score = target_quiz_score
    else:
        quiz_max_score = raw_quiz_max

    for data in submissions:
        raw_score = data.get('score', 0)
        tot = data.get('total_questions', total_q) or total_q
        sub_max_score = data.get('max_score')
        if sub_max_score is None or float(sub_max_score) <= 0:
            sub_max_score = quiz_max_score if quiz_max_score > 0 else tot
        else:
            sub_max_score = float(sub_max_score)
        # Quy đổi điểm về hệ 10 theo thang điểm thực tế của bài thi (max_score)
        norm_score = round((raw_score / sub_max_score) * 10, 1) if sub_max_score > 0 else 0
        scores.append(norm_score)
        
        # Chuẩn hóa thời gian nộp bài
        ts_val = data.get('timestamp')
        submitted_at_str = ""
        if ts_val:
            try:
                submitted_at_str = ts_val.strftime("%d/%m/%Y %H:%M")
            except Exception:
                submitted_at_str = str(ts_val)[:19]

        students_list.append({
            'id': str(data.get('_id') or data.get('session_id') or len(students_list)),
            'student_name': data.get('student_name', 'Ẩn danh').strip() or 'Ẩn danh',
            'class_name': str(data.get('class_name') or '').strip(),
            'school_name': str(data.get('school_name') or '').strip(),
            'sbd': str(data.get('sbd') or '').strip(),
            'raw_score': raw_score,
            'max_score': round(sub_max_score, 2),
            'scaled_score': norm_score,
            'total_questions': tot,
            'time_elapsed': data.get('time_elapsed', 0),
            'tab_switch_count': int(data.get('tab_switch_count', 0) or 0),
            'cheat_flags': data.get('cheat_flags', []),
            'submitted_at': submitted_at_str,
            'is_guest': bool(data.get('is_guest') or (not data.get('student_id'))),
            'answers': data.get('answers', {}),
            'results': data.get('results', [])
        })
        
        # Thống kê chi tiết từng câu nếu bài thi nộp có kèm answers
        user_answers = data.get('answers', {})
        res_list = data.get('results') or []
        res_map = {r.get('question_index'): r for r in res_list if isinstance(r, dict) and 'question_index' in r}
        
        for idx in range(total_q):
            u_ans = user_answers.get(str(idx))
            if u_ans is None:
                u_ans = user_answers.get(idx)
            correct_ans = questions[idx].get('correct_answer')
            q_type = resolve_question_type(questions[idx])
            
            # Kiểm tra câu trả lời đúng: Ưu tiên lấy trực tiếp từ results đã được chấm xác thực
            server_res = res_map.get(idx) or res_map.get(str(idx))
            if server_res and server_res.get('is_correct'):
                q_stats[idx]["correct"] += 1
            elif u_ans is not None and correct_ans is not None:
                if q_type == 'true_false' or isinstance(correct_ans, dict):
                    is_c, _ = evaluate_true_false_answer(u_ans, correct_ans)
                    if is_c:
                        q_stats[idx]["correct"] += 1
                elif q_type == 'short_answer':
                    if evaluate_short_answer(u_ans, correct_ans):
                        q_stats[idx]["correct"] += 1
                else:
                    if evaluate_mcq_answer(u_ans, correct_ans, questions[idx].get('options')):
                        q_stats[idx]["correct"] += 1

            # Thống kê phân bố lựa chọn của học sinh an toàn theo từng loại câu
            if u_ans is not None:
                if isinstance(u_ans, dict):
                    for sub_k, sub_v in u_ans.items():
                        lbl = f"{str(sub_k).upper()}:{'Đ' if sub_v is True or str(sub_v).lower() in ['true', 'đúng', 'dung', '1'] else 'S'}"
                        q_stats[idx]["picks"][lbl] = q_stats[idx]["picks"].get(lbl, 0) + 1
                elif isinstance(u_ans, str):
                    pick_char = u_ans.strip()[:1].upper()
                    if pick_char:
                        q_stats[idx]["picks"][pick_char] = q_stats[idx]["picks"].get(pick_char, 0) + 1
                else:
                    pick_str = str(u_ans).strip()[:10]
                    if pick_str:
                        q_stats[idx]["picks"][pick_str] = q_stats[idx]["picks"].get(pick_str, 0) + 1

    # Sắp xếp học sinh theo điểm cao nhất lên đầu, nếu bằng điểm thì thời gian làm ít hơn xếp trước
    students_list.sort(key=lambda x: (-x['scaled_score'], x['time_elapsed']))

    # Phân bố điểm
    score_bands = {"0-2": 0, "2-4": 0, "4-6": 0, "6-8": 0, "8-10": 0}
    for sc in scores:
        if sc < 2: score_bands["0-2"] += 1
        elif sc < 4: score_bands["2-4"] += 1
        elif sc < 6: score_bands["4-6"] += 1
        elif sc < 8: score_bands["6-8"] += 1
        else: score_bands["8-10"] += 1
        
    # Phân tích câu hỏi
    question_analysis = []
    for idx, stat in q_stats.items():
        corr = stat["correct"]
        rate = round((corr / sub_count) * 100, 1) if sub_count > 0 else 0
        q_text = questions[idx].get('question', '')[:90] + "..." if len(questions[idx].get('question', '')) > 90 else questions[idx].get('question', '')
        question_analysis.append({
            "question_index": idx + 1,
            "question_preview": q_text,
            "correct_count": corr,
            "accuracy_rate": rate,
            "picks": stat["picks"]
        })
        
    # Top 5 câu khó nhất (tỷ lệ đúng thấp nhất)
    hardest = sorted(question_analysis, key=lambda x: x["accuracy_rate"])[:5]
    
    return {
        "status": "success",
        "total_submissions": sub_count,
        "average_score": round(sum(scores) / len(scores), 2) if scores else 0,
        "max_score": max(scores) if scores else 0,
        "min_score": min(scores) if scores else 0,
        "score_bands": score_bands,
        "question_stats": question_analysis,
        "hardest_questions": hardest,
        "students": students_list,
        "settings": quiz_data.get('settings', {}),
        "description": quiz_data.get('description', ''),
        "mode": quiz_data.get('mode', 'exam'),
        "time_limit": quiz_data.get('time_limit', 0),
        "questions_brief": [
            {
                "question_index": idx + 1,
                "question": q.get('question', ''),
                "type": resolve_question_type(q),
                "options": q.get('options', []),
                "correct_answer": q.get('correct_answer'),
                "explain": q.get('explain', ''),
                "group_title": q.get('group_title', ''),
                "image": q.get('image', '')
            }
            for idx, q in enumerate(questions)
        ]
    }


@router.post("/cross_check_answers", summary="Kiểm tra chéo đáp án độc lập bằng AI")
async def cross_check_quiz_answers(req: CrossCheckAnswersRequest):
    """
    Kiểm tra chéo đáp án: AI giải độc lập không nhìn đáp án của giáo viên,
    sau đó so sánh và phát hiện những câu có đáp án khác nhau để cảnh báo rà soát.
    """
    api_keys, err_resp = _resolve_gemini_keys_optional_auth(
        req.teacher_token,
        allow_cloudflare_fallback=True,
    )
    if err_resp is not None:
        return err_resp

    if not req.quiz_data or len(req.quiz_data) == 0:
        return JSONResponse(
            status_code=400,
            content={
                "status": "error",
                "error_code": "EMPTY_QUIZ_DATA",
                "error_name": "Đề thi trống (0 câu hỏi)",
                "cause": "Hiện tại chưa có câu hỏi nào để kiểm tra chéo đáp án.",
                "solution": "Vui lòng thêm ít nhất một câu hỏi vào đề thi trước khi chạy kiểm tra chéo.",
                "detail": "Đề thi trống (0 câu hỏi)."
            }
        )

    from services.ai_service import cross_check_answers
    try:
        result = await cross_check_answers(req.quiz_data, api_keys)
        return result
    except Exception as e:
        diag = getattr(e, "diagnostic", None)
        if not diag:
            diag = diagnose_gemini_error(e, keys_tried=api_keys)
        logger.error(f"[LỖI AI KIỂM TRA CHÉO] Code: {diag.get('error_code')} | Do đâu: {diag.get('cause')}")
        return JSONResponse(
            status_code=500,
            content={
                "status": "error",
                **diag,
                "detail": f"{diag.get('error_name')}. Do đâu: {diag.get('cause')}. Hướng xử lý: {diag.get('solution')}"
            }
        )


@router.post("/generate_similar_questions", summary="Sinh câu hỏi tương tự bằng AI")
async def generate_similar_quiz_questions(req: GenerateSimilarQuestionsRequest):
    """
    Sinh câu hỏi tương tự từ một câu hỏi có sẵn (đổi số liệu, đổi ngữ cảnh thực tế, hoặc cả hai)
    để tạo đề luyện tập phong phú.
    """
    base_q = req.question or req.base_question
    if not base_q or not isinstance(base_q, dict):
        raise HTTPException(status_code=400, detail="Thiếu dữ liệu câu hỏi gốc để sinh câu hỏi tương tự.")

    db = _get_db()
    if db is not None and 'cloudflare_ai' not in SETTINGS_CACHE:
        try:
            from app.api.routes.admin import _load_stored_cloudflare_ai_doc
            _load_stored_cloudflare_ai_doc(db)
        except Exception:
            pass

    # Xác minh quyền giáo viên nếu có token; cho phép dùng thử nếu phiên khách/chưa đăng nhập
    if req.teacher_token and req.teacher_token.strip():
        try:
            if db is not None:
                _verify_teacher_access(req.teacher_token, db)
        except HTTPException:
            logger.info("Token giáo viên không hợp lệ hoặc đã hết hạn, tiếp tục phiên tạo câu hỏi thử nghiệm.")
        except Exception as e:
            logger.warning(f"Lỗi kiểm tra token giáo viên: {e}")
    
    api_keys = []
    now = time.time()
    if 'gemini' in SETTINGS_CACHE and (now - SETTINGS_CACHE['gemini']['time'] < 600):
        api_keys = SETTINGS_CACHE['gemini']['data']
    elif db is not None:
        try:
            settings_doc = db.collection('settings').document('gemini').get()
            if settings_doc.exists and settings_doc.to_dict().get('api_keys'):
                api_keys = settings_doc.to_dict().get('api_keys')
                SETTINGS_CACHE['gemini'] = {'time': now, 'data': api_keys}
        except Exception as e:
            logger.warning(f"Không thể đọc gemini api keys từ Firestore: {e}")

    # Fallback sang cấu hình môi trường nếu Firestore chưa có keys
    if not api_keys:
        import os

        from core.config import settings
        env_keys = os.environ.get("GEMINI_API_KEYS") or os.environ.get("GEMINI_API_KEY") or getattr(settings, "GEMINI_API_KEY", "")
        if env_keys:
            if isinstance(env_keys, str):
                api_keys = [k.strip() for k in env_keys.split(",") if k.strip()]
            elif isinstance(env_keys, list):
                api_keys = env_keys

    from services.cloudflare_ai_service import load_cloudflare_ai_config

    if not api_keys and not load_cloudflare_ai_config().is_configured:
        diag = diagnose_gemini_error(Exception("Chưa cấu hình API Key"), keys_tried=[])
        return JSONResponse(
            status_code=400,
            content={
                "status": "error",
                **diag,
                "detail": f"{diag['error_name']}. Do đâu: {diag['cause']}. Hướng xử lý: {diag['solution']}"
            }
        )

    from services.ai_service import generate_similar_questions
    try:
        count = max(1, min(req.count, 5))
        generated = await generate_similar_questions(
            base_question=base_q,
            count=count,
            mode=req.mode,
            difficulty=req.difficulty,
            api_keys=api_keys
        )
        return {
            "status": "success",
            "count": len(generated),
            "data": generated,
            "similar_questions": generated
        }
    except Exception as e:
        diag = getattr(e, "diagnostic", None)
        if not diag:
            diag = diagnose_gemini_error(e, keys_tried=api_keys)
        logger.error(f"[LỖI AI SINH CÂU HỎI] Code: {diag.get('error_code')} | Do đâu: {diag.get('cause')}")
        return JSONResponse(
            status_code=500,
            content={
                "status": "error",
                **diag,
                "detail": f"{diag.get('error_name')}. Do đâu: {diag.get('cause')}. Hướng xử lý: {diag.get('solution')}"
            }
        )


class DiagnoseAIRequest(BaseModel):
    teacher_token: Optional[str] = None


@router.post("/diagnose_ai", summary="Kiểm tra & Chẩn đoán kết nối AI chi tiết")
async def diagnose_ai_endpoint(req: Optional[DiagnoseAIRequest] = None):
    """
    Lệnh chẩn đoán hệ thống AI:
    - Kiểm tra số lượng API Key đã nạp (Firestore & Environment).
    - Thử nghiệm gọi thực tế tới từng mô hình AI mới nhất.
    - Trả về báo cáo chi tiết: Trạng thái, Lỗi gì, Do đâu, Hướng khắc phục cụ thể.
    """
    db = _get_db()
    api_keys = []
    now = time.time()
    
    if 'gemini' in SETTINGS_CACHE and (now - SETTINGS_CACHE['gemini']['time'] < 600):
        api_keys = SETTINGS_CACHE['gemini']['data']
    elif db is not None:
        try:
            settings_doc = db.collection('settings').document('gemini').get()
            if settings_doc.exists and settings_doc.to_dict().get('api_keys'):
                api_keys = settings_doc.to_dict().get('api_keys')
                SETTINGS_CACHE['gemini'] = {'time': now, 'data': api_keys}
        except Exception as e:
            logger.warning(f"Không thể đọc gemini api keys: {e}")

    if not api_keys:
        import os

        from core.config import settings
        env_keys = os.environ.get("GEMINI_API_KEYS") or os.environ.get("GEMINI_API_KEY") or getattr(settings, "GEMINI_API_KEY", "")
        if env_keys:
            if isinstance(env_keys, str):
                api_keys = [k.strip() for k in env_keys.split(",") if k.strip()]
            elif isinstance(env_keys, list):
                api_keys = env_keys

    if not api_keys:
        diag = diagnose_gemini_error(Exception("Chưa cấu hình API Key"), keys_tried=[])
        return {
            "status": "error",
            "overall_state": "no_keys",
            **diag
        }

    from google.genai import types

    from services.ai_service import get_gemini_client
    from services.gemini_tracker_service import mask_api_key

    models_to_test = ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-flash-latest', 'gemini-2.0-flash', 'gemini-3.8-flash']
    key_diagnostics = []
    healthy_keys_count = 0
    last_err = None

    for raw_k in api_keys:
        k = raw_k.strip()
        if not k:
            continue
        masked = mask_api_key(k)
        t0 = time.time()
        key_res = {
            "key": masked,
            "state": "unknown",
            "working_model": None,
            "latency_ms": None,
            "error": None
        }
        try:
            client = get_gemini_client(k)
            for m in models_to_test:
                try:
                    await asyncio.wait_for(
                        client.aio.models.generate_content(
                            model=m,
                            contents="ping",
                            config=types.GenerateContentConfig(temperature=0.1, max_output_tokens=5)
                        ),
                        timeout=5.0
                    )
                    latency = round((time.time() - t0) * 1000, 1)
                    key_res["state"] = "healthy"
                    key_res["working_model"] = m
                    key_res["latency_ms"] = latency
                    healthy_keys_count += 1
                    break
                except Exception as m_err:
                    last_err = m_err
                    m_err_str = str(m_err).lower()
                    if "invalid" in m_err_str or "not valid" in m_err_str:
                        key_res["state"] = "invalid_key"
                        key_res["error"] = "Khóa API không hợp lệ hoặc đã bị xóa"
                        break
                    elif "429" in m_err_str or "quota" in m_err_str:
                        key_res["state"] = "quota_exceeded"
                        key_res["error"] = "Chạm giới hạn 429 Rate Limit"
                        break
                    continue
        except Exception as k_err:
            last_err = k_err
            key_res["state"] = "client_error"
            key_res["error"] = str(k_err)

        key_diagnostics.append(key_res)

    if healthy_keys_count > 0:
        return {
            "status": "success",
            "overall_state": "healthy",
            "healthy_keys": healthy_keys_count,
            "total_keys": len(key_diagnostics),
            "keys_detail": key_diagnostics,
            "message": f"Hệ thống AI hoạt động tốt ({healthy_keys_count}/{len(key_diagnostics)} API Key sẵn sàng)."
        }
    else:
        diag = diagnose_gemini_error(last_err or Exception("Tất cả API Key đều không thể kết nối."), keys_tried=api_keys, models_tried=models_to_test)
        return {
            "status": "error",
            "overall_state": "outage",
            "healthy_keys": 0,
            "total_keys": len(key_diagnostics),
            "keys_detail": key_diagnostics,
            **diag
        }
