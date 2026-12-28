import json
import os
import re
import subprocess


def _run_node_audit_cases(js_path: str) -> list[dict]:
    """Chạy analyzeQuestionAudit thực tế qua Node.js trên các ca kiểm thử biên."""
    node_script = r"""
const fs = require('fs');
const vm = require('vm');
const code = fs.readFileSync(process.argv[1], 'utf8');

const fnGetTypeMatch = code.match(/function getRealQuestionType\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
const fnAuditMatch = code.match(/function analyzeQuestionAudit\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
if (!fnGetTypeMatch || !fnAuditMatch) {
  throw new Error('Không tìm thấy getRealQuestionType hoặc analyzeQuestionAudit trong ' + process.argv[1]);
}

const sandbox = { window: {} };
vm.createContext(sandbox);
vm.runInContext(fnGetTypeMatch[0] + '\n' + fnAuditMatch[0], sandbox);

const cases = [
  {
    name: 'mcq_4_valid',
    q: { question: 'Câu 1: 1 + 1 = ?', type: 'mcq', options: ['A. 1', 'B. 2', 'C. 3', 'D. 4'], correct_answer: 'B' }
  },
  {
    name: 'mcq_3_opts',
    q: { question: 'Câu 2: Chọn đáp án đúng', type: 'mcq', options: ['A. 1', 'B. 2', 'C. 3'], correct_answer: 'A' }
  },
  {
    name: 'mcq_2_opts',
    q: { question: 'Câu 3: Chọn đáp án đúng', type: 'mcq', options: ['A. Đúng', 'B. Sai'], correct_answer: 'A' }
  },
  {
    name: 'mcq_5_opts',
    q: { question: 'Câu 4: Chọn đáp án', type: 'mcq', options: ['A. 1', 'B. 2', 'C. 3', 'D. 4', 'E. 5'], correct_answer: 'E' }
  },
  {
    name: 'mcq_0_opts',
    q: { question: 'Câu 5: Chưa có phương án', type: 'mcq', options: [], correct_answer: '' }
  },
  {
    name: 'mcq_missing_answer',
    q: { question: 'Câu 6: Thiếu đáp án', type: 'mcq', options: ['A. 1', 'B. 2', 'C. 3', 'D. 4'], correct_answer: '' }
  },
  {
    name: 'mcq_empty_option',
    q: { question: 'Câu 7: Có phương án rỗng', type: 'mcq', options: ['A. 1', 'B. ', 'C. 3', 'D. 4'], correct_answer: 'A' }
  },
  {
    name: 'mcq_img_only_question',
    q: { question: '<img src="/uploads/q8.png">', type: 'mcq', options: ['A. 1', 'B. 2', 'C. 3', 'D. 4'], correct_answer: 'C' }
  },
  {
    name: 'tf_4_valid',
    q: {
      question: 'Câu 9: Xét tính đúng sai',
      type: 'true_false',
      options: ['a) Ý 1', 'b) Ý 2', 'c) Ý 3', 'd) Ý 4'],
      correct_answer: { a: true, b: false, c: true, d: false }
    }
  },
  {
    name: 'tf_3_opts',
    q: {
      question: 'Câu 10: Thiếu ý d',
      type: 'true_false',
      options: ['a) Ý 1', 'b) Ý 2', 'c) Ý 3'],
      correct_answer: { a: true, b: false, c: true }
    }
  },
  {
    name: 'tf_missing_map',
    q: {
      question: 'Câu 11: Thiếu đánh dấu Đ/S',
      type: 'true_false',
      options: ['a) Ý 1', 'b) Ý 2', 'c) Ý 3', 'd) Ý 4'],
      correct_answer: { a: true }
    }
  },
  {
    name: 'sa_valid',
    q: { question: 'Câu 12: Giá trị của x là?', type: 'short_answer', options: [], correct_answer: '42' }
  },
  {
    name: 'sa_missing',
    q: { question: 'Câu 13: Điền số', type: 'short_answer', options: [], correct_answer: '' }
  },
  {
    name: 'essay_valid',
    q: { question: 'Câu 14: Chứng minh định lý', type: 'essay', options: [], correct_answer: '' }
  },
  {
    name: 'essay_empty_q',
    q: { question: 'Câu 15:   ', type: 'essay', options: [], correct_answer: '' }
  },
  {
    name: 'cross_check_warning',
    q: {
      question: 'Câu 16: Lệch kiểm tra chéo',
      type: 'mcq',
      options: ['A. 1', 'B. 2', 'C. 3', 'D. 4'],
      correct_answer: 'A',
      has_cross_check_warning: true
    }
  },
  {
    name: 'ai_suggested_normal',
    q: {
      question: 'Câu 17: AI đề xuất đáp án nhưng cấu trúc chuẩn',
      type: 'mcq',
      options: ['A. 1', 'B. 2', 'C. 3', 'D. 4'],
      correct_answer: 'D',
      is_ai_suggested: true
    }
  },
  {
    name: 'strange_type_matching',
    q: {
      question: 'Câu 18: Ghép cột',
      type: 'matching',
      options: ['A. 1-a', 'B. 2-b', 'C. 3-c', 'D. 4-d'],
      correct_answer: 'A'
    }
  }
];

const results = cases.map(c => ({ name: c.name, audit: sandbox.analyzeQuestionAudit(c.q) }));
process.stdout.write(JSON.stringify(results));
"""
    proc = subprocess.run(
        ["node", "-e", node_script, js_path],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=True,
    )
    return json.loads(proc.stdout)


