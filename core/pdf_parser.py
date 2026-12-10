import base64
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

            # Trích xuất ảnh trên trang PDF và gắn đúng mã giữ chỗ theo tọa độ
            image_list = page.get_images(full=True)
            for img_info in image_list:
                try:
                    xref = img_info[0]
                    width = img_info[2] if len(img_info) > 2 else 0
                    height = img_info[3] if len(img_info) > 3 else 0
                    rects = page.get_image_rects(xref)
                    if (width and width < 30) or (height and height < 30):
                        if rects:
                            continue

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
                        if rects:
                            for r in rects:
                                page_img_items.append((r.y0, r.x0, f"\n{placeholder}\n"))
                        else:
                            fallback_placeholders.append(placeholder)
                except Exception as img_err:
                    print(f"[CẢNH BÁO] Lỗi trích xuất ảnh PDF: {img_err}")

            if page_img_items:
                page_items = []
                for b in page.get_text("blocks"):
                    if b[4] and b[4].strip():
                        page_items.append((b[1], b[0], b[4]))
                page_items.extend(page_img_items)
                page_items.sort(key=lambda item: (item[0], item[1]))
                text = "\n".join(item[2] for item in page_items)
            else:
                text = page.get_text("text")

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
