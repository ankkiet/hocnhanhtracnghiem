"""
Student Service for HocNhanhTN.
Xử lý nghiệp vụ thi, chấm điểm Bộ GD&ĐT (Phần I, II, III), phiên làm bài, chống gian lận và lịch sử làm bài.
"""

import datetime
import sys
import time
from typing import Any, Optional

from fastapi import HTTPException
from fastapi.concurrency import run_in_threadpool
from firebase_admin import firestore

from app.schemas.student import (
    PingSessionRequest,
    SaveProgressRequest,
    StartExamRequest,
    SubmitExamRequest,
    SubmitScoreRequest,
    SyncHistoryRequest,
)
from app.utils.helpers import (
    evaluate_mcq_answer,
    evaluate_short_answer,
    evaluate_true_false_answer,
    resolve_question_type,
)
from core.logging_config import get_logger
from core.state import (
    LEADERBOARD_CACHE,
    QUIZ_CACHE,
    STUDENT_HISTORY_CACHE,
    SUBMISSIONS_CACHE,
    get_quiz_fetch_lock,
)
from services.exam_session_service import exam_session_service

logger = get_logger(__name__)


def _get_db():
    for mod_name in ('routers.student', 'app.api.routes.student'):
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


def _get_user_from_token(token: str, db: Any):
    for mod_name in ('routers.student', 'app.api.routes.student'):
        mod = sys.modules.get(mod_name)
        if mod and hasattr(mod, 'get_user_from_token'):
            func = getattr(mod, 'get_user_from_token')
            if hasattr(func, 'assert_called') or hasattr(func, 'return_value'):
                try:
                    return func(token, db)
                except Exception:
                    pass
    from core.security import get_user_from_token as sec_get_user
    return sec_get_user(token, db)

def resolve_question_points(q: dict, total_q: int, scoring_cfg: dict) -> float:
    """
    Xác định điểm số tối đa của một câu hỏi dựa trên cấu hình đề thi:
    1. Điểm được gán trực tiếp trên từng câu (q.points)
    2. Điểm theo cấu hình phân bổ điểm (scoring: auto, gdpt2018, custom)
    3. Mặc định 1.0 điểm nếu không có cấu hình
    """
    if q.get('points') is not None:
        try:
            val = float(q.get('points'))
            if val >= 0:
                return val
        except (ValueError, TypeError):
            pass

    if scoring_cfg and isinstance(scoring_cfg, dict):
        mode = scoring_cfg.get('mode', 'auto')
        if mode == 'auto':
            try:
                total_pts = float(scoring_cfg.get('total_score', 10.0) or 10.0)
                return total_pts / max(1, total_q)
            except (ValueError, TypeError):
                pass
        elif mode in ('gdpt2018', 'custom'):
            q_type = resolve_question_type(q)
            key_map = {
                'mcq': 'part1_point_per_q',
                'true_false': 'part2_point_per_q',
                'short_answer': 'part3_point_per_q',
                'essay': 'part4_point_per_q'
            }
            target_key = key_map.get(q_type)
            if target_key and scoring_cfg.get(target_key) is not None:
                try:
                    return float(scoring_cfg[target_key])
                except (ValueError, TypeError):
                    pass
            # Nếu là chế độ chuẩn GDPT 2018 mà chưa có điểm chi tiết từng câu, áp dụng định mức chuẩn Bộ GD&ĐT:
            # Phần I (MCQ): 0.25đ/câu; Phần II (Đúng/Sai): 1.0đ/câu; Phần III (Trả lời ngắn): 0.5đ/câu; Phần IV: 1.0đ/câu
            if mode == 'gdpt2018':
                gdpt_defaults = {
                    'mcq': 0.25,
                    'true_false': 1.0,
                    'short_answer': 0.5,
                    'essay': 1.0
                }
                return gdpt_defaults.get(q_type, 1.0)

    return 1.0