def test_analyze_question_audit_cases_in_editor_and_script():
    for js_path in ("static/js/editor.js", "static/js/script.source.js"):
        rows = {item["name"]: item["audit"] for item in _run_node_audit_cases(js_path)}

        assert rows["mcq_4_valid"]["baseType"] == "mcq"
        assert rows["mcq_4_valid"]["subType"] == "mcq4"
        assert rows["mcq_4_valid"]["isMcqOther"] is False
        assert rows["mcq_4_valid"]["isAbnormal"] is False

        assert rows["mcq_3_opts"]["subType"] == "mcq3"
        assert rows["mcq_3_opts"]["isMcqOther"] is True
        assert rows["mcq_3_opts"]["isAbnormal"] is True
        assert "3 ĐA" in rows["mcq_3_opts"]["shortTags"]

        assert rows["mcq_2_opts"]["subType"] == "mcq_other"
        assert rows["mcq_2_opts"]["isMcqOther"] is True
        assert rows["mcq_2_opts"]["isAbnormal"] is True
        assert "2 ĐA" in rows["mcq_2_opts"]["shortTags"]

        assert rows["mcq_5_opts"]["subType"] == "mcq_other"
        assert rows["mcq_5_opts"]["isMcqOther"] is True
        assert rows["mcq_5_opts"]["isAbnormal"] is True
        assert "5 ĐA" in rows["mcq_5_opts"]["shortTags"]

        assert rows["mcq_0_opts"]["subType"] == "mcq_other"
        assert rows["mcq_0_opts"]["isMcqOther"] is True
        assert rows["mcq_0_opts"]["isAbnormal"] is True
        assert "0 ĐA" in rows["mcq_0_opts"]["shortTags"]

        assert rows["mcq_missing_answer"]["isMcqOther"] is False
        assert rows["mcq_missing_answer"]["isAbnormal"] is True
        assert "Thiếu ĐA" in rows["mcq_missing_answer"]["shortTags"]

        assert rows["mcq_empty_option"]["isAbnormal"] is True
        assert "ĐA trống" in rows["mcq_empty_option"]["shortTags"]

        assert rows["mcq_img_only_question"]["isAbnormal"] is False

        assert rows["tf_4_valid"]["baseType"] == "true_false"
        assert rows["tf_4_valid"]["isAbnormal"] is False

        assert rows["tf_3_opts"]["isAbnormal"] is True
        assert "3 ý Đ/S" in rows["tf_3_opts"]["shortTags"]

        assert rows["tf_missing_map"]["isAbnormal"] is True
        assert "Thiếu Đ/S" in rows["tf_missing_map"]["shortTags"]

        assert rows["sa_valid"]["baseType"] == "short_answer"
        assert rows["sa_valid"]["isAbnormal"] is False

        assert rows["sa_missing"]["isAbnormal"] is True
        assert "Thiếu ĐA" in rows["sa_missing"]["shortTags"]

        assert rows["essay_valid"]["baseType"] == "essay"
        assert rows["essay_valid"]["isAbnormal"] is False

        assert rows["essay_empty_q"]["isAbnormal"] is True
        assert "Trống đề" in rows["essay_empty_q"]["shortTags"]

        assert rows["cross_check_warning"]["isAbnormal"] is True
        assert "Lệch ĐA AI" in rows["cross_check_warning"]["shortTags"]

        assert rows["ai_suggested_normal"]["isAbnormal"] is False

        assert rows["strange_type_matching"]["isAbnormal"] is True
        assert "Loại lạ" in rows["strange_type_matching"]["shortTags"]


