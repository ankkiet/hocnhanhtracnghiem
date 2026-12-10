"""
Quản lý mã giữ chỗ hình ảnh dạng bọc code ({{HNTN_IMG_X}}) chống trùng lặp với văn bản đề thi.
"""

import re
from typing import Any, Dict, Optional

IMAGE_PLACEHOLDER_PREFIX = "HNTN_IMG_"
IMAGE_PLACEHOLDER_RE = re.compile(r'\{\{HNTN_IMG_(\d+)\}\}')
ANY_IMAGE_PLACEHOLDER_RE = re.compile(r'\{\{HNTN_IMG_(\d+)\}\}|\[IMG_(\d+)\]')


def make_image_placeholder(index: int) -> str:
    """Tạo mã giữ chỗ hình ảnh dạng bọc code chuẩn {{HNTN_IMG_X}}."""
    return f"{{{{HNTN_IMG_{index}}}}}"


def extract_placeholder_index(placeholder: str) -> Optional[str]:
    """Trích xuất chỉ số số nguyên từ mã giữ chỗ {{HNTN_IMG_X}} hoặc [IMG_X] hợp lệ."""
    if not placeholder or not isinstance(placeholder, str):
        return None
    m = ANY_IMAGE_PLACEHOLDER_RE.fullmatch(placeholder.strip())
    if not m:
        return None
    return m.group(1) or m.group(2)


def restore_image_placeholders(text: str) -> str:
    """
    Chuẩn hóa các biến thể mã bọc code HNTN_IMG_X (hoặc [IMG_X] cũ) mà AI có thể làm sai lệch định dạng nhẹ.
    Tuyệt đối không động vào văn xuôi tự nhiên như 'hình 5', 'hình 5.3', '[Hình 5]', '[5]', 'Ảnh 5', 'Image 5'.
    """
    if not text or not isinstance(text, str):
        return text

    patterns = [
        # `{{HNTN_IMG_5}}`, {HNTN_IMG_5}, \{\{HNTN_IMG_5\}\}, {{ HNTN_IMG 5 }} -> {{HNTN_IMG_5}}
        (r'(?:`\s*)?(?:\\?\{){1,2}\s*HNTN_IMG[\s_\-]*(\d+)\s*(?:\\?\}){1,2}(?:\s*`)?', r'{{HNTN_IMG_\1}}'),
        # [HNTN_IMG_5], [[HNTN_IMG_5]], \[HNTN_IMG_5\] -> {{HNTN_IMG_5}}
        (r'(?:`\s*)?(?:\\?\[){1,2}\s*HNTN_IMG[\s_\-]*(\d+)\s*(?:\\?\]){1,2}(?:\s*`)?', r'{{HNTN_IMG_\1}}'),
        # HNTN_IMG_5 hoặc `HNTN_IMG_5` đứng độc lập khi bị AI làm rơi ngoặc
        (r'(?:`\s*)?(?<![\w\{])HNTN_IMG[\s_\-]+(\d+)(?![\w\.\}])(?:\s*`)?', r'{{HNTN_IMG_\1}}'),
        # Tương thích ngược chỉ với mã kỹ thuật cũ [IMG_5] (bắt buộc có tiền tố IMG trong ngoặc vuông)
        (r'(?:`\s*)?\\?\[\s*IMG[\s_\-]*(\d+)\s*\\?\](?:\s*`)?', r'[IMG_\1]'),
    ]

    for pattern, replacement in patterns:
        text = re.sub(pattern, replacement, text, flags=re.IGNORECASE)

    return text


def replace_image_placeholders(data: Any, mapping: Dict[str, str]) -> Any:
    """Thay thế chính xác các mã giữ chỗ hình ảnh bọc code thành thẻ <img> HTML."""
    if isinstance(data, dict):
        return {k: replace_image_placeholders(v, mapping) for k, v in data.items()}
    if isinstance(data, list):
        return [replace_image_placeholders(v, mapping) for v in data]
    if isinstance(data, str):
        if not mapping:
            return data
        data = restore_image_placeholders(data)
        for ph, img_tag in mapping.items():
            num = extract_placeholder_index(ph)
            if num is not None:
                pattern = re.compile(
                    r'\{\{\s*HNTN_IMG_' + re.escape(num) + r'\s*\}\}'
                    r'|\\?\[\s*IMG_' + re.escape(num) + r'\s*\\?\]',
                    re.IGNORECASE,
                )
                data = pattern.sub(lambda m: img_tag, data)
            else:
                data = data.replace(ph, img_tag)
        return data
    return data
