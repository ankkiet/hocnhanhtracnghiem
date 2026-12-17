"""
Trạng thái dùng chung toàn hệ thống (Application Shared State).
Được nâng cấp với BoundedTTLCache (giới hạn RAM + tự động thu hồi TTL)
và PersistentTaskStore (lưu trữ tác vụ nền bền vững hai tầng RAM + Disk).
"""

import threading
from typing import Any, Dict, List

from core.cache import BoundedTTLCache
from core.task_store import PersistentTaskStore

# Caches to save Firebase Quota (giới hạn số lượng mục & TTL rõ ràng chống rò rỉ RAM)
QUIZ_CACHE = BoundedTTLCache(max_size=500, default_ttl=900, name="quizzes")
LEADERBOARD_CACHE = BoundedTTLCache(max_size=200, default_ttl=60, name="leaderboard")
SUBMISSIONS_CACHE = BoundedTTLCache(max_size=300, default_ttl=180, name="submissions")
USER_CACHE = BoundedTTLCache(max_size=1000, default_ttl=1800, name="users")
SETTINGS_CACHE = BoundedTTLCache(max_size=100, default_ttl=600, name="settings")
STUDENT_HISTORY_CACHE = BoundedTTLCache(max_size=500, default_ttl=120, name="student_history")

# Security & Session Tracking
EXAM_SESSIONS = BoundedTTLCache(max_size=1000, default_ttl=7200, name="exam_sessions")
AUDIT_LOGS: List[Dict[str, Any]] = []  # Ring buffer for administrative & security audit events
REFRESH_TOKENS = BoundedTTLCache(max_size=1000, default_ttl=1209600, name="refresh_tokens")

# Persistent Task Store (RAM + Disk fallback)
active_tasks = PersistentTaskStore(max_size=500, default_ttl=900)
task_store = active_tasks

_QUIZ_FETCH_LOCKS_GUARD = threading.Lock()
_QUIZ_FETCH_LOCKS: Dict[str, threading.Lock] = {}


def get_quiz_fetch_lock(quiz_id: str) -> threading.Lock:
    """Trả về khóa đồng bộ theo từng quiz_id để chống cache stampede khi nhiều luồng đọc cùng lúc."""
    key = str(quiz_id or "").strip()
    with _QUIZ_FETCH_LOCKS_GUARD:
        if len(_QUIZ_FETCH_LOCKS) > 2000:
            unlocked_keys = [k for k, lk in _QUIZ_FETCH_LOCKS.items() if not lk.locked()]
            for k in unlocked_keys[:1000]:
                _QUIZ_FETCH_LOCKS.pop(k, None)
        lock = _QUIZ_FETCH_LOCKS.get(key)
        if lock is None:
            lock = threading.Lock()
            _QUIZ_FETCH_LOCKS[key] = lock
        return lock
