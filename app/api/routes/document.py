import asyncio

import json

import logging

import os

import re

import shutil

import tempfile

import time

import uuid

from typing import List



from app.config.settings import settings



logger = logging.getLogger(__name__)



from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, Response, UploadFile

from fastapi.responses import FileResponse

from pydantic import BaseModel



from core.rate_limiter import RateLimiter



try:

    import json_repair

except ImportError:

    json_repair = None



from core.state import SETTINGS_CACHE, active_tasks

from services.ai_service import (

    call_gemini_with_fallback,

    diagnose_gemini_error,

    detect_html_code_document,

    fix_json_latex_escapes,

    GeminiAPIException,

    generate_mcq_from_pdf,

    generate_mcq_with_gemini,

    normalize_question_data,

    process_image_with_ocr,

    process_pdf_with_ocr,

)

from services.firebase_service import get_db

from services.r2_service import extract_image_keys_from_data, get_stored_image





def get_cached_gemini_keys(db) -> list:

    """Lấy danh sách Gemini API Keys từ cache bộ nhớ đệm (10 phút), Firestore hoặc biến môi trường."""

    now = time.time()

    if db is not None and 'cloudflare_ai' not in SETTINGS_CACHE:
        try:
            from app.api.routes.admin import _load_stored_cloudflare_ai_doc
            _load_stored_cloudflare_ai_doc(db)
        except Exception:
            pass

    if 'gemini' in SETTINGS_CACHE and (now - SETTINGS_CACHE['gemini']['time'] < 600):

        cached = SETTINGS_CACHE['gemini']['data']

        if cached:

            return cached



    api_keys = []

    if db:

        try:

            settings_doc = db.collection('settings').document('gemini').get()

            if settings_doc.exists and settings_doc.to_dict().get('api_keys'):

                api_keys = settings_doc.to_dict().get('api_keys')

        except Exception as e:

            logger.warning(f"Lỗi đọc API keys từ Firestore: {e}")



    # Fallback tự động đọc biến môi trường (Koyeb / .env)

    if not api_keys:

        import os

        from app.config.settings import settings

        env_keys = os.environ.get("GEMINI_API_KEYS") or os.environ.get("GEMINI_API_KEY") or getattr(settings, "GEMINI_API_KEY", "") or getattr(settings, "GEMINI_API_KEYS", "")

        if env_keys:

            if isinstance(env_keys, str):

                api_keys = [k.strip() for k in env_keys.split(",") if k.strip()]

            elif isinstance(env_keys, list):

                api_keys = env_keys



    api_keys = [k.strip() for k in api_keys if isinstance(k, str) and k.strip()]

    if api_keys:

        SETTINGS_CACHE['gemini'] = {'time': now, 'data': api_keys}

    return api_keys

from core.answer_key_extractor import (

    align_mcq_correct_answer,

    extract_answer_key_from_doc,

    reconcile_quiz_with_answer_key,

)

from core.docx_parser import (

    extract_formatting_from_docx,

    parse_docx_to_marked_text,

    recursive_unescape,

    replace_placeholders,

    split_merged_options,

)

from core.pdf_parser import extract_questions_from_pdf_locally

from core.text_parser import extract_questions_from_text_bulletproof



router = APIRouter(tags=["Document & AI Generation"])





class GenerateQuizRequest(BaseModel):

    prompt: str

    num_questions: int = 5

    difficulty: str = "Trung bình"





