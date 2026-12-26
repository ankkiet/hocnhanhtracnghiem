import os
import sys
from unittest.mock import MagicMock, patch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from fastapi.testclient import TestClient
from main import app
from core.state import QUIZ_CACHE

def test_quiz_status_and_cache_invalidation():
    client = TestClient(app)

    # 1. Mock a trashed quiz
    mock_trashed_doc = MagicMock()
    mock_trashed_doc.exists = True
    mock_trashed_doc.to_dict.return_value = {
        'title': 'De Thi Da Xoa',
        'data': [{'question': '1+1=?', 'options': ['1', '2'], 'correct_answer': 'B'}],
        'status': 'trashed',
        'creator_id': 'teacher_123'
    }

    mock_db = MagicMock()
    mock_db.collection.return_value.document.return_value.get.return_value = mock_trashed_doc

    with patch('services.firebase_service.get_db', return_value=mock_db), \
         patch('app.services.quiz_service._get_db', return_value=mock_db), \
         patch('app.api.routes.teacher._get_db', return_value=mock_db):

        # Student fetching trashed quiz -> Must return 404 (not 200)
        QUIZ_CACHE.pop('quiz_trashed_123', None)
        res = client.get('/api/get_quiz/quiz_trashed_123')
        assert res.status_code == 404, f"Expected 404 for trashed quiz, got {res.status_code}"
        assert "xóa" in res.json().get('detail', '').lower()
        print("Test 1 Passed: Trashed quiz returns 404 for students")

        # 2. Mock an unpublished (locked) quiz
        mock_locked_doc = MagicMock()
        mock_locked_doc.exists = True
        mock_locked_doc.to_dict.return_value = {
            'title': 'De Thi Da Khoa',
            'data': [{'question': '1+1=?', 'options': ['1', '2'], 'correct_answer': 'B'}],
            'status': 'unpublished',
            'creator_id': 'teacher_123'
        }
        mock_db.collection.return_value.document.return_value.get.return_value = mock_locked_doc

        QUIZ_CACHE.pop('quiz_locked_123', None)
        res_locked = client.get('/api/get_quiz/quiz_locked_123')
        assert res_locked.status_code == 403, f"Expected 403 for locked quiz, got {res_locked.status_code}"
        assert "khóa" in res_locked.json().get('detail', '').lower()
        print("Test 2 Passed: Locked/unpublished quiz returns 403 for students")

        # 3. Test Cache Invalidation on toggle_publish
        QUIZ_CACHE['quiz_test_cache'] = {'time': 9999999999, 'data': {'status': 'unpublished'}}
        assert 'quiz_test_cache' in QUIZ_CACHE

        mock_user = {'id': 'teacher_123', 'role': 'teacher'}
        with patch('app.api.routes.teacher._verify_teacher_access', return_value=(mock_user, 'teacher_123')):
            res_toggle = client.post('/api/teacher/toggle_publish', json={
                'teacher_token': 'fake_token',
                'quiz_id': 'quiz_test_cache',
                'status': 'published'
            })
            assert res_toggle.status_code == 200
            assert 'quiz_test_cache' not in QUIZ_CACHE, "QUIZ_CACHE must be evicted on toggle_publish!"
            print("Test 3 Passed: toggle_publish successfully evicts QUIZ_CACHE")

        # 4. Test Cache Invalidation on quiz_action (trash & permanent)
        QUIZ_CACHE['quiz_test_trash'] = {'time': 9999999999, 'data': {'status': 'published'}}
        with patch('app.api.routes.teacher._verify_teacher_access', return_value=(mock_user, 'teacher_123')):
            res_act = client.post('/api/teacher/quiz_action', json={
                'teacher_token': 'fake_token',
                'quiz_id': 'quiz_test_trash',
                'action': 'trash'
            })
            assert res_act.status_code == 200
            assert 'quiz_test_trash' not in QUIZ_CACHE, "QUIZ_CACHE must be evicted on trash action!"
            print("Test 4 Passed: quiz_action('trash') successfully evicts QUIZ_CACHE")

        QUIZ_CACHE['quiz_test_perm'] = {'time': 9999999999, 'data': {'status': 'trashed'}}
        with patch('app.api.routes.teacher._verify_teacher_access', return_value=(mock_user, 'teacher_123')):
            res_perm = client.post('/api/teacher/quiz_action', json={
                'teacher_token': 'fake_token',
                'quiz_id': 'quiz_test_perm',
                'action': 'permanent'
            })
            assert res_perm.status_code == 200
            assert 'quiz_test_perm' not in QUIZ_CACHE, "QUIZ_CACHE must be evicted on permanent delete!"
            print("Test 5 Passed: quiz_action('permanent') successfully evicts QUIZ_CACHE")

    print("\nALL QUIZ STATUS & CACHE TESTS PASSED 100%!")