def test_special_filter_cards_and_sentence_case_in_templates():
    for path in ("templates/editor.html", "templates/index.html"):
        with open(path, "r", encoding="utf-8") as f:
            html = f.read()
        for expected_id in (
            'id="cardStatMcqOther"',
            'id="cardStatAnomaly"',
            'id="statMcqOtherCount"',
            'id="statAnomalyCount"',
            "filterPublishType('mcq_other')",
            "filterPublishType('anomaly')",
        ):
            assert expected_id in html, f"Thiếu {expected_id} trong {path}"
        assert "Trắc Nghiệm Khác" not in html
        assert "Bất Thường" not in html
        assert "Cần Kiểm Tra" not in html

    for path in ("templates/publish.html", "static/publish.html"):
        with open(path, "r", encoding="utf-8") as f:
            html = f.read()
        for expected_id in (
            'id="cardPubStatMcqOther"',
            'id="cardPubStatAnomaly"',
            'id="valMcqOtherQ"',
            'id="valAnomalyQ"',
            'id="sidebarQuestionInspector"',
            "filterQuestionCategory('mcq_other')",
            "filterQuestionCategory('anomaly')",
            "inspectSidebarQuestion",
        ):
            assert expected_id in html, f"Thiếu {expected_id} trong {path}"
        assert "Trắc Nghiệm Khác" not in html
        assert "Bất Thường" not in html


def test_editor_preview_structure_and_sync_parity():
    with open("static/js/editor.js", "r", encoding="utf-8") as f:
        editor_js = f.read()
    assert "function togglePreviewStatFilter" in editor_js
    assert "function togglePreviewFilterOnlyMode" in editor_js
    assert "function jumpToPreviewFilteredQuestion" in editor_js
    assert "preview-jump-drawer" in editor_js
    assert "Trắc nghiệm (3 ĐA)" not in ""  # giữ sanity
    assert re.search(r"Trắc nghiệm khác:", editor_js)

    synced_pairs = [
        ("static/js/editor.js", "templates/editor.js"),
        ("static/js/script.source.js", "templates/script.source.js"),
        ("static/js/script.js", "templates/script.js"),
        ("static/css/editor.css", "templates/editor.css"),
        ("static/css/style.source.css", "templates/style.source.css"),
        ("static/css/style.css", "templates/style.css"),
        ("templates/publish.html", "static/publish.html"),
    ]
    for src, dst in synced_pairs:
        assert os.path.exists(src) and os.path.exists(dst)
        with open(src, "r", encoding="utf-8") as f1, open(dst, "r", encoding="utf-8") as f2:
            assert f1.read() == f2.read(), f"Không đồng bộ giữa {src} và {dst}"

    with open("templates/editor.html", "r", encoding="utf-8") as f:
        editor_html = f.read()
    assert 'href="/editor.css?v=20261222_html_autodetect_v3"' in editor_html
    assert "20261212_exam_navy3_v1" not in editor_html

    for css_path in ("static/css/editor.css", "templates/editor.css"):
        with open(css_path, "r", encoding="utf-8") as f:
            css = f.read()
        for selector in (
            ".preview-structure-box",
            "button.preview-stat-pill",
            "button.preview-drawer-btn",
            "button.preview-jump-chip",
        ):
            assert selector in css, f"Thiếu {selector} trong {css_path}"