async def generate_quiz_ai_background(task_id: str, req: GenerateQuizRequest, api_keys: List[str]):

    """Tác vụ chạy ngầm để tạo đề thi từ một chủ đề (prompt)"""

    try:

        active_tasks[task_id] = {"status": "processing", "message": "AI đang suy nghĩ và lập đề cương...", "progress": 20}

        

        system_instruction = (

            "Bạn là một chuyên gia giáo dục và biên soạn đề thi trắc nghiệm xuất sắc. "

            "Nhiệm vụ của bạn là tạo ra các câu hỏi trắc nghiệm chất lượng cao, đúng chuẩn kiến thức, "

            "đúng 4 lựa chọn A, B, C, D rõ ràng, và luôn kèm lời giải chi tiết (explain). "

            "Nếu có công thức toán/lý/hóa, dùng cú pháp LaTeX bọc trong \\( và \\) (ví dụ \\(\\text{CH}_2\\)) hoặc thẻ HTML <sub>/<sup> (ví dụ CH<sub>2</sub>, H<sub>2</sub>O). "

            "TUYỆT ĐỐI KHÔNG viết dạng gạch dưới trần như CH_2, CO_2, H_2O. "

            "QUY TẮC ĐỊNH DẠNG BẢNG (Bảng biến thiên, bảng xét dấu, bảng số liệu thống kê): "

            "BẮT BUỘC dùng định dạng bảng HTML thực chất (<table class=\"quiz-table\" border=\"1\">...</table>) chuẩn mực như tạo bảng trong Word, với các thẻ <tr>, <th>, <td> kẻ viền rõ ràng. "

            "TUYỆT ĐỐI KHÔNG dùng bảng Markdown ký tự gạch đứng (|...|) hay gạch nối thô sơ. "

            "Ví dụ bảng biến thiên chuẩn: "

            "<table class=\"quiz-table\" border=\"1\" style=\"margin: 10px auto; border-collapse: collapse; text-align: center;\">"

            "<tr style=\"background: #f8fafc;\"><th style=\"width: 45px;\">x</th><th>-\infty</th><th></th><th>-1</th><th></th><th>1</th><th></th><th>+\infty</th></tr>"

            "<tr><td>y'</td><td></td><td>+</td><td>0</td><td>-</td><td>0</td><td>+</td><td></td></tr>"

            "<tr><td>y</td><td>-\infty</td><td>\nearrow</td><td>2</td><td>\searrow</td><td>-2</td><td>\nearrow</td><td>+\infty</td></tr>"

            "</table>. "

            "Định dạng trả về bắt buộc là một JSON array duy nhất."

        )

        

        prompt = f"""

        Hãy tạo đề thi trắc nghiệm theo thông số sau:

        - Chủ đề / Nội dung cốt lõi: {req.prompt}

        - Số lượng câu hỏi: {req.num_questions}

        - Độ khó: {req.difficulty}



        Mỗi câu hỏi có cấu trúc JSON:

        {{

          "group_title": "Tiêu đề nhóm hoặc đoạn văn đọc hiểu (nếu có, không có thì để trống '')",

          "question": "Nội dung câu hỏi (không thêm 'Câu X:')",

          "options": ["A. Lựa chọn 1", "B. Lựa chọn 2", "C. Lựa chọn 3", "D. Lựa chọn 4"],

          "correct_answer": "A. Lựa chọn 1",

          "explain": "Lời giải thích ngắn gọn, súc tích vì sao đáp án này đúng."

        }}

        """

        

        response = await call_gemini_with_fallback(

            prompt=prompt,

            api_keys=api_keys,

            system_instruction=system_instruction,

            thinking_budget=0

        )

        fixed_raw = fix_json_latex_escapes(response.text)

        data = None

        if json_repair is not None:

            try:

                data = json_repair.loads(fixed_raw)

            except Exception:

                try:

                    data = json_repair.loads(response.text)

                except Exception:

                    pass

        if data is None:

            match = re.search(r'\[\s*\{.*\}\s*\]', fixed_raw, re.DOTALL)

            json_text = match.group(0) if match else fixed_raw

            try:

                data = json.loads(json_text, strict=False)

            except Exception:

                pass



        if isinstance(data, dict):

            for k in ["questions", "data", "quiz", "result", "items", "cau_hoi", "list"]:

                if isinstance(data.get(k), list):

                    data = data[k]

                    break

            else:

                if "question" in data:

                    data = [data]

                else:

                    data = []



        if isinstance(data, list):

            data = [normalize_question_data(q) for q in data if isinstance(q, dict)]

            

        active_tasks[task_id] = {"status": "success", "progress": 100, "data": data}



    except Exception as e:

        diag = getattr(e, "diagnostic", None)

        if not diag:

            diag = diagnose_gemini_error(e, keys_tried=api_keys)

        logger.error(f"[LỖI SINH ĐỀ AI] Code: {diag.get('error_code')} | Do đâu: {diag.get('cause')}")

        active_tasks[task_id] = {

            "status": "error",

            **diag,

            "detail": f"{diag.get('error_name')}. Do đâu: {diag.get('cause')}. Hướng xử lý: {diag.get('solution')}"

        }





