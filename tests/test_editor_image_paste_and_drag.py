# -*- coding: utf-8 -*-
"""
Kiểm thử hồi quy cho việc dán (paste), sao chép (copy) và kéo thả (drag-and-drop) ảnh trong Code Editor.
"""

import hashlib
import re
from pathlib import Path


BASE_DIR = Path(__file__).resolve().parent.parent


def test_editor_assets_synced_with_templates():
    pairs = [
        ("static/js/editor.js", "templates/editor.js"),
        ("static/css/editor.css", "templates/editor.css"),
    ]
    for src_rel, dst_rel in pairs:
        src_hash = hashlib.sha256((BASE_DIR / src_rel).read_bytes()).hexdigest()
        dst_hash = hashlib.sha256((BASE_DIR / dst_rel).read_bytes()).hexdigest()
        assert src_hash == dst_hash, f"{src_rel} chưa được đồng bộ sang {dst_rel}"


def test_editor_css_enforces_image_drag_and_pointer_events():
    for css_rel in ("static/css/editor.css", "templates/editor.css"):
        css = (BASE_DIR / css_rel).read_text(encoding="utf-8")
        block_match = re.search(r"#codeEditor img\s*\{([^}]+)\}", css)
        assert block_match, f"Không tìm thấy #codeEditor img trong {css_rel}"
        block = block_match.group(1)
        assert "-webkit-user-drag: element !important;" in block
        assert "pointer-events: auto !important;" in block

        preview_match = re.search(r"#preview-content img\s*\{([^}]+)\}", css)
        assert preview_match, f"Không tìm thấy #preview-content img trong {css_rel}"
        assert "-webkit-user-drag: element !important;" in preview_match.group(1)


def test_editor_js_insert_image_does_not_force_center():
    for js_rel in ("static/js/editor.js", "templates/editor.js"):
        js = (BASE_DIR / js_rel).read_text(encoding="utf-8")
        assert "const DEFAULT_EDITOR_IMG_STYLE = " in js
        assert "display: inline-block; vertical-align: middle; float: none;" in js

        insert_fn = re.search(r"function insertImageToEditor\(srcUrl\)\s*\{([\s\S]*?)^\}", js, re.M)
        assert insert_fn, f"Không tìm thấy insertImageToEditor trong {js_rel}"
        assert "margin: 8px auto" not in insert_fn.group(1)
        assert "display: block" not in insert_fn.group(1)
        assert "normalizeEditorImageElement" in insert_fn.group(1)

        range_fn = re.search(r"function insertImageAtRange\(srcUrl,\s*range\)\s*\{([\s\S]*?)^\}", js, re.M)
        assert range_fn, f"Không tìm thấy insertImageAtRange trong {js_rel}"
        assert "img.style.margin = '8px auto'" not in range_fn.group(1)
        assert "img.style.display = 'block'" not in range_fn.group(1)
        assert "img.style.display = 'inline-block'" in range_fn.group(1)


def test_editor_js_paste_drag_copy_and_align_fixes():
    for js_rel in ("static/js/editor.js", "templates/editor.js"):
        js = (BASE_DIR / js_rel).read_text(encoding="utf-8")
        assert "function normalizeEditorImageElement(img, options = {})" in js
        assert "wrapper.querySelectorAll('a, center')" in js
        assert "normalizeEditorImageElement(img, { resetCenter: true, stripActive: true })" in js
        assert "e.target.getAttribute('draggable') !== 'true'" in js
        assert "document.addEventListener('copy', function(e)" in js
        assert "activeEditorImg.dataset.imgAlign = 'left'" in js
        assert "activeEditorImg.dataset.imgAlign = 'center'" in js
        assert "activeEditorImg.dataset.imgAlign = 'right'" in js

        align_fn = re.search(r"function setImgAlign\(align\)\s*\{([\s\S]*?)^\}", js, re.M)
        assert align_fn, f"Không tìm thấy setImgAlign trong {js_rel}"
        assert "float = 'left'" not in align_fn.group(1)
        assert "float = 'right'" not in align_fn.group(1)
        assert "float = 'none'" in align_fn.group(1)