def test_quiz_bulk_action_endpoints_and_security():
    client = TestClient(app)

    docs_map = {
        'q_own_1': {'title': 'De 1', 'status': 'published', 'creator_id': 'teacher_123', 'data': []},
        'q_own_2': {'title': 'De 2', 'status': 'unpublished', 'creator_id': 'teacher_123', 'data': []},
        'q_other': {'title': 'De gv khac', 'status': 'published', 'creator_id': 'other_teacher', 'data': []},
    }

    def _make_doc_ref(qid):
        ref = MagicMock()
        doc_snap = MagicMock()
        if qid in docs_map:
            doc_snap.exists = True
            doc_snap.to_dict.return_value = docs_map[qid]
        else:
            doc_snap.exists = False
            doc_snap.to_dict.return_value = None
        ref.get.return_value = doc_snap
        ref.collection.return_value.limit.return_value.stream.return_value = []
        return ref

    mock_db = MagicMock()
    mock_db.collection.return_value.document.side_effect = _make_doc_ref
    mock_user = {'id': 'teacher_123', 'role': 'teacher'}

    with patch('services.firebase_service.get_db', return_value=mock_db), \
         patch('app.api.routes.teacher._get_db', return_value=mock_db), \
         patch('app.api.routes.teacher._verify_teacher_access', return_value=(mock_user, 'teacher_123')):

        # 1. Invalid action -> 400
        res_bad_action = client.post('/api/teacher/quiz_bulk_action', json={
            'teacher_token': 'fake_token',
            'quiz_ids': ['q_own_1'],
            'action': 'drop_all'
        })
        assert res_bad_action.status_code == 400

        # 2. Empty quiz_ids -> 400
        res_empty = client.post('/api/teacher/quiz_bulk_action', json={
            'teacher_token': 'fake_token',
            'quiz_ids': ['  ', ''],
            'action': 'trash'
        })
        assert res_empty.status_code == 400

        # 3. Bulk trash with mixed ownership + duplicate ID + missing ID
        QUIZ_CACHE['q_own_1'] = {'time': 9999999999, 'data': {}}
        QUIZ_CACHE['q_own_2'] = {'time': 9999999999, 'data': {}}
        res_trash = client.post('/api/teacher/quiz_bulk_action', json={
            'teacher_token': 'fake_token',
            'quiz_ids': ['q_own_1', 'q_own_1', 'q_own_2', 'q_other', 'q_missing'],
            'action': 'trash'
        })
        assert res_trash.status_code == 200
        body = res_trash.json()
        assert body['status'] == 'success'
        assert body['requested_count'] == 4
        assert body['processed_count'] == 2
        assert body['processed_ids'] == ['q_own_1', 'q_own_2']
        assert len(body['failed']) == 2
        assert 'q_own_1' not in QUIZ_CACHE
        assert 'q_own_2' not in QUIZ_CACHE

        # 4. Bulk restore, publish, unpublish
        for act in ('restore', 'publish', 'unpublish'):
            QUIZ_CACHE['q_own_1'] = {'time': 9999999999, 'data': {}}
            res_act = client.post('/api/teacher/quiz_bulk_action', json={
                'teacher_token': 'fake_token',
                'quiz_ids': ['q_own_1', 'q_own_2'],
                'action': act
            })
            assert res_act.status_code == 200
            assert res_act.json()['processed_count'] == 2
            assert 'q_own_1' not in QUIZ_CACHE

        # 5. Bulk permanent delete
        QUIZ_CACHE['q_own_1'] = {'time': 9999999999, 'data': {}}
        QUIZ_CACHE['q_own_2'] = {'time': 9999999999, 'data': {}}
        res_perm = client.post('/api/teacher/quiz_bulk_action', json={
            'teacher_token': 'fake_token',
            'quiz_ids': ['q_own_1', 'q_own_2'],
            'action': 'permanent'
        })
        assert res_perm.status_code == 200
        assert res_perm.json()['processed_count'] == 2
        assert 'q_own_1' not in QUIZ_CACHE
        assert 'q_own_2' not in QUIZ_CACHE

        # 6. Only unauthorized quiz -> 403
        res_forbid = client.post('/api/teacher/quiz_bulk_action', json={
            'teacher_token': 'fake_token',
            'quiz_ids': ['q_other'],
            'action': 'permanent'
        })
        assert res_forbid.status_code == 403