def process_document_background(task_id: str, temp_file_path: str, ext: str, use_ai: bool, api_keys: list, filename: str, user_requested_ai: bool = None):

    """Tiến trình ngầm bóc tách tệp tin DOCX hoặc PDF"""

    if user_requested_ai is None:

        user_requested_ai = use_ai

    try:

        active_tasks[task_id] = {"status": "processing", "message": "Đang chuẩn bị tệp tài liệu...", "progress": 15}

        

        file_ak = None

        if ext != ".pdf":

            try:

                file_ak = extract_answer_key_from_doc(temp_file_path)

            except Exception as ak_err:

                logger.warning(f"[CẢNH BÁO] Lỗi trích xuất bảng đáp án từ DOCX: {ak_err}")



        extracted_data = None

        if ext == ".pdf":

            is_scanned_pdf = False

            tot_txt = 0

            tot_pages = 1

            try:

                import fitz

                test_doc = fitz.open(temp_file_path)

                tot_pages = max(1, len(test_doc))

                tot_txt = sum(len(p.get_text("text").strip()) for p in test_doc)

                test_doc.close()

                if (tot_txt / tot_pages) < 150:

                    is_scanned_pdf = True

            except Exception:

                pass



            if is_scanned_pdf and not use_ai:
                if tot_txt > 0:
                    try:
                        extracted_data = extract_questions_from_pdf_locally(temp_file_path)
                    except Exception:
                        extracted_data = None
                if not extracted_data:
    
                    # PDF Scan nhưng use_ai = False (Người dùng chưa bật AI)
    
                    active_tasks[task_id] = {
    
                        "status": "error",
    
                        "error_code": "SCANNED_PDF_NEEDS_AI",
    
                        "error_name": "Phát hiện file PDF scan / ảnh chụp (chưa bật AI)",
    
                        "cause": f"Tệp PDF của bạn có {tot_pages} trang nhưng chỉ có khoảng {tot_txt} ký tự văn bản số hóa. Đây là dạng tài liệu scan hoặc ảnh chụp tài liệu mà thuật toán nội bộ không thể đọc trực tiếp nếu không dùng AI.",
    
                        "solution": "1. Vui lòng BẬT nút 'Dùng AI bóc tách siêu chuẩn' khi tải tệp để AI Vision OCR đọc chữ từ ảnh scan.\n2. Đảm bảo hệ thống đã được cấu hình Gemini API Key trong cài đặt quản trị (Admin).\n3. Hoặc xuất lại file PDF từ Word/Docs để giữ lại lớp chữ số hóa gốc.",
    
                        "detail": "Tệp PDF scan/ảnh chụp không có lớp chữ số hóa. Vui lòng bật 'Dùng AI bóc tách siêu chuẩn' để AI nhận dạng."
    
                    }
    
                    return

            elif is_scanned_pdf and use_ai and not api_keys:

                active_tasks[task_id] = {

                    "status": "error",

                    "error_code": "NO_API_KEYS",

                    "error_name": "Chưa cấu hình Google Gemini API Key",

                    "cause": f"Tệp PDF là tài liệu scan / ảnh chụp ({tot_pages} trang, {tot_txt} ký tự văn bản), cần AI Vision OCR để nhận diện chữ, nhưng hệ thống chưa có API Key.",

                    "solution": "1. Quản trị viên truy cập cài đặt quản trị (Admin) -> cấu hình Gemini API Key.\n2. Lấy API Key miễn phí từ Google AI Studio (https://aistudio.google.com/) và lưu vào hệ thống.",

                    "detail": "PDF scan cần Gemini API Key để thực hiện Vision OCR."

                }

                return

            elif is_scanned_pdf and use_ai and api_keys:

                active_tasks[task_id]["message"] = "Phát hiện PDF scan / chụp ảnh. AI đang OCR bóc tách..."

                try:

                    extracted_data = asyncio.run(process_pdf_with_ocr(temp_file_path, api_keys, task_id))

                except Exception as ocr_err:

                    logger.warning(f"[CẢNH BÁO] OCR PDF gặp lỗi ({ocr_err}). Thử lại bằng bộ trích xuất PDF chuẩn...")

                    try:

                        extracted_data = asyncio.run(generate_mcq_from_pdf(temp_file_path, api_keys, task_id))

                    except Exception:

                        extracted_data = None

                if not extracted_data:

                    use_ai = False

                    extracted_data = extract_questions_from_pdf_locally(temp_file_path)

            elif use_ai and api_keys:

                try:

                    active_tasks[task_id]["message"] = "AI đang phân tích tài liệu PDF..."

                    extracted_data = asyncio.run(generate_mcq_from_pdf(temp_file_path, api_keys, task_id))

                except Exception as pdf_ai_err:

                    logger.warning(f"[CẢNH BÁO] Lỗi AI bóc tách PDF: {pdf_ai_err}")

                    extracted_data = None



                # Nếu AI văn bản không bóc được câu nào (hoặc ném lỗi), tự động fallback sang AI Vision OCR

                if not extracted_data or len(extracted_data) == 0:

                    logger.info("[THÔNG BÁO] PDF không có text câu hỏi rõ ràng, kích hoạt AI Vision OCR dự phòng...")

                    active_tasks[task_id]["message"] = "Đang chuyển sang AI Vision OCR đọc hình ảnh PDF..."

                    try:

                        extracted_data = asyncio.run(process_pdf_with_ocr(temp_file_path, api_keys, task_id))

                    except Exception as ocr_fb_err:

                        logger.warning(f"[CẢNH BÁO] OCR dự phòng gặp lỗi: {ocr_fb_err}")

                        pass



                # Nếu vẫn không được, thử bộ trích xuất nội bộ

                if not extracted_data or len(extracted_data) == 0:

                    use_ai = False

                    active_tasks[task_id]["message"] = "Tự động chuyển sang phân tích PDF nội bộ..."

                    extracted_data = extract_questions_from_pdf_locally(temp_file_path)

            else:

                active_tasks[task_id]["message"] = "Đang phân tích PDF bằng thuật toán nội bộ..."

                extracted_data = extract_questions_from_pdf_locally(temp_file_path)

        elif ext in [".png", ".jpg", ".jpeg", ".webp"]:

            if not api_keys:

                active_tasks[task_id] = {

                    "status": "error",

                    "error_code": "NO_API_KEYS",

                    "error_name": "Chưa cấu hình Google Gemini API Key",

                    "cause": "Tài liệu ảnh chụp đề thi yêu cầu công nghệ AI Vision OCR để nhận diện chữ và công thức, nhưng hệ thống hiện chưa được cấu hình Google Gemini API Key.",

                    "solution": "1. Quản trị viên truy cập cài đặt quản trị (Admin) -> cấu hình Gemini API Key.\n2. Lấy API Key miễn phí từ Google AI Studio (https://aistudio.google.com/) và lưu vào hệ thống.",

                    "detail": "Chưa cấu hình Gemini API Key để thực hiện OCR ảnh."

                }

                return

            active_tasks[task_id]["message"] = "AI đang OCR đọc ảnh chụp đề thi..."

            with open(temp_file_path, "rb") as img_f:

                img_bytes = img_f.read()

            m_type = "image/png" if ext == ".png" else "image/jpeg"

            extracted_data = asyncio.run(process_image_with_ocr(img_bytes, api_keys, mime_type=m_type, task_id=task_id))

        elif use_ai and api_keys:

            try:

                active_tasks[task_id]["message"] = "Đang nạp và trích xuất cấu trúc văn bản..."

                active_tasks[task_id]["progress"] = 25

                marked_text, image_mapping = parse_docx_to_marked_text(temp_file_path)

                active_tasks[task_id]["message"] = "AI đang đọc và chuẩn hóa câu hỏi..."

                active_tasks[task_id]["progress"] = 35

                extracted_data = asyncio.run(generate_mcq_with_gemini(marked_text, api_keys, task_id, answer_key=file_ak))

                active_tasks[task_id]["message"] = "Đang đối soát bảng đáp án và tối ưu hình ảnh..."

                active_tasks[task_id]["progress"] = 85

                if image_mapping and extracted_data:

                    extracted_data = replace_placeholders(extracted_data, image_mapping)

                if file_ak and extracted_data:

                    extracted_data = reconcile_quiz_with_answer_key(extracted_data, file_ak)

            except Exception as ai_err:

                diag = getattr(ai_err, "diagnostic", None)

                if not diag:

                    diag = diagnose_gemini_error(ai_err, keys_tried=api_keys)

                logger.warning(f"[CẢNH BÁO AI BÓC TÁCH] {diag.get('error_code')} ({diag.get('cause')}). Tự động chuyển sang bóc tách Regex nội bộ...")

                active_tasks[task_id]["ai_fallback_warning"] = diag

                active_tasks[task_id]["message"] = f"AI gặp sự cố ({diag.get('error_name')}). Đang dùng bộ bóc tách nội bộ..."

                use_ai = False

                try:

                    extracted_data = extract_questions_from_text_bulletproof(marked_text, image_mapping)

                except Exception:

                    extracted_data = None

                if not extracted_data:

                    try:

                        extracted_data = extract_formatting_from_docx(temp_file_path)

                    except Exception:

                        pass

        else:

            # use_ai = False: Phân tích DOCX bằng Python nội bộ

            active_tasks[task_id]["message"] = "Đang phân tích tài liệu bằng thuật toán Python..."

            marked_text = ""

            image_mapping = {}

            try:

                marked_text, image_mapping = parse_docx_to_marked_text(temp_file_path)

                extracted_data = extract_questions_from_text_bulletproof(marked_text, image_mapping)

            except Exception as bp_err:

                logger.warning(f"[CẢNH BÁO] Bộ bóc tách Bulletproof gặp lỗi: {bp_err}")

                extracted_data = None

                

            # Nếu bộ bóc tách chính không tìm thấy câu hỏi, kích hoạt bộ bóc tách dự phòng (Engine 2)

            if not extracted_data or len(extracted_data) == 0:

                try:

                    extracted_data = extract_formatting_from_docx(temp_file_path)

                except Exception as docx_err:

                    logger.warning(f"[CẢNH BÁO] extract_formatting_from_docx gặp lỗi: {docx_err}")

                    extracted_data = None



        extracted_data = recursive_unescape(extracted_data)



        if extracted_data and isinstance(extracted_data, list):

            if file_ak:

                extracted_data = reconcile_quiz_with_answer_key(extracted_data, file_ak)

            source_marked_for_detect = locals().get("marked_text", "") or ""
            is_html_doc = detect_html_code_document(extracted_data) or detect_html_code_document(source_marked_for_detect)
            extracted_data = [normalize_question_data(q_item, use_ai=use_ai, is_html_doc=is_html_doc) for q_item in extracted_data if isinstance(q_item, dict)]

            if not use_ai:

                for q_item in extracted_data:

                    if isinstance(q_item, dict):

                        q_item["is_ai_suggested"] = False

                        q_item["ai_suggestion_note"] = "" 

            for q_item in extracted_data:

                if isinstance(q_item, dict) and q_item.get("type", "mcq") == "mcq" and q_item.get("options"):

                    q_item["options"] = split_merged_options(q_item["options"])

                    if q_item.get("correct_answer"):

                        q_item["correct_answer"] = align_mcq_correct_answer(q_item["correct_answer"], q_item["options"])



        if not extracted_data:

            if ext == ".pdf":

                if not use_ai:

                    active_tasks[task_id] = {

                        "status": "error",

                        "error_code": "SCANNED_PDF_NEEDS_AI",

                        "error_name": "Không tìm thấy câu hỏi trắc nghiệm trong PDF",

                        "cause": "Thuật toán nội bộ không tìm thấy câu hỏi trắc nghiệm hợp lệ nào trong tệp PDF. Tệp có thể là tài liệu scan, bản vẽ đồ họa hoặc các câu hỏi không có cấu trúc chuẩn ('Câu 1:', A, B, C, D).",

                        "solution": "1. Thử BẬT nút 'Dùng AI bóc tách siêu chuẩn' khi tải tệp để AI tự động nhận dạng câu hỏi và công thức linh hoạt hơn.\n2. Kiểm tra lại đề thi xem các câu hỏi có được đánh số rõ ràng ('Câu 1:' hoặc '1.') và có các phương án A, B, C, D hay không.\n3. Nếu là file PDF scan / chụp ảnh, bắt buộc phải bật AI để sử dụng công nghệ OCR.",

                        "detail": "Không tìm thấy câu hỏi từ PDF bằng thuật toán nội bộ. Vui lòng bật 'Dùng AI bóc tách siêu chuẩn' hoặc chuẩn hóa định dạng."

                    }

                else:

                    active_tasks[task_id] = {

                        "status": "error",

                        "error_code": "PDF_EXTRACT_EMPTY",

                        "error_name": "Không thể trích xuất câu hỏi từ tệp PDF",

                        "cause": "Hệ thống và AI không tìm thấy câu hỏi trắc nghiệm hợp lệ nào trong tệp PDF. Tệp có thể quá mờ, bị khóa bảo vệ hoặc định dạng câu hỏi không có cấu trúc trắc nghiệm.",

                        "solution": "1. Đảm bảo đề thi có đánh số câu rõ ràng ('Câu 1:', '1.') và các phương án A, B, C, D.\n2. Nếu là PDF scan, đảm bảo ảnh scan đủ rõ nét, đủ ánh sáng và không bị nghiêng lệch.\n3. Thử chuyển đổi sang file Word (.docx) chuẩn theo mẫu ở trang chủ rồi tải lên lại.",

                        "detail": "Không thể trích xuất câu hỏi từ tệp PDF bằng cả AI văn bản lẫn AI Vision OCR."

                    }

            elif ext in [".png", ".jpg", ".jpeg", ".webp"]:

                active_tasks[task_id] = {

                    "status": "error",

                    "error_code": "IMAGE_OCR_EMPTY",

                    "error_name": "Không đọc được câu hỏi từ hình ảnh",

                    "cause": "AI Vision OCR không tìm thấy câu hỏi trắc nghiệm nào rõ ràng trong hình ảnh tải lên. Ảnh có thể quá mờ, độ phân giải thấp hoặc góc chụp bị nghiêng/khuất chữ.",

                    "solution": "1. Chụp lại ảnh đề thi rõ nét hơn, đủ ánh sáng và căn thẳng góc.\n2. Đảm bảo hình ảnh có chứa câu hỏi dạng 'Câu 1:' và các lựa chọn A, B, C, D.\n3. Cắt gọn phần đề thi cần tạo trước khi tải lên.",

                    "detail": "Không thể nhận dạng câu hỏi trắc nghiệm từ hình ảnh."

                }

            else:

                active_tasks[task_id] = {

                    "status": "error",

                    "error_code": "FORMAT_NOT_RECOGNIZED",

                    "error_name": "Không tìm thấy câu hỏi trắc nghiệm hợp lệ",

                    "cause": "Tài liệu Word không chứa câu hỏi đúng định dạng nhận diện. Hệ thống cần các câu hỏi được đánh số 'Câu 1:' hoặc '1.' và các phương án A, B, C, D.",

                    "solution": "1. Tải 'file Word mẫu chuẩn (tránh lỗi nhận diện)' ngay trên giao diện trang chủ để tham khảo cấu trúc.\n2. Đảm bảo mỗi câu hỏi bắt đầu bằng 'Câu 1:' (hoặc '1.') và mỗi phương án nằm trên một dòng riêng hoặc cách nhau rõ ràng.\n3. Thử bật 'Dùng AI bóc tách siêu chuẩn' khi tải tệp để AI hỗ trợ nhận dạng linh hoạt.",

                    "detail": "Không thể trích xuất câu hỏi từ file. Vui lòng đảm bảo file có chứa câu hỏi dạng 'Câu 1:' hoặc '1.' và các phương án A, B, C, D."

                }

            return



        task_images = extract_image_keys_from_data(extracted_data)

        active_tasks[task_id] = {

            "status": "success",

            "progress": 100,

            "data": extracted_data,

            "filename": filename,

            "images": task_images

        }

        

    except Exception as e:

        diag = getattr(e, "diagnostic", None)

        if diag:

            active_tasks[task_id] = {

                "status": "error",

                **diag,

                "detail": f"{diag.get('error_name')}. Do đâu: {diag.get('cause')}. Hướng xử lý: {diag.get('solution')}"

            }

        else:

            error_msg = str(e)

            if "Package not found" in error_msg or "File is not a zip file" in error_msg or "bad zip" in error_msg.lower():

                active_tasks[task_id] = {

                    "status": "error",

                    "error_code": "INVALID_DOCX_FILE",

                    "error_name": "Định dạng file Word không hợp lệ",

                    "cause": "File tải lên không phải là file Word (.docx) chuẩn (có thể là file .doc cũ hoặc file hỏng).",

                    "solution": "Mở file bằng Microsoft Word và chọn 'Save As' -> 'Word Document (*.docx)' rồi tải lên lại.",

                    "detail": "File tải lên không phải là định dạng Word (.docx) chuẩn. Có thể đây là file .doc cũ bị đổi tên đuôi hoặc file đã bị hỏng. Vui lòng mở file bằng Microsoft Word và chọn 'Save As' -> 'Word Document (*.docx)' rồi tải lên lại."

                }

            else:

                active_tasks[task_id] = {

                    "status": "error",

                    "error_code": "SYSTEM_PROCESSING_ERROR",

                    "error_name": "Lỗi xử lý hệ thống",

                    "cause": error_msg,

                    "solution": "Vui lòng kiểm tra lại tài liệu và thử lại.",

                    "detail": f"Lỗi xử lý hệ thống: {error_msg}"

                }

    finally:

        if temp_file_path and os.path.exists(temp_file_path):

            try:

                os.remove(temp_file_path)

            except Exception:

                pass