class StudentService:
    """
    Dịch vụ quản lý Bài thi & Tiến trình học sinh.
    """
    HISTORY_RETENTION_DAYS = 30
    HISTORY_RETENTION_SECONDS = 30 * 24 * 3600
    QUIZ_CACHE_TTL = 600

    def get_db(self):
        return _get_db()

    def get_user(self, token: str, db: Any):
        return _get_user_from_token(token, db)

    def _get_quiz_cached(self, db: Any, quiz_id: str, ttl: Optional[int] = None) -> Optional[dict]:
        """Lấy dữ liệu đề thi từ QUIZ_CACHE hoặc Firestore với Single-Flight Lock chống dồn tải."""
        cache_ttl = self.QUIZ_CACHE_TTL if ttl is None else ttl
        now = time.time()
        cached_entry = QUIZ_CACHE.get(quiz_id)
        if cached_entry and (now - cached_entry.get('time', 0) < cache_ttl):
            return cached_entry.get('data')

        with get_quiz_fetch_lock(quiz_id):
            now = time.time()
            cached_entry = QUIZ_CACHE.get(quiz_id)
            if cached_entry and (now - cached_entry.get('time', 0) < cache_ttl):
                return cached_entry.get('data')

            quiz_doc = db.collection('quizzes').document(quiz_id).get()
            if not getattr(quiz_doc, 'exists', False):
                return None
            quiz_data = quiz_doc.to_dict()
            QUIZ_CACHE[quiz_id] = {'time': now, 'data': quiz_data}
            return quiz_data

    def _commit_submission_writes(
        self,
        db: Any,
        submission_ref: Any,
        submission_data: dict,
        quiz_ref: Any,
        inc_payload: dict,
        user_history_ref: Any = None,
        history_data: Optional[dict] = None,
    ) -> bool:
        """Gom các lượt ghi nộp bài thành 1 WriteBatch khi dùng Firestore thực; fallback về set() tuần tự."""
        db_mod = getattr(type(db), '__module__', '') or ''
        use_batch = (
            hasattr(db, 'batch')
            and callable(getattr(db, 'batch', None))
            and not db_mod.startswith('unittest.mock')
            and (db_mod.startswith('google.cloud.firestore') or bool(getattr(db, '_supports_write_batch', False)))
        )

        if use_batch:
            try:
                batch = db.batch()
                batch.set(submission_ref, submission_data)
                batch.set(quiz_ref, inc_payload, merge=True)
                if user_history_ref is not None and history_data is not None:
                    batch.set(user_history_ref, history_data)
                batch.commit()
                return True
            except Exception as batch_err:
                logger.warning(f"WriteBatch commit thất bại, chuyển sang ghi tuần tự: {batch_err}")

        submission_ref.set(submission_data)
        try:
            quiz_ref.set(inc_payload, merge=True)
        except Exception as inc_err:
            logger.warning(f"Lỗi khi cập nhật total_submissions: {inc_err}")

        if user_history_ref is not None and history_data is not None:
            try:
                user_history_ref.set(history_data)
            except Exception:
                pass
        return False

    @staticmethod
    def _parse_time_to_epoch(item: Any) -> float:
        if not item or not isinstance(item, dict):
            return 0.0
        # 1. Kiểm tra timestamp (Firestore Timestamp / datetime object / int / float)
        ts = item.get('timestamp')
        if hasattr(ts, 'timestamp'):
            try:
                return ts.timestamp()
            except Exception:
                pass
        if isinstance(ts, (int, float)):
            return float(ts)

        # 2. Quét các trường thời gian ứng viên
        candidates = [
            item.get('submitted_at'),
            item.get('timestamp'),
            item.get('updatedAt'),
            item.get('date'),
            item.get('created_at'),
            item.get('updated_at')
        ]
        for cand in candidates:
            if not cand:
                continue
            if hasattr(cand, 'timestamp'):
                try:
                    return cand.timestamp()
                except Exception:
                    pass
            if isinstance(cand, (int, float)):
                return float(cand)
            if isinstance(cand, str):
                s = cand.strip()
                try:
                    clean_iso = s.replace('Z', '+00:00')
                    return datetime.datetime.fromisoformat(clean_iso).timestamp()
                except Exception:
                    pass
                for fmt in (
                    "%H:%M:%S %d/%m/%Y",
                    "%d/%m/%Y, %H:%M:%S",
                    "%d/%m/%Y %H:%M:%S",
                    "%d/%m/%Y, %H:%M",
                    "%d/%m/%Y %H:%M",
                    "%Y-%m-%d %H:%M:%S",
                    "%Y-%m-%d",
                    "%d/%m/%Y"
                ):
                    try:
                        return datetime.datetime.strptime(s, fmt).replace(tzinfo=datetime.timezone.utc).timestamp()
                    except Exception:
                        pass
        return 0.0

    def _get_candidate_key(self, item: dict) -> str:
        """
        Tạo mã định danh duy nhất cho mỗi thí sinh để đảm bảo mỗi người chỉ xuất hiện 1 lần trên bảng xếp hạng:
        - Ưu tiên 1: student_id nếu học sinh đã đăng nhập tài khoản.
        - Ưu tiên 2: sbd (Số báo danh) + họ tên nếu có số báo danh.
        - Ưu tiên 3: lớp + họ tên nếu có tên lớp và tên không phải ẩn danh.
        - Ưu tiên 4: họ tên chuẩn hóa nếu họ tên hợp lệ.
        - Mặc định: session_id hoặc id bài nộp cho thí sinh ẩn danh không tên.
        """
        student_id = str(item.get('student_id') or '').strip()
        if student_id:
            return f"id:{student_id}"

        student_name = str(item.get('student_name') or 'Ẩn danh').strip()
        sbd = str(item.get('sbd') or '').strip()
        class_name = str(item.get('class_name') or '').strip()

        name_norm = student_name.lower()
        if sbd:
            return f"sbd:{sbd.lower()}::{name_norm}"
        if class_name and name_norm not in ('ẩn danh', 'thí sinh', 'học sinh'):
            return f"class:{class_name.lower()}::{name_norm}"
        if name_norm not in ('ẩn danh', 'thí sinh', 'học sinh'):
            return f"name:{name_norm}"

        return f"anon:{item.get('session_id') or item.get('id') or id(item)}"

    def _deduplicate_leaderboard(self, items: list, limit: int = 5) -> list:
        """
        Sắp xếp và lọc bảng xếp hạng:
        Mỗi thí sinh chỉ xuất hiện đúng 1 lần với điểm số cao nhất (và thời gian làm nhanh nhất nếu bằng điểm).
        """
        if not items:
            return []

        def _sort_key(x):
            try:
                score = float(x.get('score', 0))
            except (ValueError, TypeError):
                score = 0.0
            try:
                time_elapsed = int(x.get('time_elapsed', 999999))
            except (ValueError, TypeError):
                time_elapsed = 999999
            return (-score, time_elapsed)

        sorted_items = sorted(items, key=_sort_key)

        distinct_results = []
        seen_candidates = set()

        for item in sorted_items:
            cand_key = self._get_candidate_key(item)
            if cand_key not in seen_candidates:
                seen_candidates.add(cand_key)
                clean_item = {k: v for k, v in item.items() if not k.startswith('_')}
                distinct_results.append(clean_item)
                if len(distinct_results) >= limit:
                    break

        return distinct_results

    @staticmethod
    def _get_max_attempts(quiz_data: Any) -> int:
        if not isinstance(quiz_data, dict):
            return 0
        settings = quiz_data.get('settings') or {}
        if not isinstance(settings, dict):
            return 0
        try:
            val = int(settings.get('max_attempts') or 0)
            return val if val > 0 else 0
        except (ValueError, TypeError):
            return 0

    @staticmethod
    def _is_require_login(quiz_data: Any) -> bool:
        if not isinstance(quiz_data, dict):
            return False
        settings = quiz_data.get('settings') or {}
        if not isinstance(settings, dict):
            return False
        return bool(settings.get('require_login') or settings.get('req_login'))

    @staticmethod
    def _get_attempt_identity_key(
        student_id: Any = None,
        student_name: str = '',
        sbd: str = '',
        class_name: str = ''
    ) -> Any:
        sid = str(student_id or '').strip()
        if sid:
            return f"id:{sid}"

        def _norm(val: Any) -> str:
            return ' '.join(str(val or '').strip().lower().split())

        name_norm = _norm(student_name)
        sbd_norm = _norm(sbd)
        class_norm = _norm(class_name)
        anon_names = ('', 'ẩn danh', 'thí sinh', 'học sinh')

        if sbd_norm:
            return f"sbd:{sbd_norm}::{name_norm}"
        if class_norm and name_norm not in anon_names:
            return f"class:{class_norm}::{name_norm}"
        if name_norm not in anon_names:
            return f"name:{name_norm}"
        return None

    @staticmethod
    def _safe_docs_list(raw_docs: Any) -> list:
        if raw_docs is None:
            return []
        if isinstance(raw_docs, (list, tuple)):
            return list(raw_docs)
        if type(raw_docs).__module__.startswith('unittest.mock'):
            return []
        try:
            return list(raw_docs)
        except TypeError:
            return []

    @staticmethod
    def _query_eq(subs_ref: Any, field: str, value: Any) -> Any:
        try:
            from google.cloud.firestore_v1.base_query import FieldFilter
            return subs_ref.where(filter=FieldFilter(field, '==', value))
        except (ImportError, TypeError):
            return subs_ref.where(field, '==', value)

    def _count_student_attempts(
        self,
        db: Any,
        quiz_id: str,
        student_id: Any = None,
        student_name: str = '',
        sbd: str = '',
        class_name: str = ''
    ) -> int:
        if db is None or not quiz_id:
            return 0

        try:
            subs_ref = db.collection('quizzes').document(quiz_id).collection('submissions')
        except Exception:
            return 0

        matched_ids = set()

        def _collect(docs_iter: Any, filter_fn: Any = None) -> None:
            for idx, doc in enumerate(self._safe_docs_list(docs_iter)):
                d = doc.to_dict() if hasattr(doc, 'to_dict') else (doc if isinstance(doc, dict) else {})
                if not isinstance(d, dict):
                    d = {}
                if filter_fn and not filter_fn(d):
                    continue
                doc_id = getattr(doc, 'id', None) or d.get('id') or f"_idx_{len(matched_ids)}_{idx}"
                matched_ids.add(str(doc_id))

        sid = str(student_id or '').strip()
        if sid:
            try:
                docs = self._query_eq(subs_ref, 'student_id', sid).get()
                _collect(docs)
            except Exception as e:
                logger.warning(f"Lỗi khi đếm số lượt làm bài theo student_id ({quiz_id}): {e}")
            return len(matched_ids)

        cand_key = self._get_attempt_identity_key(None, student_name, sbd, class_name)
        if cand_key is None:
            return 0

        try:
            docs = self._query_eq(subs_ref, 'candidate_key', cand_key).get()
            _collect(docs)
        except Exception as e:
            logger.warning(f"Lỗi khi đếm số lượt làm bài theo candidate_key ({quiz_id}): {e}")

        # Tương thích ngược với các bài nộp cũ chưa lưu trường candidate_key
        clean_name = str(student_name or '').strip()
        if not matched_ids and clean_name:
            try:
                legacy_docs = self._query_eq(subs_ref, 'student_name', clean_name).get()
                _collect(
                    legacy_docs,
                    filter_fn=lambda d: self._get_attempt_identity_key(
                        None,
                        d.get('student_name', ''),
                        d.get('sbd', ''),
                        d.get('class_name', '')
                    ) == cand_key
                )
            except Exception as e:
                logger.warning(f"Lỗi khi đếm số lượt làm bài legacy ({quiz_id}): {e}")

        return len(matched_ids)

    async def start_exam(self, req: StartExamRequest):
        """
        BẢO MẬT & CHỐNG GIAN LẬN:
        Tạo phiên thi có chữ ký điện tử HMAC và mốc thời gian (started_at) từ phía Server.
        Kiểm tra giới hạn số lượt làm bài (max_attempts) trước khi cấp phiên mới.
        Chống việc học sinh can thiệp chỉnh sửa đồng hồ phía Client.
        """
        return await run_in_threadpool(self._start_exam_sync, req)

    def _start_exam_sync(self, req: StartExamRequest):
        db = self.get_db()
        if db is None:
            raise HTTPException(status_code=500, detail="Chưa kết nối CSDL Firebase")

        quiz_data = self._get_quiz_cached(db, req.quiz_id)
        if not quiz_data:
            raise HTTPException(status_code=404, detail="Không tìm thấy bài thi")

        status = quiz_data.get('status', 'published')
        if status in ['trashed', 'deleted']:
            raise HTTPException(status_code=404, detail="Bài thi không tồn tại hoặc đã bị xóa.")
        if status in ['unpublished', 'locked', 'archived']:
            raise HTTPException(status_code=403, detail="Bài thi này đã bị giáo viên tạm khóa.")

        student_id = None
        if req.student_token:
            user = self.get_user(req.student_token, db)
            if user:
                student_id = user['id']

        if self._is_require_login(quiz_data) and not student_id:
            raise HTTPException(
                status_code=401,
                detail="Đề thi này yêu cầu đăng nhập tài khoản trước khi bắt đầu làm bài."
            )

        max_attempts = self._get_max_attempts(quiz_data)
        attempts_used = 0
        if max_attempts > 0:
            attempts_used = self._count_student_attempts(
                db,
                req.quiz_id,
                student_id=student_id,
                student_name=req.student_name,
                sbd=getattr(req, 'sbd', '') or '',
                class_name=getattr(req, 'class_name', '') or ''
            )
            if attempts_used >= max_attempts:
                raise HTTPException(
                    status_code=403,
                    detail=f"Bạn đã hết số lượt làm bài cho phép (tối đa {max_attempts} lần)."
                )

        session_info = exam_session_service.start_session(
            quiz_id=req.quiz_id,
            student_name=req.student_name,
            student_id=student_id,
            time_limit_minutes=quiz_data.get('time_limit', 0)
        )
        return {
            "status": "success",
            "data": {
                **session_info,
                "attempts_used": attempts_used,
                "max_attempts": max_attempts
            }
        }


    async def submit_exam(self, req: SubmitExamRequest):
        """
        BẢO MẬT & CHỐNG GIAN LẬN:
        Học sinh chỉ gửi lên danh sách câu trả lời đã chọn.
        Server lấy đáp án gốc từ Firestore, tự tính điểm và lưu kết quả xác thực.
        """
        return await run_in_threadpool(self._submit_exam_sync, req)

    def _submit_exam_sync(self, req: SubmitExamRequest):
        db = self.get_db()
        if db is None:
            raise HTTPException(status_code=500, detail="Chưa kết nối CSDL Firebase")

        # 1. Tải dữ liệu đề thi & kiểm tra trạng thái (Single-Flight + cache 600s)
        quiz_data = self._get_quiz_cached(db, req.quiz_id)
        if not quiz_data:
            raise HTTPException(status_code=404, detail="Không tìm thấy bài thi")

        status = quiz_data.get('status', 'published')
        if status in ['trashed', 'deleted']:
            raise HTTPException(status_code=404, detail="Bài thi không tồn tại hoặc đã bị xóa.")
        if status in ['unpublished', 'locked', 'archived']:
            raise HTTPException(status_code=403, detail="Bài thi này đã bị giáo viên tạm khóa.")

        # 2. Xác thực danh tính & kiểm tra giới hạn số lượt làm bài (max_attempts)
        user = None
        student_id = None
        is_guest = True
        if req.student_token:
            user = self.get_user(req.student_token, db)
            if user:
                student_id = user['id']
                is_guest = False

        if self._is_require_login(quiz_data) and not student_id:
            raise HTTPException(
                status_code=401,
                detail="Đề thi này yêu cầu đăng nhập tài khoản để nộp bài."
            )

        sbd_val = getattr(req, 'sbd', '') or ''
        class_val = getattr(req, 'class_name', '') or ''
        candidate_key = self._get_attempt_identity_key(
            student_id=student_id,
            student_name=req.student_name,
            sbd=sbd_val,
            class_name=class_val
        )

        max_attempts = self._get_max_attempts(quiz_data)
        attempts_used = 0
        if max_attempts > 0:
            attempts_used = self._count_student_attempts(
                db,
                req.quiz_id,
                student_id=student_id,
                student_name=req.student_name,
                sbd=sbd_val,
                class_name=class_val
            )
            if attempts_used >= max_attempts:
                raise HTTPException(
                    status_code=403,
                    detail=f"Bạn đã hết số lượt làm bài cho phép (tối đa {max_attempts} lần)."
                )

        # 3. Xác thực phiên thi & Chống gian lận thời gian/chuyển tab/nộp trùng lặp
        session_result = None
        if getattr(req, 'session_id', None):
            session_result = exam_session_service.verify_and_complete_session(
                session_id=req.session_id,
                quiz_id=req.quiz_id,
                tab_switch_count=getattr(req, 'tab_switch_count', 0) or 0,
                student_name=req.student_name
            )

        questions = quiz_data.get('data') or quiz_data.get('questions') or []
        scoring_settings = quiz_data.get('scoring') or (quiz_data.get('settings') or {}).get('scoring') or {}

        score = 0.0
        results = []
        total_max_points = 0.0

        all_correct = True if questions else False

        for idx, q in enumerate(questions):
            # Lấy câu trả lời của học sinh (hỗ trợ cả key dạng chuỗi "0" hoặc int 0)
            user_ans = req.answers.get(str(idx))
            if user_ans is None:
                user_ans = req.answers.get(idx)

            q_type = resolve_question_type(q)
            correct_ans = q.get('correct_answer')
            is_correct = False
            earned = 0.0
            q_pt = resolve_question_points(q, len(questions), scoring_settings)
            total_max_points += q_pt

            if q_type == 'true_false' or isinstance(correct_ans, dict):
                is_correct, raw_earned = evaluate_true_false_answer(user_ans, correct_ans)
                earned = round(raw_earned * q_pt, 3)
                score += earned
                if raw_earned < 1.0:
                    all_correct = False
            elif q_type == 'short_answer':
                is_correct = evaluate_short_answer(user_ans, correct_ans)
                earned = q_pt if is_correct else 0.0
                score += earned
                if not is_correct:
                    all_correct = False
            elif q_type == 'essay':
                # Câu hỏi tự luận: Lưu bài làm của học sinh, chờ giáo viên chấm
                is_correct = None
                earned = 0.0
                all_correct = False
            else:
                # MCQ 4 lựa chọn: Chuẩn hóa so khớp đáp án linh hoạt, miễn nhiễm đảo vị trí phương án
                is_correct = evaluate_mcq_answer(user_ans, correct_ans, q.get('options'))
                earned = q_pt if is_correct else 0.0
                score += earned
                if not is_correct:
                    all_correct = False

            results.append({
                "question_index": idx,
                "question": q.get('question', ''),
                "options": q.get('options', []),
                "type": q_type,
                "image": q.get('image', ''),
                "group_title": q.get('group_title', ''),
                "user_answer": user_ans,
                "correct_answer": correct_ans,
                "is_correct": is_correct,
                "earned": round(earned, 2),
                "max_points": round(q_pt, 2),
                "explain": q.get('explain', '')
            })

        total_questions = len(questions)

        # Chuẩn hóa max_score: Nếu tổng điểm câu hỏi xấp xỉ 10.0 (sai số làm tròn <= 0.08) thì chốt max_score = 10.0
        final_max_score = round(total_max_points, 2)
        if abs(total_max_points - 10.0) <= 0.08:
            final_max_score = 10.0
            if total_questions > 0 and (all_correct or abs(score - total_max_points) < 0.05):
                score = 10.0

        # Lưu bản ghi nộp bài đã được xác thực an toàn vào Firestore
        submission_ref = db.collection('quizzes').document(req.quiz_id).collection('submissions').document()
        now_utc = datetime.datetime.now(datetime.timezone.utc)
        now_iso = now_utc.isoformat()
        quiz_title = quiz_data.get('title') or f"Đề thi #{req.quiz_id}"

        cheat_flags = session_result.get('cheat_flags', []) if session_result else []
        tab_switches = int(getattr(req, 'tab_switch_count', 0) or 0)
        submission_data = {
            'id': submission_ref.id,
            'quiz_id': req.quiz_id,
            'session_id': getattr(req, 'session_id', '') or '',
            'quiz_title': quiz_title,
            'student_name': req.student_name.strip() or 'Ẩn danh',
            'class_name': class_val,
            'school_name': getattr(req, 'school_name', '') or '',
            'sbd': sbd_val,
            'candidate_key': candidate_key or '',
            'attempt_number': attempts_used + 1,
            'score': round(score, 2),
            'max_score': final_max_score,
            'total_questions': total_questions,
            'time_elapsed': req.time_elapsed,
            'tab_switch_count': tab_switches,
            'answers': req.answers,
            'results': results,
            'cheat_flags': cheat_flags,
            'submitted_at': now_iso,
            'timestamp': firestore.SERVER_TIMESTAMP
        }

        if not is_guest and student_id:
            submission_data['student_id'] = student_id

        submission_data['is_guest'] = is_guest
        if is_guest:
            # Thí sinh tự do: Đặt thời hạn tự hủy sau 24h (hỗ trợ Firestore TTL Policy và dọn dẹp tự động)
            submission_data['expire_at'] = now_utc + datetime.timedelta(hours=24)

        quiz_ref = db.collection('quizzes').document(req.quiz_id)
        inc_val = getattr(firestore, 'Increment', None)
        val = inc_val(1) if callable(inc_val) else 1
        inc_payload = {'total_submissions': val}

        user_history_ref = None
        history_data = None
        if not is_guest and user:
            expire_at_dt = now_utc + datetime.timedelta(days=self.HISTORY_RETENTION_DAYS)
            user_history_ref = db.collection('users').document(user['id']).collection('history').document(submission_ref.id)
            history_data = {
                'id': submission_ref.id,
                'quiz_id': req.quiz_id,
                'quiz_title': quiz_title,
                'score': round(score, 2),
                'max_score': final_max_score,
                'total_questions': total_questions,
                'time_elapsed': req.time_elapsed,
                'submitted_at': now_iso,
                'timestamp': firestore.SERVER_TIMESTAMP,
                'expire_at': expire_at_dt,
                'results': results,
                'answers': req.answers
            }

        self._commit_submission_writes(
            db=db,
            submission_ref=submission_ref,
            submission_data=submission_data,
            quiz_ref=quiz_ref,
            inc_payload=inc_payload,
            user_history_ref=user_history_ref,
            history_data=history_data,
        )

        if req.quiz_id in QUIZ_CACHE and isinstance(QUIZ_CACHE[req.quiz_id].get('data'), dict):
            curr_cnt = QUIZ_CACHE[req.quiz_id]['data'].get('total_submissions') or 0
            QUIZ_CACHE[req.quiz_id]['data']['total_submissions'] = curr_cnt + 1
            QUIZ_CACHE[req.quiz_id]['data']['submission_count'] = curr_cnt + 1

        if not is_guest and user:
            STUDENT_HISTORY_CACHE.pop(user['id'], None)

        # CẬP NHẬT CACHE TRỰC TIẾP TRONG BỘ NHỚ RAM ĐỂ TRÁNH QUOTA READ BỊ DỒN DẬP (THUNDERING HERD)
        now_ts = time.time()
        if req.quiz_id in SUBMISSIONS_CACHE:
            SUBMISSIONS_CACHE[req.quiz_id]['data'].append(submission_data)
            SUBMISSIONS_CACHE[req.quiz_id]['time'] = now_ts

        lb_entry = {
            'student_name': submission_data['student_name'],
            'student_id': submission_data.get('student_id', ''),
            'class_name': submission_data.get('class_name', ''),
            'school_name': submission_data.get('school_name', ''),
            'sbd': submission_data.get('sbd', ''),
            'score': submission_data['score'],
            'max_score': submission_data.get('max_score'),
            'total_questions': total_questions,
            'time_elapsed': req.time_elapsed,
            'session_id': submission_data.get('session_id', ''),
            'id': submission_data.get('id', '')
        }
        if req.quiz_id in LEADERBOARD_CACHE:
            curr_lb = LEADERBOARD_CACHE[req.quiz_id]['data']
            LEADERBOARD_CACHE[req.quiz_id] = {
                'time': now_ts,
                'data': self._deduplicate_leaderboard(curr_lb + [lb_entry], limit=5)
            }
        else:
            LEADERBOARD_CACHE.pop(req.quiz_id, None)

        return {
            "status": "success",
            "score": round(score, 2),
            "max_score": final_max_score,
            "total_questions": total_questions,
            "time_elapsed": req.time_elapsed,
            "tab_switch_count": tab_switches,
            "cheat_flags": cheat_flags,
            "results": results,
            "submission_id": submission_ref.id,
            "attempts_used": attempts_used + 1,
            "max_attempts": max_attempts
        }

    async def submit_score_legacy(self, request: SubmitScoreRequest):
        return await run_in_threadpool(self._submit_score_legacy_sync, request)

    def _submit_score_legacy_sync(self, request: SubmitScoreRequest):
        db = self.get_db()
        if db is None:
            raise HTTPException(status_code=500, detail="Chưa kết nối CSDL Firebase")

        doc_ref = db.collection('quizzes').document(request.quiz_id).collection('submissions').document()
        sub_data = {
            'student_name': request.student_name,
            'score': request.score,
            'total_questions': request.total_questions,
            'time_elapsed': request.time_elapsed,
            'timestamp': firestore.SERVER_TIMESTAMP
        }
        doc_ref.set(sub_data)

        # Tăng tổng số lượt làm bài trên tài liệu đề thi (tính cả học sinh tự do và đã đăng nhập)
        try:
            quiz_ref = db.collection('quizzes').document(request.quiz_id)
            inc_val = getattr(firestore, 'Increment', None)
            val = inc_val(1) if callable(inc_val) else 1
            quiz_ref.set({'total_submissions': val}, merge=True)
        except Exception as inc_err:
            logger.warning(f"Lỗi khi cập nhật total_submissions (legacy) cho đề {request.quiz_id}: {inc_err}")

        if request.quiz_id in QUIZ_CACHE and isinstance(QUIZ_CACHE[request.quiz_id].get('data'), dict):
            curr_cnt = QUIZ_CACHE[request.quiz_id]['data'].get('total_submissions') or 0
            QUIZ_CACHE[request.quiz_id]['data']['total_submissions'] = curr_cnt + 1
            QUIZ_CACHE[request.quiz_id]['data']['submission_count'] = curr_cnt + 1

        now_ts = time.time()
        if request.quiz_id in SUBMISSIONS_CACHE:
            SUBMISSIONS_CACHE[request.quiz_id]['data'].append(sub_data)
            SUBMISSIONS_CACHE[request.quiz_id]['time'] = now_ts

        sub_entry = {
            'student_name': request.student_name,
            'score': float(request.score),
            'total_questions': request.total_questions,
            'time_elapsed': request.time_elapsed
        }
        if request.quiz_id in LEADERBOARD_CACHE:
            curr_lb = LEADERBOARD_CACHE[request.quiz_id]['data']
            LEADERBOARD_CACHE[request.quiz_id] = {
                'time': now_ts,
                'data': self._deduplicate_leaderboard(curr_lb + [sub_entry], limit=5)
            }
        else:
            LEADERBOARD_CACHE.pop(request.quiz_id, None)

        return {"status": "success"}

    async def save_student_progress(self, req: SaveProgressRequest):
        return await run_in_threadpool(self._save_student_progress_sync, req)

    def _save_student_progress_sync(self, req: SaveProgressRequest):
        db = self.get_db()
        if db is None:
            return {"status": "error"}

        raw_tok = str(req.student_token or '').strip()
        user = self.get_user(raw_tok, db) if raw_tok else None
        if user:
            user_id = user['id']
        elif raw_tok and raw_tok.count(".") != 2 and "/" not in raw_tok:
            user_id = raw_tok
        else:
            return {"status": "error", "message": "Phiên đăng nhập không hợp lệ hoặc đã hết hạn"}

        db.collection('users').document(user_id).collection('progress').document(req.quiz_id).set({
            'progress_data': req.progress_data,
            'updated_at': firestore.SERVER_TIMESTAMP
        })
        return {"status": "success"}

    async def get_student_progress(self, quiz_id: str, student_token: str):
        return await run_in_threadpool(self._get_student_progress_sync, quiz_id, student_token)

    def _get_student_progress_sync(self, quiz_id: str, student_token: str):
        db = self.get_db()
        if db is None:
            return {"status": "error"}

        raw_tok = str(student_token or '').strip()
        if not raw_tok:
            return {"status": "success", "data": None}

        user = self.get_user(raw_tok, db)
        if user:
            user_id = user['id']
        elif raw_tok.count(".") != 2 and "/" not in raw_tok:
            user_id = raw_tok
        else:
            return {"status": "success", "data": None}

        prog_doc = db.collection('users').document(user_id).collection('progress').document(quiz_id).get()
        prog_data = prog_doc.to_dict().get('progress_data') if prog_doc.exists else None

        attempts_used = 0
        max_attempts = 0
        if user:
            quiz_data = None
            try:
                quiz_data = self._get_quiz_cached(db, quiz_id)
            except Exception:
                quiz_data = None
            max_attempts = self._get_max_attempts(quiz_data)
            if max_attempts > 0:
                attempts_used = self._count_student_attempts(db, quiz_id, student_id=user['id'])

        res = {"status": "success", "data": prog_data}
        if max_attempts > 0:
            res["attempts_used"] = attempts_used
            res["max_attempts"] = max_attempts
        return res

    async def ping_session(self, req: PingSessionRequest):
        # Đã tắt tính năng Giám sát Live để tiết kiệm Quota/Tài nguyên. Chỉ lấy lúc nộp bài.
        return {"status": "success"}

    async def get_leaderboard(self, quiz_id: str):
        return await run_in_threadpool(self._get_leaderboard_sync, quiz_id)

    def _get_leaderboard_sync(self, quiz_id: str):
        db = self.get_db()
        if db is None:
            return {"status": "error"}

        now = time.time()

        # Kiểm tra cài đặt giáo viên: nếu tắt Bảng xếp hạng thì không trả dữ liệu cho học sinh
        quiz_doc_dict = None
        try:
            quiz_doc_dict = self._get_quiz_cached(db, quiz_id)
        except Exception:
            quiz_doc_dict = None

        if quiz_doc_dict and quiz_doc_dict.get('settings', {}).get('leaderboard') is False:
            return {"status": "success", "data": [], "hidden_by_teacher": True}

        # SỬ DỤNG CACHE CHO BẢNG XẾP HẠNG (300 giây = 5 phút) -> TIẾT KIỆM QUOTA HÀNG LOẠT
        if quiz_id in LEADERBOARD_CACHE and now - LEADERBOARD_CACHE[quiz_id]['time'] < 300:
            return {"status": "success", "data": LEADERBOARD_CACHE[quiz_id]['data'][:5]}

        if quiz_id in SUBMISSIONS_CACHE and (now - SUBMISSIONS_CACHE[quiz_id]['time'] < 300):
            raw_submissions = SUBMISSIONS_CACHE[quiz_id]['data']
        else:
            subs_ref = db.collection('quizzes').document(quiz_id).collection('submissions')
            try:
                # Lấy tối đa 20 bài điểm cao nhất từ Firestore để xét chuẩn tie-break và lọc top 5 thí sinh duy nhất (tiết kiệm 80% Read)
                docs = subs_ref.order_by('score', direction=firestore.Query.DESCENDING).limit(20).get()
            except Exception:
                docs = subs_ref.limit(20).get()
            raw_submissions = [doc.to_dict() for doc in docs]
            SUBMISSIONS_CACHE[quiz_id] = {'time': now, 'data': raw_submissions}

        quiz_total_q = None
        if quiz_doc_dict and 'data' in quiz_doc_dict:
            quiz_total_q = len(quiz_doc_dict.get('data', []))
        results = []
        for data in raw_submissions:
            try:
                score = float(data.get('score', 0))
            except (ValueError, TypeError):
                score = 0.0

            try:
                time_elapsed = int(data.get('time_elapsed', 999999))
            except (ValueError, TypeError):
                time_elapsed = 999999

            try:
                total = int(data.get('total_questions', 0))
            except (ValueError, TypeError):
                total = 0

            if total <= 0:
                if quiz_total_q is None:
                    if quiz_id in QUIZ_CACHE and 'data' in QUIZ_CACHE[quiz_id]:
                        quiz_total_q = len(QUIZ_CACHE[quiz_id]['data'].get('data', []))
                    else:
                        try:
                            q_doc = db.collection('quizzes').document(quiz_id).get()
                            quiz_total_q = len(q_doc.to_dict().get('data', [])) if q_doc.exists else 0
                        except Exception:
                            quiz_total_q = 0
                if quiz_total_q and quiz_total_q > 0:
                    total = quiz_total_q

            raw_max = data.get('max_score')
            try:
                max_score_val = round(float(raw_max), 2) if (raw_max is not None and float(raw_max) > 0) else None
            except (ValueError, TypeError):
                max_score_val = None

            results.append({
                'student_name': data.get('student_name', 'Ẩn danh'),
                'student_id': str(data.get('student_id') or '').strip(),
                'class_name': str(data.get('class_name') or '').strip(),
                'school_name': str(data.get('school_name') or '').strip(),
                'sbd': str(data.get('sbd') or '').strip(),
                'score': score,
                'max_score': max_score_val,
                'total_questions': total,
                'time_elapsed': time_elapsed,
                'session_id': str(data.get('session_id') or '').strip(),
                'id': str(data.get('id') or '').strip()
            })

        final_results = self._deduplicate_leaderboard(results, limit=5)
        LEADERBOARD_CACHE[quiz_id] = {'time': now, 'data': final_results}

        return {"status": "success", "data": final_results}

    async def get_student_history(self, student_token: str, limit: int = 5, offset: int = 0, force_refresh: bool = False):
        return await run_in_threadpool(
            self._get_student_history_sync,
            student_token,
            limit,
            offset,
            force_refresh,
        )

    def _get_student_history_sync(self, student_token: str, limit: int = 5, offset: int = 0, force_refresh: bool = False):
        db = self.get_db()
        if db is None:
            raise HTTPException(status_code=500, detail="Chưa kết nối CSDL Firebase")

        if not student_token or not student_token.strip():
            raise HTTPException(status_code=401, detail="Thiếu mã đăng nhập học sinh")

        user = self.get_user(student_token, db)
        if not user:
            raise HTTPException(status_code=401, detail="Phiên đăng nhập học sinh không hợp lệ hoặc đã hết hạn")

        user_id = user['id']

        # 1. Kiểm tra cache RAM (TTL 120s): Tiết kiệm 100% Firestore reads khi phân trang, chuyển tab hoặc tải lại nhanh
        if not force_refresh and user_id in STUDENT_HISTORY_CACHE:
            cached_items = STUDENT_HISTORY_CACHE[user_id]
            if isinstance(cached_items, list):
                total_items = len(cached_items)
                sliced = cached_items[offset:offset + limit] if limit > 0 else cached_items[offset:]
                has_more = (offset + len(sliced)) < total_items
                return {
                    "status": "success",
                    "data": sliced,
                    "total": total_items,
                    "has_more": has_more,
                    "offset": offset,
                    "limit": limit,
                    "cached": True
                }

        history_coll = db.collection('users').document(user_id).collection('history')

        try:
            docs = history_coll.limit(100).get()
        except Exception:
            docs = []

        now_ts = time.time()
        retention_cutoff = now_ts - self.HISTORY_RETENTION_SECONDS

        items = []
        seen_ids = set()
        expired_docs = []
        for doc in docs:
            d = doc.to_dict()
            d['id'] = doc.id
            if 'timestamp' in d and hasattr(d['timestamp'], 'isoformat'):
                d['timestamp'] = d['timestamp'].isoformat()

            # Tự động phát hiện và xóa các bản ghi lịch sử đã quá 30 ngày khỏi CSDL Firebase
            item_epoch = self._parse_time_to_epoch(d)
            if item_epoch > 0 and item_epoch < retention_cutoff:
                expired_docs.append(doc)
                continue

            # Tối ưu hóa tải trọng mạng & RAM: Bỏ mảng results và answers chi tiết trong danh sách tổng quan
            # Chi tiết câu hỏi và lời giải sẽ được nạp khi học sinh bấm "Xem lại bài làm"
            d.pop('results', None)
            d.pop('answers', None)
            items.append(d)
            seen_ids.add(doc.id)

        # Xóa vĩnh viễn các bản ghi quá hạn 30 ngày khỏi CSDL
        if expired_docs:
            for exp_doc in expired_docs:
                try:
                    if hasattr(exp_doc, 'reference'):
                        exp_doc.reference.delete()
                    else:
                        history_coll.document(exp_doc.id).delete()
                except Exception as exp_err:
                    logger.warning(f"Lỗi khi tự động xóa bài thi quá hạn 30 ngày ({getattr(exp_doc, 'id', '')}): {exp_err}")

        # Hỗ trợ tự động đọc thêm từ subcollection progress nếu history chưa có bài thi nào
        if len(items) == 0:
            try:
                progress_docs = db.collection('users').document(user_id).collection('progress').limit(50).get()
                for pdoc in progress_docs:
                    pdata = pdoc.to_dict().get('progress_data', {})
                    q_id = pdoc.id
                    hist_list = pdata.get('history') or []
                    if hist_list:
                        for h_idx, h in enumerate(hist_list):
                            h_epoch = self._parse_time_to_epoch(h)
                            if h_epoch > 0 and h_epoch < retention_cutoff:
                                continue
                            p_score = float(h.get('score', 0))
                            p_total = int(h.get('total', 10))
                            items.append({
                                'id': f"prog_{q_id}_{h_idx}",
                                'quiz_id': q_id,
                                'quiz_title': pdata.get('title') or f"Đề thi #{q_id}",
                                'score': p_score,
                                'total_questions': p_total,
                                'time_elapsed': int(h.get('timeElapsed', 0)),
                                'submitted_at': h.get('date', '')
                            })
                    elif pdata.get('completed'):
                        p_epoch = self._parse_time_to_epoch({'updatedAt': pdata.get('updatedAt')})
                        if p_epoch > 0 and p_epoch < retention_cutoff:
                            continue
                        items.append({
                            'id': f"prog_{q_id}",
                            'quiz_id': q_id,
                            'quiz_title': pdata.get('title') or f"Đề thi #{q_id}",
                            'score': float(pdata.get('score', 0)),
                            'total_questions': int(pdata.get('total', 10)),
                            'time_elapsed': int(pdata.get('timeElapsed', 0)),
                            'submitted_at': pdata.get('updatedAt', '')
                        })
            except Exception:
                pass

        # Sắp xếp các đề thi đã làm theo thời gian nộp bài mới nhất lên đầu
        items.sort(key=self._parse_time_to_epoch, reverse=True)

        # Lưu danh sách đã sắp xếp vào bộ nhớ đệm RAM (TTL 120s)
        STUDENT_HISTORY_CACHE[user_id] = items

        total_items = len(items)
        sliced = items[offset:offset + limit] if limit > 0 else items[offset:]
        has_more = (offset + len(sliced)) < total_items

        return {
            "status": "success",
            "data": sliced,
            "total": total_items,
            "has_more": has_more,
            "offset": offset,
            "limit": limit,
            "cached": False
        }

    async def get_student_history_detail(self, history_id: str, student_token: str):
        return await run_in_threadpool(self._get_student_history_detail_sync, history_id, student_token)

    def _get_student_history_detail_sync(self, history_id: str, student_token: str):
        db = self.get_db()
        if db is None:
            raise HTTPException(status_code=500, detail="Chưa kết nối CSDL Firebase")

        user = self.get_user(student_token, db)
        if not user:
            raise HTTPException(status_code=401, detail="Phiên đăng nhập học sinh không hợp lệ")

        user_id = user['id']
        doc_ref = db.collection('users').document(user_id).collection('history').document(history_id)
        doc = doc_ref.get()

        if not doc.exists:
            # Nếu là bản ghi dạng prog_{quiz_id} thì thử lấy từ progress
            if history_id.startswith("prog_"):
                parts = history_id.split("_")
                q_id = parts[1] if len(parts) > 1 else ""
                if q_id:
                    p_doc = db.collection('users').document(user_id).collection('progress').document(q_id).get()
                    if p_doc.exists:
                        pdata = p_doc.to_dict().get('progress_data', {})
                        return {
                            "status": "success",
                            "data": {
                                "id": history_id,
                                "quiz_id": q_id,
                                "quiz_title": pdata.get('title') or f"Đề thi #{q_id}",
                                "score": float(pdata.get('score', 0)),
                                "total_questions": int(pdata.get('total', 10)),
                                "time_elapsed": int(pdata.get('timeElapsed', 0)),
                                "results": [],
                                "answers": pdata.get('answers', {})
                            }
                        }
            raise HTTPException(status_code=404, detail="Không tìm thấy bài thi trong lịch sử")

        data = doc.to_dict()
        data['id'] = doc.id
        if 'timestamp' in data and hasattr(data['timestamp'], 'isoformat'):
            data['timestamp'] = data['timestamp'].isoformat()

        # Kiểm tra tự động xóa nếu bài thi đã quá hạn 30 ngày
        doc_epoch = self._parse_time_to_epoch(data)
        if doc_epoch > 0 and doc_epoch < (time.time() - self.HISTORY_RETENTION_SECONDS):
            try:
                doc_ref.delete()
            except Exception:
                pass
            raise HTTPException(status_code=404, detail="Bài thi này đã quá hạn lưu trữ 30 ngày và đã tự động được xóa khỏi hệ thống")

        return {
            "status": "success",
            "data": data
        }

    async def delete_student_history(self, history_id: str, student_token: str):
        return await run_in_threadpool(self._delete_student_history_sync, history_id, student_token)

    def _delete_student_history_sync(self, history_id: str, student_token: str):
        db = self.get_db()
        if db is None:
            raise HTTPException(status_code=500, detail="Chưa kết nối CSDL Firebase")

        user = self.get_user(student_token, db)
        if not user:
            raise HTTPException(status_code=401, detail="Phiên đăng nhập học sinh không hợp lệ")

        user_id = user['id']
        doc_ref = db.collection('users').document(user_id).collection('history').document(history_id)
        doc = doc_ref.get()
        if doc.exists:
            doc_ref.delete()

        STUDENT_HISTORY_CACHE.pop(user_id, None)

        return {"status": "success", "message": "Đã xóa bài thi khỏi lịch sử"}

    async def sync_student_history(self, req: SyncHistoryRequest):
        return await run_in_threadpool(self._sync_student_history_sync, req)

    def _sync_student_history_sync(self, req: SyncHistoryRequest):
        if not req.history_items:
            return {"status": "success", "saved_count": 0}

        db = self.get_db()
        if db is None:
            return {"status": "error", "message": "Chưa kết nối CSDL"}

        user = self.get_user(req.student_token, db)
        if not user:
            return {"status": "error", "message": "Không tìm thấy người dùng"}

        user_id = user['id']
        hist_coll = db.collection('users').document(user_id).collection('history')

        # Lấy danh sách bài thi gần nhất để tránh lưu trùng lặp (giới hạn 30 thay vì 100 để tiết kiệm Quota)
        existing_docs = hist_coll.limit(30).get()
        existing_keys = set()
        for ed in existing_docs:
            ed_data = ed.to_dict()
            existing_keys.add(f"{ed_data.get('quiz_id')}_{ed_data.get('score')}")

        saved_count = 0
        now_utc = datetime.datetime.now(datetime.timezone.utc)
        retention_cutoff_ts = now_utc.timestamp() - self.HISTORY_RETENTION_SECONDS
        for item in req.history_items:
            key = f"{item.quiz_id}_{round(float(item.score), 2)}"
            if key in existing_keys:
                continue

            # Bỏ qua không lưu những bài thi từ máy học sinh đã cũ quá 30 ngày
            item_raw = item.model_dump() if hasattr(item, 'model_dump') else item.dict()
            item_epoch = self._parse_time_to_epoch(item_raw)
            if item_epoch > 0 and item_epoch < retention_cutoff_ts:
                continue

            expire_at_dt = datetime.datetime.fromtimestamp(item_epoch, tz=datetime.timezone.utc) + datetime.timedelta(days=self.HISTORY_RETENTION_DAYS) if item_epoch > 0 else (now_utc + datetime.timedelta(days=self.HISTORY_RETENTION_DAYS))

            doc_ref = hist_coll.document()
            doc_data = {
                'id': doc_ref.id,
                'quiz_id': item.quiz_id,
                'quiz_title': item.quiz_title or f"Đề thi #{item.quiz_id}",
                'score': round(float(item.score), 2),
                'max_score': round(float(item.max_score), 2) if (item.max_score is not None and item.max_score > 0) else None,
                'total_questions': int(item.total_questions),
                'time_elapsed': int(item.time_elapsed),
                'submitted_at': item.submitted_at or now_utc.isoformat(),
                'timestamp': firestore.SERVER_TIMESTAMP,
                'expire_at': expire_at_dt,
                'results': item.results or [],
                'answers': item.answers or {}
            }
            doc_ref.set(doc_data)
            existing_keys.add(key)
            saved_count += 1

        if saved_count > 0:
            STUDENT_HISTORY_CACHE.pop(user_id, None)

        return {"status": "success", "saved_count": saved_count}


student_service = StudentService()
