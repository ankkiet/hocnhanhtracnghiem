import base64
import re
from typing import Any, Dict, List

try:
    import pymupdf as fitz
except ImportError:
    try:
        import fitz
    except ImportError:
        fitz = None

from core.image_converter import process_image_blob
from core.image_placeholders import make_image_placeholder
from core.text_parser import extract_questions_from_text_bulletproof
from services.r2_service import upload_image_to_r2


def _escape_pdf_text(text: str) -> str:
    """Escape thẻ HTML và entity-like '&' trong văn bản thô trích xuất từ PDF."""
    if not text:
        return text
    escaped = re.sub(r'&(?=(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);)', '&amp;', text)
    return escaped.replace('<', '&lt;').replace('>', '&gt;')


def extract_questions_from_pdf_locally(pdf_path: str) -> List[Dict[str, Any]]:
    """Bóc tách câu hỏi và hình ảnh từ tệp PDF hoàn toàn cục bộ (không cần AI)."""
    if not fitz:
        return []
    try:
        doc = fitz.open(pdf_path)
        full_text_list = []
        image_mapping = {}
        img_counter = 0

        for page_idx in range(len(doc)):
            page = doc[page_idx]
            page_img_items = []
            fallback_placeholders = []
            text_boxes = []
            for b in page.get_text("blocks"):
                if b[4] and b[4].strip():
                    text_boxes.append((b[1], b[0], b[3], b[2], b[4].strip(), b[4]))

            # Trích xuất ảnh trên trang PDF và gắn đúng mã giữ chỗ theo tọa độ
            image_list = page.get_images(full=True)
            seen_xrefs = set()
            for img_info in image_list:
                try:
                    xref = img_info[0]
                    if xref in seen_xrefs:
                        continue
                    seen_xrefs.add(xref)
                    width = img_info[2] if len(img_info) > 2 else 0
                    height = img_info[3] if len(img_info) > 3 else 0
                    rects = page.get_image_rects(xref)
                    if (width and width < 30) or (height and height < 30):
                        if rects:
                            continue

                    unique_rects = []
                    seen_rect_keys = set()
                    for r in (rects or []):
                        rect_key = (round(r.y0, 1), round(r.x0, 1), round(r.y1, 1), round(r.x1, 1))
                        if rect_key not in seen_rect_keys:
                            seen_rect_keys.add(rect_key)
                            unique_rects.append(r)

                    base_image = doc.extract_image(xref)
                    image_bytes = base_image.get("image") if base_image else None
                    image_ext = (base_image.get("ext", "png") if base_image else "png").lower()
                    if not image_bytes:
                        continue

                    raw_mime = "image/jpeg" if image_ext in ("jpg", "jpeg") else f"image/{image_ext}"
                    processed_bytes, processed_mime = process_image_blob(image_bytes, raw_mime)
                    if not processed_bytes:
                        continue

                    img_url = upload_image_to_r2(processed_bytes, mime_type=processed_mime, extension=image_ext)
                    img_tag = None
                    if img_url:
                        img_tag = f"<br><img src='{img_url}' class='quiz-image' style='max-width:100%; height:auto;' /><br>"
                    elif processed_mime and processed_mime.startswith("image/"):
                        b64_encoded = base64.b64encode(processed_bytes).decode("utf-8")
                        img_tag = (
                            f"<br><img src='data:{processed_mime};base64,{b64_encoded}' "
                            "class='quiz-image' style='max-width:100%; height:auto;' /><br>"
                        )

                    if img_tag:
                        img_counter += 1
                        placeholder = make_image_placeholder(img_counter)
                        image_mapping[placeholder] = img_tag
                        if unique_rects:
                            for r in unique_rects:
                                sort_y = r.y0
                                r_h = max(1.0, r.y1 - r.y0)
                                for b_y0, b_x0, b_y1, _, b_txt, _ in text_boxes:
                                    if (
                                        0 < (b_y0 - r.y0) <= 25
                                        and r.x0 > b_x0 + 40
                                        and re.match(r'^\s*(?:Câu\s*hỏi|Câu|Bài|Question|Q)\s*\d+|\s*\d+[\.\:\)]', b_txt, re.IGNORECASE)
                                    ):
                                        overlap = min(r.y1, b_y1) - max(r.y0, b_y0)
                                        if overlap >= 0.5 * r_h:
                                            sort_y = b_y0 + 0.01
                                            break
                                page_img_items.append((sort_y, r.x0, f"\n{placeholder}\n"))
                        else:
                            fallback_placeholders.append(placeholder)
                except Exception as img_err:
                    print(f"[CẢNH BÁO] Lỗi trích xuất ảnh PDF: {img_err}")

            if page_img_items:
                page_items = [(b_y0, b_x0, _escape_pdf_text(b_raw)) for b_y0, b_x0, _, _, _, b_raw in text_boxes]
                page_items.extend(page_img_items)
                page_items.sort(key=lambda item: (item[0], item[1]))
                text = "\n".join(item[2] for item in page_items)
            else:
                text = _escape_pdf_text(page.get_text("text"))

            if fallback_placeholders:
                text = text.rstrip() + "\n" + "\n".join(fallback_placeholders)

            full_text_list.append(text)
        doc.close()

        merged_text = "\n".join(full_text_list)
        # Chuẩn hóa khoảng trắng và dấu gạch nối đặc biệt từ PDF (NBSP, soft-hyphen, en-dash, em-dash)
        merged_text = merged_text.replace('\xa0', ' ').replace('\u202f', ' ').replace('\ufeff', '')
        merged_text = merged_text.replace('\xad', '-').replace('\u2013', '-').replace('\u2014', '-')
        return extract_questions_from_text_bulletproof(merged_text, image_mapping)
    except Exception as e:
        print(f"[CẢNH BÁO] Lỗi đọc PDF cục bộ: {e}")
        return []