@router.post(

    "/api/upload",

    summary="Tải lên và phân tích file DOCX hoặc PDF",

    dependencies=[Depends(RateLimiter(times=20, seconds=60, key_prefix="upload_doc"))]

)

def upload_document(background_tasks: BackgroundTasks, file: UploadFile = File(...), use_ai: bool = Form(True)):

    ext = os.path.splitext(file.filename or "")[1].lower()

    if ext not in [".docx", ".pdf", ".png", ".jpg", ".jpeg", ".webp"]:

        raise HTTPException(

            status_code=400,

            detail="Hệ thống chỉ hỗ trợ định dạng Word (.docx) và PDF (.pdf) và hình ảnh (.png, .jpg, .webp)",

        )

        

    temp_file_path = None

    try:

        with tempfile.NamedTemporaryFile(delete=False, suffix=ext) as temp_file:

            shutil.copyfileobj(file.file, temp_file)

            temp_file_path = temp_file.name

            

        file_size = os.path.getsize(temp_file_path)

        if file_size == 0:

            if os.path.exists(temp_file_path):

                os.remove(temp_file_path)

            raise HTTPException(status_code=400, detail="Tệp tin tải lên bị trống (0 bytes). Vui lòng chọn tệp hợp lệ.")

            

        if file_size > 50 * 1024 * 1024:

            if os.path.exists(temp_file_path):

                os.remove(temp_file_path)

            raise HTTPException(status_code=400, detail="Kích thước tệp vượt quá giới hạn 50MB.")

            

        db = get_db()

        api_keys = get_cached_gemini_keys(db)

        

        user_requested_ai = use_ai

        # Nếu người dùng bật AI nhưng hệ thống chưa có API key và tài liệu là Word (.docx), tự động fallback sang phân tích Python nội bộ

        if use_ai and not api_keys and ext == ".docx":

            use_ai = False

            

        task_id = str(uuid.uuid4())

        active_tasks[task_id] = {"status": "pending"}

        

        # Bắt đầu luồng phân tích ngầm và không chặn luồng kết nối HTTP

        background_tasks.add_task(process_document_background, task_id, temp_file_path, ext, use_ai, api_keys, file.filename, user_requested_ai)

        

        mode_msg = "AI" if (use_ai and api_keys) else "thuật toán Python"

        return {

            "status": "processing",

            "task_id": task_id,

            "message": f"File đang được xử lý bằng {mode_msg}..."

        }

        

    except HTTPException as he:

        if temp_file_path and os.path.exists(temp_file_path):

            os.remove(temp_file_path)

        raise he

    except Exception as e:

        if temp_file_path and os.path.exists(temp_file_path):

            os.remove(temp_file_path)

        error_msg = str(e)

        raise HTTPException(status_code=500, detail=f"Lỗi xử lý hệ thống: {error_msg}")