def test_permanent_delete_cleans_over_500_submissions_and_student_progress():
    client = TestClient(app)
    quiz_id = 'quiz_many_subs'

    def _make_sub(idx, student_id=None):
        sub = MagicMock()
        sub.reference = f'sub_ref_{idx}'
        sub.to_dict.return_value = {'student_id': student_id} if student_id else {}
        return sub

    batch_1 = [_make_sub(i, 'stu_1' if i % 2 == 0 else 'stu_2') for i in range(400)]
    batch_2 = [_make_sub(400 + i, 'stu_1' if i == 0 else '') for i in range(250)]
    batches_queue = [batch_1, batch_2, []]

    quiz_doc_ref = MagicMock()
    quiz_doc_snap = MagicMock()
    quiz_doc_snap.exists = True
    quiz_doc_snap.to_dict.return_value = {'title': 'De Nhieu Bai Nop', 'creator_id': 'teacher_123', 'data': []}
    quiz_doc_ref.get.return_value = quiz_doc_snap
    quiz_doc_ref.collection.return_value.limit.return_value.stream.side_effect = lambda: batches_queue.pop(0)

    deleted_progress_refs = []
    def _make_user_doc(sid):
        user_ref = MagicMock()
        def _make_prog_doc(qid):
            prog_ref = f'users/{sid}/progress/{qid}'
            deleted_progress_refs.append(prog_ref)
            return prog_ref
        user_ref.collection.return_value.document.side_effect = _make_prog_doc
        return user_ref

    mock_batch = MagicMock()
    mock_db = MagicMock()
    mock_db.batch.return_value = mock_batch

    def _collection_router(name):
        coll = MagicMock()
        if name == 'quizzes':
            coll.document.return_value = quiz_doc_ref
        elif name == 'users':
            coll.document.side_effect = _make_user_doc
        return coll

    mock_db.collection.side_effect = _collection_router
    mock_user = {'id': 'teacher_123', 'role': 'teacher'}

    QUIZ_CACHE[quiz_id] = {'time': 9999999999, 'data': {}}
    with patch('services.firebase_service.get_db', return_value=mock_db), \
         patch('app.api.routes.teacher._get_db', return_value=mock_db), \
         patch('app.api.routes.teacher._verify_teacher_access', return_value=(mock_user, 'teacher_123')):
        res = client.post('/api/teacher/quiz_action', json={
            'teacher_token': 'fake_token',
            'quiz_id': quiz_id,
            'action': 'permanent'
        })

    assert res.status_code == 200
    assert quiz_id not in QUIZ_CACHE
    assert quiz_doc_ref.delete.call_count == 1

    # 650 submissions + 2 unique student progress docs = 652 deletes across 3 commits
    assert mock_batch.delete.call_count == 652
    assert mock_batch.commit.call_count == 3
    assert set(deleted_progress_refs) == {f'users/stu_1/progress/{quiz_id}', f'users/stu_2/progress/{quiz_id}'}

if __name__ == '__main__':
    test_quiz_status_and_cache_invalidation()
    test_quiz_bulk_action_endpoints_and_security()
    test_permanent_delete_cleans_over_500_submissions_and_student_progress()