@router.post(

    "/api/generate_quiz_ai",

    summary="Tạo đề thi tự động bằng AI (Chạy ngầm)",

    dependencies=[Depends(RateLimiter(times=10, seconds=60, key_prefix="generate_quiz_ai"))]

)

async def generate_quiz_ai(req: GenerateQuizRequest, background_tasks: BackgroundTasks):

    db = get_db()

    if db is None:

        raise HTTPException(status_code=500, detail="Lỗi DB")

    

    api_keys = get_cached_gemini_keys(db)

    if not api_keys:

        raise HTTPException(status_code=400, detail="Hệ thống chưa cấu hình Gemini API Key. Vui lòng liên hệ Admin.")

    

    task_id = str(uuid.uuid4())

    active_tasks[task_id] = {"status": "pending"}

    

    background_tasks.add_task(generate_quiz_ai_background, task_id, req, api_keys)

    

    return {

        "status": "processing",

        "task_id": task_id,

        "message": "Yêu cầu đã được tiếp nhận. AI đang xử lý ngầm..."

    }





@router.get("/api/task_status/{task_id}", summary="Kiểm tra trạng thái tiến trình AI")

def get_task_status(task_id: str):

    now = time.time()

    

    # Tự động dọn dẹp các task cũ đã hoàn tất trên 15 phút (900 giây) để giải phóng RAM

    expired_keys = [

        k for k, v in active_tasks.items()

        if isinstance(v, dict) and v.get("status") in ["success", "error"] and (now - v.get("completed_at", now)) > 900

    ]

    for k in expired_keys:

        active_tasks.pop(k, None)



    if task_id not in active_tasks:

        raise HTTPException(status_code=404, detail="Không tìm thấy tiến trình xử lý hoặc tiến trình đã quá hạn")

    

    task_info = active_tasks[task_id]

    # Gắn mốc thời gian hoàn thành (không xóa ngay lập tức để tránh lỗi mất đề khi người dùng reload trang)

    if task_info.get("status") in ["success", "error"] and "completed_at" not in task_info:

        task_info["completed_at"] = now

        

    return task_info





def _get_stored_image_resolved(file_path: str):

    import sys

    mod = sys.modules.get('routers.document')

    if mod and hasattr(mod, 'get_stored_image'):

        try:

            return mod.get_stored_image(file_path)

        except Exception:

            pass

    return get_stored_image(file_path)





@router.get("/api/images/{file_path:path}", summary="Phục vụ ảnh đề thi an toàn, tốc độ cao và không bị lỗi 403")

async def serve_image(file_path: str):

    """Phục vụ hình ảnh từ bộ nhớ cache cục bộ hoặc đồng bộ từ Cloudflare R2 qua S3 client."""

    content, mime = _get_stored_image_resolved(file_path)

    if not content:

        raise HTTPException(status_code=404, detail="Không tìm thấy hình ảnh")

    return Response(

        content=content,

        media_type=mime,

        headers={

            "Cache-Control": "public, max-age=31536000, immutable",

            "Access-Control-Allow-Origin": "*",

            "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",

            "Access-Control-Allow-Headers": "*"

        }

    )





@router.get("/api/download-sample-docx", summary="Tải file Word mẫu chuẩn HocNhanhTN để tránh lỗi nhận diện")

def download_sample_docx():

    """Tải tệp Word (.docx) mẫu chuẩn HocNhanhTN có hướng dẫn định dạng chi tiết."""

    template_path = os.path.join(settings.TEMPLATES_DIR, "DE_THI_MAU_CHUAN_HocNhanhTN.docx")

    if not os.path.exists(template_path):

        raise HTTPException(status_code=404, detail="Không tìm thấy file mẫu Word")

    return FileResponse(

        path=template_path,

        filename="DE_THI_MAU_CHUAN_HocNhanhTN.docx",

        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document"

    )

