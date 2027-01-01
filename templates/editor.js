
// =========================================================================
// AI ERROR DIAGNOSTIC MODAL & LOG VIEWER (BÁO CÁO LỖI AI CHI TIẾT)
// =========================================================================

window.buildLightweightAIQuizPayload = function(list) {
    if (!Array.isArray(list)) return [];
    return list.map(function(q) {
        if (!q || typeof q !== 'object') return q;
        const copy = Object.assign({}, q);
        delete copy.cross_check_info;
        delete copy.has_cross_check_warning;
        if (typeof copy.image === 'string' && (copy.image.startsWith('data:') || copy.image.length > 300)) {
            copy.image = '[CÓ_HÌNH_ẢNH]';
        }
        return copy;
    });
};

window.mergeAIQuestionPreservingMeta = function(updatedQ, origQ) {
    if (!updatedQ || typeof updatedQ !== 'object') return origQ;
    if (!origQ || typeof origQ !== 'object') return Object.assign({}, updatedQ);
    const merged = Object.assign({}, updatedQ);
    if (merged.group_title === undefined && origQ.group_title !== undefined) {
        merged.group_title = origQ.group_title;
    }
    if (merged.passage === undefined && origQ.passage !== undefined) {
        merged.passage = origQ.passage;
    }
    const imgStr = typeof merged.image === 'string' ? merged.image.trim() : '';
    if (origQ.image && (!imgStr || imgStr === '[CÓ_HÌNH_ẢNH]' || imgStr === '[IMAGE_ATTACHED]')) {
        merged.image = origQ.image;
    }
    if (merged.points === undefined && origQ.points !== undefined) {
        merged.points = origQ.points;
    }
    if (merged.scoring === undefined && origQ.scoring !== undefined) {
        merged.scoring = origQ.scoring;
    }
    return merged;
};

window.isNoopAIFeedbackItem = function(item, origQ) {
    if (!item || typeof item !== 'object') return true;
    const action = String(item.action || 'modify').trim().toLowerCase();
    const category = String(item.category || '').trim().toLowerCase();
    if (action === 'delete' || category === 'delete') return false;

    const noopActions = ['none', 'keep', 'ok', 'valid', 'pass', 'skip', 'no_change', 'nochange', 'unchanged', 'ignore', 'no_action'];
    if (noopActions.includes(action)) return true;

    const reasonLower = String(item.reason || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const noopPhrases = [
        'không cần chỉnh sửa',
        'không cần sửa',
        'không cần thay đổi',
        'không cần bổ sung',
        'không cần thêm lời giải',
        'không cần làm gì',
        'không có lỗi',
        'không phát hiện lỗi',
        'đã đạt chuẩn',
        'đã đầy đủ',
        'đã có lời giải đầy đủ',
        'đã có lời giải thích đầy đủ',
        'no change',
        'no changes',
        'no edits needed',
        'already complete'
    ];
    const actionableOverrides = [
        'nhưng',
        'tuy nhiên',
        'chỉ cần',
        'chỉ bổ sung',
        'cần bổ sung',
        'cần thêm',
        'cần sửa',
        'nên bổ sung',
        'nên sửa',
        'thiếu lời giải',
        'chưa có lời giải',
        'đã bổ sung',
        'đã thêm',
        'đã sửa',
        'đã chỉnh sửa',
        'đã cập nhật'
    ];
    if (noopPhrases.some(p => reasonLower.includes(p)) && !actionableOverrides.some(o => reasonLower.includes(o))) {
        return true;
    }

    const corr = item.corrected_data;
    if (!corr || typeof corr !== 'object') return true;

    if (origQ && typeof origQ === 'object') {
        const normStr = (v) => String(v || '').replace(/\s+/g, ' ').trim();
        const normAns = (v) => {
            if (v && typeof v === 'object' && !Array.isArray(v)) {
                const sorted = {};
                Object.keys(v).sort().forEach(k => { sorted[String(k).trim().toLowerCase()] = Boolean(v[k]); });
                return JSON.stringify(sorted);
            }
            return normStr(v);
        };
        const sameType = !corr.type || normStr(corr.type).toLowerCase() === normStr(origQ.type).toLowerCase();
        const sameQuestion = normStr(corr.question) === normStr(origQ.question);
        const origOpts = Array.isArray(origQ.options) ? origQ.options.map(normStr) : [];
        const corrOpts = Array.isArray(corr.options) ? corr.options.map(normStr) : [];
        const sameOptions = JSON.stringify(origOpts) === JSON.stringify(corrOpts);
        const sameAns = normAns(corr.correct_answer) === normAns(origQ.correct_answer);
        const sameExplain = normStr(corr.explain) === normStr(origQ.explain);
        const sameGroup = corr.group_title === undefined || normStr(corr.group_title) === normStr(origQ.group_title);
        const samePassage = corr.passage === undefined || normStr(corr.passage) === normStr(origQ.passage);

        if (sameType && sameQuestion && sameOptions && sameAns && sameExplain && sameGroup && samePassage) {
            return true;
        }
    }
    return false;
};

window.postAIWithFallback = async function(endpointPath, payload) {
    const prodUrl = typeof PROD_BACKEND_URL === 'string' ? PROD_BACKEND_URL : '';
    const primaryBase = typeof API_BASE_URL === 'string' ? API_BASE_URL : prodUrl;

    async function doPost(baseUrl) {
        const res = await fetch(`${baseUrl}${endpointPath}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const rawText = await res.text();
        let data = null;
        try {
            data = rawText ? JSON.parse(rawText) : {};
        } catch (_) {
            data = {
                status: 'error',
                error_code: `HTTP_${res.status}`,
                error_name: `Máy chủ phản hồi lỗi (HTTP ${res.status})`,
                cause: res.status === 413
                    ? 'Dữ liệu đề thi (hoặc ảnh đính kèm) vượt quá giới hạn kích thước cho phép của máy chủ.'
                    : (res.status === 502 || res.status === 504
                        ? 'Máy chủ AI xử lý quá thời gian chờ hoặc đang khởi động lại.'
                        : 'Máy chủ trả về phản hồi không đúng định dạng JSON.'),
                solution: '1. Nếu đề quá dài hoặc nhiều ảnh, vui lòng thử lại hoặc tắt bớt ảnh nặng.\n2. Chờ 10 - 15 giây rồi bấm thử lại.',
                technical_detail: rawText ? rawText.slice(0, 300) : `HTTP ${res.status} ${res.statusText || ''}`
            };
        }
        return { res, data };
    }

    try {
        const first = await doPost(primaryBase);
        if (!first.res.ok && first.res.status >= 500 && prodUrl && primaryBase !== prodUrl) {
            try {
                return await doPost(prodUrl);
            } catch (_) {
                return first;
            }
        }
        return first;
    } catch (err) {
        if (prodUrl && primaryBase !== prodUrl) {
            return await doPost(prodUrl);
        }
        throw err;
    }
};

window.closeAIDiagnosticModal = function() {
    const modal = document.getElementById('aiDiagnosticModal');
    if (modal) modal.style.display = 'none';
};

window.copyAIDiagnosticData = function() {
    if (!window._lastAIDiagnostic) return;
    const diag = window._lastAIDiagnostic;
    const reportText = [
        "═══════════════════════════════════════════════",
        "  HỆ THỐNG TRẮC NGHIỆM - BÁO CÁO CHI TIẾT SỰ CỐ AI",
        "═══════════════════════════════════════════════",
        `• Mã lỗi: ${diag.code}`,
        `• Tên lỗi (lỗi gì): ${diag.name}`,
        `• Nguyên nhân (do đâu): ${diag.cause}`,
        `• Hướng dẫn khắc phục:
${diag.solution}`,
        diag.models ? `• Mô hình đã thử: ${diag.models}` : null,
        diag.technical ? `• Chi tiết kỹ thuật:
${diag.technical}` : null,
        "═══════════════════════════════════════════════"
    ].filter(Boolean).join("\n\n");

    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(reportText).then(() => {
            if (typeof showToast === 'function') showToast("Đã sao chép chi tiết sự cố AI vào clipboard!");
            else alert("Đã sao chép chi tiết sự cố AI vào clipboard!");
        }).catch(() => {
            prompt("Sao chép thông tin lỗi bên dưới:", reportText);
        });
    } else {
        prompt("Sao chép thông tin lỗi bên dưới:", reportText);
    }
};

window.showAIDiagnosticModal = function(errData) {
    if (!errData) errData = {};
    const safeEsc = typeof escapeHtml === 'function' 
        ? escapeHtml 
        : (str => String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'));

    if (typeof errData === 'string') {
        errData = { detail: errData };
    }
    if (Array.isArray(errData.detail)) {
        const msgList = errData.detail.map(d => {
            if (!d || typeof d !== 'object') return String(d || '');
            const loc = Array.isArray(d.loc) ? d.loc.join('.') : '';
            return loc ? `${loc}: ${d.msg || JSON.stringify(d)}` : (d.msg || JSON.stringify(d));
        }).filter(Boolean).join('; ');
        errData = Object.assign({}, errData, {
            error_code: errData.error_code || 'VALIDATION_ERROR_422',
            error_name: errData.error_name || 'Dữ liệu gửi lên chưa đúng định dạng (422)',
            cause: errData.cause || `Thiếu hoặc sai định dạng tham số: ${msgList}`,
            solution: errData.solution || 'Vui lòng tải lại trang (Ctrl+F5) và thử lại.',
            technical_detail: msgList
        });
    } else if (typeof errData.detail === 'object' && errData.detail !== null) {
        errData = Object.assign({}, errData, errData.detail);
    }

    let errorCode = errData.error_code || 'AI_ERROR';
    let errorName = errData.error_name || errData.message || 'Lỗi xử lý AI';
    let cause = errData.cause || '';
    let solution = errData.solution || '';
    let technical = errData.technical_detail || (typeof errData.detail === 'string' ? errData.detail : '');
    let modelsTried = Array.isArray(errData.models_tried) ? errData.models_tried.join(', ') : (errData.models_tried || '');

    if (!cause) {
        const rawLower = String(technical || errorName).toLowerCase();
        if (rawLower.includes('429') || rawLower.includes('quota') || rawLower.includes('exhausted')) {
            errorCode = 'QUOTA_EXCEEDED_429';
            errorName = 'Quá hạn mức gọi API Google Gemini (quota exceeded - 429)';
            cause = 'Tài khoản Google AI Studio đã chạm trần tốc độ gọi (15 RPM ở gói Free) hoặc đã dùng hết hạn mức token được cấp miễn phí trong ngày.';
            solution = '1. Vui lòng chờ 30 - 60 giây để Google hồi lại quota rồi bấm thử lại.\n2. Quản trị viên: thêm các Gemini API key dự phòng vào cài đặt quản trị để hệ thống tự động luân chuyển khi một key bị chạm quota.\n3. Hoặc liên kết thẻ thanh toán pay-as-you-go trên Google Cloud để mở rộng hạn mức lên 1000 RPM.';
        } else if (rawLower.includes('404') || rawLower.includes('not found') || rawLower.includes('no longer available')) {
            errorCode = 'MODEL_NOT_FOUND_404';
            errorName = 'Mô hình AI không tồn tại hoặc đã ngừng cung cấp (404)';
            cause = 'Phiên bản mô hình AI được gọi chưa được kích hoạt hoặc đã thay đổi.';
            solution = '1. Hệ thống đã tự động chuyển sang các model ổn định (gemini-2.5-flash, gemini-2.5-flash-lite, gemini-3.8-flash).\n2. Vui lòng thử lại sau vài giây hoặc kiểm tra quyền truy cập mô hình trong Google AI Studio.';
        } else if (rawLower.includes('503') || rawLower.includes('unavailable') || rawLower.includes('high demand') || rawLower.includes('overloaded')) {
            errorCode = 'SERVICE_UNAVAILABLE_503';
            errorName = 'Máy chủ Google Gemini đang quá tải tạm thời (503 Unavailable)';
            cause = 'Cụm máy chủ của Google AI đang tiếp nhận lưu lượng truy cập toàn cầu đột biến hoặc đang bảo trì tạm thời.';
            solution = '1. Vui lòng chờ 15 - 30 giây rồi bấm thử lại.\n2. Khi máy chủ Google hạ tải, yêu cầu sẽ được xử lý lại bình thường.';
        } else if (rawLower.includes('api key not valid') || rawLower.includes('invalid api key')) {
            errorCode = 'INVALID_API_KEY';
            errorName = 'Khóa API Google Gemini không hợp lệ';
            cause = 'Khóa API được cấu hình trong hệ thống không chính xác, đã bị xóa hoặc bị thu hồi trên Google Cloud Console.';
            solution = '1. Quản trị viên truy cập https://aistudio.google.com/app/apikey để tạo khóa mới (bắt đầu bằng AIzaSy...).\n2. Cập nhật khóa mới vào cài đặt quản trị.';
        } else if (rawLower.includes('chưa cấu hình') || rawLower.includes('no_api_keys')) {
            errorCode = 'NO_API_KEYS';
            errorName = 'Chưa cấu hình Google Gemini API Key';
            cause = 'Hệ thống chưa có khóa API nào trong cơ sở dữ liệu (Firestore settings/gemini) hoặc biến môi trường.';
            solution = '1. Quản trị viên vào cài đặt quản trị -> cấu hình Gemini API key.\n2. Lấy API key miễn phí từ Google AI Studio (https://aistudio.google.com/) và lưu vào hệ thống.';
        } else if (rawLower.includes('scanned_pdf') || rawLower.includes('pdf scan') || rawLower.includes('ảnh chụp') || rawLower.includes('không có lớp chữ')) {
            errorCode = 'SCANNED_PDF_NEEDS_AI';
            errorName = 'Phát hiện tệp PDF scan / ảnh chụp (chưa bật AI)';
            cause = 'Tệp PDF của bạn là tài liệu scan hoặc ảnh chụp không có lớp chữ số hóa. Thuật toán bóc tách nội bộ (không dùng AI) không thể đọc được chữ từ hình ảnh.';
            solution = '1. Vui lòng BẬT nút "Dùng AI bóc tách siêu chuẩn" khi tải tệp để AI Vision OCR đọc chữ từ ảnh scan.\n2. Đảm bảo hệ thống đã có Gemini API key trong cài đặt quản trị.\n3. Hoặc xuất lại file PDF từ Word/Docs để giữ lớp văn bản gốc.';
        } else if (rawLower.includes('không thể trích xuất') || rawLower.includes('không tìm thấy câu hỏi') || rawLower.includes('câu 1:') || rawLower.includes('format')) {
            errorCode = 'FORMAT_NOT_RECOGNIZED';
            errorName = 'Không tìm thấy câu hỏi trắc nghiệm hợp lệ';
            cause = 'Hệ thống không tìm thấy câu hỏi đúng định dạng trong tài liệu (cần có "Câu 1:" hoặc "1." và các phương án A, B, C, D) hoặc tài liệu scan chưa bật AI.';
            solution = '1. Nếu là tài liệu PDF scan / ảnh chụp: Hãy BẬT nút "Dùng AI bóc tách siêu chuẩn" khi tải tệp.\n2. Nếu là file Word/PDF văn bản: Đảm bảo đề thi có đánh số câu rõ ràng ("Câu 1:" hoặc "1.") và các phương án A, B, C, D.\n3. Tải "file Word mẫu chuẩn" ở trang chủ để tham khảo cấu trúc.';
        } else {
            errorCode = 'AI_COMMUNICATION_ERROR';
            errorName = 'Lỗi kết nối tới dịch vụ AI';
            cause = technical ? `Phát sinh lỗi khi kết nối hoặc nhận phản hồi: ${technical.substring(0, 200)}` : 'Không thể kết nối hoặc nhận phản hồi từ dịch vụ AI.';
            solution = '1. Vui lòng kiểm tra lại kết nối mạng Internet.\n2. Bấm thử lại sau vài giây hoặc liên hệ quản trị viên nếu sự cố tiếp diễn.';
        }
    }

    window._lastAIDiagnostic = {
        code: errorCode,
        name: errorName,
        cause: cause,
        solution: solution,
        models: modelsTried,
        technical: technical
    };

    let modal = document.getElementById('aiDiagnosticModal');
    if (!modal) {
        modal = document.createElement('div');
        modal.id = 'aiDiagnosticModal';
        modal.setAttribute('role', 'dialog');
        modal.setAttribute('aria-modal', 'true');
        modal.style.cssText = 'display:none; position:fixed; inset:0; background:rgba(15,23,42,0.7); backdrop-filter:blur(4px); z-index:1000000; align-items:center; justify-content:center; padding:16px; box-sizing:border-box;';
        modal.onclick = function(e) {
            if (e.target === modal) window.closeAIDiagnosticModal();
        };
        document.body.appendChild(modal);
    }

    const solutionList = solution.split('\n').filter(s => s.trim()).map(s => {
        let cleanText = s.replace(/^\d+[\.\)]\s*/, '').trim();
        return `<li style="margin-bottom: 6px;">${safeEsc(cleanText)}</li>`;
    }).join('');

    const isDocFormatError = errorCode === 'SCANNED_PDF_NEEDS_AI' || errorCode === 'FORMAT_NOT_RECOGNIZED' || errorCode === 'PDF_EXTRACT_EMPTY' || errorCode === 'IMAGE_OCR_EMPTY' || errorCode === 'CORRUPTED_FILE';
    const modalTitle = isDocFormatError ? 'Chi tiết sự cố bóc tách tài liệu' : 'Chi tiết sự cố AI';
    const modalSub = isDocFormatError ? 'Chẩn đoán định dạng tệp & hướng dẫn xử lý' : 'Chẩn đoán nguyên nhân & hướng dẫn khắc phục';
    const headerBg = isDocFormatError ? '#fffbeb' : '#fef2f2';
    const headerBorder = isDocFormatError ? '#fef3c7' : '#fee2e2';
    const iconBg = isDocFormatError ? '#fef3c7' : '#fee2e2';
    const iconColor = isDocFormatError ? '#d97706' : '#dc2626';
    const iconClass = isDocFormatError ? 'ri-file-warning-fill' : 'ri-error-warning-fill';
    const titleColor = isDocFormatError ? '#92400e' : '#991b1b';
    const subColor = isDocFormatError ? '#b45309' : '#b91c1c';
    const badgeBg = isDocFormatError ? '#fde68a' : '#fda4af';
    const badgeColor = isDocFormatError ? '#78350f' : '#881337';
    const nameColor = isDocFormatError ? '#92400e' : '#9f1239';
    const boxBg = isDocFormatError ? '#fefce8' : '#fff1f2';
    const boxBorder = isDocFormatError ? '#fef08a' : '#fecdd3';

    modal.innerHTML = `
        <div style="background:#ffffff; border-radius:14px; width:100%; max-width:580px; max-height:90vh; overflow-y:auto; box-shadow:0 25px 50px -12px rgba(0,0,0,0.25); border:1px solid #e2e8f0; font-family:inherit;" onclick="event.stopPropagation();">
            <div style="background:${headerBg}; border-bottom:1px solid ${headerBorder}; padding:16px 20px; display:flex; align-items:center; justify-content:space-between; gap:12px;">
                <div style="display:flex; align-items:center; gap:12px;">
                    <div style="width:40px; height:40px; border-radius:10px; background:${iconBg}; color:${iconColor}; display:flex; align-items:center; justify-content:center; font-size:1.4rem; flex-shrink:0;">
                        <i class="${iconClass}"></i>
                    </div>
                    <div>
                        <h3 style="margin:0; font-size:1.1rem; font-weight:700; color:${titleColor};">${modalTitle}</h3>
                        <div style="font-size:0.8rem; color:${subColor}; margin-top:2px;">${modalSub}</div>
                    </div>
                </div>
                <button type="button" onclick="closeAIDiagnosticModal()" style="border:none; background:transparent; font-size:1.6rem; line-height:1; color:#94a3b8; cursor:pointer; padding:0 4px;" title="Đóng">&times;</button>
            </div>
            
            <div style="padding:20px; display:flex; flex-direction:column; gap:14px;">
                <div>
                    <div style="font-size:0.82rem; font-weight:700; color:#64748b; text-transform:uppercase; letter-spacing:0.04em; margin-bottom:6px; display:flex; align-items:center; gap:5px;">
                        <i class="ri-alert-line" style="color:${iconColor};"></i> Lỗi gì (sự cố)
                    </div>
                    <div style="padding:10px 14px; background:${boxBg}; border:1px solid ${boxBorder}; border-radius:8px; display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
                        <span style="font-family:monospace; font-weight:700; font-size:0.8rem; background:${badgeBg}; color:${badgeColor}; padding:3px 8px; border-radius:5px;">${safeEsc(errorCode)}</span>
                        <span style="font-weight:600; font-size:0.92rem; color:${nameColor};">${safeEsc(errorName)}</span>
                    </div>
                </div>

                <div>
                    <div style="font-size:0.82rem; font-weight:700; color:#64748b; text-transform:uppercase; letter-spacing:0.04em; margin-bottom:6px; display:flex; align-items:center; gap:5px;">
                        <i class="ri-question-line" style="color:#f97316;"></i> Do đâu (nguyên nhân)
                    </div>
                    <div style="padding:10px 14px; background:#fff7ed; border-left:3.5px solid #f97316; border-radius:6px; color:#9a3412; font-size:0.9rem; line-height:1.55;">
                        ${safeEsc(cause)}
                    </div>
                </div>

                <div>
                    <div style="font-size:0.82rem; font-weight:700; color:#64748b; text-transform:uppercase; letter-spacing:0.04em; margin-bottom:6px; display:flex; align-items:center; gap:5px;">
                        <i class="ri-tools-line" style="color:#16a34a;"></i> Cách khắc phục
                    </div>
                    <div style="padding:10px 14px; background:#f0fdf4; border-left:3.5px solid #22c55e; border-radius:6px; color:#166534; font-size:0.88rem;">
                        <ul style="margin:0; padding-left:18px; line-height:1.55;">
                            ${solutionList}
                        </ul>
                    </div>
                </div>

                ${modelsTried ? `
                <div>
                    <div style="font-size:0.8rem; font-weight:600; color:#64748b; margin-bottom:4px; display:flex; align-items:center; gap:5px;">
                        <i class="ri-cpu-line"></i> Mô hình đã thử:
                    </div>
                    <div style="font-family:monospace; font-size:0.8rem; color:#475569; background:#f8fafc; padding:6px 10px; border-radius:6px; border:1px solid #e2e8f0;">
                        ${safeEsc(modelsTried)}
                    </div>
                </div>` : ''}

                <details style="border:1px solid #e2e8f0; border-radius:8px; padding:8px 12px; background:#f8fafc;">
                    <summary style="font-size:0.82rem; font-weight:600; color:#64748b; cursor:pointer; user-select:none;">
                        <i class="ri-code-line"></i> Chi tiết kỹ thuật & log lỗi (debug)
                    </summary>
                    <pre style="margin-top:8px; margin-bottom:0; font-family:monospace; font-size:0.76rem; background:#0f172a; color:#f8fafc; padding:10px; border-radius:6px; max-height:140px; overflow-y:auto; white-space:pre-wrap; word-break:break-all;">${safeEsc(technical || 'Không có log bổ sung')}</pre>
                </details>
            </div>

            <div style="background:#f8fafc; border-top:1px solid #e2e8f0; padding:12px 20px; display:flex; align-items:center; justify-content:space-between; gap:10px;">
                <button type="button" onclick="copyAIDiagnosticData()" style="padding:8px 14px; background:#ffffff; border:1px solid #cbd5e1; border-radius:8px; font-size:0.88rem; font-weight:600; color:#334155; cursor:pointer; display:inline-flex; align-items:center; gap:6px;">
                    <i class="ri-file-copy-line"></i> Sao chép lỗi
                </button>
                <button type="button" onclick="closeAIDiagnosticModal()" style="padding:8px 20px; background:${isDocFormatError ? '#d97706' : '#dc2626'}; border:none; border-radius:8px; font-size:0.88rem; font-weight:600; color:#ffffff; cursor:pointer;">
                    Đã hiểu & đóng
                </button>
            </div>
        </div>
    `;

    modal.style.display = 'flex';
};


// ========================================================
// HOCNHANHTN EDITOR STUDIO - JAVASCRIPT CONTROLLER
// ========================================================

// Tự động nhận diện môi trường (Localhost vs Production)
const PROD_BACKEND_URL = "https://hocnhanhtn-backup.onrender.com";
let API_BASE_URL = PROD_BACKEND_URL;

const currentHost = window.location.hostname || '';
const isLocal = 
    window.location.protocol === 'file:' ||
    currentHost === 'localhost' || 
    currentHost === '127.0.0.1' || 
    currentHost.startsWith('192.168.') || 
    currentHost.startsWith('10.') || 
    currentHost.endsWith('.local');

if (isLocal) {
    // Chạy cục bộ / offline / máy dev
    API_BASE_URL = (window.location.port === '8000') ? window.location.origin : "http://127.0.0.1:8000";
} else if (currentHost.includes('onrender.com') || currentHost.includes('koyeb.app') || currentHost.includes('ngrok')) {
    // Phục vụ trực tiếp từ server backend hoặc tunnel ngrok
    API_BASE_URL = window.location.origin;
} else if (currentHost.includes('hocnhanhtn.online') || currentHost.includes('pages.dev')) {
    // Tận dụng Cloudflare Worker Reverse Proxy (/api/...) để cùng domain, không bị chặn DNS và tối ưu tốc độ
    API_BASE_URL = window.location.origin;
} else {
    // Tất cả tên miền production tĩnh khác
    API_BASE_URL = PROD_BACKEND_URL;
}

if (typeof localStorage !== 'undefined' && localStorage.getItem('CUSTOM_API_BASE_URL')) {
    API_BASE_URL = localStorage.getItem('CUSTOM_API_BASE_URL');
}

// Tự động gửi tín hiệu đánh thức máy chủ Backend ngay khi mở Studio (tận dụng Edge Cache 60s của Worker)
fetch(`${API_BASE_URL}/api/health`, { method: 'GET' }).catch(() => {});

// Global States
let currentData = [];
let editingQuizId = null;
let editingQuizSettings = {
    title: "Đề thi mới",
    mode: "practice",
    timeLimit: 0,
    isShuffle: false
};
window.hasUnsavedStudioChanges = false;
window.allowStudioNavigationWithoutPrompt = false;
window.isNavigatingToPublish = false;
let editorInputDebounceTimer = null;
window.hasPendingCodeEditorParse = false;

window.addEventListener('pageshow', () => {
    window.allowStudioNavigationWithoutPrompt = false;
    window.isNavigatingToPublish = false;
});

function hasPendingStudioExitWarning() {
    if (window.allowStudioNavigationWithoutPrompt) return false;
    const hasQuestions = Array.isArray(currentData) && currentData.length > 0;
    if (!hasQuestions) return false;
    const isUntouchedBlankSample = !editingQuizId
        && currentData.length === 1
        && (currentData[0].question || '').trim() === 'Nội dung câu hỏi mẫu thứ nhất ở đây?';
    if (isUntouchedBlankSample && !window.hasUnsavedStudioChanges) return false;
    if (!editingQuizId && !window.isCurrentQuizPublished) return true;
    return !!window.hasUnsavedStudioChanges;
}
let currentStudioMode = 'edit'; // 'edit' | 'practice' | 'exam'
let globalEditorImageStorage = {};
let globalEditorImageCounter = 0;
window.activeAIFeedbacks = {};

// Auth
let authToken = localStorage.getItem('auth_token') || '';
let authRole = localStorage.getItem('auth_role') || '';

// Practice / Exam test states
let testPracticeAnswers = {};
let testExamAnswers = {};

// ========================================================
// HOCNHANHTN LOADER SYSTEM FOR STUDIO
// ========================================================
function hidePageInitialLoader() {
    const initialLoader = document.getElementById('pageInitialLoader');
    if (initialLoader && !initialLoader.classList.contains('hntn-loaded')) {
        initialLoader.classList.add('hntn-loaded');
        setTimeout(() => {
            if (initialLoader.parentNode) initialLoader.remove();
        }, 500);
    }
}
window.hidePageInitialLoader = hidePageInitialLoader;

// An toàn: Tự động tắt preloader khi tải trang xong hoặc sau tối đa 5 giây
window.addEventListener('load', () => {
    setTimeout(hidePageInitialLoader, 250);
});
setTimeout(hidePageInitialLoader, 5000);

function resetHntnLoader(container) {
    if (!container) return;
    const svg = container.querySelector('.hntn-loader-svg');
    if (svg && svg.parentNode) {
        const clone = svg.cloneNode(true);
        svg.parentNode.replaceChild(clone, svg);
    }
}
window.resetHntnLoader = resetHntnLoader;

function showStudioLoader(options = {}) {
    const title = (typeof options === 'string') ? options : (options.title || "Đang xử lý...");
    const subtitle = (typeof options === 'string') ? "" : (options.subtitle || "Vui lòng chờ trong giây lát...");
    const showProgress = (typeof options === 'object' && options.showProgress === true);
    const progress = (typeof options === 'object' && typeof options.progress === 'number') ? options.progress : 0;

    const overlay = document.getElementById('studioLoadingOverlay');
    if (!overlay) return;

    const titleEl = document.getElementById('studioLoadingStatus');
    const subEl = document.getElementById('studioLoadingSub');
    const progText = document.getElementById('studioProgressPercent');
    const progBar = document.getElementById('studioProgressBar');
    const progBg = document.getElementById('studioProgressBarBg');

    if (titleEl) titleEl.innerText = title;
    if (subEl) {
        subEl.innerText = subtitle;
        subEl.style.display = subtitle ? 'block' : 'none';
    }

    if (progBg) progBg.style.display = showProgress ? 'block' : 'none';
    if (progText) {
        progText.style.display = showProgress ? 'block' : 'none';
        progText.innerText = `${Math.round(progress)}%`;
    }
    if (progBar && showProgress) {
        progBar.style.width = `${Math.round(progress)}%`;
    }

    resetHntnLoader(overlay);
    overlay.style.display = 'flex';
}

function updateStudioLoader(options = {}) {
    const overlay = document.getElementById('studioLoadingOverlay');
    if (!overlay || overlay.style.display === 'none') return;

    if (options.title) {
        const titleEl = document.getElementById('studioLoadingStatus');
        if (titleEl) titleEl.innerText = options.title;
    }
    if (options.subtitle !== undefined) {
        const subEl = document.getElementById('studioLoadingSub');
        if (subEl) {
            subEl.innerText = options.subtitle;
            subEl.style.display = options.subtitle ? 'block' : 'none';
        }
    }
    if (typeof options.progress === 'number') {
        const progText = document.getElementById('studioProgressPercent');
        const progBar = document.getElementById('studioProgressBar');
        const progBg = document.getElementById('studioProgressBarBg');
        if (progBg) progBg.style.display = 'block';
        if (progText) {
            progText.style.display = 'block';
            progText.innerText = `${Math.round(options.progress)}%`;
        }
        if (progBar) progBar.style.width = `${Math.round(options.progress)}%`;
    }
}

function hideStudioLoader() {
    const overlay = document.getElementById('studioLoadingOverlay');
    if (overlay) overlay.style.display = 'none';
}

window.showStudioLoader = showStudioLoader;
window.updateStudioLoader = updateStudioLoader;
window.hideStudioLoader = hideStudioLoader;
window.showGlobalLoader = showStudioLoader;
window.updateGlobalLoader = updateStudioLoader;
window.hideGlobalLoader = hideStudioLoader;

// Khởi chạy khi DOM sẵn sàng
document.addEventListener('DOMContentLoaded', () => {
    initStudio();
});

async function initStudio() {
    if (!authToken) {
        console.log("Khách trải nghiệm Studio chưa đăng nhập. Sẽ yêu cầu đăng nhập khi lưu & xuất bản.");
    }

    setupEditorEvents();
    setupTitleEvents();

    const urlParams = new URLSearchParams(window.location.search);
    const taskId = urlParams.get('task_id') || sessionStorage.getItem('editor_pending_task_id');
    let quizId = urlParams.get('id') || urlParams.get('quiz_id');
    if (!quizId) {
        const pathMatch = window.location.pathname.match(/\/editor\/([^\/?#]+)/);
        if (pathMatch && pathMatch[1]) {
            quizId = decodeURIComponent(pathMatch[1]);
        }
    }
    const titleParam = urlParams.get('title') || sessionStorage.getItem('editor_quiz_title');
    const modeParam = urlParams.get('mode') || sessionStorage.getItem('editor_pending_mode');
    const useAIParam = urlParams.get('use_ai');

    const isAIExplicitlyDisabled = useAIParam === 'false' || modeParam === 'python' || sessionStorage.getItem('editor_use_ai') === 'false';
    if (isAIExplicitlyDisabled) {
        sessionStorage.setItem('editor_use_ai', 'false');
    } else if (useAIParam === 'true' || modeParam === 'ai' || modeParam === 'ai_generate') {
        sessionStorage.setItem('editor_use_ai', 'true');
    }

    if (titleParam) {
        editingQuizSettings.title = titleParam;
        document.getElementById('studioQuizTitle').value = titleParam;
    }

    try {
        if (taskId) {
            // Người dùng vừa bấm phân tích file hoặc sinh đề AI ở trang chủ -> Đã chuyển ngay sang Studio!
            hidePageInitialLoader();
            await pollStudioTask(taskId, titleParam, modeParam);
        } else if (quizId) {
            // Tải từ cơ sở dữ liệu nếu có ID trên URL
            hidePageInitialLoader();
            await loadQuizById(quizId);
        } else {
            // Tải từ Session Storage (hoặc bản lưu nháp trước đó)
            loadQuizFromSession();
            hidePageInitialLoader();
        }
    } catch(err) {
        console.error("Lỗi nạp Studio:", err);
        hidePageInitialLoader();
    }
}

async function pollStudioTask(taskId, initialTitle, mode) {
    const overlay = document.getElementById('studioLoadingOverlay');
    const progressBar = document.getElementById('studioProgressBar');
    const progressPercent = document.getElementById('studioProgressPercent');
    const statusTitle = document.getElementById('studioLoadingStatus');
    const statusSub = document.getElementById('studioLoadingSub');
    const progBg = document.getElementById('studioProgressBarBg');

    if (progBg) progBg.style.display = 'block';
    if (progressPercent) progressPercent.style.display = 'block';

    if (overlay) {
        resetHntnLoader(overlay);
        overlay.style.display = 'flex';
    }
    
    if (initialTitle) {
        editingQuizSettings.title = initialTitle;
        document.getElementById('studioQuizTitle').value = initialTitle;
    }

    const urlParams = new URLSearchParams(window.location.search);
    const useAIParam = urlParams.get('use_ai');
    const isAIExplicitlyDisabled = useAIParam === 'false' || mode === 'python' || sessionStorage.getItem('editor_use_ai') === 'false';

    if (statusTitle) {
        statusTitle.innerText = mode === 'ai_generate' 
            ? 'Đang tạo câu hỏi...' 
            : (isAIExplicitlyDisabled 
                ? 'Đang phân tích tài liệu bằng thuật toán nội bộ...' 
                : 'Đang đọc và phân tích tài liệu...');
    }
    if (statusSub) {
        statusSub.innerText = mode === 'ai_generate' 
            ? 'Hệ thống đang sinh câu hỏi, 4 phương án lựa chọn và lời giải thích chi tiết.'
            : (isAIExplicitlyDisabled 
                ? 'Hệ thống đang bóc tách từng câu hỏi, đáp án, hình ảnh bằng thuật toán Python.'
                : 'Hệ thống đang bóc tách từng câu hỏi, đáp án, hình ảnh và công thức toán học.');
    }

    let progress = 15;
    let elapsedSeconds = 0;
    const progressInterval = setInterval(() => {
        elapsedSeconds++;
        if (progress < 90) {
            progress += Math.random() * 2;
            if (progressBar) progressBar.style.width = Math.min(progress, 90) + '%';
            if (progressPercent) progressPercent.innerText = Math.floor(Math.min(progress, 90)) + '%';
        }
        if (statusSub) {
            statusSub.innerText = `Đã xử lý ${elapsedSeconds}s (thường mất 15-30 giây đối với tài liệu dài, vui lòng không tải lại trang)...`;
        }
    }, 1000);

    let consecutive404Count = 0;

    const poll = async () => {
        try {
            const statusRes = await fetch(`${API_BASE_URL}/api/task_status/${taskId}`);
            
            if (statusRes.status === 404) {
                consecutive404Count++;
                if (consecutive404Count < 5) {
                    // Task có thể vừa được tạo hoặc máy chủ đang kích hoạt luồng ngầm, thử lại thêm
                    setTimeout(poll, 3000);
                    return;
                }
                clearInterval(progressInterval);
                sessionStorage.removeItem('editor_pending_task_id');
                sessionStorage.removeItem('editor_pending_mode');
                if (overlay) overlay.style.display = 'none';
                alert("Tiến trình phân tích không tìm thấy hoặc đã quá hạn. Đang mở bản lưu gần nhất.");
                loadQuizFromSession();
                return;
            }

            const statusData = await statusRes.json();
            consecutive404Count = 0; // Đã kết nối thành công, reset bộ đếm

            if (statusData.status === "success") {
                clearInterval(progressInterval);
                if (progressBar) progressBar.style.width = '100%';
                if (progressPercent) progressPercent.innerText = '100%';
                if (statusTitle) statusTitle.innerText = '✅ Phân tích hoàn tất!';
                if (statusSub) statusSub.innerText = 'Đang hiển thị đề thi vào Studio...';
                
                await new Promise(r => setTimeout(r, 400));
                
                // Xóa task ID đã xử lý khỏi sessionStorage
                sessionStorage.removeItem('editor_pending_task_id');
                sessionStorage.removeItem('editor_pending_mode');
                
                // Làm sạch URL (bỏ ?task_id=...) để khi reload không bị lặp lại polling
                window.history.replaceState({}, document.title, 'editor.html');

                // Nạp dữ liệu vào Studio
                currentData = normalizeImageUrls(statusData.data || []);
                if (isAIExplicitlyDisabled && Array.isArray(currentData)) {
                    currentData.forEach(q => {
                        q.is_ai_suggested = false;
                        delete q.ai_suggestion_note;
                    });
                    window.activeAIFeedbacks = {};
                }
                editingQuizId = null;
                window.isCurrentQuizPublished = false;
                window.draftImageKeys = statusData.images || extractImageKeysFromClient(currentData);
                sessionStorage.setItem('editor_draft_images', JSON.stringify(window.draftImageKeys));
                
                syncDataToEditor();
                renderPreviewAll();
                updateQCountBadge();
                saveDraftToSession();

                if (overlay) overlay.style.display = 'none';
                const missingUploadCount = Array.isArray(currentData)
                    ? currentData.filter(q => typeof analyzeQuestionAudit === 'function' && analyzeQuestionAudit(q).hasMissingAnswer).length
                    : 0;
                if (missingUploadCount > 0) {
                    showToast(`Đã tải đề xong — còn ${missingUploadCount} câu chưa có đáp án, cần thêm ngay`);
                } else {
                    showToast("Phân tích hoàn tất. Dữ liệu đã sẵn sàng trong Studio");
                }
            } else if (statusData.status === "error") {
                clearInterval(progressInterval);
                sessionStorage.removeItem('editor_pending_task_id');
                sessionStorage.removeItem('editor_pending_mode');
                if (overlay) overlay.style.display = 'none';
                showAIDiagnosticModal(statusData);
                loadQuizFromSession();
            } else {
                // Vẫn đang xử lý - Cập nhật tiến độ chính xác từ server
                if (typeof statusData.progress === 'number' && statusData.progress > progress) {
                    progress = statusData.progress;
                    if (progressBar) progressBar.style.width = Math.min(progress, 98) + '%';
                    if (progressPercent) progressPercent.innerText = Math.round(Math.min(progress, 98)) + '%';
                }
                if (statusData.message && statusTitle) {
                    const icon = isAIExplicitlyDisabled ? "⚡ " : "🤖 ";
                    statusTitle.innerText = icon + statusData.message;
                }
                // Rút ngắn chu kỳ thăm dò xuống 1.2s để phát hiện lỗi/hoàn thành siêu tốc
                setTimeout(poll, 1200);
            }
        } catch(err) {
            // Lỗi mạng hoặc server đang thức giấc (Cold Start), tự động thử lại sau 3.5s
            if (statusTitle) statusTitle.innerText = isAIExplicitlyDisabled ? "⏳ Đang kết nối với máy chủ..." : "⏳ Đang kết nối với máy chủ AI...";
            setTimeout(poll, 3500);
        }
    };

    poll();
}

function renderMathJax(targetElement) {
    if (window.MathJax && typeof window.MathJax.typesetPromise === 'function') {
        const targets = targetElement ? [targetElement] : undefined;
        MathJax.typesetPromise(targets).catch((err) => console.log('MathJax error:', err));
    } else {
        setTimeout(() => {
            if (window.MathJax && typeof window.MathJax.typesetPromise === 'function') {
                const targets = targetElement ? [targetElement] : undefined;
                MathJax.typesetPromise(targets).catch((err) => console.log('MathJax error:', err));
            }
        }, 400);
    }
}

// ----------------------------------------------------
// TẢI DỮ LIỆU ĐỀ THI
// ----------------------------------------------------
async function loadQuizById(quizId) {
    showStudioLoader({
        title: "Đang tải dữ liệu bài thi...",
        subtitle: "Đang nạp toàn bộ câu hỏi, hình ảnh và công thức toán học..."
    });
    try {
        const response = await fetch(`${API_BASE_URL}/api/get_quiz/${encodeURIComponent(quizId)}?teacher_token=${encodeURIComponent(authToken)}&_t=${Date.now()}`, { cache: 'no-store' });
        const result = await response.json();
        
        if (result.status === 'success') {
            editingQuizId = quizId;
            window.isCurrentQuizPublished = true;
            window.hasUnsavedStudioChanges = false;
            sessionStorage.removeItem('editor_draft_images');
            sessionStorage.setItem('editor_quiz_id', quizId);
            try {
                const pendingRaw = sessionStorage.getItem('pending_publish_quiz');
                if (pendingRaw) {
                    const pendingObj = JSON.parse(pendingRaw);
                    const pendingId = pendingObj && (pendingObj.quiz_id || pendingObj.id);
                    if (pendingId && pendingId !== quizId) {
                        sessionStorage.removeItem('pending_publish_quiz');
                    }
                }
            } catch (e) {
                sessionStorage.removeItem('pending_publish_quiz');
            }
            editingQuizSettings = {
                title: result.title || "Đề thi chưa đặt tên",
                mode: result.mode || "practice",
                timeLimit: result.time_limit || 0,
                isShuffle: result.is_shuffle || false
            };
            
            document.getElementById('studioQuizTitle').value = editingQuizSettings.title;
            currentData = normalizeImageUrls(result.data || []);
            // Dọn sạch hoàn toàn các trường tạm của client (_originalIndex, _originalOptions, _originalCorrectAnswer)
            // để bảo đảm khi biên tập, sửa đổi đáp án, không bị các trường tạm cũ đè lại đáp án
            if (Array.isArray(currentData)) {
                currentData.forEach(q => {
                    if (q && typeof q === 'object') {
                        delete q._originalIndex;
                        delete q._originalOptions;
                        delete q._originalCorrectAnswer;
                    }
                });
            }
            
            syncDataToEditor();
            renderPreviewAll();
            updateQCountBadge();

            const deleteLabel = document.getElementById('discardOrDeleteLabel');
            if (deleteLabel) deleteLabel.innerText = "Xóa đề";
            const btnDiscard = document.getElementById('btnDiscardOrDelete');
            if (btnDiscard) btnDiscard.title = "Xóa đề thi này khỏi hệ thống";

            showToast("✅ Đã nạp dữ liệu đề thi thành công!");
        } else {
            alert("Không tìm thấy đề thi hoặc bạn không có quyền chỉnh sửa.");
            window.location.href = "/giao-vien";
        }
    } catch(e) {
        console.error(e);
        alert("Lỗi tải đề thi từ máy chủ.");
    } finally {
        hideStudioLoader();
    }
}

function loadQuizFromSession() {
    const rawData = sessionStorage.getItem('editor_quiz_data');
    const rawTitle = sessionStorage.getItem('editor_quiz_title');
    const rawSettings = sessionStorage.getItem('editor_quiz_settings');

    if (rawTitle) {
        editingQuizSettings.title = rawTitle;
        document.getElementById('studioQuizTitle').value = rawTitle;
    } else {
        document.getElementById('studioQuizTitle').value = editingQuizSettings.title;
    }

    if (rawSettings) {
        try {
            editingQuizSettings = { ...editingQuizSettings, ...JSON.parse(rawSettings) };
        } catch(e) {}
    }

    if (rawData) {
        try {
            currentData = normalizeImageUrls(JSON.parse(rawData));
            const isAIExplicitlyDisabled = sessionStorage.getItem('editor_use_ai') === 'false' || sessionStorage.getItem('editor_pending_mode') === 'python';
            if (isAIExplicitlyDisabled && Array.isArray(currentData)) {
                currentData.forEach(q => {
                    q.is_ai_suggested = false;
                    delete q.ai_suggestion_note;
                });
                window.activeAIFeedbacks = {};
            }
        } catch(e) {
            currentData = [];
        }
    }

    // Nếu chưa có dữ liệu nào, tạo khung mẫu ban đầu
    if (!currentData || currentData.length === 0) {
        currentData = [
            {
                group_title: "",
                question: "Nội dung câu hỏi mẫu thứ nhất ở đây?",
                options: [
                    "A. Lựa chọn thứ nhất",
                    "B. Lựa chọn thứ hai (đáp án đúng)",
                    "C. Lựa chọn thứ ba",
                    "D. Lựa chọn thứ tư"
                ],
                correct_answer: "B. Lựa chọn thứ hai (đáp án đúng)"
            }
        ];
    }

    syncDataToEditor();
    renderPreviewAll();
    updateQCountBadge();
    try {
        const focusRaw = sessionStorage.getItem('editor_focus_question');
        if (focusRaw !== null && focusRaw !== '') {
            sessionStorage.removeItem('editor_focus_question');
            const focusIdx = parseInt(focusRaw, 10);
            if (!Number.isNaN(focusIdx) && focusIdx >= 0 && focusIdx < currentData.length) {
                setTimeout(() => {
                    if (typeof jumpToQuestionCard === 'function') {
                        jumpToQuestionCard(focusIdx);
                    }
                }, 250);
            }
        }
    } catch (e) {}
    const hasRestoredSessionDraft = Boolean(rawData || rawTitle || rawSettings);
    const isUntouchedBlankSample = currentData.length === 1
        && (currentData[0].question || '').trim() === 'Nội dung câu hỏi mẫu thứ nhất ở đây?';
    window.hasUnsavedStudioChanges = !editingQuizId && hasRestoredSessionDraft && !isUntouchedBlankSample;
    saveDraftToSession(false);
}

function normalizeImageUrls(data) {
    if (!data) return [];
    try {
        let jsonStr = JSON.stringify(data);
        // 1. Chuyển đổi link R2 public direct (thường bị Cloudflare chặn 403) sang endpoint an toàn của backend
        jsonStr = jsonStr.replace(/https:\/\/pub-[a-zA-Z0-9]+\.r2\.dev\//g, `${API_BASE_URL}/api/images/`);
        
        // 2. Chuyển đường dẫn tương đối /api/images/... thành URL tuyệt đối ${API_BASE_URL}/api/images/...
        // Đảm bảo hoạt động hoàn hảo trên Cloudflare Pages (tránh lỗi 404 do Cloudflare Pages không phục vụ ảnh)
        jsonStr = jsonStr.replace(/(["'])\/api\/images\//g, `$1${API_BASE_URL}/api/images/`);
        
        // 3. Khử trùng lặp nếu API_BASE_URL bị nối lặp
        if (API_BASE_URL) {
            const escapedBase = API_BASE_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const dupRegex = new RegExp(`(?:${escapedBase})+/api/images/`, 'g');
            jsonStr = jsonStr.replace(dupRegex, `${API_BASE_URL}/api/images/`);
        }
        return JSON.parse(jsonStr);
    } catch(e) {
        return data;
    }
}

function updateQCountBadge() {
    const badge = document.getElementById('studioQCountBadge');
    if (badge) {
        badge.innerText = `${currentData.length} câu hỏi`;
    }
}

function pruneStalePublishSessionStorage(keepQuizId = null) {
    try {
        const keysToRemove = [];
        for (let i = 0; i < sessionStorage.length; i++) {
            const key = sessionStorage.key(i);
            if (!key) continue;
            if (key.startsWith('publish_quiz_')) {
                const idPart = key.slice('publish_quiz_'.length);
                if (!keepQuizId || idPart !== keepQuizId) keysToRemove.push(key);
            } else if (key.startsWith('export_quiz_') && key !== 'export_quiz_data') {
                const idPart = key.slice('export_quiz_'.length).replace(/^title_/, '');
                if (!keepQuizId || idPart !== keepQuizId) keysToRemove.push(key);
            }
        }
        keysToRemove.forEach((k) => sessionStorage.removeItem(k));
    } catch (e) {}
}

function saveDraftToSession(markDirty = true) {
    if (markDirty !== false) {
        window.hasUnsavedStudioChanges = true;
    }
    try {
        if (editingQuizId) {
            sessionStorage.setItem('editor_quiz_id', editingQuizId);
        } else {
            sessionStorage.removeItem('editor_quiz_id');
        }
        sessionStorage.setItem('editor_quiz_data', JSON.stringify(currentData));
        sessionStorage.setItem('editor_quiz_title', editingQuizSettings.title);
        sessionStorage.setItem('editor_quiz_settings', JSON.stringify(editingQuizSettings));
    } catch (e) {
        pruneStalePublishSessionStorage(editingQuizId || null);
        try {
            sessionStorage.removeItem('export_quiz_data');
            sessionStorage.setItem('editor_quiz_data', JSON.stringify(currentData));
            sessionStorage.setItem('editor_quiz_title', editingQuizSettings.title);
            sessionStorage.setItem('editor_quiz_settings', JSON.stringify(editingQuizSettings));
        } catch (err2) {
            console.warn('Không đủ dung lượng sessionStorage để lưu nháp cục bộ:', err2);
        }
    }
    
    const indicator = document.getElementById('autosaveIndicator');
    if (indicator) {
        indicator.innerText = "✓ Đã lưu nháp";
        indicator.style.opacity = "1";
    }
}

function isSyntaxHighlightColor(styleStr) {
    if (!styleStr) return false;
    const s = styleStr.toLowerCase();
    return s.includes('#2563eb') || s.includes('37, 99, 235') ||
           s.includes('#059669') || s.includes('5, 150, 105') ||
           s.includes('#7c3aed') || s.includes('124, 58, 237') ||
           s.includes('#0ea5e9') || s.includes('14, 165, 233') ||
           s.includes('#16a34a') || s.includes('22, 163, 74') ||
           s.includes('#b45309') || s.includes('180, 83, 9') ||
           s.includes('#c026d3') || s.includes('192, 38, 211');
}

const HNTN_SAFE_EDITOR_TAGS_SET = new Set([
    'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'del',
    'sub', 'sup', 'mark', 'code', 'pre', 'span', 'font',
    'br', 'img', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
    'col', 'colgroup', 'caption'
]);

const HNTN_TABLE_FAMILY_TAGS_SET = new Set([
    'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'col', 'colgroup', 'caption'
]);

function escapeEditorTextNode(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function unescapeHtmlEntities(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#0?39;/gi, "'")
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&');
}

function escapeUnknownHtmlTags(html) {
    if (!html || typeof html !== 'string' || !html.includes('<')) return html || '';
    const stashed = [];
    const stash = (val) => {
        stashed.push(val);
        return `\uFFF0HNTNESC${stashed.length - 1}\uFFF1`;
    };
    const isTableFamily = (t) => (
        t === 'table' || t === 'thead' || t === 'tbody' || t === 'tfoot' ||
        t === 'tr' || t === 'th' || t === 'td' || t === 'col' || t === 'colgroup' || t === 'caption'
    );

    // 1. Bảo vệ <pre><code>, <code>, <pre> (escape thẻ thô bên trong nếu còn)
    let out = html.replace(/<pre\b[^>]*>\s*<code\b[^>]*>([\s\S]*?)<\/code>\s*<\/pre>/gi, (m, inner) => {
        const safeInner = inner.replace(/</g, '&lt;').replace(/>/g, '&gt;');
        return stash(`<pre><code>${safeInner}</code></pre>`);
    });
    out = out.replace(/<(code|pre)\b[^>]*>([\s\S]*?)<\/\1>/gi, (m, tagName, inner) => {
        const lower = tagName.toLowerCase();
        const safeInner = inner.replace(/</g, '&lt;').replace(/>/g, '&gt;');
        return stash(`<${lower}>${safeInner}</${lower}>`);
    });

    // 2. Chỉ bảo vệ khối <table>...</table> hoàn chỉnh có đóng thẻ và có cấu trúc <tr> + <td>/<th> thật
    // Mọi thẻ <table>, <tr>, <th>, <td> đứng mồ côi/chưa đóng bên ngoài PHẢI bị escape để không bao giờ nuốt DOM câu hỏi kế tiếp
    out = out.replace(/<table\b[^>]*>[\s\S]*?<\/table>/gi, (m) => {
        if (/<tr\b/i.test(m) && /<(?:td|th)\b/i.test(m)) {
            return stash(m);
        }
        return m;
    });

    // 3. Escape mọi thẻ ngoài allowlist, mọi thẻ bảng mồ côi ngoài khối <table> hoàn chỉnh, và <img> không có src thật
    out = out.replace(/<(\/?)(!--[\s\S]*?--!?>|!DOCTYPE(?:\s[^<>]*)?|[a-zA-Z][a-zA-Z0-9:-]*((?:\s[^<>]*)?\/?)?)>/gi, (match, slash, body) => {
        if (!body) return match;
        if (body.startsWith('!--') || /^!DOCTYPE\b/i.test(body)) {
            return match.replace(/</g, '&lt;').replace(/>/g, '&gt;');
        }
        const tagMatch = body.match(/^([a-zA-Z][a-zA-Z0-9:-]*)/);
        const tagName = tagMatch ? tagMatch[1].toLowerCase() : '';
        if (!HNTN_SAFE_EDITOR_TAGS_SET.has(tagName) || isTableFamily(tagName)) {
            return match.replace(/</g, '&lt;').replace(/>/g, '&gt;');
        }
        if (tagName === 'img') {
            const srcM = match.match(/src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
            const srcVal = srcM ? (srcM[1] || srcM[2] || srcM[3] || '').trim().toLowerCase() : '';
            if (!srcVal || !/^(?:data:|\/api\/images\/|https?:\/\/|blob:)/i.test(srcVal)) {
                return match.replace(/</g, '&lt;').replace(/>/g, '&gt;');
            }
        }
        return match;
    }).replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/</g, '&lt;').replace(/>/g, '&gt;'));

    for (let i = stashed.length - 1; i >= 0; i--) {
        out = out.split(`\uFFF0HNTNESC${i}\uFFF1`).join(stashed[i]);
    }
    return out;
}

function formatCardFieldHtml(html) {
    let safe = escapeUnknownHtmlTags(String(html || ''));
    if (!safe || !safe.includes('\n')) return safe;
    const kept = [];
    safe = safe.replace(/<(pre|table)\b[^>]*>[\s\S]*?<\/\1>/gi, (m) => {
        kept.push(m);
        return `\uFFF0CARDNL${kept.length - 1}\uFFF1`;
    });
    safe = safe.replace(/\r\n|\r|\n/g, '<br>');
    for (let i = kept.length - 1; i >= 0; i--) {
        safe = safe.split(`\uFFF0CARDNL${i}\uFFF1`).join(kept[i]);
    }
    return safe;
}

function cleanEditorClosingTags(text) {
    if (!text) return '';
    let s = String(text)
        .replace(/^(?:\s*<\/(?:div|p)>\s*)+/gi, '')
        .replace(/(?:\s*<\/(?:div|p)>\s*)+$/gi, '')
        .trim();
    if (!s || !s.includes('<')) return s;

    const inlineTagRe = /<(\/?)(b|strong|i|em|u|s|sub|sup|mark|span|font|code)\b([^>]*)>/gi;
    const stack = [];
    let out = '';
    let lastPos = 0;
    let m;

    while ((m = inlineTagRe.exec(s)) !== null) {
        out += s.slice(lastPos, m.index);
        const isClose = !!m[1];
        const tagName = m[2].toLowerCase();
        const attrs = m[3] || '';

        if (!isClose) {
            if (/\s*\/\s*$/.test(attrs)) {
                out += m[0];
            } else {
                stack.push(tagName);
                out += m[0];
            }
        } else {
            const idx = stack.lastIndexOf(tagName);
            if (idx !== -1) {
                while (stack.length - 1 > idx) {
                    const innerTag = stack.pop();
                    out += `</${innerTag}>`;
                }
                stack.pop();
                out += m[0];
            }
        }
        lastPos = inlineTagRe.lastIndex;
    }

    out += s.slice(lastPos);
    while (stack.length > 0) {
        out += `</${stack.pop()}>`;
    }

    for (let pass = 0; pass < 2; pass++) {
        out = out.replace(/<(b|strong|i|em|u|s|mark|span|font|code)\b[^>]*>\s*<\/\1>/gi, '');
    }
    return out.trim();
}

// ----------------------------------------------------
// THIẾT LẬP SỰ KIỆN TRÌNH SOẠN THẢO CODE
// ----------------------------------------------------
function getRichEditorText(node) {
    if (!node) return '';
    let result = '';
    for (let child of node.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) {
            result += escapeEditorTextNode(child.nodeValue || '');
        } else if (child.nodeType === Node.ELEMENT_NODE) {
            const tag = child.tagName;
            // 1. Giữ nguyên khối ảnh (IMG) và bảng (TABLE) kèm toàn bộ style kích thước, căn lề
            if (tag === 'IMG' || tag === 'TABLE' || (child.classList && (child.classList.contains('quiz-table') || child.classList.contains('quiz-table-wrapper')))) {
                result += child.outerHTML;
            } 
            // 2. Bảo toàn các thẻ định dạng chữ chuẩn Word (In đậm, In nghiêng, Gạch chân, Gạch ngang, Chỉ số, Dạ quang, Mã nguồn)
            else if (tag === 'B' || tag === 'STRONG' || tag === 'I' || tag === 'EM' || tag === 'U' || tag === 'S' || tag === 'STRIKE' || tag === 'DEL' || tag === 'SUB' || tag === 'SUP' || tag === 'MARK' || tag === 'CODE' || tag === 'PRE') {
                let inner = getRichEditorText(child);
                let openTag = tag.toLowerCase();
                if (openTag === 'strong') openTag = 'b';
                if (openTag === 'em') openTag = 'i';
                if (openTag === 'strike' || openTag === 'del') openTag = 's';
                result += `<${openTag}>${inner}</${openTag}>`;
            } 
            // 3. Thẻ SPAN hoặc FONT chứa màu sắc / nền chữ tùy biến
            else if (tag === 'SPAN' || tag === 'FONT') {
                const textContent = (child.textContent || '').trim();
                const styleAttr = child.getAttribute ? (child.getAttribute('style') || '') : '';
                const colorAttr = child.getAttribute ? (child.getAttribute('color') || '') : '';
                const fullStyle = (styleAttr + ';' + colorAttr).toLowerCase();

                // Nếu là thẻ syntax highlight do editor sinh ra (prefix câu, đáp án, lời giải, phần hoặc công thức toán),
                // tháo bỏ thẻ wrapper để parser nhận diện chính xác 100%
                const isFormulaSpan = child.classList && (child.classList.contains('editor-formula') || child.classList.contains('editor-math'));
                const isEditorPrefixClass = child.classList && (child.classList.contains('editor-prefix') || child.classList.contains('editor-group-prefix'));
                const isPrefixSpan = isFormulaSpan || isEditorPrefixClass ||
                                     /^(?:\[|\()?	*\s*(?:Câu|Bài|Question|Q)\s*\d+[\.\:\-\/\)]?/i.test(textContent) ||
                                     /^(?:\*\s*)?\(?\[?(?:\*?[A-Fa-f]|\*?[a-d])[\.\:\)\-\]\/]/.test(textContent) ||
                                     /^(?:Đáp án|Đáp số|ĐS|Kết quả|Ans|Answer)\s*[\:\-\=]/i.test(textContent) ||
                                     /^(?:Lời giải|Hướng dẫn giải|Giải thích|HDG|Explain)\s*[\:\-\=]/i.test(textContent) ||
                                     /^(?:PHẦN|PHAN|PART|CHƯƠNG|CHUONG)\s+(?:IV|III|II|I|VI|V|[1-9]\d?|[A-D])(?:\s*[\.\:\-\–\—\)]|\s|$)/i.test(textContent) ||
                                     /^(?:PHẦN|PHAN|PART)\s+(?:THỨ\s+(?:NHẤT|HAI|BA|TƯ|NĂM)|TỰ\s*LUẬN|TRẮC\s*NGHIỆM|ĐÚNG\s*[\/\-]?\s*SAI|TRẢ\s*LỜI\s*NGẮN|ĐỌC\s*HIỂU)\b/i.test(textContent) ||
                                     /^(?:I{1,3}|IV|V|VI{0,3})\.\s+(?:[A-ZÀ-Ỹ\s]{4,}|.*(?:TRẮC\s*NGHIỆM|TỰ\s*LUẬN|ĐÚNG\s*[-/]?\s*SAI|TRẢ\s*LỜI\s*NGẮN|ĐỌC\s*HIỂU))/u.test(textContent) ||
                                     isSyntaxHighlightColor(fullStyle);

                const hasBoldStyle = /font-weight\s*:\s*(?:bold|[789]00)\b/i.test(styleAttr);
                const hasColorStyle = /(?:^|;)\s*(?:color|background(?:-color)?)\s*:/i.test(styleAttr);

                if (isPrefixSpan) {
                    result += getRichEditorText(child);
                } else if (tag === 'SPAN' && hasBoldStyle && !hasColorStyle && !colorAttr) {
                    result += `<b>${getRichEditorText(child)}</b>`;
                } else if (styleAttr || colorAttr) {
                    let finalStyle = styleAttr || '';
                    if (colorAttr && !finalStyle.includes('color')) {
                        finalStyle += `;color:${colorAttr};`;
                    }
                    result += `<span style="${finalStyle}">${getRichEditorText(child)}</span>`;
                } else {
                    result += getRichEditorText(child);
                }
            } 
            else if (tag === 'BR') {
                result += '\n';
            } 
            else if (tag === 'DIV' || tag === 'P') {
                let inner = getRichEditorText(child);
                result += (result.length > 0 && !result.endsWith('\n') ? '\n' : '') + inner + '\n';
            } 
            else {
                result += getRichEditorText(child);
            }
        }
    }
    return result;
}

// ==========================================================================
// SMART TYPING, SLASH COMMAND PALETTE & KEYBOARD AUTOMATION ENGINE
// ==========================================================================

const SLASH_COMMANDS = [
    {
        id: 'mcq',
        title: 'Trắc nghiệm 4 lựa chọn',
        desc: 'Khung câu hỏi A, B, C, D với đáp án đúng',
        icon: 'ri-list-check-2',
        color: '#2563eb',
        badge: 'câu / mcq',
        keywords: ['mcq', 'trac nghiem', 'cau', 'câu', 'lua chon', 'abcd']
    },
    {
        id: 'tf',
        title: 'Trắc nghiệm đúng / sai',
        desc: 'Mệnh đề a, b, c, d chuẩn GDPT 2018',
        icon: 'ri-checkbox-circle-line',
        color: '#059669',
        badge: 'ds / tf',
        keywords: ['tf', 'dung sai', 'đúng sai', 'ds', 'menh de', 'mệnh đề', 'gdpt']
    },
    {
        id: 'sa',
        title: 'Trả lời ngắn',
        desc: 'Điền số hoặc đáp án ngắn gọn',
        icon: 'ri-edit-line',
        color: '#d97706',
        badge: 'sa / ngan',
        keywords: ['sa', 'tra loi ngan', 'trả lời ngắn', 'ngan', 'ngắn', 'short', 'dien so']
    },
    {
        id: 'essay',
        title: 'Câu hỏi tự luận',
        desc: 'Đề bài và hướng dẫn chấm / biểu điểm',
        icon: 'ri-file-text-line',
        color: '#7e22ce',
        badge: 'tl / tuan',
        keywords: ['essay', 'tu luan', 'tự luận', 'tl', 'tuan', 'cham diem']
    },
    {
        id: 'math',
        title: 'Công thức toán học ($...$)',
        desc: 'Chèn cặp dấu công thức inline với con trỏ ở giữa',
        icon: 'ri-functions',
        color: '#dc2626',
        badge: '$ / toan',
        keywords: ['math', 'toan', 'toán', 'latex', 'cong thuc', 'công thức', 'formula']
    },
    {
        id: 'bbt',
        title: 'Bảng biến thiên',
        desc: 'Khung bảng biến thiên hàm số mẫu chuẩn',
        icon: 'ri-line-chart-line',
        color: '#1d4ed8',
        badge: 'bbt',
        keywords: ['bbt', 'bang bien thien', 'bảng biến thiên', 'ham so', 'hàm số']
    },
    {
        id: 'table',
        title: 'Bảng số liệu / thống kê',
        desc: 'Khung bảng dữ liệu nhiều cột dòng',
        icon: 'ri-table-line',
        color: '#047857',
        badge: 'bang',
        keywords: ['table', 'bang', 'bảng', 'so lieu', 'số liệu', 'thong ke', 'thống kê']
    },
    {
        id: 'solution',
        title: 'Lời giải chi tiết',
        desc: 'Thêm phần hướng dẫn giải cho câu hỏi',
        icon: 'ri-lightbulb-line',
        color: '#eab308',
        badge: 'lg / loigiai',
        keywords: ['solution', 'loi giai', 'lời giải', 'giai thich', 'giải thích', 'huong dan', 'hướng dẫn']
    },
    {
        id: 'image',
        title: 'Chèn ảnh minh họa',
        desc: 'Tải ảnh từ máy tính hoặc dán ảnh',
        icon: 'ri-image-add-line',
        color: '#0284c7',
        badge: 'anh',
        keywords: ['image', 'anh', 'ảnh', 'hinh anh', 'hình ảnh', 'photo', 'picture']
    },
    {
        id: 'code',
        title: 'Định dạng mã nguồn',
        desc: 'Chèn khối mã HTML, XML, C++, Python...',
        icon: 'ri-code-s-slash-line',
        color: '#0f172a',
        badge: 'code',
        keywords: ['code', 'html', 'ma', 'mã', 'ma nguon', 'mã nguồn', 'tin hoc', 'tin học']
    }
];

let currentSlashQuery = '';
let activeSlashIndex = 0;
let filteredSlashCommands = [...SLASH_COMMANDS];

function isCaretOnEmptyLine() {
    const codeEditor = document.getElementById('codeEditor');
    if (!codeEditor) return false;

    // Nếu toàn bộ editor trống
    if (!codeEditor.textContent.trim()) return true;

    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return false;
    const range = sel.getRangeAt(0);
    if (!codeEditor.contains(range.startContainer)) return false;

    // Trường hợp 1: startContainer là chính codeEditor (con trỏ ở giữa hoặc cuối các div)
    if (range.startContainer === codeEditor) {
        const offset = range.startOffset;
        const child = codeEditor.childNodes[offset] || codeEditor.childNodes[offset - 1] || codeEditor.lastChild;
        if (!child) return true;
        const text = (child.textContent || '').replace(/[\u200B\u00A0\s\r\n]/g, '');
        return text.length === 0;
    }

    // Trường hợp 2: startContainer nằm trong một node con
    let lineNode = range.startContainer;
    while (lineNode && lineNode.parentNode && lineNode.parentNode !== codeEditor) {
        lineNode = lineNode.parentNode;
    }
    if (!lineNode || lineNode === codeEditor) {
        lineNode = range.startContainer;
    }

    const lineText = (lineNode.textContent || '').replace(/[\u200B\u00A0\s\r\n]/g, '');
    return lineText.length === 0;
}

function getEditorCurrentLineInfo() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    const codeEditor = document.getElementById('codeEditor');
    if (!codeEditor || !codeEditor.contains(range.startContainer)) return null;

    let lineEl = range.startContainer;
    while (lineEl && lineEl.parentElement && lineEl.parentElement !== codeEditor) {
        lineEl = lineEl.parentElement;
    }

    let lineBefore = '';
    let lineAfter = '';
    let isLineEmpty = false;

    if (lineEl && lineEl !== codeEditor) {
        try {
            const preRange = document.createRange();
            preRange.setStart(lineEl, 0);
            preRange.setEnd(range.startContainer, range.startOffset);
            lineBefore = preRange.toString();

            const postRange = document.createRange();
            postRange.setStart(range.startContainer, range.startOffset);
            postRange.setEndAfter(lineEl.lastChild || lineEl);
            lineAfter = postRange.toString();
        } catch (e) {
            lineBefore = (range.startContainer.textContent || '').slice(0, range.startOffset);
        }
        const fullClean = (lineEl.textContent || '').replace(/[\u200B\u00A0\s\r\n]/g, '');
        isLineEmpty = fullClean.length === 0;
    } else {
        // range.startContainer === codeEditor
        const offset = range.startOffset;
        const child = codeEditor.childNodes[offset] || codeEditor.childNodes[offset - 1] || codeEditor.lastChild;
        const fullClean = (child ? child.textContent : '').replace(/[\u200B\u00A0\s\r\n]/g, '');
        isLineEmpty = fullClean.length === 0;
        lineEl = child || codeEditor;
    }

    // Chuẩn hóa khoảng trắng & ký tự vô hình
    lineBefore = lineBefore.replace(/\u200B/g, '').replace(/\u00A0/g, ' ');
    lineAfter = lineAfter.replace(/\u200B/g, '').replace(/\u00A0/g, ' ');

    return {
        lineBefore: lineBefore,
        lineAfter: lineAfter,
        fullLine: lineBefore + lineAfter,
        lineEl: lineEl,
        range: range,
        isLineEmpty: isLineEmpty
    };
}

function deleteSlashTrigger() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    const range = sel.getRangeAt(0);
    const deleteLen = 1 + currentSlashQuery.length;

    try {
        const node = range.startContainer;
        const offset = range.startOffset;
        if (node.nodeType === Node.TEXT_NODE && offset >= deleteLen) {
            range.setStart(node, offset - deleteLen);
            range.setEnd(node, offset);
            sel.removeAllRanges();
            sel.addRange(range);
            document.execCommand('delete', false, null);
        } else {
            for (let i = 0; i < deleteLen; i++) {
                document.execCommand('delete', false, null);
            }
        }
    } catch (e) {
        for (let i = 0; i < deleteLen; i++) {
            document.execCommand('delete', false, null);
        }
    }
}

function replaceTokenBeforeCaret(tokenLen, replacement = '') {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    const range = sel.getRangeAt(0);
    const node = range.startContainer;
    const offset = range.startOffset;

    try {
        if (node.nodeType === Node.TEXT_NODE && offset >= tokenLen) {
            range.setStart(node, offset - tokenLen);
            range.setEnd(node, offset);
            sel.removeAllRanges();
            sel.addRange(range);
            document.execCommand('delete', false, null);
            if (replacement) {
                document.execCommand('insertText', false, replacement);
            }
        } else {
            for (let i = 0; i < tokenLen; i++) {
                document.execCommand('delete', false, null);
            }
            if (replacement) {
                document.execCommand('insertText', false, replacement);
            }
        }
    } catch (e) {
        // Fallback
    }
}

function outdentCurrentLine() {
    const lineInfo = getEditorCurrentLineInfo();
    if (lineInfo && lineInfo.lineBefore.startsWith('    ')) {
        replaceTokenBeforeCaret(4, '');
    } else if (lineInfo && lineInfo.lineBefore.startsWith('  ')) {
        replaceTokenBeforeCaret(2, '');
    }
}

function updateEditorStatusBar() {
    const codeEditor = document.getElementById('codeEditor');
    if (!codeEditor) return;

    const fullText = getRichEditorText(codeEditor);

    // 1. Đếm từ và ký tự
    const words = (fullText.trim().match(/\S+/g) || []).length;
    const chars = fullText.length;

    const countsEl = document.getElementById('statusCounts');
    if (countsEl) {
        countsEl.innerHTML = `<i class="ri-file-text-line"></i> ${words.toLocaleString()} từ • ${chars.toLocaleString()} ký tự`;
    }
    const wordEl = document.getElementById('statusWordCount');
    const charEl = document.getElementById('statusCharCount');
    if (wordEl) wordEl.innerHTML = `<i class="ri-file-word-line"></i> ${words.toLocaleString()} từ`;
    if (charEl) charEl.textContent = `${chars.toLocaleString()} ký tự`;

    // 2. Xác định câu hỏi hiện tại dưới con trỏ
    const totalQ = (Array.isArray(currentData) && currentData.length > 0) ? currentData.length : 0;
    let currentQText = totalQ > 0 ? `Câu 1 / ${totalQ}` : 'Chưa có câu hỏi';
    let activeQIdx = totalQ > 0 ? 0 : -1;

    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && codeEditor.contains(sel.anchorNode)) {
        let detected = null;
        const qRegex = /^\s*(?:<[a-zA-Z][^>]*>\s*)*(?:\[|\()?\s*(?:(?:Câu\s*hỏi|Câu|Bài|Question)\s*(\d*)[\.\:\-\/\)]?|Q\s*(\d+)[\.\:\-\/\)]?)/i;

        // Chiến lược 1: Duyệt node DOM trực tiếp từ vị trí con trỏ ngược về trước
        try {
            let currentBlock = sel.anchorNode;
            if (currentBlock === codeEditor) {
                const offset = sel.anchorOffset || 0;
                currentBlock = codeEditor.childNodes[offset] || codeEditor.childNodes[offset - 1] || codeEditor.lastChild;
            } else {
                while (currentBlock && currentBlock.parentNode && currentBlock.parentNode !== codeEditor) {
                    currentBlock = currentBlock.parentNode;
                }
            }

            if (currentBlock && currentBlock !== codeEditor) {
                let foundQNode = null;
                let walk = currentBlock;
                while (walk) {
                    const text = (walk.textContent || '').replace(/\u00a0/g, ' ').replace(/\u200b/g, '').trim();
                    if (qRegex.test(text)) {
                        foundQNode = walk;
                        break;
                    }
                    walk = walk.previousSibling;
                }

                if (foundQNode) {
                    let qOrdinal = 0;
                    let countWalk = codeEditor.firstChild;
                    while (countWalk) {
                        const t = (countWalk.textContent || '').replace(/\u00a0/g, ' ').replace(/\u200b/g, '').trim();
                        if (qRegex.test(t)) {
                            qOrdinal++;
                        }
                        if (countWalk === foundQNode) break;
                        countWalk = countWalk.nextSibling;
                    }

                    const cleanText = (foundQNode.textContent || '').replace(/\u00a0/g, ' ').replace(/\u200b/g, '').trim();
                    const m = cleanText.match(qRegex);
                    const explicitNum = (m && (m[1] || m[2])) ? parseInt(m[1] || m[2], 10) : qOrdinal;
                    const qNum = explicitNum || qOrdinal;
                    const qIdx = Math.max(0, qOrdinal - 1);
                    const displayTotal = totalQ > 0 ? totalQ : Math.max(totalQ, qOrdinal);
                    detected = {
                        text: `Câu ${qNum} / ${displayTotal}`,
                        qIdx: qIdx
                    };
                }
            }
        } catch (e) {
            // Bỏ qua lỗi duyệt node, chuyển sang chiến lược Range
        }

        // Chiến lược 2: Nếu duyệt block không tìm thấy (ví dụ text node phức tạp, caret ở đầu dòng hoặc DOM đặc thù),
        // dùng Range cloneContents kết hợp getRichEditorText
        if (!detected) {
            try {
                const range = document.createRange();
                range.setStart(codeEditor, 0);
                range.setEnd(sel.anchorNode, sel.anchorOffset);
                const frag = range.cloneContents();
                let preCaretText = getRichEditorText(frag);

                const curLine = getEditorCurrentLineInfo();
                if (curLine && curLine.fullLine) {
                    const cleanCur = curLine.fullLine.replace(/\u00a0/g, ' ').replace(/\u200b/g, '').trim();
                    const lineM = cleanCur.match(qRegex);
                    if (lineM) {
                        const lineQNum = (lineM[1] || lineM[2]) ? parseInt(lineM[1] || lineM[2], 10) : null;
                        const preLines = preCaretText.split('\n');
                        let countInPre = 0;
                        for (let pl of preLines) {
                            if (qRegex.test(pl.replace(/\u00a0/g, ' ').replace(/\u200b/g, '').trim())) {
                                countInPre++;
                            }
                        }
                        if (lineQNum !== null && (!countInPre || lineQNum > countInPre)) {
                            preCaretText += '\n' + curLine.fullLine;
                        }
                    }
                }

                if (preCaretText) {
                    const lines = preCaretText.split('\n');
                    let count = 0;
                    let explicitNum = null;
                    for (let i = 0; i < lines.length; i++) {
                        const cleanL = lines[i].replace(/\u00a0/g, ' ').replace(/\u200b/g, '').trim();
                        const m = cleanL.match(qRegex);
                        if (m) {
                            count++;
                            if (m[1] || m[2]) explicitNum = parseInt(m[1] || m[2], 10);
                            else explicitNum = count;
                        }
                    }

                    if (count > 0) {
                        const qNum = explicitNum !== null ? explicitNum : count;
                        const qIdx = Math.max(0, count - 1);
                        const displayTotal = totalQ > 0 ? totalQ : Math.max(totalQ, count);
                        detected = {
                            text: `Câu ${qNum} / ${displayTotal}`,
                            qIdx: qIdx
                        };
                    }
                }
            } catch (e) {
                // Bỏ qua lỗi Range
            }
        }

        if (detected) {
            currentQText = detected.text;
            activeQIdx = detected.qIdx;
        } else if (totalQ > 0) {
            currentQText = `Câu 1 / ${totalQ}`;
            activeQIdx = 0;
        }
    }

    const qEl = document.getElementById('statusCurrentQuestion');
    if (qEl) {
        qEl.innerHTML = `<i class="ri-map-pin-2-line"></i> Đang soạn: <b>${escapeHtml(currentQText)}</b>`;
        if (activeQIdx >= 0) {
            qEl.onclick = () => scrollToCurrentQuestionInPreview(activeQIdx);
            qEl.style.cursor = 'pointer';
        } else {
            qEl.onclick = null;
            qEl.style.cursor = 'default';
        }
    }
}

function scrollToCurrentQuestionInPreview(qIdx) {
    if (qIdx < 0) return;
    const prevEl = document.getElementById(`preview_q_${qIdx}`);
    if (prevEl) {
        prevEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        prevEl.style.transition = 'background-color 0.4s ease';
        const origBg = prevEl.style.backgroundColor;
        prevEl.style.backgroundColor = '#fef08a';
        setTimeout(() => {
            prevEl.style.backgroundColor = origBg;
        }, 1200);
    }
}

function positionSlashMenu() {
    const slashMenu = document.getElementById('editorSlashMenu');
    const codeEditor = document.getElementById('codeEditor');
    if (!slashMenu || !codeEditor) return;

    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;

    const range = sel.getRangeAt(0);
    let rect = range.getBoundingClientRect();

    if (rect.top === 0 && rect.bottom === 0) {
        const span = document.createElement('span');
        span.textContent = '\u200b';
        const clone = range.cloneRange();
        clone.insertNode(span);
        rect = span.getBoundingClientRect();
        span.remove();
    }

    const wrapper = codeEditor.closest('.studio-editor-wrapper');
    if (!wrapper) return;
    const wrapperRect = wrapper.getBoundingClientRect();

    const isMobile = window.innerWidth <= 860;
    const menuWidth = isMobile ? Math.min(290, wrapperRect.width - 24) : 320;
    const menuHeight = isMobile ? 250 : 310;

    let top = (rect.bottom - wrapperRect.top) + 6;
    let left = (rect.left - wrapperRect.left);

    if (top + menuHeight > wrapperRect.height - 40) {
        top = Math.max(10, (rect.top - wrapperRect.top) - menuHeight - 6);
    }

    if (left + menuWidth > wrapperRect.width - 12) {
        left = Math.max(12, wrapperRect.width - menuWidth - 12);
    }
    if (left < 12) left = 12;
    if (top < 10) top = 10;

    slashMenu.style.top = top + 'px';
    slashMenu.style.left = left + 'px';
    if (isMobile) {
        slashMenu.style.width = menuWidth + 'px';
    }
}

function showSlashMenu(query = '') {
    const slashMenu = document.getElementById('editorSlashMenu');
    if (!slashMenu) return;

    query = query.trim().toLowerCase().normalize('NFC');
    if (!query) {
        filteredSlashCommands = [...SLASH_COMMANDS];
    } else {
        filteredSlashCommands = SLASH_COMMANDS.filter(cmd =>
            cmd.title.toLowerCase().normalize('NFC').includes(query) ||
            cmd.id.includes(query) ||
            cmd.badge.toLowerCase().normalize('NFC').includes(query) ||
            cmd.keywords.some(k => k.toLowerCase().normalize('NFC').includes(query))
        );
    }

    activeSlashIndex = 0;
    renderSlashList();
    positionSlashMenu();
    slashMenu.style.display = 'flex';
}
window.showSlashMenu = showSlashMenu;

function hideSlashMenu() {
    const slashMenu = document.getElementById('editorSlashMenu');
    if (slashMenu) {
        slashMenu.style.display = 'none';
    }
    currentSlashQuery = '';
    activeSlashIndex = 0;
}
window.hideSlashMenu = hideSlashMenu;

function moveSlashSelection(step) {
    if (filteredSlashCommands.length === 0) return;
    activeSlashIndex = (activeSlashIndex + step + filteredSlashCommands.length) % filteredSlashCommands.length;
    renderSlashList();
    const list = document.getElementById('slashMenuList');
    if (list) {
        const activeItem = list.children[activeSlashIndex];
        if (activeItem) {
            activeItem.scrollIntoView({ block: 'nearest' });
        }
    }
}

function renderSlashList() {
    const list = document.getElementById('slashMenuList');
    if (!list) return;

    if (filteredSlashCommands.length === 0) {
        list.innerHTML = `
            <div class="slash-menu-empty">
                <i class="ri-search-line"></i>
                <span>Không có lệnh phù hợp với "<b>${escapeHtml(currentSlashQuery)}</b>"</span>
            </div>
        `;
        return;
    }

    list.innerHTML = filteredSlashCommands.map((cmd, idx) => {
        const isActive = idx === activeSlashIndex;
        return `
            <div class="slash-menu-item ${isActive ? 'active' : ''}" data-index="${idx}" onmousedown="event.preventDefault();" onclick="executeSelectedSlashItem(${idx})">
                <div class="slash-item-icon" style="background: ${cmd.color}15; color: ${cmd.color};">
                    <i class="${cmd.icon}"></i>
                </div>
                <div class="slash-item-content">
                    <div class="slash-item-title">${escapeHtml(cmd.title)}</div>
                    <div class="slash-item-desc">${escapeHtml(cmd.desc)}</div>
                </div>
                <div class="slash-item-badge">${escapeHtml(cmd.badge)}</div>
            </div>
        `;
    }).join('');
}

function getNextEditorQuestionNum() {
    const codeEditor = document.getElementById('codeEditor');
    let maxNum = 0;
    if (codeEditor) {
        const text = getRichEditorText(codeEditor);
        const matches = [...text.matchAll(/(?:^|[\r\n\s\.\;\:\>])(?:Câu|Bài|Question|Q)\s*(\d+)[\.\:\-\/\)]?/gi)];
        for (const m of matches) {
            const n = parseInt(m[1], 10);
            if (!isNaN(n) && n > maxNum) maxNum = n;
        }
    }
    if (maxNum > 0) return maxNum + 1;
    if (Array.isArray(currentData) && currentData.length > 0) return currentData.length + 1;
    return 1;
}

function insertNewQuestionSnippet(type = 'mcq') {
    const codeEditor = document.getElementById('codeEditor');
    if (!codeEditor) return;

    codeEditor.focus();

    const nextQNum = getNextEditorQuestionNum();
    let promptText = 'Nội dung câu hỏi ở đây?';
    let optionsHtml = '';

    if (type === 'true_false' || type === 'tf' || type === 'ds') {
        promptText = 'Cho các mệnh đề sau:';
        optionsHtml = `<div><span class="editor-prefix" style="color: #059669; font-weight: bold;">*a) </span>Mệnh đề đúng</div>` +
                      `<div><span class="editor-prefix" style="color: #0ea5e9; font-weight: bold;">b) </span>Mệnh đề sai</div>` +
                      `<div><span class="editor-prefix" style="color: #059669; font-weight: bold;">*c) </span>Mệnh đề đúng</div>` +
                      `<div><span class="editor-prefix" style="color: #0ea5e9; font-weight: bold;">d) </span>Mệnh đề sai</div><div><br></div>`;
    } else if (type === 'short_answer' || type === 'sa' || type === 'ngan') {
        promptText = 'Nội dung câu hỏi trả lời ngắn...';
        optionsHtml = `<div><span class="editor-prefix" style="color: #059669; font-weight: bold;">Đáp án: </span>10</div><div><br></div>`;
    } else if (type === 'essay' || type === 'tl' || type === 'tuan') {
        promptText = 'Nội dung câu hỏi tự luận...';
        optionsHtml = `<div><span class="editor-prefix" style="color: #059669; font-weight: bold;">Hướng dẫn chấm: </span>Biểu điểm chi tiết...</div><div><br></div>`;
    } else {
        // Mặc định: MCQ 4 lựa chọn
        promptText = 'Nội dung câu hỏi ở đây?';
        optionsHtml = `<div><span class="editor-prefix" style="color: #059669; font-weight: bold;">*A. </span>Phương án đúng</div>` +
                      `<div><span class="editor-prefix" style="color: #7c3aed; font-weight: bold;">B. </span>Phương án hai</div>` +
                      `<div><span class="editor-prefix" style="color: #7c3aed; font-weight: bold;">C. </span>Phương án ba</div>` +
                      `<div><span class="editor-prefix" style="color: #7c3aed; font-weight: bold;">D. </span>Phương án bốn</div><div><br></div>`;
    }

    const tempPromptId = 'snippet_prompt_' + Date.now();
    const snippetHtml = `<div style="margin-top: 14px;"><span class="editor-prefix" style="color: #2563eb; font-weight: bold;">Câu ${nextQNum}: </span><span id="${tempPromptId}">${promptText}</span></div>${optionsHtml}`;

    const sel = window.getSelection();
    let insertedCleanly = false;

    if (sel && sel.rangeCount > 0 && codeEditor.contains(sel.anchorNode)) {
        const range = sel.getRangeAt(0);
        let curLine = range.startContainer;
        while (curLine && curLine.parentNode && curLine.parentNode !== codeEditor) {
            curLine = curLine.parentNode;
        }

        const isLineEmpty = !curLine || curLine === codeEditor ||
            (curLine.textContent || '').replace(/[\u200B\u00A0\s\r\n]/g, '').length === 0;

        if (curLine && curLine !== codeEditor && isLineEmpty) {
            const tempDiv = document.createElement('div');
            tempDiv.innerHTML = snippetHtml;
            const parent = curLine.parentNode || codeEditor;
            while (tempDiv.firstChild) {
                parent.insertBefore(tempDiv.firstChild, curLine);
            }
            parent.removeChild(curLine);
            insertedCleanly = true;
        }
    }

    if (!insertedCleanly) {
        document.execCommand('insertHTML', false, snippetHtml);
    }

    // Đặt con trỏ chuẩn xác tại phần văn bản câu hỏi mới và collapse để tránh bôi đen làm mất tính năng Tab tiếp theo
    const promptSpan = document.getElementById(tempPromptId);
    if (promptSpan && sel) {
        try {
            const r = document.createRange();
            r.selectNodeContents(promptSpan);
            sel.removeAllRanges();
            sel.addRange(r);
        } catch (e) {}
        promptSpan.removeAttribute('id');
    }

    codeEditor.dispatchEvent(new Event('input', { bubbles: true }));
    updateEditorStatusBar();
    if (typeof showToast === 'function') {
        showToast(`Đã tạo nhanh Câu ${nextQNum}!`);
    }
}
window.insertNewQuestionSnippet = insertNewQuestionSnippet;

function executeSelectedSlashItem(customIndex = null) {
    const idx = customIndex !== null ? customIndex : activeSlashIndex;
    if (idx < 0 || idx >= filteredSlashCommands.length) return;
    const cmd = filteredSlashCommands[idx];
    if (!cmd) return;

    deleteSlashTrigger();
    hideSlashMenu();

    const codeEditor = document.getElementById('codeEditor');

    switch (cmd.id) {
        case 'mcq':
            insertNewQuestionSnippet('mcq');
            break;
        case 'tf':
            insertNewQuestionSnippet('tf');
            break;
        case 'sa':
            insertNewQuestionSnippet('sa');
            break;
        case 'essay':
            insertNewQuestionSnippet('essay');
            break;
        case 'math': {
            document.execCommand('insertText', false, '$$');
            try {
                const sel = window.getSelection();
                if (sel && sel.rangeCount > 0) {
                    const r = sel.getRangeAt(0);
                    r.setStart(r.startContainer, r.startOffset - 1);
                    r.collapse(true);
                    sel.removeAllRanges();
                    sel.addRange(r);
                }
            } catch (err) {}
            if (codeEditor) {
                codeEditor.dispatchEvent(new Event('input', { bubbles: true }));
            }
            break;
        }
        case 'bbt':
            insertTableToEditor('bbt');
            break;
        case 'table':
            insertTableToEditor('general');
            break;
        case 'solution': {
            const html = `<div><span style="color: #059669; font-weight: bold;">Lời giải: </span>Nội dung giải thích chi tiết...</div><div><br></div>`;
            document.execCommand('insertHTML', false, html);
            if (codeEditor) {
                codeEditor.dispatchEvent(new Event('input', { bubbles: true }));
            }
            break;
        }
        case 'image':
            if (typeof triggerImageUpload === 'function') {
                triggerImageUpload();
            }
            break;
        case 'code':
            if (typeof toggleInlineCode === 'function') {
                toggleInlineCode();
            }
            break;
    }

    if (codeEditor) {
        codeEditor.focus();
    }
}

function handleEditorSlashInput() {
    const lineInfo = getEditorCurrentLineInfo();
    if (!lineInfo) {
        hideSlashMenu();
        return;
    }
    const line = lineInfo.lineBefore;
    const slashMatch = line.match(/(?:^|\s)\/([a-zA-Z0-9_\$à-ỹÀ-Ỹ]*)$/);
    if (!slashMatch) {
        hideSlashMenu();
        return;
    }

    currentSlashQuery = slashMatch[1].toLowerCase().normalize('NFC');
    showSlashMenu(currentSlashQuery);
}

function handleEditorSmartKeydown(e) {
    const codeEditor = document.getElementById('codeEditor');
    if (!codeEditor) return;

    // 1. Xử lý điều hướng bàn phím khi Slash Menu đang mở
    const slashMenu = document.getElementById('editorSlashMenu');
    const isSlashMenuOpen = slashMenu && slashMenu.style.display !== 'none';

    if (isSlashMenuOpen) {
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            moveSlashSelection(1);
            return;
        }
        if (e.key === 'ArrowUp') {
            e.preventDefault();
            moveSlashSelection(-1);
            return;
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
            e.preventDefault();
            executeSelectedSlashItem();
            return;
        }
        if (e.key === 'Escape') {
            e.preventDefault();
            hideSlashMenu();
            return;
        }
    }

    // 2. Không can thiệp khi đang gõ tiếng Việt qua bộ gõ IME (Unikey, EVKey), trừ các phím điều khiển rõ ràng
    if ((e.isComposing || e.keyCode === 229) && e.key !== 'Enter' && e.key !== 'Tab' && e.key !== 'Escape') {
        return;
    }

    // Phím tắt Ctrl+E: bật/tắt định dạng mã nguồn inline (<code>)
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && String(e.key || '').toLowerCase() === 'e') {
        e.preventDefault();
        if (typeof toggleInlineCode === 'function') {
            toggleInlineCode();
        }
        return;
    }

    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    const selectedText = sel.toString();

    // 3. Tự động bao bọc vùng chọn hoặc chèn cặp ký tự: $, (, [, {, ", *
    if (e.key === '$' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        if (selectedText.length > 0) {
            document.execCommand('insertText', false, `$${selectedText}$`);
        } else {
            document.execCommand('insertText', false, '$$');
            try {
                const range = sel.getRangeAt(0);
                range.setStart(range.startContainer, range.startOffset - 1);
                range.collapse(true);
                sel.removeAllRanges();
                sel.addRange(range);
            } catch (err) {}
        }
        return;
    }

    if (e.key === '(' && !e.ctrlKey && !e.altKey && !e.metaKey && selectedText.length > 0) {
        e.preventDefault();
        document.execCommand('insertText', false, `(${selectedText})`);
        return;
    }

    if (e.key === '[' && !e.ctrlKey && !e.altKey && !e.metaKey && selectedText.length > 0) {
        e.preventDefault();
        document.execCommand('insertText', false, `[${selectedText}]`);
        return;
    }

    if (e.key === '{' && !e.ctrlKey && !e.altKey && !e.metaKey && selectedText.length > 0) {
        e.preventDefault();
        document.execCommand('insertText', false, `{${selectedText}}`);
        return;
    }

    if (e.key === '"' && !e.ctrlKey && !e.altKey && !e.metaKey && selectedText.length > 0) {
        e.preventDefault();
        document.execCommand('insertText', false, `"${selectedText}"`);
        return;
    }

    // Đánh dấu hoặc bỏ đánh dấu đáp án đúng * trên nhãn phương án
    if (e.key === '*' && !e.ctrlKey && !e.altKey && !e.metaKey && selectedText.length > 0) {
        const optMatch = selectedText.match(/^(\s*)(\*?)([A-Da-d][\.\:\)])(\s*)$/);
        if (optMatch) {
            e.preventDefault();
            const leadingSpace = optMatch[1];
            const hasStar = !!optMatch[2];
            const label = optMatch[3];
            const trailingSpace = optMatch[4];
            const toggled = hasStar ? `${leadingSpace}${label}${trailingSpace}` : `${leadingSpace}*${label}${trailingSpace}`;
            document.execCommand('insertText', false, toggled);
            return;
        }
    }

    // 4. Xóa cặp rỗng khi nhấn Backspace giữa $$, (), [], {}, ""
    if (e.key === 'Backspace' && !selectedText) {
        const range = sel.getRangeAt(0);
        const node = range.startContainer;
        const offset = range.startOffset;
        if (node.nodeType === Node.TEXT_NODE && offset > 0 && offset < node.textContent.length) {
            const charBefore = node.textContent[offset - 1];
            const charAfter = node.textContent[offset];
            const isPair = (charBefore === '$' && charAfter === '$') ||
                           (charBefore === '(' && charAfter === ')') ||
                           (charBefore === '[' && charAfter === ']') ||
                           (charBefore === '{' && charAfter === '}') ||
                           (charBefore === '"' && charAfter === '"');
            if (isPair) {
                e.preventDefault();
                range.setStart(node, offset - 1);
                range.setEnd(node, offset + 1);
                sel.removeAllRanges();
                sel.addRange(range);
                document.execCommand('delete', false, null);
                return;
            }
        }
    }

    // 5. Phím Enter: Tự động sinh phương án kế tiếp hoặc hủy tiền tố rỗng
    if (e.key === 'Enter' && !e.shiftKey) {
        const lineInfo = getEditorCurrentLineInfo();
        if (lineInfo) {
            const line = lineInfo.lineBefore;

            // 5a. Hủy tiền tố rỗng: Người dùng nhấn Enter trên phương án chưa có nội dung (ví dụ D. hoặc *d) )
            const emptyMatch = line.match(/^(\s*\*?(?:[A-D][\.\:\)]|[a-d][\)\.]))\s*$/);
            if (emptyMatch) {
                e.preventDefault();
                if (lineInfo.lineEl && lineInfo.lineEl !== codeEditor && lineInfo.lineEl.parentNode) {
                    lineInfo.lineEl.innerHTML = '<br>';
                    const newRange = document.createRange();
                    newRange.selectNodeContents(lineInfo.lineEl);
                    newRange.collapse(false);
                    sel.removeAllRanges();
                    sel.addRange(newRange);
                } else {
                    replaceTokenBeforeCaret(emptyMatch[0].length, '');
                }
                codeEditor.dispatchEvent(new Event('input', { bubbles: true }));
                return;
            }

            // 5b. Tự động sinh phương án trắc nghiệm MCQ: A. -> B., B. -> C., C. -> D.
            const mcqMatch = line.match(/^(\s*)(\*?)([A-D])([\.\:\)])(\s+)(.+)$/);
            if (mcqMatch) {
                const currentLetter = mcqMatch[3];
                const delim = mcqMatch[4];
                const nextMap = { 'A': 'B', 'B': 'C', 'C': 'D' };
                const nextLetter = nextMap[currentLetter];
                if (nextLetter) {
                    e.preventDefault();
                    const newDiv = document.createElement('div');
                    newDiv.innerHTML = `<span class="editor-prefix" style="color: #7c3aed; font-weight: bold;">${nextLetter}${delim} </span>&nbsp;`;
                    if (lineInfo.lineEl && lineInfo.lineEl.parentNode && lineInfo.lineEl !== codeEditor) {
                        lineInfo.lineEl.parentNode.insertBefore(newDiv, lineInfo.lineEl.nextSibling);
                        const newRange = document.createRange();
                        newRange.selectNodeContents(newDiv);
                        newRange.collapse(false);
                        sel.removeAllRanges();
                        sel.addRange(newRange);
                    } else {
                        document.execCommand('insertHTML', false, `<div><span class="editor-prefix" style="color: #7c3aed; font-weight: bold;">${nextLetter}${delim} </span>&nbsp;</div>`);
                    }
                    codeEditor.dispatchEvent(new Event('input', { bubbles: true }));
                    return;
                }
            }

            // 5c. Tự động sinh mệnh đề đúng/sai: a) -> b), b) -> c), c) -> d)
            const tfMatch = line.match(/^(\s*)(\*?)([a-d])([\)\.])(\s+)(.+)$/);
            if (tfMatch) {
                const currentLetter = tfMatch[3];
                const delim = tfMatch[4];
                const nextMap = { 'a': 'b', 'b': 'c', 'c': 'd' };
                const nextLetter = nextMap[currentLetter];
                if (nextLetter) {
                    e.preventDefault();
                    const newDiv = document.createElement('div');
                    newDiv.innerHTML = `<span class="editor-prefix" style="color: #0ea5e9; font-weight: bold;">${nextLetter}${delim} </span>&nbsp;`;
                    if (lineInfo.lineEl && lineInfo.lineEl.parentNode && lineInfo.lineEl !== codeEditor) {
                        lineInfo.lineEl.parentNode.insertBefore(newDiv, lineInfo.lineEl.nextSibling);
                        const newRange = document.createRange();
                        newRange.selectNodeContents(newDiv);
                        newRange.collapse(false);
                        sel.removeAllRanges();
                        sel.addRange(newRange);
                    } else {
                        document.execCommand('insertHTML', false, `<div><span class="editor-prefix" style="color: #0ea5e9; font-weight: bold;">${nextLetter}${delim} </span>&nbsp;</div>`);
                    }
                    codeEditor.dispatchEvent(new Event('input', { bubbles: true }));
                    return;
                }
            }
        }
    }

    // 6. Phím Tab: Tạo nhanh câu hỏi mới, mở rộng snippet hoặc thụt lề
    if (e.key === 'Tab') {
        e.preventDefault();
        if (e.shiftKey) {
            outdentCurrentLine();
            return;
        }

        const codeEditor = document.getElementById('codeEditor');
        const sel = window.getSelection();

        // 6a. Nếu cả bộ soạn thảo rỗng -> Tạo ngay Câu 1
        const fullEditorText = getRichEditorText(codeEditor).trim();
        if (!fullEditorText) {
            insertNewQuestionSnippet('mcq');
            return;
        }

        // Xử lý bôi đen: nếu là placeholder văn bản mẫu thì thoát bôi chọn
        if (selectedText.length > 0) {
            const isPlaceholderSelected = /(?:Nội dung câu hỏi|Cho các mệnh đề|Phương án đúng)/i.test(selectedText);
            if (isPlaceholderSelected) {
                if (sel) sel.collapseToEnd();
            } else {
                document.execCommand('insertText', false, '\u00A0\u00A0\u00A0\u00A0');
                codeEditor.dispatchEvent(new Event('input', { bubbles: true }));
                return;
            }
        }

        const lineInfo = getEditorCurrentLineInfo();
        const onEmptyLine = isCaretOnEmptyLine();

        // 6b. Kiểm tra xem người dùng có vừa gõ từ khóa snippet ở trước con trỏ không
        if (lineInfo && lineInfo.lineBefore) {
            const rawBefore = lineInfo.lineBefore.normalize('NFC').trimEnd();

            // Nhận diện từ khóa trắc nghiệm (câu, cau, câu 2, cau 2, mcq, +,...)
            const qMatch = rawBefore.match(/(?:^|[\s\r\n])((?:câu\s*hỏi|câu|cau|mcq|tạo\s*câu|thêm\s*câu|\+)\s*\d*[\:\.\-\/\)]*)$/i);
            if (qMatch) {
                const tokenLen = lineInfo.lineBefore.length - lineInfo.lineBefore.normalize('NFC').lastIndexOf(qMatch[1]);
                replaceTokenBeforeCaret(tokenLen, '');
                insertNewQuestionSnippet('mcq');
                return;
            }

            // Nhận diện từ khóa đúng/sai (ds, tf, đúng sai, dung sai,...)
            const tfMatch = rawBefore.match(/(?:^|[\s\r\n])((?:đúng\s*sai|dung\s*sai|ds|tf|đ\/s|d\/s)\s*\d*[\:\.\-\/\)]*)$/i);
            if (tfMatch) {
                const tokenLen = lineInfo.lineBefore.length - lineInfo.lineBefore.normalize('NFC').lastIndexOf(tfMatch[1]);
                replaceTokenBeforeCaret(tokenLen, '');
                insertNewQuestionSnippet('tf');
                return;
            }

            // Nhận diện từ khóa trả lời ngắn (sa, ngan, ngắn, trả lời ngắn,...)
            const saMatch = rawBefore.match(/(?:^|[\s\r\n])((?:trả\s*lời\s*ngắn|tra\s*loi\s*ngan|sa|ngắn|ngan|short)\s*\d*[\:\.\-\/\)]*)$/i);
            if (saMatch) {
                const tokenLen = lineInfo.lineBefore.length - lineInfo.lineBefore.normalize('NFC').lastIndexOf(saMatch[1]);
                replaceTokenBeforeCaret(tokenLen, '');
                insertNewQuestionSnippet('sa');
                return;
            }

            // Nhận diện từ khóa tự luận (tl, tự luận, tu luan, essay,...)
            const essayMatch = rawBefore.match(/(?:^|[\s\r\n])((?:tự\s*luận|tu\s*luan|tl|essay)\s*\d*[\:\.\-\/\)]*)$/i);
            if (essayMatch) {
                const tokenLen = lineInfo.lineBefore.length - lineInfo.lineBefore.normalize('NFC').lastIndexOf(essayMatch[1]);
                replaceTokenBeforeCaret(tokenLen, '');
                insertNewQuestionSnippet('essay');
                return;
            }

            // Nhận diện công thức toán học ($ hoặc toan, math,...)
            const mathMatch = rawBefore.match(/(?:^|[\s\r\n])((?:toán|toan|math|latex|\$))$/i);
            if (mathMatch) {
                const tokenLen = lineInfo.lineBefore.length - lineInfo.lineBefore.normalize('NFC').lastIndexOf(mathMatch[1]);
                replaceTokenBeforeCaret(tokenLen, '$$');
                try {
                    const r = sel.getRangeAt(0);
                    r.setStart(r.startContainer, r.startOffset - 1);
                    r.collapse(true);
                    sel.removeAllRanges();
                    sel.addRange(r);
                } catch (err) {}
                codeEditor.dispatchEvent(new Event('input', { bubbles: true }));
                return;
            }

            // Nhận diện lời giải chi tiết (loigiai, lg, giải, hướng dẫn,...)
            const solMatch = rawBefore.match(/(?:^|[\s\r\n])((?:lời\s*giải|loi\s*giai|lg|giải|giai|hd|hướng\s*dẫn))$/i);
            if (solMatch) {
                const tokenLen = lineInfo.lineBefore.length - lineInfo.lineBefore.normalize('NFC').lastIndexOf(solMatch[1]);
                replaceTokenBeforeCaret(tokenLen, '');
                document.execCommand('insertHTML', false, `<div><span class="editor-prefix" style="color: #059669; font-weight: bold;">Lời giải: </span>&nbsp;</div>`);
                codeEditor.dispatchEvent(new Event('input', { bubbles: true }));
                return;
            }

            // Nhận diện bảng biến thiên
            if (rawBefore.endsWith('bbt')) {
                replaceTokenBeforeCaret(3, '');
                insertTableToEditor('bbt');
                return;
            }

            // Nhận diện bảng dữ liệu
            if (rawBefore.endsWith('bang')) {
                replaceTokenBeforeCaret(4, '');
                insertTableToEditor('general');
                return;
            }
        }

        // 6c. Nếu con trỏ đang ở dòng trống -> Luôn tạo câu hỏi mới!
        if (onEmptyLine || (lineInfo && lineInfo.isLineEmpty)) {
            insertNewQuestionSnippet('mcq');
            return;
        }

        // 6d. Nếu con trỏ đang ở cuối phương án cuối cùng (phương án D hoặc d) -> Nhấn Tab cũng tạo ngay câu mới!
        if (lineInfo && lineInfo.lineBefore) {
            const rawLine = lineInfo.fullLine || lineInfo.lineBefore;
            const isLastOptionLine = /^(\s*\*?(?:[Dd][\.\:\)]|[4][\.\:\)])\s+.+)$/.test(rawLine.trim()) && !lineInfo.lineAfter.trim();
            if (isLastOptionLine) {
                insertNewQuestionSnippet('mcq');
                return;
            }
        }

        // 6e. Mặc định khi đang ở giữa văn bản: chèn thụt lề 4 khoảng trắng không gãy (\u00A0)
        document.execCommand('insertText', false, '\u00A0\u00A0\u00A0\u00A0');
        codeEditor.dispatchEvent(new Event('input', { bubbles: true }));
    }
}

function flushPendingEditorChanges() {
    if (studioEditorViewMode === 'cards') {
        if (cardEditorInputDebounceTimer || window.hasPendingCardEditorSync) {
            clearTimeout(cardEditorInputDebounceTimer);
            cardEditorInputDebounceTimer = null;
            window.hasPendingCardEditorSync = false;
            const container = document.getElementById('cardEditorContainer');
            if (container) {
                container.querySelectorAll('.azota-card-rich-input').forEach(el => applyCardFieldUpdateToData(el));
                container.querySelectorAll('input[data-card-plain-field]').forEach(el => applyCardPlainFieldUpdate(el));
            }
            const codeEditor = document.getElementById('codeEditor');
            if (codeEditor) {
                codeEditor.innerHTML = dataToEditorText(currentData);
            }
            renderPreviewAll();
            updateQCountBadge();
            saveDraftToSession(true);
        }
        return;
    }
    if (editorInputDebounceTimer || window.hasPendingCodeEditorParse) {
        clearTimeout(editorInputDebounceTimer);
        editorInputDebounceTimer = null;
        window.hasPendingCodeEditorParse = false;
        const codeEditor = document.getElementById('codeEditor');
        if (codeEditor) {
            currentData = parseEditorText(getRichEditorText(codeEditor), currentData);
            renderPreviewAll();
            updateQCountBadge();
            saveDraftToSession(true);
        }
    }
}

function setupEditorEvents() {
    const codeEditor = document.getElementById('codeEditor');
    if (!codeEditor) return;

    codeEditor.addEventListener('input', function() {
        window.hasUnsavedStudioChanges = true;
        window.hasPendingCodeEditorParse = true;
        const indicator = document.getElementById('autosaveIndicator');
        if (indicator) indicator.innerText = "⏳ Đang gõ...";
        const dot = document.getElementById('statusSaveDot');
        const saveText = document.getElementById('statusSaveText');
        if (dot) {
            dot.className = 'status-dot typing';
            dot.title = 'Đang gõ...';
        }
        if (saveText) saveText.textContent = 'Đang gõ...';

        updateEditorStatusBar();
        handleEditorSlashInput();

        clearTimeout(editorInputDebounceTimer);
        editorInputDebounceTimer = setTimeout(() => {
            editorInputDebounceTimer = null;
            window.hasPendingCodeEditorParse = false;
            currentData = parseEditorText(getRichEditorText(codeEditor), currentData);
            renderPreviewAll();
            updateQCountBadge();
            saveDraftToSession();
            if (indicator) indicator.innerText = "Đã lưu nháp";
            if (dot) {
                dot.className = 'status-dot ready';
                dot.title = 'Đã lưu nháp';
            }
            if (saveText) saveText.textContent = 'Đã lưu';
            updateEditorStatusBar();
        }, 450);
    });

    // Theo dõi và bảo toàn vùng chọn (Selection Range) của codeEditor
    codeEditor.addEventListener('mouseup', function() {
        saveCurrentEditorSelection();
        updateEditorStatusBar();
    });
    codeEditor.addEventListener('keyup', function() {
        saveCurrentEditorSelection();
        updateEditorStatusBar();
    });
    codeEditor.addEventListener('touchend', function() {
        saveCurrentEditorSelection();
        updateEditorStatusBar();
    });
    codeEditor.addEventListener('click', function() {
        saveCurrentEditorSelection();
        updateEditorStatusBar();
    });
    codeEditor.addEventListener('focus', function() {
        updateEditorStatusBar();
    });
    document.addEventListener('selectionchange', function() {
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0) {
            const target = getActiveEditableTarget();
            const cardContainer = document.getElementById('cardEditorContainer');
            const codeEd = document.getElementById('codeEditor');
            if ((cardContainer && cardContainer.contains(sel.anchorNode)) || (codeEd && codeEd.contains(sel.anchorNode))) {
                savedEditorSelection = sel.getRangeAt(0).cloneRange();
                if (studioEditorViewMode === 'cards' && sel.anchorNode) {
                    const el = sel.anchorNode.nodeType === Node.ELEMENT_NODE ? sel.anchorNode : sel.anchorNode.parentElement;
                    const richEl = el && el.closest ? el.closest('.azota-card-rich-input') : null;
                    if (richEl) activeCardFieldEl = richEl;
                }
                if (target === codeEd) updateEditorStatusBar();
            }
        }
    });

    setupCardEditorEvents();

    // Đóng slash menu khi click ra ngoài
    document.addEventListener('click', function(e) {
        const slashMenu = document.getElementById('editorSlashMenu');
        if (slashMenu && slashMenu.style.display !== 'none' && !slashMenu.contains(e.target) && e.target !== codeEditor) {
            hideSlashMenu();
        }
    });

    // Khởi tạo các tính năng tương tác ảnh và phím thông minh
    initEditorImageInteractions();

    codeEditor.addEventListener('keydown', handleEditorSmartKeydown);

    // Chống lọt con trỏ vào thẻ nhãn in đậm và chống kế thừa bold khi nhấn Enter
    codeEditor.addEventListener('beforeinput', function(e) {
        if (e.isComposing) return;
        const sel = window.getSelection();
        if (!sel || !sel.rangeCount || !sel.isCollapsed) return;

        if (e.inputType === 'insertText') {
            let cur = (sel.anchorNode && sel.anchorNode.nodeType === Node.TEXT_NODE) ? sel.anchorNode.parentElement : sel.anchorNode;
            let prefixEl = null;
            while (cur && cur !== codeEditor) {
                if (cur.classList && (cur.classList.contains('editor-prefix') || cur.classList.contains('editor-group-prefix'))) {
                    prefixEl = cur;
                    break;
                }
                cur = cur.parentElement;
            }
            if (prefixEl && prefixEl.parentNode) {
                try {
                    const tailRange = document.createRange();
                    tailRange.selectNodeContents(prefixEl);
                    tailRange.setStart(sel.anchorNode, sel.anchorOffset);
                    if (tailRange.toString().length === 0) {
                        const outRange = document.createRange();
                        outRange.setStartAfter(prefixEl);
                        outRange.collapse(true);
                        sel.removeAllRanges();
                        sel.addRange(outRange);
                    }
                } catch (err) {}
            }
        } else if (e.inputType === 'insertParagraph') {
            let lineEl = sel.anchorNode;
            while (lineEl && lineEl.parentNode && lineEl.parentNode !== codeEditor) {
                lineEl = lineEl.parentNode;
            }
            if (!lineEl || lineEl === codeEditor) return;

            let cur = (sel.anchorNode && sel.anchorNode.nodeType === Node.TEXT_NODE) ? sel.anchorNode.parentElement : sel.anchorNode;
            let insideBoldOrPrefix = false;
            while (cur && cur !== lineEl && cur !== codeEditor) {
                const tag = cur.tagName;
                if (tag === 'B' || tag === 'STRONG' || (cur.classList && (cur.classList.contains('editor-prefix') || cur.classList.contains('editor-group-prefix')))) {
                    insideBoldOrPrefix = true;
                    break;
                }
                cur = cur.parentElement;
            }
            if (!insideBoldOrPrefix && lineEl.style && /bold|[789]00/i.test(lineEl.style.fontWeight || '')) {
                insideBoldOrPrefix = true;
            }
            if (!insideBoldOrPrefix) return;

            try {
                const afterRange = document.createRange();
                afterRange.selectNodeContents(lineEl);
                afterRange.setStart(sel.anchorNode, sel.anchorOffset);
                if (afterRange.toString().trim().length === 0) {
                    e.preventDefault();
                    const newDiv = document.createElement('div');
                    newDiv.innerHTML = '<br>';
                    codeEditor.insertBefore(newDiv, lineEl.nextSibling);
                    const newRange = document.createRange();
                    newRange.setStart(newDiv, 0);
                    newRange.collapse(true);
                    sel.removeAllRanges();
                    sel.addRange(newRange);
                    codeEditor.dispatchEvent(new Event('input', { bubbles: true }));
                }
            } catch (err) {}
        }
    });

    // Tự động đóng gói công thức toán mới gõ thành thẻ .editor-formula khi rời con trỏ
    codeEditor.addEventListener('blur', function(e) {
        // Nếu chuyển focus sang chính Slash Menu thì không đóng ngay
        const slashMenu = document.getElementById('editorSlashMenu');
        if (slashMenu && slashMenu.contains(e.relatedTarget)) {
            return;
        }
        const formulaPill = document.getElementById('editorFormulaActionPill');
        if (formulaPill && (formulaPill.contains(e.relatedTarget) || formulaPill.contains(document.activeElement))) {
            return;
        }
        // Nếu modal soạn thảo LaTeX đang mở hoặc đang có công thức được chọn sửa thì không ghi đè innerHTML
        const latexModal = document.getElementById('latexMathModal');
        if ((latexModal && latexModal.style.display !== 'none') || __activeEditingFormulaSpan || __activeEditingFormulaRange || (typeof activeEditorFormulaSpan !== 'undefined' && activeEditorFormulaSpan)) {
            return;
        }
        if (e.relatedTarget && (e.relatedTarget.closest('#btnInsertLatex') || e.relatedTarget.closest('#latexMathModal') || e.relatedTarget.closest('#editorFormulaActionPill'))) {
            return;
        }
        const currentHtml = codeEditor.innerHTML;
        const highlighted = highlightFormulasInHtml(currentHtml);
        if (highlighted !== currentHtml) {
            codeEditor.innerHTML = highlighted;
        }
        hideSlashMenu();
    });

    // Khởi tạo trạng thái ban đầu cho thanh trạng thái
    setTimeout(updateEditorStatusBar, 300);
}

function setupTitleEvents() {
    const titleInput = document.getElementById('studioQuizTitle');
    if (!titleInput) return;

    titleInput.addEventListener('input', function() {
        editingQuizSettings.title = this.value.trim() || "Đề thi chưa đặt tên";
        saveDraftToSession();
    });
}

function syncDataToEditor() {
    clearTimeout(editorInputDebounceTimer);
    editorInputDebounceTimer = null;
    window.hasPendingCodeEditorParse = false;
    clearTimeout(cardEditorInputDebounceTimer);
    cardEditorInputDebounceTimer = null;
    window.hasPendingCardEditorSync = false;
    const codeEditor = document.getElementById('codeEditor');
    if (codeEditor) {
        codeEditor.innerHTML = dataToEditorText(currentData);
    }
    if (studioEditorViewMode === 'cards') {
        renderCardEditorAll();
    }
}

// ==========================================================================
// TRÌNH SOẠN THẢO TRỰC QUAN TỪNG CÂU KIỂU AZOTA (JSON-BACKED CARD EDITOR)
// ==========================================================================
let studioEditorViewMode = 'cards';
let activeCardFieldEl = null;
let cardEditorInputDebounceTimer = null;
window.hasPendingCardEditorSync = false;
let _cardEditorEventsBound = false;

function getActiveEditableTarget() {
    if (studioEditorViewMode === 'cards') {
        const container = document.getElementById('cardEditorContainer');
        if (activeCardFieldEl && container && container.contains(activeCardFieldEl)) {
            return activeCardFieldEl;
        }
        if (container) {
            const firstField = container.querySelector('.azota-card-rich-input');
            if (firstField) return firstField;
        }
    }
    return document.getElementById('codeEditor');
}

function serializeCardFieldHtml(el) {
    if (!el) return '';
    let raw = getRichEditorText(el);
    // Chuẩn hóa xuống dòng từ div/br bên trong contenteditable thành <br>
    raw = raw.replace(/\r\n|\r/g, '\n');
    raw = raw.replace(/^\n+/, '').replace(/\n+$/, '');
    raw = raw.replace(/\n/g, '<br>');
    return cleanEditorClosingTags(raw);
}

function applyCardFieldUpdateToData(el) {
    if (!el || !el.dataset) return;
    const qIdx = parseInt(el.dataset.qIndex, 10);
    if (Number.isNaN(qIdx) || !currentData || !currentData[qIdx]) return;
    const q = currentData[qIdx];
    const field = el.dataset.field;
    const serialized = serializeCardFieldHtml(el);

    if (field === 'question') {
        q.question = serialized;
    } else if (field === 'option') {
        const oIdx = parseInt(el.dataset.optIndex, 10);
        if (!Number.isNaN(oIdx) && Array.isArray(q.options) && oIdx < q.options.length) {
            const oldOpt = String(q.options[oIdx] || '');
            const letter = String.fromCharCode(65 + oIdx);
            const wasCorrect = (q.correct_answer === oldOpt) || (
                typeof q.correct_answer === 'string' &&
                q.correct_answer.trim().toUpperCase().startsWith(letter + '.')
            );
            const updatedOpt = `${letter}. ${serialized}`;
            q.options[oIdx] = updatedOpt;
            if (wasCorrect) {
                q.correct_answer = updatedOpt;
            }
        }
    } else if (field === 'tf_option') {
        const oIdx = parseInt(el.dataset.optIndex, 10);
        if (!Number.isNaN(oIdx) && Array.isArray(q.options) && oIdx < q.options.length) {
            const char = String.fromCharCode(97 + oIdx);
            q.options[oIdx] = `${char}) ${serialized}`;
        }
    } else if (field === 'explain') {
        q.explain = serialized;
    } else if (field === 'essay_guide') {
        q.correct_answer = serialized;
    }
}

function applyCardPlainFieldUpdate(el) {
    if (!el || !el.dataset) return;
    const qIdx = parseInt(el.dataset.qIndex, 10);
    if (Number.isNaN(qIdx) || !currentData || !currentData[qIdx]) return;
    const q = currentData[qIdx];
    const field = el.dataset.cardPlainField;
    if (field === 'short_answer') {
        q.correct_answer = String(el.value || '').trim();
        q.is_ai_suggested = false;
        delete q.ai_suggestion_note;
    } else if (field === 'group_title') {
        q.group_title = escapeEditorTextNode(String(el.value || '').trim());
    }
}

function _stripOptionPrefixForCard(optStr, qType) {
    const s = String(optStr || '').trim();
    if (qType === 'true_false') {
        return s.replace(/^\*?[a-d][\)\.\:\-\s]\s*/i, '');
    }
    return s.replace(/^\*?[A-F][\.\:\)]\s*/i, '');
}

function _isMcqOptionCorrectForCard(q, opt, oIndex) {
    if (!q || typeof q.correct_answer !== 'string' || !q.correct_answer.trim()) return false;
    if (q.correct_answer === opt) return true;
    const caTrim = q.correct_answer.trim();
    const caLetter = (caTrim.match(/^(?:\*\s*)?([A-F])(?:[\.\:\)\s]|$)/i) || [])[1];
    const optLetter = (String(opt || '').trim().match(/^(?:\*\s*)?([A-F])/i) || [])[1] || String.fromCharCode(65 + oIndex);
    if (caLetter && optLetter && caLetter.toUpperCase() === optLetter.toUpperCase()) return true;
    return false;
}

function renderCardEditorAll() {
    const container = document.getElementById('cardEditorContainer');
    if (!container) return;

    const list = Array.isArray(currentData) ? currentData : [];
    const total = list.length;
    let html = '';

    if (total === 0) {
        html += `
            <div class="azota-card-empty">
                <i class="ri-file-list-3-line"></i>
                <p>Chưa có câu hỏi nào. Hãy bấm nút bên dưới để thêm câu hỏi đầu tiên.</p>
            </div>
        `;
    }

    list.forEach((q, qIndex) => {
        const qType = getRealQuestionType(q);
        const audit = typeof analyzeQuestionAudit === 'function' ? analyzeQuestionAudit(q, qIndex) : { hasMissingAnswer: false };
        const qClean = formatCardFieldHtml(
            String(q.question || '').replace(/^(?:(?:\[|\()?\s*(?:Câu|Bài|Question|Q)\s*\d+[\.\:\-\/\)]?\s*(?:\]|\))?|\d+[\.\:\)\/])\s*/i, '')
        );
        const groupTitlePlain = unescapeHtmlEntities(String(q.group_title || '')).trim();
        const explainSafe = formatCardFieldHtml(String(q.explain || ''));

        html += `<div class="azota-q-card ${audit.hasMissingAnswer ? 'is-missing-answer' : ''}" id="card_q_${qIndex}" data-q-index="${qIndex}">`;
        html += `
            <div class="azota-q-card-header">
                <div class="azota-q-card-title-row">
                    <span class="azota-q-num-badge">Câu ${qIndex + 1}</span>
                    ${audit.hasMissingAnswer ? '<span class="azota-q-warn-pill" title="Câu này chưa chọn hoặc nhập đáp án đúng"><i class="ri-error-warning-line"></i> Chưa có đáp án</span>' : ''}
                    <select class="azota-card-type-select" onchange="changeQuestionType(${qIndex}, this.value)" title="Đổi dạng câu hỏi">
                        <option value="mcq" ${qType === 'mcq' ? 'selected' : ''}>Trắc nghiệm</option>
                        <option value="true_false" ${qType === 'true_false' ? 'selected' : ''}>Đúng / sai</option>
                        <option value="short_answer" ${qType === 'short_answer' ? 'selected' : ''}>Trả lời ngắn</option>
                        <option value="essay" ${qType === 'essay' ? 'selected' : ''}>Tự luận</option>
                    </select>
                </div>
                <div class="azota-q-card-actions">
                    <button type="button" class="azota-card-icon-btn" onclick="toggleCardGroupTitle(${qIndex})" title="Thêm hoặc ẩn tiêu đề phần"><i class="ri-heading"></i></button>
                    <button type="button" class="azota-card-icon-btn" onclick="moveCardQuestion(${qIndex}, -1)" ${qIndex === 0 ? 'disabled' : ''} title="Di chuyển lên"><i class="ri-arrow-up-s-line"></i></button>
                    <button type="button" class="azota-card-icon-btn" onclick="moveCardQuestion(${qIndex}, 1)" ${qIndex === total - 1 ? 'disabled' : ''} title="Di chuyển xuống"><i class="ri-arrow-down-s-line"></i></button>
                    <button type="button" class="azota-card-icon-btn" onclick="duplicateCardQuestion(${qIndex})" title="Nhân bản câu hỏi"><i class="ri-file-copy-line"></i></button>
                    <button type="button" class="azota-card-icon-btn is-danger" onclick="deleteCardQuestion(${qIndex})" title="Xóa câu hỏi"><i class="ri-delete-bin-line"></i></button>
                </div>
            </div>
        `;

        // Tiêu đề phần / nhóm câu hỏi (tùy chọn)
        html += `
            <div class="azota-card-group-row" id="card_group_row_${qIndex}" style="display: ${groupTitlePlain ? 'block' : 'none'};">
                <input type="text" class="azota-card-group-input" data-card-plain-field="group_title" data-q-index="${qIndex}" value="${escapeHtml(groupTitlePlain)}" placeholder="Tiêu đề phần (ví dụ: Phần I. Câu trắc nghiệm nhiều phương án lựa chọn)">
            </div>
        `;

        // Nội dung câu hỏi
        html += `
            <div class="azota-card-field-block">
                <div class="azota-card-field-label">Nội dung câu hỏi</div>
                <div class="azota-card-rich-input" contenteditable="true" spellcheck="false" data-field="question" data-q-index="${qIndex}" data-placeholder="Nhập nội dung câu hỏi (có thể gõ trực tiếp thẻ HTML như <b>, <p>, <table>)...">${qClean}</div>
            </div>
        `;

        // Khu vực phương án / đáp án theo từng dạng câu
        if (qType === 'true_false') {
            const tfMap = (typeof q.correct_answer === 'object' && q.correct_answer !== null) ? q.correct_answer : {};
            const opts = Array.isArray(q.options) ? q.options : [];
            html += `<div class="azota-card-options-list">`;
            opts.forEach((opt, oIndex) => {
                const char = String.fromCharCode(97 + oIndex);
                const isTrue = tfMap[char] === true;
                const isFalse = tfMap[char] === false;
                const body = formatCardFieldHtml(_stripOptionPrefixForCard(opt, 'true_false'));
                html += `
                    <div class="azota-card-tf-row">
                        <span class="azota-card-tf-letter">${char})</span>
                        <div class="azota-card-rich-input" contenteditable="true" spellcheck="false" data-field="tf_option" data-q-index="${qIndex}" data-opt-index="${oIndex}" data-placeholder="Nhập mệnh đề ${char}...">${body}</div>
                        <div class="azota-card-tf-toggle">
                            <button type="button" class="azota-tf-btn ${isTrue ? 'is-true' : ''}" onclick="changeTfAnswer(${qIndex}, '${char}', true)" title="Đánh dấu đúng">Đúng</button>
                            <button type="button" class="azota-tf-btn ${isFalse ? 'is-false' : ''}" onclick="changeTfAnswer(${qIndex}, '${char}', false)" title="Đánh dấu sai">Sai</button>
                        </div>
                    </div>
                `;
            });
            html += `</div>`;
        } else if (qType === 'short_answer') {
            const rawCa = (q.correct_answer !== undefined && q.correct_answer !== null) ? String(q.correct_answer).trim() : '';
            html += `
                <div class="azota-card-field-block">
                    <div class="azota-card-field-label">Đáp án ngắn</div>
                    <input type="text" class="azota-card-sa-input" data-card-plain-field="short_answer" data-q-index="${qIndex}" value="${escapeHtml(rawCa)}" placeholder="Nhập đáp án đúng (ví dụ: <br>, 2.5, 1/2)...">
                </div>
            `;
        } else if (qType === 'essay') {
            const rawCa = formatCardFieldHtml(String(q.correct_answer || ''));
            html += `
                <div class="azota-card-field-block">
                    <div class="azota-card-field-label">Hướng dẫn chấm / thang điểm</div>
                    <div class="azota-card-rich-input" contenteditable="true" spellcheck="false" data-field="essay_guide" data-q-index="${qIndex}" data-placeholder="Nhập hướng dẫn chấm hoặc biểu điểm chi tiết...">${rawCa}</div>
                </div>
            `;
        } else {
            const opts = Array.isArray(q.options) ? q.options : [];
            html += `<div class="azota-card-options-list">`;
            opts.forEach((opt, oIndex) => {
                const letter = String.fromCharCode(65 + oIndex);
                const isCorrect = _isMcqOptionCorrectForCard(q, opt, oIndex);
                const body = formatCardFieldHtml(_stripOptionPrefixForCard(opt, 'mcq'));
                html += `
                    <div class="azota-card-opt-row">
                        <button type="button" class="azota-card-opt-letter ${isCorrect ? 'is-correct' : ''}" onclick="selectCardMcqCorrect(${qIndex}, ${oIndex})" title="Chọn ${letter} làm đáp án đúng">${letter}</button>
                        <div class="azota-card-rich-input" contenteditable="true" spellcheck="false" data-field="option" data-q-index="${qIndex}" data-opt-index="${oIndex}" data-placeholder="Nhập phương án ${letter}...">${body}</div>
                        ${opts.length > 2 ? `<button type="button" class="azota-card-opt-remove" onclick="removeCardOption(${qIndex}, ${oIndex})" title="Xóa phương án ${letter}"><i class="ri-close-line"></i></button>` : ''}
                    </div>
                `;
            });
            html += `</div>`;
            if (opts.length < 6) {
                html += `<button type="button" class="azota-card-inline-add-btn" onclick="addCardOption(${qIndex})"><i class="ri-add-line"></i> Thêm phương án</button>`;
            }
        }

        // Lời giải chi tiết
        const hasExplain = Boolean(String(q.explain || '').trim());
        html += `
            <div class="azota-card-explain-wrap" id="card_explain_wrap_${qIndex}" style="display: ${hasExplain ? 'block' : 'none'};">
                <div class="azota-card-field-label"><i class="ri-lightbulb-line"></i> Lời giải chi tiết</div>
                <div class="azota-card-rich-input azota-card-explain-input" contenteditable="true" spellcheck="false" data-field="explain" data-q-index="${qIndex}" data-placeholder="Nhập lời giải hoặc hướng dẫn chi tiết...">${explainSafe}</div>
            </div>
            <div class="azota-q-card-footer">
                ${!hasExplain ? `<button type="button" class="azota-card-inline-add-btn" id="card_btn_add_explain_${qIndex}" onclick="toggleCardExplain(${qIndex})"><i class="ri-lightbulb-line"></i> Thêm lời giải</button>` : ''}
                <span class="azota-card-hint-tag">Mẹo: bôi đen mã HTML rồi nhấn <code>Ctrl+E</code></span>
            </div>
        `;

        html += `</div>`;
    });

    html += `
        <div class="azota-card-add-bar">
            <button type="button" class="azota-add-q-btn" onclick="addCardQuestion('mcq')"><i class="ri-radio-button-line"></i> Thêm trắc nghiệm</button>
            <button type="button" class="azota-add-q-btn" onclick="addCardQuestion('true_false')"><i class="ri-checkbox-circle-line"></i> Thêm đúng / sai</button>
            <button type="button" class="azota-add-q-btn" onclick="addCardQuestion('short_answer')"><i class="ri-edit-line"></i> Thêm trả lời ngắn</button>
            <button type="button" class="azota-add-q-btn" onclick="addCardQuestion('essay')"><i class="ri-file-text-line"></i> Thêm tự luận</button>
        </div>
    `;

    container.innerHTML = html;
}

function setupCardEditorEvents() {
    if (_cardEditorEventsBound) return;
    const container = document.getElementById('cardEditorContainer');
    if (!container) return;
    _cardEditorEventsBound = true;

    container.addEventListener('focusin', function(e) {
        const richEl = e.target && e.target.closest ? e.target.closest('.azota-card-rich-input') : null;
        if (richEl) {
            activeCardFieldEl = richEl;
            saveCurrentEditorSelection();
        }
    });

    container.addEventListener('input', function(e) {
        const target = e.target;
        if (!target) return;
        const plainEl = target.closest ? target.closest('input[data-card-plain-field]') : null;
        const richEl = target.closest ? target.closest('.azota-card-rich-input') : null;
        if (!plainEl && !richEl) return;

        window.hasUnsavedStudioChanges = true;
        window.hasPendingCardEditorSync = true;
        const indicator = document.getElementById('autosaveIndicator');
        if (indicator) indicator.innerText = 'Đang lưu...';

        clearTimeout(cardEditorInputDebounceTimer);
        cardEditorInputDebounceTimer = setTimeout(() => {
            cardEditorInputDebounceTimer = null;
            window.hasPendingCardEditorSync = false;
            if (plainEl) {
                applyCardPlainFieldUpdate(plainEl);
            } else if (richEl) {
                applyCardFieldUpdateToData(richEl);
            }
            renderPreviewAll();
            updateQCountBadge();
            saveDraftToSession();
            if (indicator) indicator.innerText = 'Đã lưu nháp';
        }, 180);
    });

    container.addEventListener('paste', function(e) {
        const richEl = e.target && e.target.closest ? e.target.closest('.azota-card-rich-input') : null;
        if (!richEl) return;
        activeCardFieldEl = richEl;

        if (e.clipboardData && e.clipboardData.items) {
            for (let i = 0; i < e.clipboardData.items.length; i++) {
                if (e.clipboardData.items[i].type.indexOf('image') !== -1) {
                    const file = e.clipboardData.items[i].getAsFile();
                    if (file) {
                        e.preventDefault();
                        const reader = new FileReader();
                        reader.onload = function(evt) {
                            insertImageToEditor(evt.target.result);
                        };
                        reader.readAsDataURL(file);
                        return;
                    }
                }
            }
        }

        if (e.clipboardData) {
            const plain = e.clipboardData.getData('text/plain');
            if (plain !== undefined && plain !== null && plain.length > 0) {
                e.preventDefault();
                const safeHtml = escapeHtml(plain).replace(/\r\n|\r|\n/g, '<br>');
                document.execCommand('insertHTML', false, safeHtml);
                richEl.dispatchEvent(new Event('input', { bubbles: true }));
            }
        }
    });

    container.addEventListener('keydown', function(e) {
        const richEl = e.target && e.target.closest ? e.target.closest('.azota-card-rich-input') : null;
        if (!richEl) return;
        if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && String(e.key || '').toLowerCase() === 'e') {
            e.preventDefault();
            activeCardFieldEl = richEl;
            if (typeof toggleInlineCode === 'function') toggleInlineCode();
        }
    });

    container.addEventListener('dblclick', function(e) {
        const formulaSpan = e.target && e.target.closest ? e.target.closest('.editor-formula') : null;
        if (formulaSpan && container.contains(formulaSpan)) {
            e.preventDefault();
            e.stopPropagation();
            selectEditorFormula(formulaSpan);
            editSelectedEditorFormula();
        }
    });
}

window.switchEditorViewMode = function(mode) {
    const nextMode = mode === 'raw' ? 'raw' : 'cards';
    if (studioEditorViewMode === nextMode) return;

    flushPendingEditorChanges();
    const cardContainer = document.getElementById('cardEditorContainer');
    const codeEditor = document.getElementById('codeEditor');
    const statusBar = document.getElementById('editorStatusBar');
    const btnCards = document.getElementById('btnEditorModeCards');
    const btnRaw = document.getElementById('btnEditorModeRaw');

    studioEditorViewMode = nextMode;

    if (nextMode === 'cards') {
        if (cardContainer) cardContainer.style.display = 'flex';
        if (codeEditor) codeEditor.style.display = 'none';
        if (statusBar) statusBar.style.display = 'none';
        if (btnCards) { btnCards.classList.add('active'); btnCards.setAttribute('aria-selected', 'true'); }
        if (btnRaw) { btnRaw.classList.remove('active'); btnRaw.setAttribute('aria-selected', 'false'); }
        renderCardEditorAll();
    } else {
        if (cardContainer) cardContainer.style.display = 'none';
        if (codeEditor) {
            codeEditor.innerHTML = dataToEditorText(currentData);
            codeEditor.style.display = 'block';
        }
        if (statusBar) statusBar.style.display = 'flex';
        if (btnCards) { btnCards.classList.remove('active'); btnCards.setAttribute('aria-selected', 'false'); }
        if (btnRaw) { btnRaw.classList.add('active'); btnRaw.setAttribute('aria-selected', 'true'); }
    }
};

window.selectCardMcqCorrect = function(qIndex, oIndex) {
    flushPendingEditorChanges();
    if (typeof window.changeCorrectAnswer === 'function') {
        window.changeCorrectAnswer(qIndex, oIndex);
    }
};

window.addCardOption = function(qIndex) {
    flushPendingEditorChanges();
    const q = currentData[qIndex];
    if (!q) return;
    if (!Array.isArray(q.options)) q.options = [];
    if (q.options.length >= 6) return;
    const letter = String.fromCharCode(65 + q.options.length);
    q.options.push(`${letter}. Phương án ${q.options.length + 1}`);
    syncDataToEditor();
    renderPreviewAll();
    saveDraftToSession();
};

window.removeCardOption = function(qIndex, oIndex) {
    flushPendingEditorChanges();
    const q = currentData[qIndex];
    if (!q || !Array.isArray(q.options) || q.options.length <= 2) return;
    const removed = q.options.splice(oIndex, 1)[0];
    q.options = q.options.map((opt, idx) => {
        const letter = String.fromCharCode(65 + idx);
        const body = _stripOptionPrefixForCard(opt, 'mcq');
        const nextOpt = `${letter}. ${body}`;
        if (q.correct_answer === opt) q.correct_answer = nextOpt;
        return nextOpt;
    });
    if (q.correct_answer === removed) q.correct_answer = '';
    syncDataToEditor();
    renderPreviewAll();
    saveDraftToSession();
};

window.addCardQuestion = function(type = 'mcq') {
    flushPendingEditorChanges();
    if (!Array.isArray(currentData)) currentData = [];
    const newQ = {
        type: type,
        group_title: '',
        question: '',
        options: [],
        correct_answer: '',
        explain: ''
    };
    if (type === 'true_false') {
        newQ.options = ['a) Mệnh đề 1', 'b) Mệnh đề 2', 'c) Mệnh đề 3', 'd) Mệnh đề 4'];
        newQ.correct_answer = {};
    } else if (type === 'short_answer' || type === 'essay') {
        newQ.options = [];
        newQ.correct_answer = '';
    } else {
        newQ.type = 'mcq';
        newQ.options = ['A. Phương án 1', 'B. Phương án 2', 'C. Phương án 3', 'D. Phương án 4'];
        newQ.correct_answer = '';
    }
    currentData.push(newQ);
    const newIdx = currentData.length - 1;
    syncDataToEditor();
    renderPreviewAll();
    updateQCountBadge();
    saveDraftToSession();
    setTimeout(() => {
        const card = document.getElementById(`card_q_${newIdx}`);
        if (card) {
            card.scrollIntoView({ behavior: 'smooth', block: 'center' });
            const qInput = card.querySelector('.azota-card-rich-input[data-field="question"]');
            if (qInput) qInput.focus();
        }
    }, 60);
    if (typeof showToast === 'function') showToast(`Đã thêm câu ${newIdx + 1}!`);
};

window.deleteCardQuestion = function(qIndex) {
    flushPendingEditorChanges();
    if (!Array.isArray(currentData) || !currentData[qIndex]) return;
    if (typeof confirm === 'function' && !confirm(`Bạn có chắc muốn xóa Câu ${qIndex + 1}?`)) return;
    currentData.splice(qIndex, 1);
    syncDataToEditor();
    renderPreviewAll();
    updateQCountBadge();
    saveDraftToSession();
    if (typeof showToast === 'function') showToast(`Đã xóa câu ${qIndex + 1}!`);
};

window.duplicateCardQuestion = function(qIndex) {
    flushPendingEditorChanges();
    if (!Array.isArray(currentData) || !currentData[qIndex]) return;
    const copy = structuredClone(currentData[qIndex]);
    currentData.splice(qIndex + 1, 0, copy);
    syncDataToEditor();
    renderPreviewAll();
    updateQCountBadge();
    saveDraftToSession();
    if (typeof showToast === 'function') showToast(`Đã nhân bản câu ${qIndex + 1}!`);
};

window.moveCardQuestion = function(qIndex, dir) {
    flushPendingEditorChanges();
    const targetIdx = qIndex + dir;
    if (!Array.isArray(currentData) || targetIdx < 0 || targetIdx >= currentData.length) return;
    const temp = currentData[qIndex];
    currentData[qIndex] = currentData[targetIdx];
    currentData[targetIdx] = temp;
    syncDataToEditor();
    renderPreviewAll();
    saveDraftToSession();
};

window.toggleCardExplain = function(qIndex) {
    const wrap = document.getElementById(`card_explain_wrap_${qIndex}`);
    const btn = document.getElementById(`card_btn_add_explain_${qIndex}`);
    if (wrap) {
        wrap.style.display = 'block';
        const input = wrap.querySelector('.azota-card-rich-input');
        if (input) input.focus();
    }
    if (btn) btn.style.display = 'none';
};

window.toggleCardGroupTitle = function(qIndex) {
    const row = document.getElementById(`card_group_row_${qIndex}`);
    if (!row) return;
    const isHidden = row.style.display === 'none';
    row.style.display = isHidden ? 'block' : 'none';
    if (isHidden) {
        const input = row.querySelector('input');
        if (input) input.focus();
    }
};

// ----------------------------------------------------
// HÀM NHẬN DIỆN LOẠI CÂU HỎI CHUẨN XÁC 100% (CHUẨN GDPT 2018)
// ----------------------------------------------------
function getRealQuestionType(q) {
    if (!q) return 'mcq';
    const opts = Array.isArray(q.options) ? q.options : [];
    const mcqCount = opts.filter(o => /^\s*(?:(?:<MARK>\s*|<u>\s*)*\[\s*\d*\s*\,?\s*(?:NB|TH|VD|VDC)\s*\]\s*(?:<\/MARK>\s*|<\/u>\s*)*)?(?:<MARK>\s*|<u>\s*)*(?:\*\s*)?\(?\[?(\*?[A-F])(?:\s*<\/u>)*(?:\s*<\/MARK>)*[\.\:\)]/.test(String(o).trim())).length;
    const tfCount = opts.filter(o => /^\s*(?:(?:<MARK>\s*|<u>\s*)*\[\s*\d*\s*\,?\s*(?:NB|TH|VD|VDC)\s*\]\s*(?:<\/MARK>\s*|<\/u>\s*)*)?(?:<MARK>\s*|<u>\s*)*(?:\*\s*)?\(?\[?(\*?[a-d])(?:\s*<\/u>)*(?:\s*<\/MARK>)*[\)\.\:\-\]\/]/.test(String(o).trim())).length;

    // 1. Nếu có từ 2 phương án chữ in hoa A, B, C, D trở lên -> 100% BẮT BUỘC là MCQ
    if (mcqCount >= 2 && mcqCount >= tfCount) return 'mcq';
    // 2. Nếu có từ 2 ý chữ thường a), b), c), d) trở lên -> 100% BẮT BUỘC là Đúng / Sai
    if (tfCount >= 2 && tfCount > mcqCount) return 'true_false';

    // 3. Nếu KHÔNG có phương án nào: ưu tiên loại câu hỏi đã được chỉ định rõ (khi người dùng chuyển dạng hoặc AI xác định),
    // sau đó mới suy luận theo tiêu đề nhóm hoặc đáp án
    const grp = String(q.group_title || '').toUpperCase();
    const t = String(q.type || '').toLowerCase().trim();
    if (opts.length === 0) {
        if (t === 'essay' || t === 'tu_luan' || t === 'tự luận' || t === 'tuluan') return 'essay';
        if (t === 'short_answer' || t === 'sa' || t === 'tra_loi_ngan') return 'short_answer';
        if (t === 'true_false' || t === 'tf' || t === 'dung_sai') return 'true_false';

        if (grp.includes('TỰ LUẬN') || grp.includes('TU LUAN') || grp.includes('PHẦN IV') || grp.includes('PHAN IV') || grp.includes('PART IV') || /\bPHẦN\s+4\b/i.test(grp)) {
            return 'essay';
        }
        if (grp.includes('TRẢ LỜI NGẮN') || grp.includes('TRA LOI NGAN') || grp.includes('PHẦN III') || grp.includes('PHAN III') || grp.includes('PART III') || /\bPHẦN\s+3\b/i.test(grp)) {
            return 'short_answer';
        }
        if (grp.includes('ĐÚNG SAI') || grp.includes('DUNG SAI') || grp.includes('PHẦN II') || grp.includes('PHAN II') || grp.includes('PART II') || /\bPHẦN\s+2\b/i.test(grp)) {
            return 'true_false';
        }
        if (q.correct_answer !== null && q.correct_answer !== undefined && typeof q.correct_answer === 'string' && q.correct_answer.trim()) {
            return 'short_answer';
        }
    }

    // 4. Nếu là loại câu hỏi đã chỉ định rõ ràng và không mâu thuẫn với phương án
    if (t === 'essay' || t === 'tu_luan' || t === 'tự luận' || t === 'tuluan') {
        if (mcqCount === 0 && tfCount < 2) return 'essay';
    }
    if (t === 'true_false' || t === 'tf' || t === 'dung_sai') {
        if (mcqCount === 0) return 'true_false';
    }
    if (t === 'short_answer' || t === 'sa' || t === 'tra_loi_ngan') {
        if (mcqCount === 0 && tfCount < 2) return 'short_answer';
    }
    if (t === 'mcq') return 'mcq';

    // 5. Nếu có đáp án dạng object Đúng/Sai và không có phương án A-D
    if (typeof q.correct_answer === 'object' && q.correct_answer !== null && Object.keys(q.correct_answer).length > 0) {
        if (mcqCount === 0) return 'true_false';
    }

    // 6. Nếu không có phương án nào và có đáp án chuỗi -> Trả lời ngắn
    if (opts.length === 0 && q.correct_answer) return 'short_answer';

    return 'mcq';
}

function analyzeQuestionAudit(q) {
    const rawBase = (typeof getRealQuestionType === 'function') ? getRealQuestionType(q) : ((q && q.type) || 'mcq');
    const normBase = String(rawBase || 'mcq').toLowerCase().trim();
    let baseType = 'mcq';
    if (normBase === 'true_false' || normBase === 'tf') baseType = 'true_false';
    else if (normBase === 'short_answer' || normBase === 'sa') baseType = 'short_answer';
    else if (normBase === 'essay' || normBase === 'tu_luan') baseType = 'essay';

    const opts = Array.isArray(q && q.options) ? q.options : [];
    const optCount = opts.length;
    const subType = baseType === 'mcq'
        ? (optCount === 4 ? 'mcq4' : (optCount === 3 ? 'mcq3' : 'mcq_other'))
        : baseType;

    function hasMeaningfulContent(raw) {
        const s = String(raw || '');
        if (/<(?:img|table|svg|math|canvas)\b/i.test(s)) return true;
        const textOnly = s
            .replace(/<[^>]+>/g, ' ')
            .replace(/&nbsp;/gi, ' ')
            .replace(/[\u00a0\u200b]/g, ' ')
            .trim();
        return textOnly.length > 0;
    }

    function hasOptionMeaningfulContent(raw, prefixRegex) {
        const s = String(raw || '');
        if (/<(?:img|table|svg|math|canvas)\b/i.test(s)) return true;
        const textOnly = s
            .replace(/<[^>]+>/g, ' ')
            .replace(/&nbsp;/gi, ' ')
            .replace(/[\u00a0\u200b]/g, ' ')
            .trim()
            .replace(prefixRegex, '')
            .trim();
        return textOnly.length > 0;
    }

    const anomalies = [];
    const shortTags = [];
    let hasMissingAnswer = false;
    let missingTfCount = 0;
    let missingAnswerHint = '';

    const qTextRaw = String((q && q.question) || '')
        .replace(/^(?:(?:\[|\()?\s*(?:Câu|Bài|Question|Q)\s*\d*[\.\:\-\/\)]?\s*(?:\]|\))?|\d+[\.\:\)\/])\s*/i, '');
    if (!hasMeaningfulContent(qTextRaw)) {
        anomalies.push('Thiếu nội dung câu hỏi');
        shortTags.push('Trống đề');
    }

    const rawType = (q && q.type !== undefined && q.type !== null) ? String(q.type).toLowerCase().trim() : '';
    const knownTypes = ['mcq', 'multiple_choice', 'true_false', 'tf', 'dung_sai', 'short_answer', 'sa', 'tra_loi_ngan', 'essay', 'tu_luan', 'tự luận', 'tuluan'];
    if (rawType && !knownTypes.includes(rawType)) {
        anomalies.push(`Loại câu hỏi không chuẩn (${String(q.type).trim()})`);
        shortTags.push('Loại lạ');
    }

    if (baseType === 'mcq') {
        if (optCount === 0) {
            anomalies.push('Trắc nghiệm chưa có phương án (0 ĐA)');
            shortTags.push('0 ĐA');
            hasMissingAnswer = true;
            missingAnswerHint = 'Thêm các phương án A, B, C, D và đánh dấu đáp án đúng';
        } else {
            if (optCount !== 4) {
                anomalies.push(`Trắc nghiệm có ${optCount} phương án (khác 4 ĐA)`);
                shortTags.push(`${optCount} ĐA`);
            }
            const hasEmptyOpt = opts.some(opt => !hasOptionMeaningfulContent(opt, /^(?:\*\s*)?(?:\[|\()?\*?[A-F](?:\]|\))?[\.\:\)]\s*/i));
            if (hasEmptyOpt) {
                anomalies.push('Có phương án bị trống nội dung');
                shortTags.push('ĐA trống');
            }

            const caRaw = (q && q.correct_answer !== undefined && q.correct_answer !== null) ? String(q.correct_answer).trim() : '';
            const caClean = caRaw.replace(/<[^>]+>/g, '').trim();
            const caLetterMatch = caClean.match(/\b([A-F])\b/i);
            const caLetter = caLetterMatch ? caLetterMatch[1].toUpperCase() : null;
            const hasCorrect = opts.some((opt, oIdx) => {
                const optStr = String(opt || '').trim();
                if (caRaw && caRaw === optStr) return true;
                if (!caLetter) return false;
                const optClean = optStr.replace(/<[^>]+>/g, '').trim();
                const optLetterMatch = optClean.match(/^(?:\*\s*)?(?:\[|\()?\*?([A-F])(?:\]|\))?[\.\:\)]/i) || optClean.match(/^([A-F])\b/i);
                if (optLetterMatch) {
                    return optLetterMatch[1].toUpperCase() === caLetter;
                }
                return (caLetter.charCodeAt(0) - 65) === oIdx;
            });
            if (!hasCorrect) {
                anomalies.push('Chưa có đáp án đúng');
                shortTags.push('Thiếu ĐA');
                hasMissingAnswer = true;
                missingAnswerHint = 'Bấm chọn một phương án bên dưới hoặc thêm * trước đáp án';
            }
        }
    } else if (baseType === 'true_false') {
        if (optCount !== 4) {
            anomalies.push(`Đúng / sai có ${optCount} ý (chuẩn 4 ý)`);
            shortTags.push(`${optCount} ý Đ/S`);
        }
        const tfMap = (q && typeof q.correct_answer === 'object' && q.correct_answer !== null) ? q.correct_answer : {};
        let missingTf = 0;
        let hasEmptyTf = false;
        opts.forEach((opt, oIdx) => {
            const optClean = String(opt || '').replace(/<[^>]+>/g, '').trim();
            const charMatch = optClean.match(/^(?:\*\s*)?(?:\[|\()?\*?([a-d])(?:\]|\))?[\)\.\:\-\]\/]/i) || optClean.match(/^([a-d])\b/i);
            const ch = charMatch ? charMatch[1].toLowerCase() : String.fromCharCode(97 + oIdx);
            if (tfMap[ch] !== true && tfMap[ch] !== false) {
                missingTf++;
            }
            if (!hasOptionMeaningfulContent(opt, /^(?:\*\s*)?(?:\[|\()?\*?[a-d](?:\]|\))?[\)\.\:\-\]\/]\s*/i)) {
                hasEmptyTf = true;
            }
        });
        if (missingTf > 0) {
            anomalies.push(`Thiếu đáp án đúng / sai (${missingTf} ý)`);
            shortTags.push('Thiếu Đ/S');
            hasMissingAnswer = true;
            missingTfCount = missingTf;
            missingAnswerHint = missingTf === opts.length
                ? 'Chọn Đúng hoặc Sai cho từng ý bên dưới'
                : `Còn thiếu Đúng / Sai ở ${missingTf} ý bên dưới`;
        }
        if (hasEmptyTf) {
            anomalies.push('Có ý đúng / sai bị trống nội dung');
            shortTags.push('Ý trống');
        }
    } else if (baseType === 'short_answer') {
        const caVal = (q && q.correct_answer !== undefined && q.correct_answer !== null) ? String(q.correct_answer).trim() : '';
        if (!caVal) {
            anomalies.push('Chưa có đáp án trả lời ngắn');
            shortTags.push('Thiếu ĐA');
            hasMissingAnswer = true;
            missingAnswerHint = 'Nhập đáp án ngắn vào ô bên dưới hoặc thêm dòng Đáp án';
        }
    }

    if (q && q.has_cross_check_warning) {
        anomalies.push('AI kiểm tra chéo phát hiện lệch đáp án');
        shortTags.push('Lệch ĐA AI');
    }

    let typeLabel = 'Trắc nghiệm 4 ĐA';
    if (baseType === 'true_false') typeLabel = 'Đúng / sai';
    else if (baseType === 'short_answer') typeLabel = 'Trả lời ngắn';
    else if (baseType === 'essay') typeLabel = 'Tự luận';
    else if (optCount === 3) typeLabel = 'Trắc nghiệm 3 ĐA';
    else if (optCount !== 4) typeLabel = `Trắc nghiệm khác (${optCount} ĐA)`;

    return {
        baseType,
        subType,
        optCount,
        isMcqOther: baseType === 'mcq' && optCount !== 4,
        isAbnormal: anomalies.length > 0,
        hasMissingAnswer,
        missingTfCount,
        missingAnswerHint,
        anomalies,
        shortTags,
        typeLabel
    };
}
window.analyzeQuestionAudit = analyzeQuestionAudit;

// ----------------------------------------------------
// TÔ MÀU CÔNG THỨC TOÁN HỌC TRONG KHUNG SOẠN THẢO CODE
// ----------------------------------------------------
function highlightFormulasInHtml(html) {
    if (!html || typeof html !== 'string') return '';

    // Gỡ bỏ thẻ wrapper .editor-formula cũ nếu có để tránh lồng nhau
    let clean = html.replace(/<span\b[^>]*class=["'][^"']*editor-formula[^"']*["'][^>]*>([\s\S]*?)<\/span>/gi, '$1');

    // Tách các thẻ HTML (như <img>, <table>, <span>, <div>, <br>, <code>) để không match nhầm bên trong thuộc tính HTML
    const parts = clean.split(/(<[^>]+>)/g);
    const formulaRegex = /(\$\$[\s\S]*?\$\$|\$(?!\$)(?:[^\$\n\r\\]|\\.)+?\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\\begin\{(?:array|matrix|pmatrix|bmatrix|cases|aligned|align\*?)\}[\s\S]*?\\end\{(?:array|matrix|pmatrix|bmatrix|cases|aligned|align\*?)\})/g;
    let codeDepth = 0;

    for (let i = 0; i < parts.length; i++) {
        if (i % 2 === 1 && parts[i]) {
            if (/^<(?:code|pre)\b/i.test(parts[i]) && !/\/\s*>$/.test(parts[i])) {
                codeDepth++;
            } else if (/^<\/(?:code|pre)\b/i.test(parts[i])) {
                codeDepth = Math.max(0, codeDepth - 1);
            }
        } else if (i % 2 === 0 && parts[i] && codeDepth === 0) {
            parts[i] = parts[i].replace(formulaRegex, function(m) {
                return `<span class="editor-formula" contenteditable="false" draggable="true" style="color: #c026d3; font-weight: 600;" title="Nhấn đúp để chỉnh sửa công thức, kéo thả để di chuyển">${m}</span>`;
            });
        }
    }

    return parts.join('');
}

function dataToEditorText(data) {
    let html = "";
    data.forEach((q, i) => {
        if (q.group_title && (i === 0 || q.group_title !== data[i-1].group_title)) {
            html += `<div style="margin-bottom: 5px;"><span class="editor-group-prefix" style="color: #b45309; font-weight: bold;">${escapeUnknownHtmlTags(String(q.group_title)).replace(/<br>/gi, '<br>')}</span></div>`;
        }
        let qClean = escapeUnknownHtmlTags((q.question || '').replace(/^(?:(?:\[|\()?\s*(?:Câu|Bài|Question|Q)\s*\d+[\.\:\-\/\)]?\s*(?:\]|\))?|\d+[\.\:\)\/])\s*/i, '')).replace(/<br>/gi, '<br>');
        html += `<div style="margin-top: 10px;"><span class="editor-prefix" style="color: #2563eb; font-weight: bold;">Câu ${i + 1}: </span>${qClean}</div>`;
        
        let qType = getRealQuestionType(q);
        if (qType === 'true_false') {
            let tfMap = (typeof q.correct_answer === 'object' && q.correct_answer !== null) ? q.correct_answer : {};
            (q.options || []).forEach((opt, oIdx) => {
                let optText = escapeUnknownHtmlTags(String(opt || '')).replace(/<br>/gi, '<br>');
                let charMatch = optText.match(/^[a-d]/);
                let char = charMatch ? charMatch[0].toLowerCase() : String.fromCharCode(97 + oIdx);
                let isTrue = (char && tfMap[char] === true) || /^\*[a-d]/.test(optText) || /\[ĐÚNG\]|\(Đúng\)/i.test(optText);
                let cleanOpt = optText.replace(/^\*?[a-d][\)\.\:\-]\s*/, '');
                cleanOpt = cleanOpt.replace(/\[(ĐÚNG|SAI|Đ|S)\]|\((Đúng|Sai|Đ|S)\)/gi, '').trim();
                cleanOpt = cleanOpt.replace(/(?:[\s\t\xa0]+|(?<=[;\.\:\?!]))(?:\[(?:ĐÚNG|DUNG|SAI|Đ|S|TRUE|FALSE|T|F)\]|\((?:Đúng|Dung|Sai|Đ|S|True|False|T|F)\)|Đúng|Sai|True|False)\s*$/i, '').trim();
                cleanOpt = cleanOpt.replace(/(?:[\t\xa0]+|[\:\-–—]\s*)([ĐS])\s*$/, '').trim();
                let prefix = isTrue ? `<span class="editor-prefix" style="color: #059669; font-weight: bold;">*${char}) </span>` : `<span class="editor-prefix" style="color: #0ea5e9; font-weight: bold;">${char}) </span>`;
                html += `<div>${prefix}${cleanOpt}</div>`;
            });
        } else if (qType === 'essay') {
            let ca = (q.correct_answer !== undefined && q.correct_answer !== null) ? String(q.correct_answer).trim() : '';
            if (ca) {
                html += `<div><span class="editor-prefix" style="color: #059669; font-weight: bold;">Hướng dẫn chấm: </span>${escapeUnknownHtmlTags(ca)}</div>`;
            }
        } else if (qType === 'short_answer') {
            let ca = (q.correct_answer !== undefined && q.correct_answer !== null) ? String(q.correct_answer).trim() : '';
            html += `<div><span class="editor-prefix" style="color: #059669; font-weight: bold;">Đáp án: </span>${escapeHtml(ca)}</div>`;
        } else {
            // MCQ (4 lựa chọn)
            (q.options || []).forEach((opt) => {
                let isCorrect = (q.correct_answer === opt);
                if (!isCorrect && typeof q.correct_answer === 'string' && q.correct_answer.trim()) {
                    let caLetter = (q.correct_answer.trim().match(/\b([A-F])\b/i) || [])[1];
                    let optLetter = (opt.trim().match(/^[A-F]/) || [])[0];
                    if (caLetter && optLetter && caLetter.toUpperCase() === optLetter.toUpperCase()) {
                        isCorrect = true;
                    }
                }
                let optText = escapeUnknownHtmlTags(String(opt || '')).replace(/<br>/gi, '<br>');
                if (isCorrect) {
                    optText = optText.replace(/^([A-F])([\.\:\)])/, '<span class="editor-prefix" style="color: #059669; font-weight: bold;">*$1$2</span>');
                } else {
                    optText = optText.replace(/^([A-F])([\.\:\)])/, '<span class="editor-prefix" style="color: #7c3aed; font-weight: bold;">$1$2</span>');
                }
                html += `<div>${optText}</div>`;
            });
        }
        if (q.explain && q.explain.trim()) {
            html += `<div><span class="editor-prefix" style="color: #16a34a; font-style: italic;">Lời giải: </span>${escapeUnknownHtmlTags(String(q.explain)).replace(/<br>/gi, '<br>')}</div>`;
        }
        html += `<br>`;
    });
    
    // Nén thẻ ảnh vào placeholder [HÌNH_ẢNH_X] - BỎ VÌ DÙNG WYSIWYG
    globalEditorImageStorage = {};
    globalEditorImageCounter = 0;

    return highlightFormulasInHtml(html);
}

function isLineInsideMath(accumulatedText) {
    if (!accumulatedText) return false;
    const doubleDollars = (accumulatedText.match(/\$\$/g) || []).length;
    if (doubleDollars % 2 !== 0) return true;
    const openDisplay = (accumulatedText.match(/\\\[/g) || []).length;
    const closeDisplay = (accumulatedText.match(/\\\]/g) || []).length;
    if (openDisplay > closeDisplay) return true;
    const mathEnvs = 'array|matrix|pmatrix|bmatrix|cases|aligned|align';
    const openEnvs = (accumulatedText.match(new RegExp(`\\\\begin\\{(?:${mathEnvs})\\}`, 'gi')) || []).length;
    const closeEnvs = (accumulatedText.match(new RegExp(`\\\\end\\{(?:${mathEnvs})\\}`, 'gi')) || []).length;
    if (openEnvs > closeEnvs) return true;
    return false;
}

function parseEditorText(text, existingData = null) {
    let restoredText = text;

    // Nhận diện dòng Câu hỏi (Câu 1:, Câu 1., Bài 1:, Q1:, vv.) miễn nhiễm hoàn toàn với các thẻ HTML bao ngoài
    const qRegex = /^\s*(?:<[a-zA-Z][^>]*>\s*)*(?:\[|\()?	*\s*(?:Câu\s*hỏi|Câu|Bài|Question|Q)\s*\d*[\.\:\-\/\)]?(?:\s*<\/[a-zA-Z][^>]*>)*(?:\s*[\.\:\-\/\)])?\s*/i;

    // Phương án Trắc nghiệm nhiều lựa chọn (MCQ): BẮT BUỘC là CHỮ IN HOA A-F (A., B., C., D. hoặc A), B), C), D))
    const mcqOptRegex = /^\s*(?:<[a-zA-Z][^>]*>\s*)*(?:\[\s*\d*\s*\,?\s*(?:NB|TH|VD|VDC)\s*\]\s*)?(?:<[a-zA-Z][^>]*>\s*)*(?:\*\s*)?\(?\[?(\*?[A-F])(?:\s*<\/[a-zA-Z][^>]*>)*[\.\:\)](?:\s*<\/[a-zA-Z][^>]*>)*\s*/;

    // Phương án Trắc nghiệm Đúng / Sai (TF): BẮT BUỘC là CHỮ THƯỜNG a-d (a), b), c), d) hoặc a., b., c., d.)
    const tfOptRegex = /^\s*(?:<[a-zA-Z][^>]*>\s*)*(?:\[\s*\d*\s*\,?\s*(?:NB|TH|VD|VDC)\s*\]\s*)?(?:<[a-zA-Z][^>]*>\s*)*(?:\*\s*)?\(?\[?(\*?[a-d])(?:\s*<\/[a-zA-Z][^>]*>)*(?:[\)\.\:\-\]\/]|\s+(?=\S))(?:\s*<\/[a-zA-Z][^>]*>)*\s*/;

    // Nhận diện Đáp án ngắn: Đáp án: 4, Đáp số: 10, ĐS: 2.5, Ans: 1, vv.
    const shortAnsRegex = /^\s*(?:<[a-zA-Z][^>]*>\s*)*(?:Đáp án|Đáp số|ĐS|Kết quả|Ans|Answer)(?:\s*<\/[a-zA-Z][^>]*>)*\s*[\:\-\=]\s*(?:<\/[a-zA-Z][^>]*>)*\s*(.*)$/i;

    // Nhận diện Hướng dẫn chấm / Thang điểm tự luận
    const essayAnsRegex = /^\s*(?:<[a-zA-Z][^>]*>\s*)*(?:Hướng dẫn chấm|Thang điểm|Biểu điểm|Đáp án và thang điểm|Gợi ý làm bài)(?:\s*<\/[a-zA-Z][^>]*>)*\s*[\:\-\=]\s*(?:<\/[a-zA-Z][^>]*>)*\s*(.*)$/i;

    // Nhận diện Lời giải / Hướng dẫn giải
    const explainRegex = /^\s*(?:<[a-zA-Z][^>]*>\s*)*(?:Lời giải|Hướng dẫn giải|Giải thích|HDG|Explain)(?:\s*<\/[a-zA-Z][^>]*>)*\s*[\:\-\=]\s*(?:<\/[a-zA-Z][^>]*>)*\s*(.*)$/i;

    // Nhận diện Tiêu đề Phần / Nhóm chặt chẽ (tránh cắt nhầm câu có từ "phần", "chương", "bài tập", "v.v.", "i.")
    const strongGroupRegex = /^(?:(?:PHẦN|PHAN|PART|CHƯƠNG|CHUONG)\s+(?:(?:IV|III|II|I|VI|V|[1-9]\d?|[A-D])(?:\s*[\.\:\-\–\—\)]|\s|$)|(?:THỨ\s+(?:NHẤT|HAI|BA|TƯ|NĂM)|TỰ\s*LUẬN|TRẮC\s*NGHIỆM|ĐÚNG\s*[\/\-]?\s*SAI|TRẢ\s*LỜI\s*NGẮN|ĐỌC\s*HIỂU)\b)|(?:Phần|Phan|Part|Chương|Chuong)\s+(?:(?:IV|III|II|I|VI|V|[1-9]\d?|[A-D])\s*[\.\:\-\–\—\)]|(?:tự\s*luận|trắc\s*nghiệm|đúng\s*[\/\-]?\s*sai|trả\s*lời\s*ngắn|đọc\s*hiểu|thứ\s+(?:nhất|hai|ba|tư|năm))\b)|BÀI\s+TẬP\s+(?:(?:TỰ\s*LUẬN|TRẮC\s*NGHIỆM|VẬN\s*DỤNG|THỰC\s*HÀNH)\b|(?:IV|III|II|I|VI|V|[1-9]\d?)\s*[\.\:\-\–\—]))/;
    const romanGroupRegex = /^(?:X|IX|VIII|VII|VI|V|IV|I{1,3})\.\s+\S/;
    const sectionKeywordRegex = /(?:TRẮC\s*NGHIỆM|TỰ\s*LUẬN|ĐÚNG\s*[\/\-]?\s*SAI|TRẢ\s*LỜI\s*NGẮN|ĐỌC\s*HIỂU|MULTIPLE\s*CHOICE|READING|WRITING|LISTENING|PHONETICS|GRAMMAR|VOCABULARY|NHẬN\s*BIẾT|THÔNG\s*HIỂU|VẬN\s*DỤNG|MARK\s+THE\s+LETTER|INDICATE\s+THE\s+WORD|CHOOSE\s+THE|PRONUNCIATION|PRIMARY\s+STRESS|CLOSEST\s+IN\s+MEANING|OPPOSITE\s+IN\s+MEANING|CORRECT\s+ARRANGEMENT|READ\s+THE\s+FOLLOWING)/i;

    // Tự động phân tách và chuẩn hóa dòng nếu bị dính liền do người dùng nhấn Backspace / xóa dòng trống trong contenteditable:
    // a. Tách câu hỏi bị dính liền vào phương án trước: "... d) ... Câu 2: ..." -> "...\nCâu 2: ..."
    restoredText = restoredText.replace(/(?<=[^\n])\s*(?:<[a-zA-Z][^>]*>\s*)*(?:\[|\()?	*\s*(?:Câu\s*hỏi|Câu|Bài|Question|Q)\s*\d+[\.\:\-\/\)]/gi, '\n$&');

    // b. Tách tiêu đề phần IN HOA bị dính liền: "... D. Đáp án. PHẦN II. ..." -> "...\nPHẦN II. ..."
    restoredText = restoredText.replace(
        /(?<=[^\n])\s*(?:<[a-zA-Z][^>]*>\s*)*(?<![\p{L}\p{N}])(?:(?:PHẦN|PHAN|PART|CHƯƠNG|CHUONG)\s+(?:IV|III|II|I|VI|V|[1-9]\d?)\s*[.:\-–—]|(?:PHẦN|PHAN|PART)\s+(?:TỰ\s*LUẬN|TRẮC\s*NGHIỆM|ĐÚNG\s*[-/]?\s*SAI|TRẢ\s*LỜI\s*NGẮN|ĐỌC\s*HIỂU)(?![\p{L}\p{N}]))/gu,
        '\n$&'
    );

    // c. Tách Lời giải / Đáp án / Hướng dẫn chấm bị dính liền vào dòng trước (chạy trước khi tách phương án để khóa vùng Lời giải):
    restoredText = restoredText.replace(/(?<=[^\n])\s*(?:<[a-zA-Z][^>]*>\s*)*(?:Lời giải|Hướng dẫn giải|Giải thích|HDG|Explain|Hướng dẫn chấm|Thang điểm|Biểu điểm)\s*[\:\-\=]/gi, '\n$&');
    restoredText = restoredText.replace(/(?<=[^\n])\s*(?:<[a-zA-Z][^>]*>\s*)*(?:Đáp án|Đáp số|ĐS|Kết quả|Ans|Answer)\s*[\:\-\=]/gi, '\n$&');

    // d. Tách phương án dính liền theo từng dòng có nhận thức ngữ cảnh (không bao giờ tách bên trong Lời giải hoặc tách nhầm chữ cái cuối dòng):
    const preLines = restoredText.split('\n');
    const preNormalizedLines = [];
    let preInExplain = false;
    for (let pi = 0; pi < preLines.length; pi++) {
        const pLine = preLines[pi];
        const pPlain = pLine.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        if (qRegex.test(pLine) || (pPlain && strongGroupRegex.test(pPlain))) {
            preInExplain = false;
        } else if (explainRegex.test(pLine) || essayAnsRegex.test(pLine)) {
            preInExplain = true;
        }
        if (preInExplain) {
            preNormalizedLines.push(pLine);
            continue;
        }
        let outLine = pLine.replace(/(?<=[;\.\:\?!> \t\u00a0])[ \t\u00a0]*(?:\*[ \t\u00a0]*)?\(?\[?(\*?[A-F])[\.\:\)](?=[ \t\u00a0]+\S)/g, '\n$&');
        const subLines = outLine.split('\n').map(subLine => {
            if (mcqOptRegex.test(subLine)) return subLine;
            let sLine = subLine.replace(/([SĐD])[ \t\u00a0]*([a-d]\))/g, '$1\n$2');
            sLine = sLine.replace(/(?<=[;\.\:\?!>])[ \t\u00a0]*(?:\*[ \t\u00a0]*)?\(?\[?(\*?[a-d])[\)\.\:\-\]\/](?=[ \t\u00a0]+\S)/g, '\n$&');
            sLine = sLine.replace(/(?<=[ \t\u00a0]{2}|\t)(?:\*[ \t\u00a0]*)?\(?\[?(\*?[a-d])[\)\.\:\-\]\/](?=[ \t\u00a0]+\S)/g, '\n$&');
            return sLine;
        });
        preNormalizedLines.push(subLines.join('\n'));
    }
    restoredText = preNormalizedLines.join('\n');

    if (typeof renderMarkdownTables === 'function') {
        restoredText = renderMarkdownTables(restoredText);
    }
    
    const data = [];
    let currentQ = null;
    const lines = restoredText.split('\n');
    let sharedContext = "";
    let currentSectionHeader = "";
    let inExplain = false;

    function isGroupHeaderLine(rawLine, lineIdx) {
        const plain = rawLine.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        if (!plain || plain.length > 260) return false;
        if (currentQ) {
            const activeField = currentQ.explain ? currentQ.explain : (currentQ.options.length > 0 ? currentQ.options[currentQ.options.length - 1] : currentQ.question);
            if (isLineInsideMath(activeField)) return false;
            if (plain.startsWith('|') || (plain.endsWith('|') && plain.includes('|')) || /<\/?(?:table|tr|td|th|tbody|thead)\b/i.test(rawLine)) {
                return false;
            }
        }
        let nextNonEmpty = '';
        for (let k = lineIdx + 1; k < lines.length; k++) {
            if (lines[k].trim() !== '') {
                nextNonEmpty = lines[k];
                break;
            }
        }
        const nextIsOption = Boolean(nextNonEmpty && (mcqOptRegex.test(nextNonEmpty) || tfOptRegex.test(nextNonEmpty)));
        const nextIsQuestion = Boolean(nextNonEmpty && qRegex.test(nextNonEmpty));

        if (strongGroupRegex.test(plain)) {
            const isAllCapsHead = /^(?:PHẦN|PHAN|PART|CHƯƠNG|CHUONG|BÀI\s+TẬP)\b/.test(plain);
            if (!isAllCapsHead && nextIsOption && currentQ && currentQ.options.length === 0) {
                return false;
            }
            return true;
        }
        if (romanGroupRegex.test(plain)) {
            const afterRoman = plain.replace(/^(?:X|IX|VIII|VII|VI|V|IV|I{1,3})\.\s+/, '').trim();
            const lettersOnly = afterRoman.replace(/[^\p{L}]/gu, '');
            const isAllUpperTitle = lettersOnly.length >= 4 && lettersOnly === lettersOnly.toUpperCase() && lettersOnly !== lettersOnly.toLowerCase();
            if (!sectionKeywordRegex.test(afterRoman) && !isAllUpperTitle) return false;
            if (nextIsOption) return false;
            if (currentQ && currentQ.options.length === 0 && !currentQ.explain && !currentQ.correct_answer && !nextIsQuestion) {
                return false;
            }
            return true;
        }
        return false;
    }

    // Hàm nhận diện chuẩn xác nhãn Đúng/Sai ở cuối dòng (Không bao giờ match nhầm đơn vị giây 's' hay ký hiệu 'd', 'D', 'S')
    function matchTrailingTf(lineStr) {
        const mExplicit = lineStr.match(/(?:[\s\t\xa0]+|(?<=[;\.\:\?!]))(\[(?:ĐÚNG|DUNG|SAI|Đ|S|TRUE|FALSE|T|F)\]|\((?:Đúng|Dung|Sai|Đ|S|True|False|T|F)\)|Đúng|Sai|True|False)\s*$/i);
        if (mExplicit) {
            const val = mExplicit[1].toUpperCase().replace(/[\[\]\(\)]/g, '');
            return { isTrue: /Đ|DUNG|TRUE|T/i.test(val), raw: mExplicit[0] };
        }
        const mSep = lineStr.match(/(?:[\t\xa0]+|[\:\-–—]\s*|(?<=[;\.\:\?!])\s*)([ĐS])\s*$/);
        if (mSep) {
            return { isTrue: mSep[1] === 'Đ', raw: mSep[0] };
        }
        return null;
    }

    // Hàm nhận diện chuỗi đáp án 4 ý Đúng/Sai trên 1 dòng
    function matchTf4Sequence(lineStr) {
        const trimmedStr = lineStr.trim();
        if (trimmedStr.length > 80) return null;
        const cleaned = trimmedStr.replace(/^(?:Đáp án|Đáp số|ĐS|Key|Ans)\s*[\:\-\=]?\s*/i, '');
        
        if (/(?:^|[\s,;])a[\.\:\-\)\s]+(Đúng|Sai|True|False|Đ|S)/i.test(cleaned)) {
            const dict = {};
            let foundCount = 0;
            ['a', 'b', 'c', 'd'].forEach(k => {
                const m = cleaned.match(new RegExp('(?:^|[\\s,;\\(\\[])' + k + '[\\.\\:\\-\\)\\s=]+(Đúng|Sai|True|False|Đ|S)(?![a-zA-ZÀ-ỹ])', 'i'));
                if (m) {
                    foundCount++;
                    dict[k] = ['đ', 'đúng', 'true'].includes(m[1].toLowerCase());
                }
            });
            if (foundCount >= 3) return dict;
        }

        const tokens = cleaned.split(/[\s\t\,\;\-\–\/\|]+/).filter(t => t);
        if (tokens.length === 4) {
            const isAllTf = tokens.every(t => /^(?:Đ|S|Đúng|Sai|True|False)$/i.test(t) && (t.length > 1 || t === 'Đ' || t === 'S'));
            if (isAllTf) {
                const dict = {};
                ['a', 'b', 'c', 'd'].forEach((k, idx) => {
                    dict[k] = ['đ', 'đúng', 'true'].includes(tokens[idx].toLowerCase());
                });
                return dict;
            }
        }
        return null;
    }

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();
        
        if (trimmed === '') continue;

        if (qRegex.test(line)) {
            inExplain = false;
            if (currentQ) data.push(currentQ);
            let qText = cleanEditorClosingTags(line.replace(qRegex, '').trim());
            
            // Tự động nhận diện loại câu hỏi mặc định theo nhóm phần (Phần II: Đúng/Sai, Phần III: Trả lời ngắn, Phần IV: Tự luận)
            let defaultType = 'mcq';
            const sectionCtx = (sharedContext || currentSectionHeader || '').trim();
            const grpUpper = sectionCtx.toUpperCase();
            if (grpUpper.includes('TỰ LUẬN') || grpUpper.includes('TU LUAN') || grpUpper.includes('PHẦN IV') || grpUpper.includes('PHAN IV') || grpUpper.includes('PART IV') || /\bPHẦN\s+4\b/i.test(grpUpper)) {
                defaultType = 'essay';
            } else if (grpUpper.includes('TRẢ LỜI NGẮN') || grpUpper.includes('TRA LOI NGAN') || grpUpper.includes('PHẦN III') || grpUpper.includes('PHAN III') || grpUpper.includes('PART III') || /\bPHẦN\s+3\b/i.test(grpUpper)) {
                defaultType = 'short_answer';
            } else if (grpUpper.includes('ĐÚNG SAI') || grpUpper.includes('DUNG SAI') || grpUpper.includes('PHẦN II') || grpUpper.includes('PHAN II') || grpUpper.includes('PART II') || /\bPHẦN\s+2\b/i.test(grpUpper)) {
                defaultType = 'true_false';
            }
            if (/^\s*(?:<[^>]+>\s*)*\(?\[?\s*Tự\s*luận\s*\]?\)?/i.test(qText)) {
                defaultType = 'essay';
            }

            currentQ = {
                type: defaultType,
                group_title: sharedContext.trim(),
                question: qText,
                options: [],
                correct_answer: (defaultType === 'true_false' ? {} : (defaultType === 'short_answer' || defaultType === 'essay' ? '' : null)),
                explain: ''
            };
            sharedContext = ""; 
        } else if (!inExplain && mcqOptRegex.test(line)) {
            // 1. ƯU TIÊN TUYỆT ĐỐI CHO MCQ KHI PHƯƠNG ÁN LÀ CHỮ IN HOA A, B, C, D
            if (!currentQ) {
                currentQ = { type: 'mcq', group_title: sharedContext.trim(), question: '', options: [], correct_answer: null, explain: '' };
                sharedContext = "";
            }
            // Nếu trước đó đã lỡ gom các bước/phát biểu a), b), c), d) vào options (do tưởng nhầm là câu Đúng/Sai),
            // hãy hoàn trả toàn bộ về thân câu hỏi (question stem) vì đây là câu hỏi trắc nghiệm A, B, C, D
            if (currentQ.options && currentQ.options.length > 0 && currentQ.options.every(opt => !mcqOptRegex.test(opt)) && currentQ.options.some(opt => /^\s*\(?[a-d][\.\:\)\-]/.test(opt))) {
                const restoredStem = currentQ.options.join('<br>');
                currentQ.question = (currentQ.question ? currentQ.question + '<br>' : '') + restoredStem;
                currentQ.options = [];
                currentQ.correct_answer = null;

                currentQ._rawOptions = [];

            }
            currentQ.type = 'mcq';

            // Kiểm tra xem dòng này có chứa nhiều phương án A, B, C, D gộp chung không (ví dụ: "A. X.  B. Y.  C. Z.  D. T.")
            const multiOptPat = /(?:^|\t|\s{2,}|(?<=[;\.\:\?!])\s+)(?:<[a-zA-Z][^>]*>\s*)*(?:\*\s*)?\(?\[?(\*?[A-F])(?:\s*<\/[a-zA-Z][^>]*>)*[\.\:\)](?:\s*<\/[a-zA-Z][^>]*>)*\s*/g;
            const subMatches = [];
            let subM;
            while ((subM = multiOptPat.exec(line)) !== null) {
                subMatches.push(subM);
            }

            if (subMatches.length > 1) {
                subMatches.forEach((mItem, mIdx) => {
                    const charRaw = mItem[1].trim().toUpperCase();
                    const char = charRaw.replace('*', '').trim();
                    const start = mItem.index + mItem[0].length;

                    const end = (mIdx + 1 < subMatches.length) ? subMatches[mIdx + 1].index : line.length;

                    let optContent = cleanEditorClosingTags(line.substring(start, end).trim());

                    const _phonURe = /(?:(?<=[A-Za-zÀ-ỹ])<u>[A-Za-zÀ-ỹ]{1,4}<\/u>|<u>[A-Za-zÀ-ỹ]{1,4}<\/u>(?=[A-Za-zÀ-ỹ]))/gi;
                    const _phonUSaved = [];
                    let cleanContent = optContent.replace(/<\/?MARK>/gi, '')
                                                 .replace(_phonURe, (pm) => { _phonUSaved.push(pm); return `\uFFF0PU${_phonUSaved.length - 1}\uFFF1`; })
                                                 .replace(/<\/?u>/gi, '')
                                                 .replace(/\[(ĐÚNG|DUNG|SAI|Đ|S|TRUE|FALSE|T|F)\]|(?<![A-Za-zÀ-ỹ])\((Đúng|Dung|Sai|Đ|S|True|False|T|F)\)|[✓✔☑✗✘]/gi, '')
                                                 .trim();
                    for (let _pui = 0; _pui < _phonUSaved.length; _pui++) {
                        cleanContent = cleanContent.replace(`\uFFF0PU${_pui}\uFFF1`, _phonUSaved[_pui]);
                    }

                    const isExplicit = mItem[0].includes('*')
                        || optContent.includes('*')
                        || /<\/?MARK>/i.test(mItem[0])
                        || /<\/?MARK>/i.test(optContent)
                        || /[✓✔☑]/i.test(mItem[0])
                        || /[✓✔☑]/i.test(optContent)
                        || /\[(ĐÚNG|DUNG|Đ|TRUE|T)\]/i.test(mItem[0])
                        || /\[(ĐÚNG|DUNG|Đ|TRUE|T)\]/i.test(optContent);
                    const _optForUCheck = (mItem[0] + ' ' + optContent).replace(_phonURe, '');
                    const isUPrefix = /^\s*(?:<[^>]+>\s*)*<u>\s*\*?[A-D][\.\:\)]/i.test(_optForUCheck)
                        || /^\s*\*?[A-D][\.\:\)]\s*<u>/i.test(_optForUCheck);
                    const isCorrect = isExplicit || isUPrefix;

                    const fullOpt = `${char}. ${cleanContent}`;

                    currentQ.options.push(fullOpt);

                    currentQ._rawOptions = currentQ._rawOptions || [];

                    currentQ._rawOptions.push({

                        char: char,

                        fullOpt: fullOpt,

                        rawLine: mItem[0] + ' ' + optContent,

                        rawContent: optContent,

                        isExplicitCorrect: isCorrect

                    });

                    if (isCorrect) currentQ.correct_answer = fullOpt;

                });
            } else {
                const match = line.match(mcqOptRegex);
                const charRaw = match[1].trim().toUpperCase();
                const char = charRaw.replace('*', '').trim();
                
                // Nhận diện đáp án đúng MCQ: dấu *, thẻ <u>, thẻ <MARK>, tick, nhãn [ĐÚNG]
                const _phonUReSingle = /(?:(?<=[A-Za-zÀ-ỹ])<u>[A-Za-zÀ-ỹ]{1,4}<\/u>|<u>[A-Za-zÀ-ỹ]{1,4}<\/u>(?=[A-Za-zÀ-ỹ]))/gi;
                const isExplicit = charRaw.includes('*')
                    || /^\s*(?:<[^>]+>\s*)*\*/.test(line)
                    || /<\/?MARK>/i.test(line)
                    || /[✓✔☑]/i.test(line)
                    || /\[(ĐÚNG|DUNG|Đ|TRUE|T)\]|(?<![A-Za-zÀ-ỹ])\((Đúng|Dung|Đ|True|T)\)/i.test(line);
                const _lineForUCheck = line.replace(_phonUReSingle, '');
                const isUPrefix = /^\s*(?:<[^>]+>\s*)*<u>\s*\*?[A-D][\.\:\)]/i.test(_lineForUCheck)
                    || /^\s*\*?[A-D][\.\:\)]\s*<u>/i.test(_lineForUCheck);
                const isCorrect = isExplicit || isUPrefix;

                let optContent = cleanEditorClosingTags(line.replace(mcqOptRegex, '').trim());
                const _phonUSavedSingle = [];
                let cleanContent = optContent.replace(/<\/?MARK>/gi, '')
                                             .replace(_phonUReSingle, (pm) => { _phonUSavedSingle.push(pm); return `\uFFF0PUS${_phonUSavedSingle.length - 1}\uFFF1`; })
                                             .replace(/<\/?u>/gi, '')
                                             .replace(/\[(ĐÚNG|DUNG|SAI|Đ|S|TRUE|FALSE|T|F)\]|(?<![A-Za-zÀ-ỹ])\((Đúng|Dung|Sai|Đ|S|True|False|T|F)\)|[✓✔☑✗✘]/gi, '')
                                             .trim();
                for (let _pui = 0; _pui < _phonUSavedSingle.length; _pui++) {
                    cleanContent = cleanContent.replace(`\uFFF0PUS${_pui}\uFFF1`, _phonUSavedSingle[_pui]);
                }
                
                const fullOpt = `${char}. ${cleanContent}`;
                currentQ.options.push(fullOpt);
                currentQ._rawOptions = currentQ._rawOptions || [];

                currentQ._rawOptions.push({

                    char: char,

                    fullOpt: fullOpt,

                    rawLine: line,

                    rawContent: optContent,

                    isExplicitCorrect: isCorrect

                });

                if (isCorrect) currentQ.correct_answer = fullOpt;

            }
        } else if (!inExplain && tfOptRegex.test(line)) {
            // 2. DẠNG ĐÚNG / SAI KHI PHƯƠNG ÁN LÀ CHỮ THƯỜNG a), b), c), d)
            if (currentQ && currentQ.options && currentQ.options.some(opt => mcqOptRegex.test(opt))) {
                const lastIdx = currentQ.options.length - 1;
                currentQ.options[lastIdx] += "<br>" + line;
                continue;
            }
            if (!currentQ) {
                currentQ = { type: 'true_false', group_title: sharedContext.trim(), question: '', options: [], correct_answer: {}, explain: '' };
                sharedContext = "";
            }
            currentQ.type = 'true_false';
            if (typeof currentQ.correct_answer !== 'object' || currentQ.correct_answer === null) {
                currentQ.correct_answer = {};
            }
            const match = line.match(tfOptRegex);
            const charRaw = match[1].trim().toLowerCase();
            const char = charRaw.replace('*', '').trim();
            
            // Nhận diện đánh dấu Đúng/Sai theo chuẩn HocNhanhTN (gạch chân, *, màu xanh lá #059669, thẻ <MARK>, tick)
            const isLeadingStar = charRaw.includes('*') || /^\s*(?:<[^>]+>\s*)*[\(\[]?\s*\*\s*[a-d]/.test(line);
            const isGreenColor = /color\s*:\s*(?:#059669|#16a34a|rgb\(\s*5\s*,\s*150\s*,\s*105\s*\))/i.test(line);
            const isUnderlined = /<\/?u>/i.test(line);
            const isMarked = /<\/?MARK>/i.test(line);
            const hasCorrectTag = /\[(ĐÚNG|DUNG|Đ|TRUE|T)\]|\((Đúng|Dung|Đ|True|T)\)|[✓✔☑]/i.test(line);
            const hasFalseTag = /\[(SAI|S|FALSE|F)\]|\((Sai|S|False|F)\)|[✗✘]/i.test(line);
            
            let isTrue = isLeadingStar || isGreenColor || isUnderlined || isMarked || hasCorrectTag;
            if (hasFalseTag) isTrue = false;

            // Nhận diện nhãn Đúng/Sai ở cuối dòng chuẩn xác (tuyệt đối không nhận nhầm đơn vị giây 's' hay ký hiệu 'd', 'D', 'S')
            const trailingTf = matchTrailingTf(line);
            if (trailingTf && !isLeadingStar) {
                isTrue = trailingTf.isTrue;
            }
            const hasExplicitTfMark = isLeadingStar || isGreenColor || isUnderlined || isMarked || hasCorrectTag || hasFalseTag || Boolean(trailingTf);

            // Làm sạch nội dung phương án và giữ lại nhãn ma trận HocNhanhTN nếu có
            let optContent = cleanEditorClosingTags(line.replace(/\[(ĐÚNG|DUNG|SAI|Đ|S|TRUE|FALSE|T|F)\]|\((Đúng|Dung|Sai|Đ|S|True|False|T|F)\)|[✓✔☑✗✘]/gi, '').trim());
            let azotaTag = "";
            const mTag = optContent.match(/^\s*(?:<MARK>\s*|<u>\s*)*(\[\s*\d*\s*\,?\s*(?:NB|TH|VD|VDC)\s*\])\s*(?:<\/MARK>\s*|<\/u>\s*)*/i);
            if (mTag) {
                azotaTag = mTag[1].trim();
                optContent = optContent.substring(mTag[0].length).trim();
            }
            optContent = optContent.replace(tfOptRegex, '').trim();
            if (!azotaTag) {
                const mTagPost = optContent.match(/^\s*(\[\s*\d*\s*\,?\s*(?:NB|TH|VD|VDC)\s*\])\s*(.*)/i);
                if (mTagPost) {
                    azotaTag = mTagPost[1].trim();
                    optContent = mTagPost[2].trim();
                }
            }
            optContent = cleanEditorClosingTags(optContent.replace(/<\/?(?:MARK|u)>/gi, '').replace(/^\*+\s*/g, '').trim());

            if (trailingTf) {
                optContent = optContent.replace(/(?:[\s\t\xa0]+|(?<=[;\.\:\?!]))(?:\[(?:ĐÚNG|DUNG|SAI|Đ|S|TRUE|FALSE|T|F)\]|\((?:Đúng|Dung|Sai|Đ|S|True|False|T|F)\)|Đúng|Sai|True|False)\s*$/i, '').trim();
                optContent = optContent.replace(/(?:[\t\xa0]+|[\:\-–—]\s*)([ĐS])\s*$/, '').trim();
            }
            if (azotaTag) {
                optContent = `${azotaTag} ${optContent}`.trim();
            }

            const fullOpt = `${char}) ${optContent}`;
            currentQ.options.push(fullOpt);
            currentQ._tfExplicitMarks = currentQ._tfExplicitMarks || {};
            if (hasExplicitTfMark) {
                currentQ._tfExplicitMarks[char] = isTrue;
            }
        } else if (!inExplain && currentQ && currentQ.type === 'true_false' && currentQ.options && currentQ.options.length >= 2 && matchTf4Sequence(trimmed)) {
            // Chuỗi 4 chữ Đ/S từ bảng đáp án ngang HocNhanhTN (chỉ nhận sau khi đã có các phương án a, b, c, d)
            const seqDict = matchTf4Sequence(trimmed);
            if (seqDict) {
                Object.assign(currentQ.correct_answer, seqDict);
                currentQ._tfExplicitMarks = currentQ._tfExplicitMarks || {};
                Object.assign(currentQ._tfExplicitMarks, seqDict);
            }
        } else if (!inExplain && shortAnsRegex.test(line)) {
            if (currentQ) {
                const ansMatch = line.match(shortAnsRegex);
                const ansContent = cleanEditorClosingTags((ansMatch[1] || "").trim());

                const mcqOptsCount = (currentQ.options || []).filter(opt => mcqOptRegex.test(opt)).length;
                const tfOptsCount = (currentQ.options || []).filter(opt => tfOptRegex.test(opt)).length;

                const isTfAns = /(?:[a-d][\.\:\)\/\-\s]*(?:Đ|S|Đúng|Sai)|(?:Đ|S|Đúng|Sai)\s*[\,\;\-]\s*(?:Đ|S|Đúng|Sai))/i.test(ansContent)
                    || ((ansContent.match(/(?<![a-zA-ZÀ-ỹ])(Đ|S|Đúng|Sai)(?![a-zA-ZÀ-ỹ])/gi) || []).length >= 3);

                if (mcqOptsCount >= 2 || (currentQ.type === 'mcq' && currentQ.options.length >= 2)) {
                    // ƯU TIÊN TUYỆT ĐỐI CHO MCQ: KHÔNG BAO GIỜ CHUYỂN SANG ĐÚNG/SAI HAY TRẢ LỜI NGẮN
                    currentQ.type = 'mcq';
                    const letterM = ansContent.match(/(?:^|[\s\:\.\(\[\,])([A-F])(?:[\.\:\)\s\-\]\,]|$)/i);
                    if (letterM) {
                        const targetLetter = letterM[1].toUpperCase();
                        const matchedOpt = currentQ.options.find(opt => opt.trim().toUpperCase().startsWith(targetLetter + '.') || opt.trim().toUpperCase().startsWith(targetLetter + ')'));
                        if (matchedOpt) {
                            currentQ.correct_answer = matchedOpt;
                        }
                    } else {
                        const matchedOpt = currentQ.options.find(opt => opt.toLowerCase().includes(ansContent.toLowerCase()));
                        if (matchedOpt) {
                            currentQ.correct_answer = matchedOpt;
                        }
                    }
                } else if (isTfAns || tfOptsCount >= 2 || currentQ.type === 'true_false') {
                    currentQ.type = 'true_false';
                    const tfDict = (typeof currentQ.correct_answer === 'object' && currentQ.correct_answer !== null) ? currentQ.correct_answer : {};
                    ['a', 'b', 'c', 'd'].forEach(k => {
                        const m = ansContent.match(new RegExp("(?:^|[\\s,;\\(\\[])" + k + "[\\.\\:\\-\\)\\s=]*([^\\s,;\\/]+)", "i"));
                        if (m) {
                            const v = m[1].toLowerCase();
                            tfDict[k] = ['đ', 'đúng', 'dung', 'true', 't', '1'].includes(v);
                        }
                    });
                    const seq = ansContent.match(/(?<![a-zA-ZÀ-ỹ])(Đ|S|Đúng|Sai|True|False)(?![a-zA-ZÀ-ỹ])/gi);
                    if (seq && seq.length === 4) {
                        ['a', 'b', 'c', 'd'].forEach((k, idx) => {
                            tfDict[k] = ['đ', 'đúng', 'true'].includes(seq[idx].toLowerCase());
                        });
                    }
                    currentQ.correct_answer = tfDict;
                    currentQ._tfExplicitMarks = currentQ._tfExplicitMarks || {};
                    Object.assign(currentQ._tfExplicitMarks, tfDict);
                } else if (currentQ.type === 'essay') {
                    currentQ.correct_answer = ansContent;
                } else {
                    currentQ.type = 'short_answer';
                    currentQ.options = [];
                    const strippedAns = ansContent.replace(/<[^>]+>/g, '');
                    currentQ.correct_answer = (typeof unescapeHtmlEntities === 'function'
                        ? unescapeHtmlEntities(strippedAns)
                        : strippedAns
                            .replace(/&lt;/gi, '<')
                            .replace(/&gt;/gi, '>')
                            .replace(/&quot;/gi, '"')
                            .replace(/&#0?39;/gi, "'")
                            .replace(/&nbsp;/gi, ' ')
                            .replace(/&amp;/gi, '&')
                    ).trim();
                }
            }
        } else if (!inExplain && essayAnsRegex.test(line)) {
            if (currentQ) {
                const ansMatch = line.match(essayAnsRegex);
                const ansContent = cleanEditorClosingTags((ansMatch[1] || "").trim());
                currentQ.type = 'essay';
                currentQ.options = [];
                currentQ.correct_answer = ansContent;
            }
        } else if (explainRegex.test(line)) {
            inExplain = true;
            if (currentQ) {
                const expMatch = line.match(explainRegex);
                const expContent = cleanEditorClosingTags((expMatch[1] || "").trim());
                currentQ.explain = (currentQ.explain ? currentQ.explain + "<br>" : "") + expContent;
            }
        } else if (isGroupHeaderLine(line, i)) {
            inExplain = false;
            const grpContent = cleanEditorClosingTags(line.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
            currentSectionHeader = grpContent;
            sharedContext = grpContent;
        } else {
            const isInsideMathOrTable = (textToCheck) => {
                if (line.trim().startsWith('|') || (line.trim().endsWith('|') && line.includes('|'))) return true;
                if (textToCheck) {
                    let openTbl = (textToCheck.match(/<table\b/gi) || []).length;
                    let closeTbl = (textToCheck.match(/<\/table>/gi) || []).length;
                    if (openTbl > closeTbl) return true;
                    let lastLine = textToCheck.split(/\r?\n|<br\s*\/?>/i).pop().trim();
                    if (lastLine.startsWith('|')) return true;
                }
                if (line.includes('<table') || line.includes('</table>') || line.includes('<tr>') || line.includes('</tr>') || line.includes('<td>') || line.includes('<th>') || line.includes('<tbody>') || line.includes('<thead>')) return true;
                return isLineInsideMath(textToCheck);
            };

            if (currentQ && currentQ.explain) {
                const sep = isInsideMathOrTable(currentQ.explain) ? "\n" : "<br>";
                currentQ.explain += sep + line;
            } else if (currentQ && currentQ.options.length > 0) {
                const lastIdx = currentQ.options.length - 1;
                const sep = isInsideMathOrTable(currentQ.options[lastIdx]) ? "\n" : "<br>";
                currentQ.options[lastIdx] += sep + line;
            } else if (currentQ) {
                const sep = isInsideMathOrTable(currentQ.question) ? "\n" : "<br>";
                currentQ.question += (currentQ.question ? sep : "") + line;
            } else {
                sharedContext += (sharedContext ? "<br>" : "") + line;
            }
        }
    }
    if (currentQ) data.push(currentQ);
    
    // Chuẩn hóa loại câu hỏi và đáp án mặc định
    data.forEach((q, qIndex) => {
        // Cứu hộ câu hỏi Đúng / Sai không có nhãn a), b), c), d) nhưng các dòng kết thúc bằng Đ hoặc S
        if ((!q.options || q.options.length === 0) && q.question) {
            const rawLines = q.question.split(/<br\s*\/?>|\n/).map(l => l.trim()).filter(l => l);
            if (rawLines.length >= 3) {
                const tfIndices = [];
                rawLines.forEach((l, idx) => {
                    if (matchTrailingTf(l)) tfIndices.push(idx);
                });
                if (tfIndices.length >= 2) {
                    const firstIdx = tfIndices[0];
                    const stemLines = rawLines.slice(0, firstIdx);
                    const optLines = rawLines.slice(firstIdx);
                    const newOpts = [];
                    const tfDict = {};
                    let charCode = 97; // 'a'
                    optLines.forEach(l => {
                        const mTrailing = matchTrailingTf(l);
                        if (mTrailing) {
                            const char = String.fromCharCode(charCode);
                            const isTrue = mTrailing.isTrue;
                            const content = l.slice(0, l.lastIndexOf(mTrailing.raw)).trim();
                            newOpts.push(`${char}) ${content}`);
                            tfDict[char] = isTrue;
                            charCode++;
                        } else {
                            if (newOpts.length > 0) {
                                newOpts[newOpts.length - 1] += ' ' + l;
                            } else {
                                stemLines.push(l);
                            }
                        }
                    });
                    if (newOpts.length >= 2) {
                        q.question = stemLines.join('<br>');
                        q.options = newOpts;
                        q.correct_answer = tfDict;
                        q.type = 'true_false';
                    }
                }
            }
        }

        const realType = getRealQuestionType(q);
        q.type = realType;
        if (realType === 'mcq') {
            // Đánh giá đáp án đúng theo tương quan tín hiệu giữa các phương án
            if (q._rawOptions && q._rawOptions.length > 0) {
                const explicitOpts = q._rawOptions.filter(o => 
                    o.char.includes('*') || o.rawLine.includes('*') || /<\/?MARK>/i.test(o.rawLine) || /[✓✔☑]/.test(o.rawLine) || /\[(ĐÚNG|DUNG|Đ|TRUE|T)\]/i.test(o.rawLine)
                );
                const uPrefixOpts = q._rawOptions.filter(o => 
                    /^\s*(?:<[^>]+>\s*)*<u>\s*\*?[A-D][\.\:\)]/i.test(o.rawLine) || /^\s*\*?[A-D][\.\:\)]\s*<u>/i.test(o.rawLine)
                );
                const uAnyOpts = q._rawOptions.filter(o => /<\/?u>/i.test(o.rawLine));

                if (explicitOpts.length === 1) {
                    q.correct_answer = explicitOpts[0].fullOpt;
                } else if (explicitOpts.length === 0 && uPrefixOpts.length === 1) {
                    q.correct_answer = uPrefixOpts[0].fullOpt;
                } else if (explicitOpts.length === 0 && uPrefixOpts.length === 0 && uAnyOpts.length === 1) {
                    q.correct_answer = uAnyOpts[0].fullOpt;
                } else if (explicitOpts.length === 0 && uAnyOpts.length > 1) {
                    q.correct_answer = null;
                }
            }

            if (!q.correct_answer || typeof q.correct_answer === 'object') {

                const hasBoldText = (str) => {

                    if (!str) return false;

                    const clean = str.replace(/<(?:b|strong)\b[^>]*>\s*<\/(?:b|strong)>/gi, '').replace(/\*\*\s*\*\*/g, '');

                    const htmlBold = /<(?:b|strong)\b[^>]*>(?:(?!<\/(?:b|strong)>)[\s\S])*\S(?:(?!<\/(?:b|strong)>)[\s\S])*<\/(?:b|strong)>/i.test(clean);

                    const unclosedBold = /<(?:b|strong)\b[^>]*>[^<]*\S/i.test(clean);

                    const mdBold = /\*\*[^*]+\*\*/.test(clean);

                    return htmlBold || unclosedBold || mdBold;

                };

                const contentBoldOpts = [];

                const totalBoldOpts = [];

                (q._rawOptions || []).forEach(item => {

                    if (hasBoldText(item.rawContent)) {

                        contentBoldOpts.push(item.fullOpt);

                    }

                    if (hasBoldText(item.rawLine)) {

                        totalBoldOpts.push(item.fullOpt);

                    }

                });

                if (contentBoldOpts.length === 1) {

                    q.correct_answer = contentBoldOpts[0];

                } else if (contentBoldOpts.length === 0 && totalBoldOpts.length === 1) {

                    q.correct_answer = totalBoldOpts[0];

                } else {

                    q.correct_answer = "";

                }

            }

            // Làm sạch thẻ in đậm (<b>, <strong>, **) khỏi options và correct_answer

            if (q.options && q.options.length > 0) {

                q.options = q.options.map(opt => {

                    return opt.replace(/<\/?(?:b|strong)\b[^>]*>/gi, '').replace(/\*\*/g, '').trim();

                });

                if (typeof q.correct_answer === 'string') {

                    q.correct_answer = q.correct_answer.replace(/<\/?(?:b|strong)\b[^>]*>/gi, '').replace(/\*\*/g, '').trim();

                }

            }

            delete q._rawOptions;

                } else if (realType === 'true_false') {
            const explicitMarks = q._tfExplicitMarks || {};
            const explicitKeys = Object.keys(explicitMarks);
            if (explicitKeys.length > 0) {
                if (explicitKeys.some(k => explicitMarks[k] === true)) {
                    const tfDict = {};
                    const parsedChars = (q.options || []).map((opt, oIdx) => {
                        const mChar = String(opt || '').trim().match(/^\*?\s*([a-d])[\)\.\:\-\]\/]/i);
                        return mChar ? mChar[1].toLowerCase() : String.fromCharCode(97 + oIdx);
                    });
                    const charsToFill = parsedChars.length > 0 ? parsedChars : ['a', 'b', 'c', 'd'];
                    charsToFill.forEach(ch => {
                        tfDict[ch] = explicitMarks[ch] === true;
                    });
                    q.correct_answer = tfDict;
                } else {
                    q.correct_answer = { ...explicitMarks };
                }
            } else if (typeof q.correct_answer === 'object' && q.correct_answer !== null && Object.keys(q.correct_answer).length > 0) {
                // Giữ nguyên đáp án từ nhận diện đặc biệt (VD: bảng đáp án hoặc cứu hộ nhãn Đ/S ở cuối dòng)
            } else if (
                existingData
                && existingData[qIndex]
                && existingData[qIndex].type === 'true_false'
                && typeof existingData[qIndex].correct_answer === 'object'
                && existingData[qIndex].correct_answer !== null
                && Object.keys(existingData[qIndex].correct_answer).length > 0
                && Object.values(existingData[qIndex].correct_answer).every(v => v === false)
            ) {
                // Bảo toàn đáp án khi giáo viên bấm chọn toàn bộ là Sai trên giao diện xem trước
                q.correct_answer = { ...existingData[qIndex].correct_answer };
            } else {
                q.correct_answer = {};
            }
            delete q._tfExplicitMarks;
        } else if (realType === 'short_answer') {
            q.options = [];
            if (!q.correct_answer) q.correct_answer = "";
        }
    });
    return data;
}

function updateSyntaxHighlight() {
    // Đã loại bỏ do chuyển sang giao diện WYSIWYG
}

// Hàm chuyển đổi bảng Markdown (| ... | ... |) thành bảng HTML chuyên nghiệp
function renderMarkdownTables(text) {
    if (!text || typeof text !== 'string' || text.indexOf('|') === -1) return text;
    let textNorm = text.replace(/\\n/g, '\n').replace(/<br\s*\/?>/gi, '\n');
    let lines = textNorm.split('\n');
    let result = [];
    let tableLines = [];
    let inTable = false;

    function processTable(tbl) {
        let validRows = tbl.map(l => l.trim()).filter(l => l.includes('|'));
        if (validRows.length < 2) return tbl.join('<br>');
        let rowsData = [];
        let hasSeparator = false;
        for (let r of validRows) {
            let cleaned = r.replace(/^\|/, '').replace(/\|$/, '');
            let cells = cleaned.split('|').map(c => c.trim());
            let isSep = cells.length > 0 && cells.every(c => /^:?-+:?$/.test(c));
            if (isSep) { hasSeparator = true; continue; }
            rowsData.push(cells);
        }
        if (rowsData.length === 0) return tbl.join('<br>');
        let maxCols = Math.max(...rowsData.map(r => r.length));
        let html = '<div class="quiz-table-wrapper" style="overflow-x: auto; margin: 12px 0; display: block;"><table class="quiz-content-table" style="margin: 0 auto; border-collapse: collapse; border: 1.5px solid #cbd5e1; border-radius: 6px; background: #fff; text-align: center;">';
        let startIdx = 0;
        if (hasSeparator && rowsData.length > 0) {
            html += '<thead><tr>';
            for (let c of rowsData[0]) {
                html += '<th style="border: 1px solid #cbd5e1; padding: 6px 14px; background: #f8fafc; font-weight: 600; text-align: center;">' + c + '</th>';
            }
            for (let i = rowsData[0].length; i < maxCols; i++) {
                html += '<th style="border: 1px solid #cbd5e1; padding: 6px 14px; background: #f8fafc;"></th>';
            }
            html += '</tr></thead>';
            startIdx = 1;
        }
        html += '<tbody>';
        for (let i = startIdx; i < rowsData.length; i++) {
            let row = rowsData[i];
            html += '<tr>';
            for (let c of row) {
                html += '<td style="border: 1px solid #cbd5e1; padding: 6px 14px; text-align: center;">' + c + '</td>';
            }
            for (let j = row.length; j < maxCols; j++) {
                html += '<td style="border: 1px solid #cbd5e1; padding: 6px 14px;"></td>';
            }
            html += '</tr>';
        }
        html += '</tbody></table></div>';
        return html;
    }

    for (let line of lines) {
        let stripped = line.trim();
        if (stripped.startsWith('|') || (stripped.endsWith('|') && stripped.includes('|'))) {
            tableLines.push(stripped);
            inTable = true;
        } else {
            if (inTable) {
                result.push(processTable(tableLines));
                tableLines = [];
                inTable = false;
            }
            result.push(line);
        }
    }
    if (inTable) result.push(processTable(tableLines));
    return result.join('\n');
}

const UNICODE_SUB_MAP = {
    '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4',
    '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9',
    '₊': '+', '₋': '-', 'ₐ': 'a', 'ₑ': 'e', 'ₒ': 'o',
    'ₓ': 'x', 'ₕ': 'h', 'ₖ': 'k', 'ₗ': 'l', 'ₘ': 'm',
    'ₙ': 'n', 'ₚ': 'p', 'ₛ': 's', 'ₜ': 't'
};
const UNICODE_SUP_MAP = {
    '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4',
    '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9',
    '⁺': '+', '⁻': '-'
};

const HNTN_CHEM_ELEMENTS = 'He|Li|Be|Ne|Na|Mg|Al|Si|Cl|Ar|Ca|Sc|Ti|Cr|Mn|Fe|Co|Ni|Cu|Zn|Ga|Ge|As|Se|Br|Kr|Rb|Sr|Zr|Nb|Mo|Tc|Ru|Rh|Pd|Ag|Cd|In|Sn|Sb|Te|Xe|Cs|Ba|Pt|Au|Hg|Pb|Bi|H|B|C|N|O|F|P|S|K|I|U|V|Y|W';
const HNTN_CHEM_FORMULA_REGEX = new RegExp('(^|[^a-zA-Z\\u00C0-\\u1EF90-9_])((?:\\((?:' + HNTN_CHEM_ELEMENTS + '|\\d+)+\\)\\d*|(?:' + HNTN_CHEM_ELEMENTS + ')\\d*)*(?:(?:' + HNTN_CHEM_ELEMENTS + ')\\d+|\\)\\d+)(?:(?:' + HNTN_CHEM_ELEMENTS + ')\\d*|\\\\)*)(?![a-zA-Z\\u00C0-\\u1EF9])', 'g');
const HNTN_UNITS_REGEX = /(?:^|[^a-zA-Z\u00C0-\u1EF90-9_])\d+(?:[.,]\d+)?\s*(?:[%‰]|M\b|mol(?:\/[Ll])?\b|gam\b|kg\b|mg\b|g(?:\/(?:mL|ml|cm3))?\b|mL\b|ml\b|l\b|lít\b|lit\b|atm\b|bar\b|mmHg\b|torr\b|ppm\b|ppb\b|V\b|W\b|J\b|kJ\b|cal\b|kcal\b|[°℃]|oC\b|độ\b)/g;
const HNTN_CHEM_REPLACE_REGEX = new RegExp('(?:(' + HNTN_CHEM_ELEMENTS + ')|(\\)))\\s*(\\d+)', 'g');

function formatSubscriptsAndFormulas(text, convertNewlines = false) {
    if (!text || typeof text !== 'string') return text;
    const placeholders = [];
    let safe = escapeUnknownHtmlTags(text);
    // Bảo vệ khối mã nguồn <code>...</code> và <pre>...</pre> trước khi xử lý LaTeX / bảng / hóa học / chỉ số
    safe = safe.replace(/<(code|pre)\b[^>]*>[\s\S]*?<\/\1>/gi, (m) => {
        placeholders.push(m);
        return `XYZPH${placeholders.length - 1}XYZ`;
    });
    // Bảo vệ thẻ HTML dạng entity (vd: &lt;H1&gt;, &lt;div id="x1"&gt;, &lt;img src="a_1.png"&gt;) để không bị chuyển thành chỉ số dưới
    safe = safe.replace(/&lt;\/?(?:!--|!DOCTYPE|[a-zA-Z][a-zA-Z0-9:-]*)(?:\s(?:(?!&lt;|&gt;)[^\r\n])*?)?\/?&gt;/g, (m) => {
        placeholders.push(m);
        return `XYZPH${placeholders.length - 1}XYZ`;
    });
    safe = safe.replace(/(\{\{HNTN_IMG_\d+\}\}|\[IMG_\d+\]|\[HÌNH_ẢNH_\d+\])/g, (m) => {
        placeholders.push(m);
        return `XYZPH${placeholders.length - 1}XYZ`;
    });
    safe = safe.replace(/(\\\[[\s\S]*?\\\]|\\\(.*?\\\)|\$\$[\s\S]*?\$\$|\$[^\$]+?\$|\\begin\{(?:array|matrix|pmatrix|bmatrix|cases|aligned|align\*?)\}[\s\S]*?\\end\{(?:array|matrix|pmatrix|bmatrix|cases|aligned|align\*?)\})/gi, (m) => {
        placeholders.push(m);
        return `XYZPH${placeholders.length - 1}XYZ`;
    });
    // Chuyển đổi bảng Markdown sang bảng HTML có cấu trúc
    safe = renderMarkdownTables(safe);
    safe = safe.replace(/(<table\b[\s\S]*?<\/table>|<(?![\/]?(?:sub|sup)\b)[^>]+>)/gi, (m) => {
        placeholders.push(m);
        return `XYZPH${placeholders.length - 1}XYZ`;
    });

    // Bảo vệ đại lượng đo lường: nồng độ %, nồng độ mol, đơn vị đo (tránh nhầm số phần trăm thành chỉ số dưới hóa học, ví dụ: NaOH 30% -> không thành NaOH30)
    safe = safe.replace(HNTN_UNITS_REGEX, (full) => {
        const m = full.match(/^([^a-zA-Z\u00C0-\u1EF90-9_])(.*)$/);
        if (m) {
            placeholders.push(m[2]);
            return m[1] + `XYZPH${placeholders.length - 1}XYZ`;
        }
        placeholders.push(full);
        return `XYZPH${placeholders.length - 1}XYZ`;
    });

    // 1. Chuyển đổi chỉ số dưới / chỉ số trên Unicode sang <sub> / <sup>
    safe = safe.replace(/[₀₁₂₃₄₅₆₇₈₉₊₋ₐₑₒₓₕₖₗₘₙₚₛₜ]+/g, m => '<sub>' + m.split('').map(c => UNICODE_SUB_MAP[c] || c).join('') + '</sub>');
    safe = safe.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]+/g, m => '<sup>' + m.split('').map(c => UNICODE_SUP_MAP[c] || c).join('') + '</sup>');

    // 2. Thu gọn khoảng trắng rời rạc trong công thức hóa học: (C 17 H 35 COO) 3 C 3 H 5 -> (C17H35COO)3C3H5
    safe = safe.replace(new RegExp('\\((?=[^)]*[A-Za-z])((?:' + HNTN_CHEM_ELEMENTS + '|\\d+|\\s)+)\\)(?=\\s*\\d)', 'g'), (m, inner) => {
        return '(' + inner.replace(new RegExp('((?:' + HNTN_CHEM_ELEMENTS + '))\\s+(\\d+)', 'g'), '$1$2').replace(/\s+/g, '') + ')';
    });
    safe = safe.replace(/\)\s+(\d+)/g, ')$1');
    safe = safe.replace(new RegExp('(^|[^a-zA-Z\\u00C0-\\u1EF90-9_])((?:' + HNTN_CHEM_ELEMENTS + ')+)\\s+(\\d+)(?![a-zA-Z\\u00C0-\\u1EF9])', 'g'), '$1$2$3');
    safe = safe.replace(new RegExp('(\\)\\d+)\\s+((?:' + HNTN_CHEM_ELEMENTS + '))(?![a-z\\u00C0-\\u1EF9])', 'g'), '$1$2');
    safe = safe.replace(new RegExp('(^|[^a-zA-Z\\u00C0-\\u1EF90-9_])((?:' + HNTN_CHEM_ELEMENTS + ')\\d+)\\s+((?:' + HNTN_CHEM_ELEMENTS + ')\\d*)(?![a-z\\u00C0-\\u1EF9])', 'g'), '$1$2$3');
    safe = safe.replace(new RegExp('(^|[^a-zA-Z\\u00C0-\\u1EF90-9_])((?:' + HNTN_CHEM_ELEMENTS + ')\\d+)\\s+(\\((?:' + HNTN_CHEM_ELEMENTS + '|\\d+)+\\)\\d*)', 'g'), '$1$2$3');
    safe = safe.replace(new RegExp('(^|[^a-zA-Z\\u00C0-\\u1EF90-9_])((?:' + HNTN_CHEM_ELEMENTS + '))\\s+((?:' + HNTN_CHEM_ELEMENTS + ')\\d+)(?![a-z\\u00C0-\\u1EF9])', 'g'), '$1$2$3');

    // 3. Chỉ số dưới dạng _{...} và _số thành <sub>
    safe = safe.replace(/([A-Za-z0-9\)\>\]])\s*_\s*\{([^}]+)\}/g, '$1<sub>$2</sub>');
    safe = safe.replace(/([A-Za-z0-9\)\>\]])\s*_\s*([0-9]+)/g, '$1<sub>$2</sub>');
    safe = safe.replace(/(^|[^a-zA-Z\u00C0-\u1EF90-9_])([A-Z][a-z]?|[uvxyzmkn])\s*_\s*([a-z0-9]+)/g, '$1$2<sub>$3</sub>');
    safe = safe.replace(/([A-Za-z0-9\)\>\]])\s*\^\s*\{([^}]+)\}/g, '$1<sup>$2</sup>');
    safe = safe.replace(/([A-Za-z0-9\)\>\]])\s*\^\s*([0-9\+\-]+)/g, '$1<sup>$2</sup>');

    // 4. Nhận diện công thức hóa học dạng số thường (H2SO4, Fe2O3, CO2, H2O, (C17H35COO)3C3H5)
    safe = safe.replace(HNTN_CHEM_FORMULA_REGEX, (full, pfx, tok) => {
        if (tok.includes('<sub>') || tok.includes('<sup>')) return full;
        return (pfx || '') + tok.replace(HNTN_CHEM_REPLACE_REGEX, (m, el, par, num) => (el || par) + '<sub>' + num + '</sub>');
    });

    // 5. Biến số toán/lý và đơn vị (tránh nhầm chữ tiếng Việt như 'Câu 4')
    safe = safe.replace(/(^|[^a-zA-Z\u00C0-\u1EF90-9_])([xyz])\s*([1-9])(?![a-zA-Z\u00C0-\u1EF90-9])/g, '$1$2<sub>$3</sub>');
    safe = safe.replace(/(^|[^a-zA-Z\u00C0-\u1EF90-9_])([uS])\s*([1-9]|n)(?![a-zA-Z\u00C0-\u1EF90-9])/g, '$1$2<sub>$3</sub>');
    safe = safe.replace(/(^|[^a-zA-Z\u00C0-\u1EF90-9_])(v)\s*(0)(?![a-zA-Z\u00C0-\u1EF90-9])/g, '$1$2<sub>$3</sub>');
    safe = safe.replace(/\b(cm|dm|mm|m|km)\s*([23])\b/g, '$1<sup>$2</sup>');

    // 6. Xóa khoảng trắng thừa trong và xung quanh sub/sup
    safe = safe.replace(/<sub>\s*([^<]+?)\s*<\/sub>/gi, '<sub>$1</sub>');
    safe = safe.replace(/<sup>\s*([^<]+?)\s*<\/sup>/gi, '<sup>$1</sup>');
    safe = safe.replace(/([A-Za-z\)\>\]])\s+<sub>/gi, '$1<sub>');
    safe = safe.replace(/([A-Za-z\)\>\]])\s+<sup>/gi, '$1<sup>');
    safe = safe.replace(/<\/sub>\s+([A-Z])(?!YZPH)/g, '</sub>$1');

    if (convertNewlines) {
        safe = safe.replace(/(?:\r\n|\r|\n|\\n)/g, '<br>');
    }

    for (let i = placeholders.length - 1; i >= 0; i--) {
        safe = safe.split(`XYZPH${i}XYZ`).join(placeholders[i]);
    }
    return safe;
}

// ----------------------------------------------------
// RENDER KHUNG XEM TRƯỚC (GIAO DIỆN HỌC SINH)
// ----------------------------------------------------
let activePreviewStatFilter = null;
let previewFilterOnlyMode = false;

function togglePreviewStatFilter(filterKey) {
    if (!filterKey || filterKey === 'all') {
        activePreviewStatFilter = null;
        previewFilterOnlyMode = false;
    } else if (activePreviewStatFilter === filterKey) {
        activePreviewStatFilter = null;
        previewFilterOnlyMode = false;
    } else {
        activePreviewStatFilter = filterKey;
    }
    renderPreviewAll();
}

function togglePreviewFilterOnlyMode() {
    if (!activePreviewStatFilter) return;
    previewFilterOnlyMode = !previewFilterOnlyMode;
    renderPreviewAll();
}

function jumpToPreviewFilteredQuestion(qIndex) {
    if (previewFilterOnlyMode && activePreviewStatFilter) {
        const targetEl = document.getElementById(`preview_q_${qIndex}`);
        if (targetEl && targetEl.style.display === 'none') {
            previewFilterOnlyMode = false;
            renderPreviewAll();
        }
    }
    if (typeof jumpToQuestionCard === 'function') {
        jumpToQuestionCard(qIndex);
    } else {
        const targetCard = document.getElementById(`preview_q_${qIndex}`);
        if (targetCard) {
            targetCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        scrollToQuestionInEditor(qIndex);
    }
}

function focusMissingAnswerQuestions() {
    activePreviewStatFilter = 'missing_answer';
    previewFilterOnlyMode = true;
    renderPreviewAll();
}

function toggleMissingAnswerOnlyFilter() {
    if (activePreviewStatFilter === 'missing_answer' && previewFilterOnlyMode) {
        activePreviewStatFilter = null;
        previewFilterOnlyMode = false;
    } else {
        activePreviewStatFilter = 'missing_answer';
        previewFilterOnlyMode = true;
    }
    renderPreviewAll();
}

window.togglePreviewStatFilter = togglePreviewStatFilter;
window.togglePreviewFilterOnlyMode = togglePreviewFilterOnlyMode;
window.jumpToPreviewFilteredQuestion = jumpToPreviewFilteredQuestion;
window.focusMissingAnswerQuestions = focusMissingAnswerQuestions;
window.toggleMissingAnswerOnlyFilter = toggleMissingAnswerOnlyFilter;

function renderPreviewAll() {
    const previewContent = document.getElementById('preview-content');
    if (!previewContent) return;
    const savedScrollTop = previewContent.scrollTop;
    previewContent.replaceChildren();
    
    if (currentData.length === 0) {
        activePreviewStatFilter = null;
        previewFilterOnlyMode = false;
        previewContent.innerHTML = "<p style='text-align: center; color: var(--studio-text-muted);'>Chưa có câu hỏi nào trong đề thi.</p>";
        return;
    }

    const audits = [];
    const lists = {
        mcq4: [],
        mcq3: [],
        mcq_other: [],
        true_false: [],
        short_answer: [],
        essay: [],
        missing_answer: [],
        anomaly: []
    };

    currentData.forEach((q, idx) => {
        const audit = analyzeQuestionAudit(q);
        audits.push(audit);
        if (audit.baseType === 'true_false') lists.true_false.push(idx);
        else if (audit.baseType === 'short_answer') lists.short_answer.push(idx);
        else if (audit.baseType === 'essay') lists.essay.push(idx);
        else {
            if (audit.optCount === 4) lists.mcq4.push(idx);
            else if (audit.optCount === 3) lists.mcq3.push(idx);
            else lists.mcq_other.push(idx);
        }
        if (audit.hasMissingAnswer) {
            lists.missing_answer.push(idx);
        }
        if (audit.isAbnormal) {
            lists.anomaly.push(idx);
        }
    });

    if (activePreviewStatFilter && (!lists[activePreviewStatFilter] || lists[activePreviewStatFilter].length === 0)) {
        activePreviewStatFilter = null;
        previewFilterOnlyMode = false;
    }

    const filterMeta = {
        mcq4: { label: 'Trắc nghiệm (4 ĐA)', count: lists.mcq4.length },
        mcq3: { label: 'Trắc nghiệm (3 ĐA)', count: lists.mcq3.length },
        mcq_other: { label: 'Trắc nghiệm khác', count: lists.mcq_other.length },
        true_false: { label: 'Đúng / sai', count: lists.true_false.length },
        short_answer: { label: 'Trả lời ngắn', count: lists.short_answer.length },
        essay: { label: 'Tự luận', count: lists.essay.length },
        missing_answer: { label: 'Chưa có đáp án', count: lists.missing_answer.length },
        anomaly: { label: 'Câu bất thường / cần kiểm tra', count: lists.anomaly.length }
    };

    const activeIndices = activePreviewStatFilter ? (lists[activePreviewStatFilter] || []) : null;
    const activeSet = activeIndices ? new Set(activeIndices) : null;

    const statsBox = document.createElement('div');
    statsBox.className = 'preview-structure-box';

    let pillsHtml = `
        <div class="preview-stat-pills-row">
            <span class="preview-structure-title"><i class="ri-list-check-2" style="color: #64748b;"></i> Cơ cấu đề</span>
            <span style="color: #cbd5e1;">|</span>
            <button type="button" class="preview-stat-pill ${!activePreviewStatFilter ? 'active' : ''}" onclick="togglePreviewStatFilter('all')" title="Hiển thị toàn bộ câu hỏi">
                Tổng: <b>${currentData.length}</b>
            </button>
            ${lists.mcq4.length > 0 ? `<button type="button" class="preview-stat-pill ${activePreviewStatFilter === 'mcq4' ? 'active' : ''}" onclick="togglePreviewStatFilter('mcq4')" title="Bấm để xem vị trí các câu trắc nghiệm 4 đáp án">Trắc nghiệm (4 ĐA): <b>${lists.mcq4.length}</b></button>` : ''}
            ${lists.mcq3.length > 0 ? `<button type="button" class="preview-stat-pill pill-warn ${activePreviewStatFilter === 'mcq3' ? 'active' : ''}" onclick="togglePreviewStatFilter('mcq3')" title="Bấm để định vị các câu trắc nghiệm 3 đáp án">Trắc nghiệm (3 ĐA): <b>${lists.mcq3.length}</b></button>` : ''}
            ${lists.mcq_other.length > 0 ? `<button type="button" class="preview-stat-pill pill-other ${activePreviewStatFilter === 'mcq_other' ? 'active' : ''}" onclick="togglePreviewStatFilter('mcq_other')" title="Bấm để định vị các câu trắc nghiệm khác (khác 3 hoặc 4 đáp án)">Trắc nghiệm khác: <b>${lists.mcq_other.length}</b></button>` : ''}
            ${lists.true_false.length > 0 ? `<button type="button" class="preview-stat-pill ${activePreviewStatFilter === 'true_false' ? 'active' : ''}" onclick="togglePreviewStatFilter('true_false')" title="Bấm để định vị các câu đúng / sai">Đúng / sai: <b>${lists.true_false.length}</b></button>` : ''}
            ${lists.short_answer.length > 0 ? `<button type="button" class="preview-stat-pill ${activePreviewStatFilter === 'short_answer' ? 'active' : ''}" onclick="togglePreviewStatFilter('short_answer')" title="Bấm để định vị các câu trả lời ngắn">Trả lời ngắn: <b>${lists.short_answer.length}</b></button>` : ''}
            ${lists.essay.length > 0 ? `<button type="button" class="preview-stat-pill ${activePreviewStatFilter === 'essay' ? 'active' : ''}" onclick="togglePreviewStatFilter('essay')" title="Bấm để định vị các câu tự luận">Tự luận: <b>${lists.essay.length}</b></button>` : ''}
            ${lists.missing_answer.length > 0 ? `<button type="button" class="preview-stat-pill pill-missing-answer ${activePreviewStatFilter === 'missing_answer' ? 'active' : ''}" onclick="togglePreviewStatFilter('missing_answer')" title="Lọc các câu chưa có đáp án"><span class="missing-status-dot"></span> Chưa có ĐA: <b>${lists.missing_answer.length}</b></button>` : ''}
            ${lists.anomaly.length > 0 ? `<button type="button" class="preview-stat-pill pill-anomaly ${activePreviewStatFilter === 'anomaly' ? 'active' : ''}" onclick="togglePreviewStatFilter('anomaly')" title="Bấm để định vị tất cả câu bất thường hoặc thiếu đáp án"><i class="ri-error-warning-line"></i> Bất thường: <b>${lists.anomaly.length}</b></button>` : ''}
        </div>
    `;

    let drawerHtml = '';
    if (activePreviewStatFilter && activeIndices && activeIndices.length > 0) {
        const meta = filterMeta[activePreviewStatFilter] || { label: '', count: activeIndices.length };
        const chipItems = activeIndices.map(idx => {
            const audit = audits[idx];
            let shortReason = '';
            if (activePreviewStatFilter === 'missing_answer') {
                shortReason = '';
            } else if (activePreviewStatFilter === 'anomaly' && audit.shortTags.length > 0) {
                shortReason = audit.shortTags.slice(0, 2).join(' · ');
            } else if ((activePreviewStatFilter === 'mcq_other' || activePreviewStatFilter === 'mcq3') && audit.baseType === 'mcq') {
                shortReason = `${audit.optCount} ĐA`;
            } else if (audit.shortTags.length > 0) {
                shortReason = audit.shortTags[0];
            }
            const tooltipText = audit.anomalies.length > 0
                ? `Câu ${idx + 1} (${audit.typeLabel}): ${audit.anomalies.join(' • ')}`
                : `Câu ${idx + 1} (${audit.typeLabel}) - bấm để nhảy tới vị trí`;
            const chipAlertClass = audit.isAbnormal ? 'is-abnormal' : (audit.isMcqOther ? 'is-other' : '');
            return { idx, audit, shortReason, tooltipText, chipAlertClass };
        });

        const anyChipHasTag = chipItems.some(c => Boolean(c.shortReason));
        const chipsHtml = chipItems.map(({ idx, audit, shortReason, tooltipText, chipAlertClass }) => {
            const statusDotHtml = (!shortReason && audit.hasMissingAnswer) ? '<span class="missing-status-dot"></span>' : '';
            return `<button type="button" class="preview-jump-chip ${chipAlertClass}" onclick="jumpToPreviewFilteredQuestion(${idx})" title="${escapeHtml(tooltipText)}">
                <span class="preview-jump-chip-label">${statusDotHtml}<span>Câu ${idx + 1}</span></span>
                ${shortReason ? `<span class="preview-jump-chip-tag">${escapeHtml(shortReason)}</span>` : ''}
            </button>`;
        }).join('');

        drawerHtml = `
            <div class="preview-jump-drawer" id="previewJumpDrawer">
                <div class="preview-jump-drawer-header">
                    <span class="preview-jump-drawer-title">
                        <b>${meta.label} · ${activeIndices.length} câu</b>
                        <span class="preview-jump-drawer-hint">Bấm vào số câu để nhảy tới vị trí</span>
                    </span>
                    <div class="preview-jump-drawer-actions">
                        <button type="button" class="preview-drawer-btn ${previewFilterOnlyMode ? 'active' : ''}" onclick="togglePreviewFilterOnlyMode()">
                            ${previewFilterOnlyMode ? 'Đang lọc • Hiện tất cả' : 'Chỉ hiện nhóm này'}
                        </button>
                        <button type="button" class="preview-drawer-btn" onclick="togglePreviewStatFilter('all')">Đóng</button>
                    </div>
                </div>
                <div class="preview-jump-chips-list${anyChipHasTag ? ' has-tags' : ''}">${chipsHtml}</div>
            </div>
        `;
    }

    statsBox.innerHTML = pillsHtml + drawerHtml;
    previewContent.appendChild(statsBox);

    if (lists.missing_answer.length > 0) {
        const checkableCount = Math.max(0, currentData.length - lists.essay.length);
        const answeredCount = Math.max(0, checkableCount - lists.missing_answer.length);
        const readyPct = checkableCount > 0 ? Math.round((answeredCount / checkableCount) * 100) : 0;
        const isOnlyMissing = activePreviewStatFilter === 'missing_answer' && previewFilterOnlyMode;
        const missingBanner = document.createElement('div');
        missingBanner.className = 'preview-missing-answer-banner';
        missingBanner.innerHTML = `
            <div class="preview-missing-banner-top">
                <div class="preview-missing-answer-banner-body">
                    <div class="preview-missing-answer-banner-title">
                        <span class="missing-status-dot is-lg"></span>
                        <span>${lists.missing_answer.length} câu chưa có đáp án, cần thêm ngay</span>
                    </div>
                    <div class="preview-missing-answer-banner-sub">
                        Hệ thống giữ trống đáp án cho câu chưa đánh dấu để tránh chấm sai. Hãy chọn hoặc nhập đáp án ngay bên dưới.
                    </div>
                </div>
                <div class="preview-missing-answer-banner-actions">
                    <button type="button" class="preview-missing-banner-btn is-primary" onclick="jumpToPreviewFilteredQuestion(${lists.missing_answer[0]})">
                        <span>Tới câu ${lists.missing_answer[0] + 1}</span>
                        <i class="ri-arrow-right-line"></i>
                    </button>
                    <button type="button" class="preview-missing-banner-btn ${isOnlyMissing ? 'is-active' : ''}" onclick="toggleMissingAnswerOnlyFilter()">
                        <i class="ri-filter-3-line"></i>
                        <span>${isOnlyMissing ? 'Hiện tất cả' : 'Lọc chưa có ĐA'}</span>
                    </button>
                </div>
            </div>
            <div class="preview-missing-progress-row">
                <div class="preview-missing-progress-track">
                    <div class="preview-missing-progress-fill" style="width: ${readyPct}%;"></div>
                </div>
                <span class="preview-missing-progress-meta">Đã có đáp án ${answeredCount}/${checkableCount}</span>
            </div>
        `;
        previewContent.appendChild(missingBanner);
    }

    currentData.forEach((q, qIndex) => {
        const audit = audits[qIndex];
        const prevBox = document.createElement('div');
        prevBox.className = 'question-box' + (audit.isAbnormal ? ' question-box-abnormal' : '') + (audit.hasMissingAnswer ? ' question-box-missing-answer' : '');
        prevBox.id = `preview_q_${qIndex}`;
        prevBox.style.marginBottom = '20px';
        prevBox.style.cursor = 'pointer';
        prevBox.title = 'Nhấn để cuộn đến mã Code của câu này';
        prevBox.onclick = () => scrollToQuestionInEditor(qIndex);

        if (previewFilterOnlyMode && activeSet && !activeSet.has(qIndex)) {
            prevBox.style.display = 'none';
        }
        
        let hasError = window.activeAIFeedbacks && window.activeAIFeedbacks[qIndex];
        if (hasError) {
            prevBox.style.borderColor = '#c084fc';
            prevBox.style.boxShadow = '0 4px 12px rgba(147, 51, 234, 0.1)';
        }

        let html = "";
        let groupTitleHtml = q.group_title ? `<div style="background: #fef9c3; padding: 8px 12px; border-radius: 8px; margin-bottom: 10px; font-size: 0.9rem; font-weight: 600; color: #854d0e;">${formatSubscriptsAndFormulas(q.group_title, true)}</div>` : '';
        let qClean = (q.question || '').replace(/^(?:(?:\[|\()?\s*(?:Câu|Bài|Question|Q)\s*\d+[\.\:\-\/\)]?\s*(?:\]|\))?|\d+[\.\:\)\/])\s*/i, '');
        let formattedQ = formatSubscriptsAndFormulas(qClean, true);
        
        let qType = audit.baseType;

        let typeSelectorHtml = `
            <span style="margin-left: auto; display: inline-flex; align-items: center;" onclick="event.stopPropagation();">
                <select class="hc-qtype-select" onchange="changeQuestionType(${qIndex}, this.value)" title="Đổi dạng câu hỏi">
                    <option value="mcq" ${qType === 'mcq' ? 'selected' : ''}>Trắc nghiệm</option>
                    <option value="true_false" ${qType === 'true_false' ? 'selected' : ''}>Đúng / sai</option>
                    <option value="short_answer" ${qType === 'short_answer' ? 'selected' : ''}>Trả lời ngắn</option>
                    <option value="essay" ${qType === 'essay' ? 'selected' : ''}>Tự luận</option>
                </select>
            </span>
        `;

        let aiSuggestedBadge = '';
        const isAIExplicitlyDisabled = sessionStorage.getItem('editor_use_ai') === 'false';
        if (q.is_ai_suggested && !isAIExplicitlyDisabled) {
            aiSuggestedBadge = `
                <span class="badge-ai-suggested" style="background: #fffbeb; color: #b45309; border: 1px solid #f59e0b; padding: 2px 8px; border-radius: 6px; font-size: 0.78rem; font-weight: 700; margin-left: 8px; display: inline-flex; align-items: center; gap: 4px;" title="${escapeHtml(q.ai_suggestion_note || 'AI đề xuất, cần giáo viên xác nhận')}">
                    <i class="ri-sparkling-fill" style="color: #d97706;"></i> AI đề xuất, cần giáo viên xác nhận
                    <button type="button" onclick="confirmAISuggestedAnswer(${qIndex}, event)" style="margin-left: 6px; background: #d97706; color: #fff; border: none; border-radius: 4px; padding: 1px 6px; font-size: 0.72rem; cursor: pointer; font-weight: 600;" title="Xác nhận đáp án này đúng và gỡ cảnh báo">Xác nhận</button>
                </span>
            `;
        }

        let anomalyBadgeHtml = '';
        if (audit.isAbnormal) {
            const badgeText = audit.shortTags.slice(0, 2).join(' · ') || 'Cần kiểm tra';
            const badgeTitle = audit.anomalies.join(' • ');
            anomalyBadgeHtml = `
                <span class="preview-anomaly-badge" title="${escapeHtml(badgeTitle)}" onclick="event.stopPropagation(); jumpToPreviewFilteredQuestion(${qIndex});">
                    <i class="ri-error-warning-fill"></i> ${escapeHtml(badgeText)}
                </span>
            `;
        }

        html += `${groupTitleHtml}<div class="question-title" style="font-size: 1.05rem; font-weight: 700; margin-bottom: 12px; line-height: 1.6; display: flex; align-items: center; flex-wrap: wrap; gap: 4px;"><span>Câu ${qIndex + 1}: ${formattedQ}</span> ${aiSuggestedBadge} ${anomalyBadgeHtml} ${typeSelectorHtml}</div>`;

        if (audit.hasMissingAnswer) {
            const formattedHint = escapeHtml(audit.missingAnswerHint || '').replace(/\*([A-Za-z])/g, '<kbd class="missing-keycap">*$1</kbd>').replace(/\*/g, '<kbd class="missing-keycap">*</kbd>');
            html += `
                <div class="missing-answer-alert-box" onclick="event.stopPropagation();">
                    <div class="missing-answer-alert-head">
                        <span class="missing-status-dot"></span>
                        <span>Câu này chưa có đáp án, cần thêm ngay</span>
                    </div>
                    ${formattedHint ? `<div class="missing-answer-alert-hint">${formattedHint}</div>` : ''}
                </div>
            `;
        }
        
        if (qType === 'true_false') {
            // Giao diện xem trước cho câu hỏi Đúng / Sai
            let tfMap = (typeof q.correct_answer === 'object' && q.correct_answer !== null) ? q.correct_answer : {};
            html += `<div style="display: flex; flex-direction: column; gap: 8px; margin-bottom: 10px;">`;
            (q.options || []).forEach((opt, oIndex) => {
                let charMatch = opt.match(/^[a-d]/);
                let char = charMatch ? charMatch[0].toLowerCase() : String.fromCharCode(97 + oIndex);
                let isTrue = tfMap[char] === true;
                let isFalse = tfMap[char] === false;
                let optClean = formatSubscriptsAndFormulas(opt.replace(/^[a-d][\.\:\)]\s*/, ''));
                html += `
                    <div style="display: flex; align-items: center; justify-content: space-between; padding: 8px 12px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px;">
                        <div style="display: flex; align-items: flex-start; gap: 8px; flex: 1;">
                            <span style="display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; background: #e2e8f0; color: #334155; font-weight: 700; border-radius: 6px; font-size: 0.85rem; flex-shrink: 0;">${char}</span>
                            <span style="font-size: 0.95rem; color: #1e293b;">${optClean}</span>
                        </div>
                        <div style="display: flex; gap: 6px; margin-left: 10px; flex-shrink: 0;">
                            <span style="padding: 2px 8px; border-radius: 6px; font-size: 0.8rem; font-weight: 700; border: 1px solid ${isTrue ? '#86efac' : '#cbd5e1'}; background: ${isTrue ? '#dcfce7' : '#ffffff'}; color: ${isTrue ? '#15803d' : '#94a3b8'}; cursor: pointer; transition: 0.2s;" onclick="changeTfAnswer(${qIndex}, '${char}', true); event.stopPropagation();" title="Chọn làm đáp án đúng">Đúng</span>
                            <span style="padding: 2px 8px; border-radius: 6px; font-size: 0.8rem; font-weight: 700; border: 1px solid ${isFalse ? '#fca5a5' : '#cbd5e1'}; background: ${isFalse ? '#fee2e2' : '#ffffff'}; color: ${isFalse ? '#b91c1c' : '#94a3b8'}; cursor: pointer; transition: 0.2s;" onclick="changeTfAnswer(${qIndex}, '${char}', false); event.stopPropagation();" title="Chọn làm đáp án sai">Sai</span>
                        </div>
                    </div>`;
            });
            html += `</div>`;
        } else if (qType === 'short_answer') {
            // Giao diện xem trước cho câu hỏi Trả lời ngắn
            let rawCa = (q.correct_answer !== undefined && q.correct_answer !== null) ? String(q.correct_answer).trim() : '';
            html += `
                <div class="preview-sa-row" onclick="event.stopPropagation();">
                    <span class="preview-sa-label"><i class="ri-edit-line"></i> Đáp án ngắn</span>
                    <input type="text" class="preview-sa-input ${audit.hasMissingAnswer ? 'is-missing' : ''}" value="${escapeHtml(rawCa)}" placeholder="Nhập đáp án ngắn" onclick="event.stopPropagation();" onkeydown="if(event.key==='Enter'){this.blur();}" onchange="changeShortAnswer(${qIndex}, this.value)">
                    <kbd class="preview-sa-kbd" title="Nhấn Enter để lưu">Enter</kbd>
                </div>`;
        } else if (qType === 'essay') {
            // Giao diện xem trước cho câu hỏi Tự luận
            let caVal = (q.correct_answer !== undefined && q.correct_answer !== null) ? String(q.correct_answer).trim() : '';
            html += `
                <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px 14px; margin-bottom: 10px;">
                    <div style="font-size: 0.82rem; font-weight: 600; color: #334155; margin-bottom: 6px; display: flex; align-items: center; gap: 6px;">
                        <i class="ri-edit-2-line"></i> Khung làm bài tự luận của học sinh
                    </div>
                    <div style="background: #ffffff; border: 1px solid #e2e8f0; border-radius: 6px; padding: 10px; min-height: 56px; color: #64748b; font-size: 0.88rem;">
                        Học sinh nhập câu trả lời, trình bày các bước giải hoặc đính kèm bài làm tại đây.
                    </div>
                    ${caVal ? `
                    <div style="margin-top: 8px; font-size: 0.86rem; color: #15803d; background: #f0fdf4; padding: 8px 12px; border-radius: 6px; border: 1px solid #bbf7d0;">
                        <b><i class="ri-book-open-line"></i> Hướng dẫn chấm / thang điểm:</b> ${formatSubscriptsAndFormulas(caVal, true)}
                    </div>` : ''}
                </div>`;
        } else {
            // MCQ (4 lựa chọn)
            (q.options || []).forEach((opt, oIndex) => {
                let isCorrect = q.correct_answer === opt;
                if (!isCorrect && typeof q.correct_answer === 'string' && q.correct_answer.trim()) {
                    let caLetter = (q.correct_answer.trim().match(/\b([A-F])\b/i) || [])[1];
                    let optLetter = (opt.trim().match(/^[A-F]/i) || [])[0];
                    if (caLetter && optLetter && caLetter.toUpperCase() === optLetter.toUpperCase()) {
                        isCorrect = true;
                    }
                }
                let optClean = formatSubscriptsAndFormulas(opt.replace(/^[A-F][\.\:\)]\s*/i, ''));
                html += `<label class="option-practice ${isCorrect ? 'correct selected' : ''}" style="cursor: pointer; padding: 10px 14px; margin-bottom: 8px;" onclick="changeCorrectAnswer(${qIndex}, ${oIndex}); event.stopPropagation();" title="Bấm để chọn làm đáp án đúng">
                            <input type="radio" disabled ${isCorrect ? 'checked' : ''}>
                            <span class="opt-badge">${opt.match(/^[A-F]/i) ? opt.match(/^[A-F]/i)[0].toUpperCase() : String.fromCharCode(65 + oIndex)}</span>
                            <span class="opt-text">${optClean}</span>
                        </label>`;
            });
        }

        // Lời giải chi tiết
        if (q.explain && q.explain.trim()) {
            html += `<div style="margin-top: 8px; padding: 8px 12px; background: #f8fafc; border-left: 3px solid #94a3b8; border-radius: 6px; font-size: 0.88rem; color: #334155;">
                <b style="color: #111827;"><i class="ri-lightbulb-line" style="color: #64748b;"></i> Lời giải:</b> ${formatSubscriptsAndFormulas(q.explain, true)}
            </div>`;
        }

        // KIỂM TRA CHÉO ĐÁP ÁN: CẢNH BÁO NẾU AI GIẢI KHÁC ĐÁP ÁN GỐC
        if (q.has_cross_check_warning && q.cross_check_info) {
            let info = q.cross_check_info;
            let tAnsHtml = formatCrossCheckAnswerHtml(info.teacher_answer);
            let aiAnsHtml = formatCrossCheckAnswerHtml(info.ai_answer);
            let aiExp = info.ai_explain || '';
            
            html += `
                <div class="cross-check-warning-box" style="margin-top: 12px; margin-bottom: 8px; padding: 12px 14px; background: #fff7ed; border: 1px solid #fdba74; border-radius: 8px;" onclick="event.stopPropagation();">
                    <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px;">
                        <span style="font-weight: 600; color: #c2410c; display: flex; align-items: center; gap: 6px; font-size: 0.9rem;">
                            <i class="ri-alert-line" style="color: #ea580c; font-size: 1.05rem;"></i>
                            Kiểm tra chéo: AI giải khác đáp án gốc
                        </span>
                        <span style="font-size: 0.76rem; background: #ffedd5; color: #9a3412; padding: 2px 8px; border-radius: 4px; font-weight: 600;">Cần rà soát</span>
                    </div>
                    <div style="font-size: 0.86rem; color: #7c2d12; margin-bottom: 10px; line-height: 1.5;">
                        <div><b>Đáp án hiện tại:</b> <span style="background: #fed7aa; color: #7c2d12; padding: 2px 8px; border-radius: 4px; font-weight: 600;">${tAnsHtml}</span></div>
                        <div style="margin-top: 5px;"><b>Đáp án AI đề xuất:</b> <span style="background: #bbf7d0; color: #166534; padding: 2px 8px; border-radius: 4px; font-weight: 600;">${aiAnsHtml}</span></div>
                        ${aiExp ? `<div style="margin-top: 8px; font-size: 0.84rem; color: #431407; background: #ffffff; padding: 8px 10px; border-radius: 6px; border: 1px solid #fed7aa;"><b><i class="ri-lightbulb-line"></i> Lời giải độc lập của AI:</b> ${formatSubscriptsAndFormulas(aiExp, true)}</div>` : ''}
                    </div>
                    <div style="display: flex; gap: 8px; flex-wrap: wrap;">
                        <button type="button" class="btn-primary" style="padding: 5px 12px; font-size: 0.82rem; background: #1d4ed8; border: none; border-radius: 6px; cursor: pointer;" onclick="acceptAICrossCheckAnswer(${qIndex}); event.stopPropagation();">
                            <i class="ri-check-line"></i> Dùng đáp án AI giải
                        </button>
                        <button type="button" class="btn-studio-outline" style="padding: 5px 12px; font-size: 0.82rem; border-radius: 6px; background: #fff; cursor: pointer;" onclick="dismissAICrossCheck(${qIndex}); event.stopPropagation();">
                            <i class="ri-close-line"></i> Giữ đáp án giáo viên
                        </button>
                    </div>
                </div>
            `;
        }

        // TOOLBAR MỖI CÂU HỎI (SINH CÂU TƯƠNG TỰ)
        html += `
            <div class="q-card-footer" style="display: flex; justify-content: flex-end; align-items: center; gap: 8px; margin-top: 10px; padding-top: 8px; border-top: 1px solid #f1f5f9;" onclick="event.stopPropagation();">
                <button type="button" class="btn-studio-outline" style="height: 30px; padding: 0 10px; font-size: 0.8rem; border-radius: 6px; display: inline-flex; align-items: center; gap: 4px; color: #475569; border-color: #e2e8f0; background: #ffffff;" onclick="openSimilarModal(${qIndex}); event.stopPropagation();" title="Sinh các câu hỏi tương tự từ câu này để luyện tập">
                    <i class="ri-file-copy-2-line"></i> Sinh câu tương tự
                </button>
            </div>
        `;
        
        prevBox.innerHTML = html;
        
        // Chèn thẻ AI gợi ý sửa lỗi / xóa câu / đổi kết cấu nếu có
        if (hasError) {
            const aiData = window.activeAIFeedbacks[qIndex];
            const isDelete = aiData.action === 'delete' || aiData.category === 'delete';
            const isRestructure = aiData.action === 'restructure' || aiData.category === 'restructure';

            const isExplain = aiData.category === 'explanation';
            const isLatex = aiData.category === 'latex';

            const catClass = isDelete ? 'ai-cat-delete' :
                             (isRestructure ? 'ai-cat-restructure' :
                             (isExplain ? 'ai-cat-explain' :
                             (isLatex ? 'ai-cat-latex' :
                             (aiData.category === 'knowledge' ? 'ai-cat-knowledge' :
                             (aiData.category === 'answer' ? 'ai-cat-answer' :
                             (aiData.category === 'grammar_typo' ? 'ai-cat-grammar' : 'ai-cat-format'))))));

            const aiDiv = document.createElement('div');
            aiDiv.onclick = (e) => e.stopPropagation();

            if (isDelete) {
                aiDiv.style.cssText = 'margin-top: 14px; padding: 14px; background: #fef2f2; border: 1.5px solid #fca5a5; border-radius: 10px; cursor: default;';
                aiDiv.innerHTML = `
                    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
                        <div style="display: flex; align-items: center; gap: 8px;">
                            <i class="ri-delete-bin-line" style="color: #dc2626; font-size: 1.15rem;"></i>
                            <strong style="color: #dc2626;">Yêu cầu xóa câu hỏi:</strong>
                            <span class="ai-cat-chip ${catClass}" style="padding: 2px 8px; font-size: 0.75rem;">${aiData.category_name || 'Yêu cầu xóa câu'}</span>
                        </div>
                    </div>
                    <div style="color: #991b1b; font-size: 0.92rem; font-weight: 500; margin-bottom: 10px; line-height: 1.5;">
                        ${escapeHtml(aiData.reason || 'Người làm đề yêu cầu loại bỏ câu hỏi này.')}
                    </div>
                    <div style="margin-top: 10px; display: flex; gap: 8px; flex-wrap: wrap;">
                        <button class="btn-ai-delete" onclick="applyAIDelete(${qIndex})">
                            <i class="ri-delete-bin-line"></i> Xác nhận xóa câu này
                        </button>
                        <button class="btn-studio-outline" style="padding: 6px 12px; font-size: 0.85rem; border-radius: 6px;" onclick="dismissAISuggestion(${qIndex})">
                            Bỏ qua
                        </button>
                    </div>
                `;
            } else if (isRestructure) {
                aiDiv.style.cssText = 'margin-top: 14px; padding: 14px; background: #faf5ff; border: 1.5px solid #d8b4fe; border-radius: 10px; cursor: default;';
                let corrected = aiData.corrected_data || {};
                let targetType = corrected.type || 'true_false';
                let targetTypeName = targetType === 'true_false' ? 'Đúng / sai' : (targetType === 'short_answer' ? 'Trả lời ngắn' : 'Trắc nghiệm 4 lựa chọn');

                let previewRestructure = '';
                if (targetType === 'true_false' && Array.isArray(corrected.options)) {
                    let tfMap = typeof corrected.correct_answer === 'object' && corrected.correct_answer ? corrected.correct_answer : {};
                    previewRestructure = `<div style="font-size: 0.88rem; background: #ffffff; padding: 10px; border-radius: 8px; border: 1px solid #e9d5ff; margin-bottom: 8px;">
                        <div style="font-weight: 700; color: #7e22ce; margin-bottom: 6px;"><i class="ri-checkbox-multiple-line"></i> Kết cấu đúng/sai mới:</div>`;
                    corrected.options.forEach((opt, oIdx) => {
                        let ch = ['a', 'b', 'c', 'd'][oIdx] || 'a';
                        let isT = tfMap[ch] === true;
                        previewRestructure += `<div style="display: flex; justify-content: space-between; padding: 3px 0; border-bottom: 1px dashed #f3e8ff;">
                            <span>${escapeHtml(opt)}</span>
                            <span style="font-weight: 700; color: ${isT ? '#16a34a' : '#dc2626'};">${isT ? 'Đúng' : 'Sai'}</span>
                        </div>`;
                    });
                    previewRestructure += `</div>`;
                } else if (targetType === 'short_answer') {
                    previewRestructure = `<div style="font-size: 0.88rem; background: #ffffff; padding: 8px 12px; border-radius: 8px; border: 1px solid #e9d5ff; color: #7e22ce; margin-bottom: 8px;">
                        <b>✍️ Đáp án ngắn mới:</b> <span style="font-weight: 700; color: #15803d; background: #dcfce7; padding: 2px 8px; border-radius: 4px;">${escapeHtml(String(corrected.correct_answer || ''))}</span>
                    </div>`;
                }

                let explainText = corrected.explain ? `<div style="margin-top: 6px; font-size: 0.88rem; color: #475569;"><b>💡 Giải thích:</b> ${escapeHtml(corrected.explain)}</div>` : '';

                aiDiv.innerHTML = `
                    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
                        <div style="display: flex; align-items: center; gap: 8px;">
                            <i class="ri-swap-line" style="color: #7e22ce; font-size: 1.15rem;"></i>
                            <strong style="color: #7e22ce;">Thay đổi kết cấu (${targetTypeName}):</strong>
                            <span class="ai-cat-chip ${catClass}" style="padding: 2px 8px; font-size: 0.75rem;">${aiData.category_name || 'Thay đổi kết cấu'}</span>
                        </div>
                    </div>
                    <div style="color: #6b21a8; font-size: 0.92rem; font-weight: 500; margin-bottom: 8px;">
                        ${escapeHtml(aiData.reason)}
                    </div>
                    ${previewRestructure}
                    ${explainText}
                    <div style="margin-top: 10px; display: flex; gap: 8px; flex-wrap: wrap;">
                        <button class="btn-ai-restructure" onclick="applyAISuggestion(${qIndex})">
                            <i class="ri-check-line"></i> Áp dụng đổi kết cấu
                        </button>
                        <button class="btn-studio-outline" style="padding: 6px 12px; font-size: 0.85rem; border-radius: 6px;" onclick="dismissAISuggestion(${qIndex})">
                            Bỏ qua
                        </button>
                    </div>
                `;
            } else if (isExplain) {
                aiDiv.style.cssText = 'margin-top: 14px; padding: 14px; background: #f0fdf4; border: 1.5px solid #86efac; border-radius: 10px; cursor: default;';
                let corrected = aiData.corrected_data || {};
                let explainText = (corrected.explain || aiData.reason || '').trim();
                const hasExistingExplain = Boolean((q.explain || '').trim());
                const explainHeading = hasExistingExplain ? 'Đề xuất cập nhật lời giải chi tiết:' : 'Đề xuất bổ sung lời giải chi tiết:';
                const explainChip = aiData.category_name || (hasExistingExplain ? 'Cập nhật lời giải' : 'Bổ sung lời giải');
                const explainBtnText = hasExistingExplain ? 'Xác nhận cập nhật lời giải' : 'Xác nhận thêm lời giải này';

                aiDiv.innerHTML = `
                    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
                        <div style="display: flex; align-items: center; gap: 8px;">
                            <i class="ri-lightbulb-fill" style="color: #10b981; font-size: 1.25rem;"></i>
                            <strong style="color: #15803d;">${explainHeading}</strong>
                            <span class="ai-cat-chip ai-cat-explain" style="padding: 2px 8px; font-size: 0.75rem;">${escapeHtml(explainChip)}</span>
                        </div>
                    </div>
                    <div style="color: #166534; font-size: 0.92rem; font-weight: 500; margin-bottom: 8px;">
                        ${escapeHtml(aiData.reason)}
                    </div>
                    ${explainText ? `
                        <div style="margin-top: 8px; padding: 10px 14px; background: #ffffff; border-radius: 8px; font-size: 0.9rem; color: #1e293b; line-height: 1.6; border: 1px solid #dcfce7; border-left: 4px solid #10b981;">
                            <b style="color: #15803d;"><i class="ri-lightbulb-line"></i> Nội dung lời giải:</b><br>
                            ${formatSubscriptsAndFormulas(explainText, true)}
                        </div>
                    ` : ''}
                    <div style="margin-top: 10px; display: flex; gap: 8px; flex-wrap: wrap;">
                        <button class="btn-ai-explain" onclick="applyAISuggestion(${qIndex})">
                            <i class="ri-lightbulb-line"></i> ${explainBtnText}
                        </button>
                        <button class="btn-studio-outline" style="padding: 6px 12px; font-size: 0.85rem; border-radius: 6px;" onclick="dismissAISuggestion(${qIndex})">
                            Bỏ qua
                        </button>
                    </div>
                `;
            } else {
                aiDiv.style.cssText = 'margin-top: 14px; padding: 14px; background: #faf5ff; border: 1.5px solid #d8b4fe; border-radius: 10px; cursor: default;';
                let corrected = aiData.corrected_data || {};
                let correctedAnswerText = typeof corrected.correct_answer === 'object' ? JSON.stringify(corrected.correct_answer) : (corrected.correct_answer || '');
                let explainText = corrected.explain ? `<div style="margin-top: 6px; font-size: 0.88rem; color: #475569;"><b>💡 Giải thích:</b> ${escapeHtml(corrected.explain)}</div>` : '';

                aiDiv.innerHTML = `
                    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
                        <div style="display: flex; align-items: center; gap: 8px;">
                            <i class="ri-sparkling-fill" style="color: #9333ea; font-size: 1.15rem;"></i>
                            <strong style="color: #9333ea;">AI phát hiện vấn đề:</strong>
                            <span class="ai-cat-chip ${catClass}" style="padding: 2px 8px; font-size: 0.75rem;">${aiData.category_name || 'Cần sửa'}</span>
                        </div>
                    </div>
                    <div style="color: #dc2626; font-size: 0.92rem; font-weight: 600; margin-bottom: 8px;">
                        ${escapeHtml(aiData.reason)}
                    </div>
                    ${correctedAnswerText ? `<div style="font-size: 0.88rem; background: #f0fdf4; padding: 6px 10px; border-radius: 6px; border: 1px solid #bbf7d0; color: #166534; margin-bottom: 8px;">
                        <i class="ri-checkbox-circle-line" style="vertical-align: middle;"></i> <b>Đề xuất đáp án đúng:</b> ${escapeHtml(correctedAnswerText)}
                    </div>` : ''}
                    ${explainText}
                    <div style="margin-top: 10px; display: flex; gap: 8px; flex-wrap: wrap;">
                        <button class="btn-primary" style="padding: 6px 14px; font-size: 0.85rem; background: #9333ea; border: none; border-radius: 6px;" onclick="applyAISuggestion(${qIndex})">
                            <i class="ri-magic-line"></i> Tự động sửa câu này
                        </button>
                        <button class="btn-studio-outline" style="padding: 6px 12px; font-size: 0.85rem; border-radius: 6px;" onclick="dismissAISuggestion(${qIndex})">
                            Bỏ qua
                        </button>
                    </div>
                `;
            }
            prevBox.appendChild(aiDiv);
        }

        previewContent.appendChild(prevBox);
    });
    
    if (typeof window.initQuestionTypeCustomSelects === 'function') {
        window.initQuestionTypeCustomSelects(previewContent);
    }
    renderMathJax(previewContent);
    if (savedScrollTop > 0) {
        previewContent.scrollTop = savedScrollTop;
    }
}

function scrollToQuestionInEditor(qIndex) {
    if (window.innerWidth <= 860) {
        switchStudioMobileTab('code');
    }
    if (studioEditorViewMode === 'cards') {
        const card = document.getElementById(`card_q_${qIndex}`);
        if (card) {
            card.scrollIntoView({ behavior: 'smooth', block: 'center' });
            card.classList.remove('azota-q-card-highlight');
            void card.offsetWidth;
            card.classList.add('azota-q-card-highlight');
            setTimeout(() => card.classList.remove('azota-q-card-highlight'), 1400);
        }
        return;
    }
    const editor = document.getElementById('codeEditor');
    if (!editor) return;
    
    const qRegex = /^\s*(?:<[a-zA-Z][^>]*>\s*)*(?:\[|\()?\s*(?:(?:Câu\s*hỏi|Câu|Bài|Question)\s*(\d*)[\.\:\-\/\)]?|Q\s*(\d+)[\.\:\-\/\)]?)/i;
    let targetMatch = null;
    let currentQ = 0;
    
    const spans = editor.querySelectorAll('span');
    for (let span of spans) {
        const text = (span.innerText || span.textContent || '').replace(/\u00a0/g, ' ').replace(/\u200b/g, '').trim();
        if (qRegex.test(text)) {
            if (currentQ === qIndex) {
                targetMatch = span;
                break;
            }
            currentQ++;
        }
    }

    if (!targetMatch) {
        currentQ = 0;
        for (let child of editor.childNodes) {
            const text = (child.textContent || '').replace(/\u00a0/g, ' ').replace(/\u200b/g, '').trim();
            if (qRegex.test(text)) {
                if (currentQ === qIndex) {
                    targetMatch = child;
                    break;
                }
                currentQ++;
            }
        }
    }
    
    if (targetMatch) {
        if (targetMatch.scrollIntoView) {
            targetMatch.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        
        const parent = targetMatch.parentElement || targetMatch;
        const origBg = parent.style ? parent.style.backgroundColor : '';
        if (parent.style) {
            parent.style.transition = 'background-color 0.3s';
            parent.style.backgroundColor = '#fef08a';
            setTimeout(() => { 
                parent.style.backgroundColor = origBg; 
            }, 1500);
        }

        try {
            const sel = window.getSelection();
            if (sel) {
                const range = document.createRange();
                range.selectNodeContents(targetMatch);
                range.collapse(true);
                sel.removeAllRanges();
                sel.addRange(range);
            }
        } catch (e) {}
        updateEditorStatusBar();
    }
}

// Thay đổi đáp án từ giao diện Xem trước
window.changeCorrectAnswer = function(qIndex, oIndex) {
    if (!currentData[qIndex] || !currentData[qIndex].options) return;
    currentData[qIndex].correct_answer = currentData[qIndex].options[oIndex];
    currentData[qIndex].is_ai_suggested = false;
    delete currentData[qIndex].ai_suggestion_note;
    delete currentData[qIndex]._originalCorrectAnswer;
    delete currentData[qIndex]._originalOptions;
    syncDataToEditor();
    renderPreviewAll();
    saveDraftToSession();
    showToast("Đã cập nhật đáp án đúng!");
};

window.changeTfAnswer = function(qIndex, char, isTrue) {
    if (!currentData[qIndex]) return;
    if (typeof currentData[qIndex].correct_answer !== 'object' || currentData[qIndex].correct_answer === null) {
        currentData[qIndex].correct_answer = {};
    }
    currentData[qIndex].correct_answer[char.toLowerCase()] = isTrue;
    currentData[qIndex].is_ai_suggested = false;
    delete currentData[qIndex].ai_suggestion_note;
    delete currentData[qIndex]._originalCorrectAnswer;
    delete currentData[qIndex]._originalOptions;
    syncDataToEditor();
    renderPreviewAll();
    saveDraftToSession();
    showToast("Đã cập nhật đáp án đúng / sai!");
};

window.changeShortAnswer = function(qIndex, val) {
    if (!currentData[qIndex]) return;
    currentData[qIndex].correct_answer = String(val || '').trim();
    currentData[qIndex].is_ai_suggested = false;
    delete currentData[qIndex].ai_suggestion_note;
    delete currentData[qIndex]._originalCorrectAnswer;
    delete currentData[qIndex]._originalOptions;
    syncDataToEditor();
    renderPreviewAll();
    saveDraftToSession();
    showToast("Đã cập nhật đáp án trả lời ngắn!");
};

function insertQuestionTemplate(type = 'mcq') {
    if (studioEditorViewMode === 'cards') {
        window.addCardQuestion(type);
        return;
    }
    const editor = document.getElementById('codeEditor');
    if (!editor) return;
    
    const nextQNum = currentData.length + 1;
    let template = "";
    if (type === 'essay') {
        template = `<br><br><div><span class="editor-prefix" style="color: #2563eb; font-weight: bold;">Câu ${nextQNum}: </span>Nội dung câu hỏi tự luận ở đây (trình bày, giải thích, chứng minh hoặc tính toán)...</div><div><span class="editor-prefix" style="color: #059669; font-weight: bold;">Hướng dẫn chấm: </span>Nội dung hướng dẫn chấm hoặc biểu điểm chi tiết...</div><br>`;
    } else if (type === 'true_false') {
        template = `<br><br><div><span class="editor-prefix" style="color: #2563eb; font-weight: bold;">Câu ${nextQNum}: </span>Nội dung câu hỏi đúng / sai ở đây...</div><div><span class="editor-prefix" style="color: #059669; font-weight: bold;">*a) </span>Mệnh đề đúng thứ nhất</div><div><span class="editor-prefix" style="color: #0ea5e9; font-weight: bold;">b) </span>Mệnh đề sai thứ hai</div><div><span class="editor-prefix" style="color: #059669; font-weight: bold;">*c) </span>Mệnh đề đúng thứ ba</div><div><span class="editor-prefix" style="color: #0ea5e9; font-weight: bold;">d) </span>Mệnh đề sai thứ tư</div><br>`;
    } else if (type === 'short_answer') {
        template = `<br><br><div><span class="editor-prefix" style="color: #2563eb; font-weight: bold;">Câu ${nextQNum}: </span>Nội dung câu hỏi trả lời ngắn ở đây...</div><div><span class="editor-prefix" style="color: #059669; font-weight: bold;">Đáp án: </span>10</div><br>`;
    } else {
        template = `<br><br><div><span class="editor-prefix" style="color: #2563eb; font-weight: bold;">Câu ${nextQNum}: </span>Nội dung câu hỏi trắc nghiệm ở đây?</div><div><span class="editor-prefix" style="color: #059669; font-weight: bold;">*A. </span>Đáp án đúng thứ nhất</div><div><span class="editor-prefix" style="color: #7c3aed; font-weight: bold;">B. </span>Đáp án thứ hai</div><div><span class="editor-prefix" style="color: #7c3aed; font-weight: bold;">C. </span>Đáp án thứ ba</div><div><span class="editor-prefix" style="color: #7c3aed; font-weight: bold;">D. </span>Đáp án thứ tư</div><br>`;
    }
    
    editor.innerHTML += template;
    editor.scrollTop = editor.scrollHeight;
    editor.focus();
    
    currentData = parseEditorText(getRichEditorText(editor), currentData);
    if (currentData.length > 0) {
        const addedQ = currentData[currentData.length - 1];
        addedQ.type = type;
        clearConflictingGroupTitle(addedQ, type);
    }
    renderPreviewAll();
    updateQCountBadge();
    saveDraftToSession();
    showToast(`Đã thêm câu ${nextQNum}!`);
}

window.insertQuestionTemplate = insertQuestionTemplate;

function clearConflictingGroupTitle(q, targetType) {
    if (!q || !q.group_title) return;
    const grp = String(q.group_title).toUpperCase();
    const hasMcqGrp = /(TRẮC NGHIỆM(?!\s*ĐÚNG)|PHẦN I\b|PHAN I\b|PART I\b|PHẦN\s+1\b)/i.test(grp) && !/(ĐÚNG\s*SAI|TRẢ\s*LỜI\s*NGẮN|TỰ\s*LUẬN)/i.test(grp);
    const hasTfGrp = /(ĐÚNG\s*SAI|DUNG\s*SAI|ĐÚNG\/SAI|PHẦN II\b|PHAN II\b|PART II\b|PHẦN\s+2\b)/i.test(grp);
    const hasSaGrp = /(TRẢ\s*LỜI\s*NGẮN|TRA\s*LOI\s*NGAN|PHẦN III\b|PHAN III\b|PART III\b|PHẦN\s+3\b)/i.test(grp);
    const hasEssayGrp = /(TỰ\s*LUẬN|TU\s*LUAN|PHẦN IV\b|PHAN IV\b|PART IV\b|PHẦN\s+4\b)/i.test(grp);

    const conflict = (targetType === 'mcq' && (hasTfGrp || hasSaGrp || hasEssayGrp))
        || (targetType === 'true_false' && (hasMcqGrp || hasSaGrp || hasEssayGrp))
        || (targetType === 'short_answer' && (hasMcqGrp || hasTfGrp || hasEssayGrp))
        || (targetType === 'essay' && (hasMcqGrp || hasTfGrp || hasSaGrp));
    if (conflict) {
        q.group_title = '';
    }
}

window.changeQuestionType = function(qIndex, newType) {
    if (!currentData || !currentData[qIndex]) return;
    const q = currentData[qIndex];
    const oldType = getRealQuestionType(q);
    if (oldType === newType) return;

    if (newType === 'essay') {
        q.type = 'essay';
        q.options = [];
        if (typeof q.correct_answer === 'object' || q.correct_answer === null || q.correct_answer === undefined) q.correct_answer = '';
    } else if (newType === 'short_answer') {
        q.type = 'short_answer';
        q.options = [];
        if (typeof q.correct_answer === 'object' || q.correct_answer === null || q.correct_answer === undefined) q.correct_answer = '';
    } else if (newType === 'true_false') {
        q.type = 'true_false';
        if (!q.options || q.options.length < 2) {
            q.options = ['a) Mệnh đề thứ nhất', 'b) Mệnh đề thứ hai', 'c) Mệnh đề thứ ba', 'd) Mệnh đề thứ tư'];
        } else {
            q.options = q.options.slice(0, 4).map((opt, idx) => {
                const char = String.fromCharCode(97 + idx);
                const clean = opt.replace(/^[a-fA-F0-9][\.\:\)\-]\s*/, '').trim();
                return `${char}) ${clean}`;
            });
        }
        if (typeof q.correct_answer !== 'object' || q.correct_answer === null) {
            q.correct_answer = {};
        }
    } else { // mcq
        q.type = 'mcq';
        if (!q.options || q.options.length < 2) {
            q.options = ['A. Phương án 1', 'B. Phương án 2', 'C. Phương án 3', 'D. Phương án 4'];
        } else {
            q.options = q.options.slice(0, 4).map((opt, idx) => {
                const char = String.fromCharCode(65 + idx);
                const clean = opt.replace(/^[a-fA-F0-9][\.\:\)\-]\s*/, '').trim();
                return `${char}. ${clean}`;
            });
        }
        if (typeof q.correct_answer !== 'string') {
            q.correct_answer = '';
        }
    }

    clearConflictingGroupTitle(q, newType);
    syncDataToEditor();
    renderPreviewAll();
    updateQCountBadge();
    try {
        const focusRaw = sessionStorage.getItem('editor_focus_question');
        if (focusRaw !== null && focusRaw !== '') {
            sessionStorage.removeItem('editor_focus_question');
            const focusIdx = parseInt(focusRaw, 10);
            if (!Number.isNaN(focusIdx) && focusIdx >= 0 && focusIdx < currentData.length) {
                setTimeout(() => {
                    if (typeof jumpToQuestionCard === 'function') {
                        jumpToQuestionCard(focusIdx);
                    }
                }, 250);
            }
        }
    } catch (e) {}
    saveDraftToSession();
    const typeLabelMap = {
        essay: 'tự luận',
        true_false: 'Đúng / Sai',
        short_answer: 'trả lời ngắn',
        mcq: 'trắc nghiệm'
    };
    showToast(`Đã chuyển câu ${qIndex + 1} sang dạng ${typeLabelMap[newType] || newType}!`);
};

function formatEditorCode() {
    flushPendingEditorChanges();
    syncDataToEditor();
    renderPreviewAll();
    showToast("Đã chuẩn hóa định dạng đề thi!");
}

// ----------------------------------------------------
// TÍNH NĂNG AI RÀ SOÁT & THỐNG KÊ LỖI
// ----------------------------------------------------
function toggleAIPanel(forceState) {
    const panel = document.getElementById('aiFeedbackBox');
    if (!panel) return;
    
    if (forceState !== undefined) {
        panel.style.display = forceState ? 'block' : 'none';
    } else {
        panel.style.display = (panel.style.display === 'none' || !panel.style.display) ? 'block' : 'none';
    }
    
    if (panel.style.display === 'block') {
        panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
}

async function runAICheck() {
    // 1. Kiểm tra nhanh (Fail-Fast) ngay tại client: Nếu offline hoặc đề rỗng, trả kết quả tức thì trong 0.1ms
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        showAIDiagnosticModal({
            error_code: 'OFFLINE_NO_INTERNET',
            error_name: 'Thiết bị mất kết nối Internet',
            cause: 'Máy tính hoặc điện thoại của bạn đang bị ngắt kết nối mạng Internet.',
            solution: 'Vui lòng kiểm tra lại kết nối WiFi / mạng dây trước khi gọi AI.',
            technical_detail: 'navigator.onLine is false'
        });
        return;
    }

    if (!Array.isArray(currentData) || currentData.length === 0) {
        showAIDiagnosticModal({
            error_code: 'EMPTY_QUIZ_DATA',
            error_name: 'Đề thi trống (0 câu hỏi)',
            cause: 'Hiện tại chưa có câu hỏi nào trong đề thi để AI có thể rà soát hoặc phân tích.',
            solution: 'Vui lòng thêm ít nhất một câu hỏi hoặc tải tệp đề thi lên trước khi chạy AI.',
            technical_detail: 'currentData is empty or length is 0'
        });
        return;
    }

    const btn = document.getElementById('btnAICheck');
    const customPrompt = document.getElementById('aiCustomPrompt').value.trim();
    
    if (btn) {
        btn.innerText = "⏳ Đang quét đề thi...";
        btn.disabled = true;
    }

    let checkProgress = 15;
    showStudioLoader({
        title: "Đang rà soát và chuẩn hóa đề thi...",
        subtitle: `Đang chuẩn bị dữ liệu ${currentData.length} câu hỏi...`,
        showProgress: true,
        progress: checkProgress
    });

    const progressTimer = setInterval(() => {
        if (checkProgress < 40) {
            checkProgress += 8;
            updateStudioLoader({ progress: checkProgress, subtitle: "Đang kết nối mô hình Google Gemini..." });
        } else if (checkProgress < 75) {
            checkProgress += 5;
            updateStudioLoader({ progress: checkProgress, subtitle: "Đang kiểm tra chéo đáp án, công thức LaTeX và lời giải..." });
        } else if (checkProgress < 92) {
            checkProgress += 2;
            updateStudioLoader({ progress: checkProgress, subtitle: "Đang tổng hợp khuyến nghị và tối ưu đề thi..." });
        }
    }, 600);

    try {
        const lightweightQuiz = buildLightweightAIQuizPayload(currentData);
        const { res, data } = await postAIWithFallback('/api/teacher/check_quiz_ai', {
            teacher_token: authToken || '',
            quiz_data: lightweightQuiz,
            custom_prompt: customPrompt
        });
        
        if (res.ok && data.status === 'success') {
            document.getElementById('aiFeedbackBox').style.display = 'block';
            const statsContainer = document.getElementById('aiFeedbackStats');
            const btnApplyAll = document.getElementById('btnApplyAllAI');

            window.activeAIFeedbacks = {};
            window.activeAINewQuizData = (Array.isArray(data.new_quiz_data) && data.new_quiz_data.length > 0) ? data.new_quiz_data : null;
            window.activeAISummary = data.summary || "";

            const rawFeedback = Array.isArray(data.feedback) ? data.feedback : [];
            const filteredFeedback = rawFeedback.filter(item => !window.isNoopAIFeedbackItem(item, currentData[item && item.question_index]));

            if (filteredFeedback.length > 0) {
                filteredFeedback.forEach(item => {
                    window.activeAIFeedbacks[item.question_index] = item;
                });

                const wasFilteredClientSide = filteredFeedback.length !== rawFeedback.length;
                let stats = data.stats;
                if (!stats || wasFilteredClientSide) {
                    const catCounts = { delete: 0, restructure: 0, explanation: 0, latex: 0, knowledge: 0, answer: 0, grammar_typo: 0, format: 0 };
                    filteredFeedback.forEach(fb => {
                        const c = String(fb.category || '');
                        if (fb.action === 'delete' || c === 'delete') catCounts.delete += 1;
                        else if (fb.action === 'restructure' || c === 'restructure') catCounts.restructure += 1;
                        else if (Object.prototype.hasOwnProperty.call(catCounts, c)) catCounts[c] += 1;
                    });
                    const totalQ = currentData.length;
                    const errCount = filteredFeedback.length;
                    const validCount = Math.max(0, totalQ - errCount);
                    stats = {
                        total_questions: totalQ,
                        valid_questions: validCount,
                        error_count: errCount,
                        accuracy_rate: totalQ > 0 ? Math.round((validCount / totalQ) * 1000) / 10 : 100,
                        category_counts: catCounts
                    };
                }

                let summaryHtml = data.summary ? `
                    <div class="ai-summary-banner">
                        <div class="ai-summary-title"><i class="ri-sparkling-fill"></i> Tóm tắt phản hồi từ AI:</div>
                        <div class="ai-summary-text">${escapeHtml(data.summary)}</div>
                    </div>
                ` : '';

                let catChipsHtml = '<div class="ai-cat-chips">';
                if (stats.category_counts?.delete > 0) {
                    catChipsHtml += `<span class="ai-cat-chip ai-cat-delete"><i class="ri-delete-bin-line"></i> Yêu cầu xóa: <b>${stats.category_counts.delete}</b></span>`;
                }
                if (stats.category_counts?.restructure > 0) {
                    catChipsHtml += `<span class="ai-cat-chip ai-cat-restructure"><i class="ri-swap-line"></i> Đổi kết cấu: <b>${stats.category_counts.restructure}</b></span>`;
                }
                if (stats.category_counts?.explanation > 0) {
                    catChipsHtml += `<span class="ai-cat-chip ai-cat-explain"><i class="ri-lightbulb-line"></i> Bổ sung lời giải: <b>${stats.category_counts.explanation}</b></span>`;
                }
                if (stats.category_counts?.latex > 0) {
                    catChipsHtml += `<span class="ai-cat-chip ai-cat-latex"><i class="ri-functions"></i> Công thức LaTeX: <b>${stats.category_counts.latex}</b></span>`;
                }
                catChipsHtml += `
                    <span class="ai-cat-chip ai-cat-knowledge"><i class="ri-brain-line"></i> Kiến thức: <b>${stats.category_counts?.knowledge || 0}</b></span>
                    <span class="ai-cat-chip ai-cat-answer"><i class="ri-close-circle-line"></i> Đáp án: <b>${stats.category_counts?.answer || 0}</b></span>
                    <span class="ai-cat-chip ai-cat-grammar"><i class="ri-spell-check-line"></i> Chính tả / Diễn đạt: <b>${stats.category_counts?.grammar_typo || 0}</b></span>
                    <span class="ai-cat-chip ai-cat-format"><i class="ri-ruler-line"></i> Định dạng: <b>${stats.category_counts?.format || 0}</b></span>
                </div>`;

                let statsHtml = `
                    ${summaryHtml}
                    <div class="ai-stat-grid">
                        <div class="ai-stat-card">
                            <span class="ai-stat-label">Số câu ban đầu</span>
                            <span class="ai-stat-val" style="color: #2563eb;">${stats.total_questions}</span>
                        </div>
                        <div class="ai-stat-card">
                            <span class="ai-stat-label">Số câu đạt chuẩn</span>
                            <span class="ai-stat-val" style="color: #10b981;">${stats.valid_questions}</span>
                        </div>
                        <div class="ai-stat-card">
                            <span class="ai-stat-label">Yêu cầu / Cần sửa</span>
                            <span class="ai-stat-val" style="color: #ef4444;">${stats.error_count}</span>
                        </div>
                        <div class="ai-stat-card">
                            <span class="ai-stat-label">Tỷ lệ chính xác</span>
                            <span class="ai-stat-val" style="color: #9333ea;">${stats.accuracy_rate}%</span>
                        </div>
                    </div>
                    ${catChipsHtml}
                `;
                statsContainer.innerHTML = statsHtml;

                renderAIFeedbackList();

                if (btnApplyAll) {
                    btnApplyAll.style.display = 'inline-block';
                    btnApplyAll.innerHTML = '<i class="ri-flashlight-line"></i> Áp dụng tất cả thay đổi';
                }
                renderPreviewAll();
            } else if (Array.isArray(data.feedback) && filteredFeedback.length === 0) {
                let summaryHtml = data.summary ? `
                    <div class="ai-summary-banner" style="margin-bottom: 20px;">
                        <div class="ai-summary-title"><i class="ri-sparkling-fill"></i> Tóm tắt phản hồi từ AI:</div>
                        <div class="ai-summary-text">${escapeHtml(data.summary)}</div>
                    </div>
                ` : '';

                statsContainer.innerHTML = `
                    ${summaryHtml}
                    <div style="text-align: center; padding: 25px 10px;">
                        <div style="font-size: 3rem; color: #10b981; margin-bottom: 10px;"><i class="ri-checkbox-circle-fill"></i></div>
                        <h3 style="margin: 0; color: #059669;">Tuyệt vời! Đề thi đạt chuẩn 100% không phát hiện lỗi!</h3>
                        <p style="margin: 6px 0 0 0; color: #64748b;">Toàn bộ câu hỏi, đáp án và định dạng đều hoàn hảo và sẵn sàng xuất bản.</p>
                    </div>
                `;
                document.getElementById('aiFeedbackContent').replaceChildren();
                if (btnApplyAll) btnApplyAll.style.display = 'none';
                renderPreviewAll();
            }
        } else {
            showAIDiagnosticModal(data);
        }
    } catch(e) {
        showAIDiagnosticModal({
            error_code: 'NETWORK_ERROR',
            error_name: 'Lỗi kết nối mạng tới máy chủ khi gọi AI',
            cause: 'Trình duyệt không thể kết nối tới máy chủ API (do mất mạng, chập chờn hoặc máy chủ đang khởi động lại).',
            solution: '1. Kiểm tra lại kết nối mạng Internet (WiFi/4G).\n2. Bấm thử lại sau vài giây.',
            technical_detail: e.message || String(e)
        });
    } finally {
        if (typeof progressTimer !== 'undefined') clearInterval(progressTimer);
        hideStudioLoader();
        if (btn) {
            btn.innerHTML = '<i class="ri-search-eye-line"></i> Chạy AI Quét lỗi';
            btn.disabled = false;
        }
    }
}

function renderAIFeedbackList() {
    const contentContainer = document.getElementById('aiFeedbackContent');
    const btnApplyAll = document.getElementById('btnApplyAllAI');
    if (!contentContainer) return;

    const remainingKeys = Object.keys(window.activeAIFeedbacks || {});
    if (remainingKeys.length === 0) {
        contentContainer.innerHTML = `
            <div style="text-align: center; padding: 20px 10px;">
                <div style="font-size: 2.2rem; color: #10b981; margin-bottom: 6px;"><i class="ri-checkbox-circle-fill"></i></div>
                <h3 style="margin: 0; color: #059669;">Tất cả yêu cầu và lỗi đã được xử lý hoàn tất!</h3>
                <p style="margin: 4px 0 0 0; color: #64748b;">Dữ liệu đề thi đã được cập nhật và đồng bộ toàn diện.</p>
            </div>
        `;
        if (btnApplyAll) btnApplyAll.style.display = 'none';
        return;
    }

    let errorListHtml = `
        <h4 style="margin: 15px 0 10px 0; color: #475569; font-size: 0.95rem; text-transform: uppercase;">
            <i class="ri-list-check-2" style="color: #9333ea;"></i> Danh sách các câu cần xử lý (${remainingKeys.length} câu):
        </h4>
        <div class="ai-error-list-container">
    `;

    // Sắp xếp danh sách câu tăng dần theo question_index
    const sortedIndices = remainingKeys.map(Number).sort((a, b) => a - b);
    sortedIndices.forEach(qIdx => {
        const item = window.activeAIFeedbacks[qIdx];
        if (!item) return;

        const isDelete = item.action === 'delete' || item.category === 'delete';
        const isRestructure = item.action === 'restructure' || item.category === 'restructure';
        const isExplain = item.category === 'explanation';
        const isLatex = item.category === 'latex';

        const catClass = isDelete ? 'ai-cat-delete' :
                         (isRestructure ? 'ai-cat-restructure' :
                         (isExplain ? 'ai-cat-explain' :
                         (isLatex ? 'ai-cat-latex' :
                         (item.category === 'knowledge' ? 'ai-cat-knowledge' :
                         (item.category === 'answer' ? 'ai-cat-answer' :
                         (item.category === 'grammar_typo' ? 'ai-cat-grammar' : 'ai-cat-format'))))));

        let actionBtnHtml = '';
        if (isDelete) {
            actionBtnHtml = `<button class="btn-ai-delete" onclick="applyAIDelete(${qIdx})"><i class="ri-delete-bin-line"></i> Xóa câu này</button>`;
        } else if (isRestructure) {
            actionBtnHtml = `<button class="btn-ai-restructure" onclick="applyAISuggestion(${qIdx})"><i class="ri-swap-line"></i> Đổi kết cấu</button>`;
        } else if (isExplain) {
            actionBtnHtml = `<button class="btn-ai-explain" onclick="applyAISuggestion(${qIdx})"><i class="ri-lightbulb-line"></i> Bổ sung lời giải</button>`;
        } else {
            actionBtnHtml = `<button class="btn-studio-primary" style="padding: 6px 12px; font-size: 0.85rem; background: #9333ea;" onclick="applyAISuggestion(${qIdx})"><i class="ri-magic-line"></i> Sửa câu này</button>`;
        }

        errorListHtml += `
            <div class="ai-error-item" id="ai_summary_item_${qIdx}">
                <div style="flex: 1; min-width: 260px;">
                    <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 4px;">
                        <span style="font-weight: 800; color: #6b21a8; font-size: 1rem;">Câu ${qIdx + 1}</span>
                        <span class="ai-cat-chip ${catClass}" style="padding: 2px 8px; font-size: 0.75rem;">${item.category_name || (isDelete ? 'Yêu cầu xóa câu' : 'Lỗi')}</span>
                    </div>
                    <div style="font-size: 0.9rem; color: ${isDelete ? '#dc2626; font-weight: 500;' : '#475569;'}">${escapeHtml(item.reason)}</div>
                </div>
                <div style="display: flex; gap: 8px; align-items: center;">
                    <button class="btn-studio-outline" style="padding: 6px 12px; font-size: 0.85rem;" onclick="jumpToQuestionCard(${qIdx})"><i class="ri-focus-2-line"></i> Tới Câu ${qIdx + 1}</button>
                    ${actionBtnHtml}
                </div>
            </div>
        `;
    });

    errorListHtml += `</div>`;
    contentContainer.innerHTML = errorListHtml;
    if (btnApplyAll) btnApplyAll.style.display = 'inline-block';
}

function jumpToQuestionCard(qIndex) {
    const targetCard = document.getElementById(`preview_q_${qIndex}`);
    if (targetCard) {
        targetCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
        targetCard.classList.remove('ai-target-highlight');
        void targetCard.offsetWidth;
        targetCard.classList.add('ai-target-highlight');
        setTimeout(() => {
            targetCard.classList.remove('ai-target-highlight');
        }, 3600);
    }
    scrollToQuestionInEditor(qIndex);
}

function applyAllAISuggestions() {
    if (!window.activeAIFeedbacks || Object.keys(window.activeAIFeedbacks).length === 0) return;
    const count = Object.keys(window.activeAIFeedbacks).length;
    if (!confirm(`Bạn có chắc muốn áp dụng TẤT CẢ ${count} thay đổi từ AI (xóa câu, đổi kết cấu, sửa nội dung)?`)) return;

    // Ưu tiên áp dụng theo activeAIFeedbacks giảm dần để giữ nguyên vẹn ảnh Base64 & thông số các câu không bị sửa
    const sortedIndices = Object.keys(window.activeAIFeedbacks).map(Number).sort((a, b) => b - a);
    if (sortedIndices.length > 0) {
        for (const qIdx of sortedIndices) {
            const fb = window.activeAIFeedbacks[qIdx];
            if (!fb) continue;
            if (fb.action === 'delete' || fb.category === 'delete') {
                currentData.splice(qIdx, 1);
            } else if (fb.corrected_data && currentData[qIdx]) {
                currentData[qIdx] = mergeAIQuestionPreservingMeta(fb.corrected_data, currentData[qIdx]);
            }
        }
    } else if (Array.isArray(window.activeAINewQuizData) && window.activeAINewQuizData.length > 0) {
        currentData = structuredClone(window.activeAINewQuizData);
    }

    window.activeAIFeedbacks = {};
    window.activeAINewQuizData = null;

    syncDataToEditor();
    renderPreviewAll();
    saveDraftToSession();
    renderAIFeedbackList();

    const btnApplyAll = document.getElementById('btnApplyAllAI');
    if (btnApplyAll) btnApplyAll.style.display = 'none';

    document.getElementById('aiFeedbackStats').innerHTML = `
        <div style="text-align: center; padding: 20px 10px;">
            <div style="font-size: 2.5rem; color: #9333ea; margin-bottom: 8px;"><i class="ri-sparkling-fill"></i></div>
            <h3 style="margin: 0; color: #9333ea;">Đã áp dụng thành công tất cả thay đổi!</h3>
            <p style="margin: 4px 0 0 0; color: #64748b;">Dữ liệu đề thi và trình soạn thảo code đã được cập nhật hoàn tất.</p>
        </div>
    `;
    showToast(`Đã áp dụng tất cả thay đổi thành công!`);
}

function applyAIDelete(question_index) {
    if (!confirm(`Bạn có chắc chắn muốn XÓA Câu ${question_index + 1}? Câu hỏi này sẽ bị loại bỏ khỏi đề thi.`)) return;

    currentData.splice(question_index, 1);

    // Cập nhật lại chỉ số các câu hỏi còn lại trong activeAIFeedbacks
    delete window.activeAIFeedbacks[question_index];
    const newFeedbacks = {};
    for (const key in window.activeAIFeedbacks) {
        const k = parseInt(key);
        if (k > question_index) {
            const item = window.activeAIFeedbacks[k];
            item.question_index = k - 1;
            newFeedbacks[k - 1] = item;
        } else {
            newFeedbacks[k] = window.activeAIFeedbacks[k];
        }
    }
    window.activeAIFeedbacks = newFeedbacks;
    window.activeAINewQuizData = null; // Huỷ bỏ snapshot hàng loạt vì dữ liệu đã thay đổi cục bộ

    syncDataToEditor();
    renderPreviewAll();
    saveDraftToSession();
    renderAIFeedbackList();

    showToast(`Đã xóa Câu ${question_index + 1}!`);
}

function applyAISuggestion(question_index) {
    const aiData = window.activeAIFeedbacks[question_index];
    if (!aiData) return;

    if (aiData.action === 'delete' || aiData.category === 'delete') {
        return applyAIDelete(question_index);
    }

    const corrected = aiData.corrected_data;
    if (!corrected) return;

    currentData[question_index] = mergeAIQuestionPreservingMeta(corrected, currentData[question_index]);

    delete window.activeAIFeedbacks[question_index];
    window.activeAINewQuizData = null;

    syncDataToEditor();
    renderPreviewAll();
    saveDraftToSession();
    renderAIFeedbackList();

    const isRestructure = aiData.action === 'restructure' || aiData.category === 'restructure';
    showToast(`Đã ${isRestructure ? 'đổi kết cấu' : 'sửa'} xong Câu ${question_index + 1}!`);
}

function dismissAISuggestion(question_index) {
    delete window.activeAIFeedbacks[question_index];
    window.activeAINewQuizData = null;
    renderPreviewAll();
    renderAIFeedbackList();
}

// ----------------------------------------------------
// MOBILE SEGMENTED TABS (SOẠN THẢO CODE / XEM TRƯỚC)
// ----------------------------------------------------
function switchStudioMobileTab(tab) {
    const tabCode = document.getElementById('mTabCode');
    const tabPreview = document.getElementById('mTabPreview');
    const splitView = document.getElementById('splitEditorView');
    const floatBtn = document.getElementById('studioMobileFloatToggle');
    if (!splitView) return;

    if (tab === 'preview') {
        splitView.classList.remove('mobile-tab-code');
        splitView.classList.add('mobile-tab-preview');
        if (tabCode) tabCode.classList.remove('active');
        if (tabPreview) tabPreview.classList.add('active');
        if (floatBtn) floatBtn.innerHTML = '<i class="ri-code-s-slash-line"></i> <span>Soạn thảo</span>';
        renderPreviewAll();
    } else {
        splitView.classList.remove('mobile-tab-preview');
        splitView.classList.add('mobile-tab-code');
        if (tabCode) tabCode.classList.add('active');
        if (tabPreview) tabPreview.classList.remove('active');
        if (floatBtn) floatBtn.innerHTML = '<i class="ri-eye-line"></i> <span>Xem trước</span>';
    }
}

function toggleStudioMobileTab() {
    const splitView = document.getElementById('splitEditorView');
    if (!splitView) return;
    if (splitView.classList.contains('mobile-tab-preview')) {
        switchStudioMobileTab('code');
    } else {
        switchStudioMobileTab('preview');
    }
}

// ----------------------------------------------------
// CHẾ ĐỘ LÀM THỬ (PRACTICE / EXAM TEST)
// ----------------------------------------------------
function switchStudioMode(mode) {
    currentStudioMode = mode;

    document.getElementById('pillModeEdit').className = mode === 'edit' ? 'studio-mode-pill active' : 'studio-mode-pill';
    document.getElementById('pillModePractice').className = mode === 'practice' ? 'studio-mode-pill active' : 'studio-mode-pill';
    document.getElementById('pillModeExam').className = mode === 'exam' ? 'studio-mode-pill active' : 'studio-mode-pill';

    const splitView = document.getElementById('splitEditorView');
    const testView = document.getElementById('interactiveTestView');
    const mobileTabs = document.getElementById('studioMobileViewTabs');
    const floatBtn = document.getElementById('studioMobileFloatToggle');

    if (mode === 'edit') {
        splitView.style.display = '';
        testView.style.display = 'none';
        if (mobileTabs) mobileTabs.style.display = '';
        if (floatBtn && window.innerWidth <= 860) floatBtn.style.display = 'inline-flex';
        renderPreviewAll();
    } else {
        splitView.style.display = 'none';
        testView.style.display = 'block';
        if (mobileTabs) mobileTabs.style.display = 'none';
        if (floatBtn) floatBtn.style.display = 'none';
        renderInteractiveTest(mode);
    }
}

function renderInteractiveTest(mode) {
    const container = document.getElementById('testQuizContainer');
    const titleElem = document.getElementById('testViewTitle');
    const submitArea = document.getElementById('testExamSubmitArea');
    if (!container) return;

    testPracticeAnswers = {};
    testExamAnswers = {};

    titleElem.innerText = mode === 'practice' ? "🎯 Chế độ luyện tập thử nghiệm" : "📝 Chế độ thi thử nghiệm";
    submitArea.style.display = mode === 'exam' ? 'block' : 'none';

    let html = "";
    currentData.forEach((q, qIndex) => {
        let groupTitleHtml = q.group_title ? `<div style="background: #fef9c3; padding: 8px 12px; border-radius: 8px; margin-bottom: 10px; font-size: 0.9rem; font-weight: 600; color: #854d0e;">${formatSubscriptsAndFormulas(q.group_title, true)}</div>` : '';
        let qClean = (q.question || '').replace(/^(?:(?:\[|\()?\s*(?:Câu|Bài|Question|Q)\s*\d+[\.\:\-\/\)]?\s*(?:\]|\))?|\d+[\.\:\)\/])\s*/i, '');
        let formattedQ = formatSubscriptsAndFormulas(qClean, true);

        html += `
            <div class="question-box" id="test_q_box_${qIndex}" style="background: white; border-radius: 12px; padding: 20px; margin-bottom: 20px; box-shadow: var(--shadow); border: 1px solid var(--border);">
                ${groupTitleHtml}
                <div class="question-title" style="font-size: 1.1rem; font-weight: 700; margin-bottom: 15px;">
                    Câu ${qIndex + 1}: ${formattedQ}
                </div>
                <div class="options-container">
        `;

        const qType = getRealQuestionType(q);
        if (qType === 'true_false') {
            (q.options || []).forEach((opt, oIndex) => {
                const charMatch = opt.match(/^[a-d]/);
                const char = charMatch ? charMatch[0].toLowerCase() : String.fromCharCode(97 + oIndex);
                const optContent = formatSubscriptsAndFormulas(opt.replace(/^[a-d][\.\:\)]\s*/, ''));
                html += `
                    <div style="display: flex; align-items: center; justify-content: space-between; padding: 10px 14px; background: #f8fafc; border: 1px solid var(--border); border-radius: 8px; margin-bottom: 8px;">
                        <div style="flex: 1; margin-right: 12px; font-size: 0.95rem;"><b>${char})</b> ${optContent}</div>
                        <div style="display: flex; gap: 6px;">
                            <button type="button" class="studio-tf-btn" id="test_tf_${qIndex}_${char}_t" onclick="handleTestTFSelect(${qIndex}, '${char}', true, '${mode}')" style="padding: 4px 12px; border-radius: 6px; border: 1px solid #cbd5e1; background: white; cursor: pointer; font-weight: 600;">Đúng</button>
                            <button type="button" class="studio-tf-btn" id="test_tf_${qIndex}_${char}_f" onclick="handleTestTFSelect(${qIndex}, '${char}', false, '${mode}')" style="padding: 4px 12px; border-radius: 6px; border: 1px solid #cbd5e1; background: white; cursor: pointer; font-weight: 600;">Sai</button>
                        </div>
                    </div>`;
            });
        } else if (qType === 'short_answer') {
            html += `
                <div style="display: flex; gap: 8px; margin-top: 8px;">
                    <input type="text" id="test_sa_${qIndex}" placeholder="Nhập câu trả lời..." style="flex: 1; padding: 10px 14px; border: 1px solid var(--border); border-radius: 8px;" onchange="handleTestSAChange(${qIndex}, this.value)">
                    ${mode === 'practice' ? `<button class="btn-primary" style="margin: 0; padding: 8px 16px;" onclick="handleTestSAPracticeCheck(${qIndex})">Kiểm tra</button>` : ''}
                </div>
                <div id="test_sa_feedback_${qIndex}" style="margin-top: 6px; font-weight: 600;"></div>`;
        } else {
            (q.options || []).forEach((opt, oIndex) => {
                const optChar = opt.match(/^[A-F]/i) ? opt.match(/^[A-F]/i)[0].toUpperCase() : String.fromCharCode(65 + oIndex);
                const optContent = formatSubscriptsAndFormulas(opt.replace(/^[A-F][\.\:\)]\s*/i, ''));

                if (mode === 'practice') {
                    html += `
                        <div class="option-practice" id="test_opt_${qIndex}_${oIndex}" onclick="handleTestPracticeSelect(${qIndex}, ${oIndex})">
                            <span class="opt-badge">${optChar}</span>
                            <span class="opt-text">${optContent}</span>
                        </div>
                    `;
                } else {
                    html += `
                        <label class="option-wrapper" style="display: flex; align-items: center; padding: 12px 14px; border: 1px solid var(--border); border-radius: 8px; margin-bottom: 8px; cursor: pointer; transition: all 0.2s;" id="test_exam_opt_${qIndex}_${oIndex}">
                            <input type="radio" name="test_exam_radio_${qIndex}" style="width: 20px; height: 20px; margin-right: 12px;" onchange="handleTestExamSelect(${qIndex}, ${oIndex})">
                            <span style="font-weight: 700; margin-right: 8px; color: var(--primary);">${optChar}.</span>
                            <span>${optContent}</span>
                        </label>
                    `;
                }
            });
        }

        html += `</div></div>`;
    });

    container.innerHTML = html;

    renderMathJax(container);
}

function handleTestTFSelect(qIndex, char, isTrue, mode) {
    if (mode === 'practice') {
        const q = currentData[qIndex];
        const correctMap = (typeof q.correct_answer === 'object' && q.correct_answer) ? q.correct_answer : {};
        const isMatched = (Boolean(correctMap[char]) === isTrue);
        const btnT = document.getElementById(`test_tf_${qIndex}_${char}_t`);
        const btnF = document.getElementById(`test_tf_${qIndex}_${char}_f`);
        if (btnT && btnF) {
            btnT.style.background = (isTrue && isMatched) ? '#dcfce7' : (isTrue && !isMatched ? '#fee2e2' : 'white');
            btnF.style.background = (!isTrue && isMatched) ? '#dcfce7' : (!isTrue && !isMatched ? '#fee2e2' : 'white');
        }
    } else {
        if (!testExamAnswers[qIndex] || typeof testExamAnswers[qIndex] !== 'object') {
            testExamAnswers[qIndex] = {};
        }
        testExamAnswers[qIndex][char] = isTrue;
        const btnT = document.getElementById(`test_tf_${qIndex}_${char}_t`);
        const btnF = document.getElementById(`test_tf_${qIndex}_${char}_f`);
        if (btnT && btnF) {
            btnT.style.background = isTrue ? '#dbeafe' : 'white';
            btnT.style.borderColor = isTrue ? '#3b82f6' : '#cbd5e1';
            btnF.style.background = !isTrue ? '#dbeafe' : 'white';
            btnF.style.borderColor = !isTrue ? '#3b82f6' : '#cbd5e1';
        }
    }
}

function handleTestSAChange(qIndex, val) {
    testExamAnswers[qIndex] = val;
}

function handleTestSAPracticeCheck(qIndex) {
    const q = currentData[qIndex];
    const inputEl = document.getElementById(`test_sa_${qIndex}`);
    const feedbackEl = document.getElementById(`test_sa_feedback_${qIndex}`);
    const rawUser = inputEl ? inputEl.value.trim() : '';
    const rawCorrect = String(q.correct_answer || '').trim();
    let isCorrect = false;
    if (typeof window.evaluateShortAnswerJS === 'function') {
        isCorrect = window.evaluateShortAnswerJS(rawUser, rawCorrect);
    } else {
        const cleanLite = (s) => unescapeHtmlEntities(String(s || '').replace(/^<code\b[^>]*>([\s\S]*?)<\/code>$/i, '$1'))
            .trim()
            .toLowerCase()
            .replace(',', '.')
            .replace(/\s+/g, '');
        const uStr = cleanLite(rawUser);
        const cStr = cleanLite(rawCorrect);
        isCorrect = Boolean(uStr && uStr === cStr);
    }
    
    if (feedbackEl) {
        feedbackEl.innerHTML = isCorrect ? 
            `<span style="color: #16a34a;">✅ Chính xác!</span>` : 
            `<span style="color: #dc2626;">❌ Sai rồi. Đáp án đúng là: ${escapeHtml(String(q.correct_answer || ''))}</span>`;
    }
}

function handleTestPracticeSelect(qIndex, oIndex) {
    if (testPracticeAnswers[qIndex] !== undefined) return;
    testPracticeAnswers[qIndex] = oIndex;

    const q = currentData[qIndex];
    if (!q || !q.options) return;
    const selectedOpt = q.options[oIndex];
    const isCorrect = (selectedOpt === q.correct_answer);

    const clickedEl = document.getElementById(`test_opt_${qIndex}_${oIndex}`);
    if (clickedEl) {
        if (isCorrect) {
            clickedEl.classList.add('correct');
        } else {
            clickedEl.classList.add('incorrect');
            // Tìm và highlight đáp án đúng
            q.options.forEach((opt, idx) => {
                if (opt === q.correct_answer) {
                    const corrEl = document.getElementById(`test_opt_${qIndex}_${idx}`);
                    if (corrEl) corrEl.classList.add('correct');
                }
            });
        }
    }
}

function handleTestExamSelect(qIndex, oIndex) {
    testExamAnswers[qIndex] = oIndex;
}

function handleTestExamSubmit() {
    let earnedTotal = 0;
    currentData.forEach((q, qIndex) => {
        const qType = getRealQuestionType(q);
        if (qType === 'true_false') {
            const chosen = testExamAnswers[qIndex] || {};
            const correctMap = (typeof q.correct_answer === 'object' && q.correct_answer) ? q.correct_answer : {};
            let matches = 0;
            ['a', 'b', 'c', 'd'].forEach(char => {
                if (chosen[char] !== undefined && Boolean(chosen[char]) === Boolean(correctMap[char])) matches++;
            });
            const tfScale = [0.0, 0.1, 0.25, 0.5, 1.0];
            earnedTotal += (tfScale[matches] !== undefined ? tfScale[matches] : 0.0);
        } else if (qType === 'short_answer') {
            const userStr = String(testExamAnswers[qIndex] || '').trim().toLowerCase().replace(',', '.').replace(/\s+/g, '');
            const corrStr = String(q.correct_answer || '').trim().toLowerCase().replace(',', '.').replace(/\s+/g, '');
            if (userStr && userStr === corrStr) earnedTotal += 1;
        } else {
            const chosenIdx = testExamAnswers[qIndex];
            if (chosenIdx !== undefined && q.options && q.options[chosenIdx] === q.correct_answer) {
                earnedTotal += 1;
            }
        }
    });

    const score = currentData.length > 0 ? ((earnedTotal / currentData.length) * 10).toFixed(1) : "0.0";
    alert(`🎉 KẾT QUẢ THI THỬ:\n\n- Điểm đạt được: ${earnedTotal.toFixed(2)} / ${currentData.length}\n- Điểm quy đổi: ${score} / 10`);
}

// ----------------------------------------------------
// XUẤT FILE WORD (.DOCX)
// ----------------------------------------------------
let currentExportQuizId = null;

async function exportWordDocument() {
    flushPendingEditorChanges();
    let quizTitle = "Đề thi Studio";
    const titleEl = document.getElementById('quizTitle') || document.getElementById('studioQuizTitle');
    if (titleEl && titleEl.value) quizTitle = titleEl.value;
    else if (editingQuizSettings && editingQuizSettings.title) quizTitle = editingQuizSettings.title;

    const exportData = {
        id: editingQuizId || null,
        quiz_id: editingQuizId || null,
        title: quizTitle,
        questions: currentData || [],
        time_limit: (editingQuizSettings && editingQuizSettings.timeLimit) || 0
    };

    try {
        sessionStorage.setItem('export_quiz_data', JSON.stringify(exportData));
        if (editingQuizId) {
            sessionStorage.setItem(`export_quiz_${editingQuizId}`, JSON.stringify(exportData));
        }
    } catch(e) {}

    if (editingQuizId) {
        try {
            const payload = {
                quiz_id: editingQuizId,
                title: quizTitle,
                data: currentData,
                mode: (editingQuizSettings && editingQuizSettings.mode) || "practice",
                time_limit: (editingQuizSettings && editingQuizSettings.timeLimit) || 0,
                is_shuffle: (editingQuizSettings && editingQuizSettings.isShuffle) || false,
                creator_id: authToken,
                status: "published"
            };
            fetch(`${API_BASE_URL}/api/save_quiz`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            }).catch(() => {});
        } catch(e) {}
    }

    const targetUrl = editingQuizId ? `/export/${encodeURIComponent(editingQuizId)}` : '/export';
    window.allowStudioNavigationWithoutPrompt = true;
    window.location.href = targetUrl;
}

function openExportDocxModal(quizId, quizTitle = "") {
    currentExportQuizId = quizId;
    const modal = document.getElementById('exportDocxModal');
    if (!modal) {
        window.open(`${API_BASE_URL}/api/teacher/export_docx/${encodeURIComponent(quizId)}?teacher_token=${encodeURIComponent(authToken)}`, '_blank');
        return;
    }
    
    const titleEl = document.getElementById('exportDocxQuizTitle');
    if (titleEl) {
        titleEl.textContent = quizTitle || editingQuizSettings.title || "Đề thi trắc nghiệm";
    }
    
    setDocxAudienceUI('teacher');
    setDocxLayoutUI('compact');
    const optSelect = document.getElementById('docxOptionsLayout');
    if (optSelect) optSelect.value = 'auto';
    if (typeof window.initEditorExtraCustomSelects === 'function') {
        window.initEditorExtraCustomSelects();
    }

    modal.style.display = 'flex';
}

function closeExportDocxModal() {
    const modal = document.getElementById('exportDocxModal');
    if (modal) modal.style.display = 'none';
    currentExportQuizId = null;
}

function onDocxAudienceChange(audience) {
    setDocxAudienceUI(audience);
}

function setDocxAudienceUI(audience) {
    const cardTeacher = document.getElementById('cardAudienceTeacher');
    const cardStudent = document.getElementById('cardAudienceStudent');
    const chkAnswers = document.getElementById('docxShowAnswers');
    const chkKeyTable = document.getElementById('docxShowKeyTable');
    const chkExplains = document.getElementById('docxShowExplains');
    const lblGrid = document.getElementById('lblDocxStudentGrid');
    const chkGrid = document.getElementById('docxStudentGrid');

    if (audience === 'student') {
        if (cardStudent) {
            cardStudent.style.borderColor = '#2563eb';
            cardStudent.style.background = '#eff6ff';
            const sTitle = cardStudent.querySelector('span');
            if (sTitle) sTitle.style.color = '#1e40af';
        }
        if (cardTeacher) {
            cardTeacher.style.borderColor = '#e2e8f0';
            cardTeacher.style.background = '#f8fafc';
            const tTitle = cardTeacher.querySelector('span');
            if (tTitle) tTitle.style.color = '#334155';
        }
        const radio = document.querySelector('input[name="docxAudience"][value="student"]');
        if (radio) radio.checked = true;

        if (chkAnswers) { chkAnswers.checked = false; chkAnswers.disabled = true; }
        if (chkKeyTable) { chkKeyTable.checked = false; chkKeyTable.disabled = true; }
        if (chkExplains) { chkExplains.checked = false; chkExplains.disabled = true; }
        if (lblGrid) lblGrid.style.display = 'flex';
        if (chkGrid) chkGrid.checked = false;
    } else {
        if (cardTeacher) {
            cardTeacher.style.borderColor = '#2563eb';
            cardTeacher.style.background = '#eff6ff';
            const tTitle = cardTeacher.querySelector('span');
            if (tTitle) tTitle.style.color = '#1e40af';
        }
        if (cardStudent) {
            cardStudent.style.borderColor = '#e2e8f0';
            cardStudent.style.background = '#f8fafc';
            const sTitle = cardStudent.querySelector('span');
            if (sTitle) sTitle.style.color = '#334155';
        }
        const radio = document.querySelector('input[name="docxAudience"][value="teacher"]');
        if (radio) radio.checked = true;

        if (chkAnswers) { chkAnswers.checked = true; chkAnswers.disabled = false; }
        if (chkKeyTable) { chkKeyTable.checked = true; chkKeyTable.disabled = false; }
        if (chkExplains) { chkExplains.checked = true; chkExplains.disabled = false; }
        if (lblGrid) lblGrid.style.display = 'none';
        if (chkGrid) chkGrid.checked = false;
    }
}

function onDocxLayoutChange(layout) {
    setDocxLayoutUI(layout);
}

function setDocxLayoutUI(layout) {
    const cardCompact = document.getElementById('cardLayoutCompact');
    const cardStandard = document.getElementById('cardLayoutStandard');
    
    if (layout === 'compact') {
        if (cardCompact) {
            cardCompact.style.borderColor = '#16a34a';
            cardCompact.style.background = '#f0fdf4';
            const cTitle = cardCompact.querySelector('span');
            if (cTitle) cTitle.style.color = '#15803d';
        }
        if (cardStandard) {
            cardStandard.style.borderColor = '#e2e8f0';
            cardStandard.style.background = '#f8fafc';
            const sTitle = cardStandard.querySelector('span');
            if (sTitle) sTitle.style.color = '#334155';
        }
        const radio = document.querySelector('input[name="docxLayoutMode"][value="compact"]');
        if (radio) radio.checked = true;
    } else {
        if (cardStandard) {
            cardStandard.style.borderColor = '#16a34a';
            cardStandard.style.background = '#f0fdf4';
            const sTitle = cardStandard.querySelector('span');
            if (sTitle) sTitle.style.color = '#15803d';
        }
        if (cardCompact) {
            cardCompact.style.borderColor = '#e2e8f0';
            cardCompact.style.background = '#f8fafc';
            const cTitle = cardCompact.querySelector('span');
            if (cTitle) cTitle.style.color = '#334155';
        }
        const radio = document.querySelector('input[name="docxLayoutMode"][value="standard"]');
        if (radio) radio.checked = true;
    }
}

async function confirmDownloadDocx() {
    if (!currentExportQuizId) {
        closeExportDocxModal();
        return;
    }
    
    const audienceRadio = document.querySelector('input[name="docxAudience"]:checked');
    const audience = audienceRadio ? audienceRadio.value : 'teacher';
    
    const layoutRadio = document.querySelector('input[name="docxLayoutMode"]:checked');
    const layout = layoutRadio ? layoutRadio.value : 'compact';
    
    const optLayoutSelect = document.getElementById('docxOptionsLayout');
    const optionsLayout = optLayoutSelect ? optLayoutSelect.value : 'auto';
    
    const showAnswers = document.getElementById('docxShowAnswers')?.checked ?? (audience === 'teacher');
    const showKeyTable = document.getElementById('docxShowKeyTable')?.checked ?? (audience === 'teacher');
    const showExplains = document.getElementById('docxShowExplains')?.checked ?? (audience === 'teacher');
    const studentGrid = document.getElementById('docxStudentGrid')?.checked ?? false;
    
    const token = typeof authToken !== 'undefined' ? authToken : '';
    const url = `${API_BASE_URL}/api/teacher/export_docx/${encodeURIComponent(currentExportQuizId)}?teacher_token=${encodeURIComponent(token)}`
        + `&target_audience=${encodeURIComponent(audience)}`
        + `&layout_mode=${encodeURIComponent(layout)}`
        + `&options_layout=${encodeURIComponent(optionsLayout)}`
        + `&show_answers=${showAnswers}`
        + `&show_key_table=${showKeyTable}`
        + `&show_explains=${showExplains}`
        + `&include_student_answer_grid=${studentGrid}`;

    const btnSubmit = document.querySelector('#exportDocxModal .btn-primary');
    const originalBtnHtml = btnSubmit ? btnSubmit.innerHTML : '';
    if (btnSubmit) {
        btnSubmit.disabled = true;
        btnSubmit.innerHTML = '<i class="ri-loader-4-line ri-spin"></i> Đang tạo file Word...';
    }

    try {
        const response = await fetch(url);
        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }
        
        let filename = `de_thi_${audience}.docx`;
        const disp = response.headers.get('content-disposition');
        if (disp && disp.includes('filename=')) {
            const m = disp.match(/filename=["']?([^"';]+)["']?/);
            if (m && m[1]) filename = m[1];
        }

        const blob = await response.blob();
        const blobUrl = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        window.URL.revokeObjectURL(blobUrl);

        if (typeof showToast === 'function') {
            showToast("Đã xuất file Word (.docx) thành công!", "success");
        } else {
            alert("Đã xuất file Word (.docx) thành công!");
        }
        closeExportDocxModal();
    } catch (err) {
        console.warn("Lỗi fetch blob docx, fallback sang mở link trực tiếp:", err);
        window.open(url, '_blank');
        closeExportDocxModal();
    } finally {
        if (btnSubmit) {
            btnSubmit.disabled = false;
            btnSubmit.innerHTML = originalBtnHtml;
        }
    }
}

// ----------------------------------------------------
// HÀM KHÔI PHỤC VÀ HOÀN TÁC ĐẢO ĐỀ (BẢO TOÀN ĐÁP ÁN GỐC TRƯỚC KHI XUẤT BẢN)
// ----------------------------------------------------
function getCleanUnshuffledQuizData(dataList) {
    if (!Array.isArray(dataList) || dataList.length === 0) return [];
    
    let cloned = structuredClone(dataList);
    
    // Khôi phục thứ tự câu hỏi ban đầu nếu từng bị đảo vị trí
    const hasOrigIdx = cloned.some(q => q && q._originalIndex !== undefined);
    if (hasOrigIdx) {
        cloned.sort((a, b) => {
            const idxA = (a && a._originalIndex !== undefined) ? a._originalIndex : 999999;
            const idxB = (b && b._originalIndex !== undefined) ? b._originalIndex : 999999;
            return idxA - idxB;
        });
    }
    
    // Khôi phục options và correct_answer gốc nếu từng bị đảo phương án
    cloned.forEach(q => {
        if (!q) return;
        if (Array.isArray(q._originalOptions) && q._originalOptions.length > 0) {
            q.options = [...q._originalOptions];
            if (q._originalCorrectAnswer !== undefined && q._originalCorrectAnswer !== null) {
                q.correct_answer = q._originalCorrectAnswer;
            }
        } else if (q._originalCorrectAnswer !== undefined && q._originalCorrectAnswer !== null) {
            if (q.correct_answer === undefined || q.correct_answer === null || q.correct_answer === '') {
                q.correct_answer = q._originalCorrectAnswer;
            }
        }
        delete q._originalIndex;
        delete q._originalOptions;
        delete q._originalCorrectAnswer;
    });
    
    return cloned;
}

// ----------------------------------------------------
// MODAL CẤU HÌNH VÀ LƯU XUẤT BẢN
// ----------------------------------------------------
function openPublishModal() {
    flushPendingEditorChanges();
    const dock = document.getElementById('publishDockBar');
    if (dock) dock.style.display = 'none';

    const modal = document.getElementById('publishModal');
    if (!modal) return;

    // 1. Lấy dữ liệu câu hỏi hiện tại trong Studio Editor (luôn bảo toàn câu hỏi gốc)
    const questions = getCleanUnshuffledQuizData((typeof currentData !== 'undefined' && Array.isArray(currentData)) ? currentData : []);
    let mcqList = [];
    let mcq4List = [];
    let mcqOtherList = [];
    let tfList = [];
    let saList = [];
    let essayList = [];
    let anomalyList = [];
    let auditMap = {};
    const mcqOtherCounts = {};

    questions.forEach((q, idx) => {
        const audit = analyzeQuestionAudit(q);
        auditMap[idx] = audit;
        if (audit.baseType === 'true_false') tfList.push(idx);
        else if (audit.baseType === 'short_answer') saList.push(idx);
        else if (audit.baseType === 'essay') essayList.push(idx);
        else {
            mcqList.push(idx);
            if (audit.optCount === 4) mcq4List.push(idx);
            else {
                mcqOtherList.push(idx);
                mcqOtherCounts[audit.optCount] = (mcqOtherCounts[audit.optCount] || 0) + 1;
            }
        }
        if (audit.isAbnormal) anomalyList.push(idx);
    });

    // 2. Cập nhật thẻ số lượng
    const totalEl = document.getElementById('statTotalCount');
    if (totalEl) totalEl.textContent = questions.length;
    const mcqEl = document.getElementById('statMcqCount');
    if (mcqEl) mcqEl.textContent = mcqList.length;
    const mcqSubEl = document.getElementById('statMcqSub');
    if (mcqSubEl) {
        mcqSubEl.textContent = mcqOtherList.length > 0
            ? `${mcq4List.length} chuẩn • ${mcqOtherList.length} khác`
            : 'A, B, C, D';
    }
    const tfEl = document.getElementById('statTfCount');
    if (tfEl) tfEl.textContent = tfList.length;
    const saEl = document.getElementById('statSaCount');
    if (saEl) saEl.textContent = saList.length;
    const essayEl = document.getElementById('statEssayCount');
    if (essayEl) essayEl.textContent = essayList.length;

    const mcqOtherEl = document.getElementById('statMcqOtherCount');
    if (mcqOtherEl) mcqOtherEl.textContent = mcqOtherList.length;
    const mcqOtherSubEl = document.getElementById('statMcqOtherSub');
    if (mcqOtherSubEl) {
        if (mcqOtherList.length > 0) {
            const parts = Object.keys(mcqOtherCounts)
                .map(Number)
                .sort((a, b) => b - a)
                .map(k => `${mcqOtherCounts[k]} câu ${k} ĐA`);
            mcqOtherSubEl.textContent = parts.join(' • ');
        } else {
            mcqOtherSubEl.textContent = 'Không có câu lệch 4 ĐA';
        }
    }
    const cardMcqOther = document.getElementById('cardStatMcqOther');
    if (cardMcqOther) {
        cardMcqOther.classList.toggle('has-issues', mcqOtherList.length > 0);
        cardMcqOther.classList.toggle('no-issues', mcqOtherList.length === 0);
    }

    const anomalyEl = document.getElementById('statAnomalyCount');
    if (anomalyEl) anomalyEl.textContent = anomalyList.length;
    const anomalySubEl = document.getElementById('statAnomalySub');
    if (anomalySubEl) {
        if (anomalyList.length > 0) {
            let missingAnsCnt = 0;
            let structCnt = 0;
            anomalyList.forEach(idx => {
                const tags = (auditMap[idx] && auditMap[idx].shortTags) || [];
                if (tags.some(t => t.includes('Thiếu'))) missingAnsCnt++;
                else structCnt++;
            });
            const summaryParts = [];
            if (structCnt > 0) summaryParts.push(`${structCnt} lệch phương án/nội dung`);
            if (missingAnsCnt > 0) summaryParts.push(`${missingAnsCnt} thiếu đáp án`);
            anomalySubEl.textContent = summaryParts.join(' • ') || `${anomalyList.length} câu cần kiểm tra`;
        } else {
            anomalySubEl.textContent = 'Không phát hiện bất thường';
        }
    }
    const cardAnomaly = document.getElementById('cardStatAnomaly');
    if (cardAnomaly) {
        cardAnomaly.classList.toggle('has-issues', anomalyList.length > 0);
        cardAnomaly.classList.toggle('no-issues', anomalyList.length === 0);
    }

    // 3. Cập nhật tiêu đề & tùy chọn
    const titleInput = document.getElementById('modalQuizTitle');
    const studioTitleEl = document.getElementById('studioQuizTitle');
    const existingTitle = (editingQuizSettings && editingQuizSettings.title) || (studioTitleEl && studioTitleEl.value) || "";
    if (titleInput) {
        titleInput.value = existingTitle || "Đề thi trắc nghiệm";
    }

    if (editingQuizSettings) {
        const modeEl = document.getElementById('modalQuizMode');
        if (modeEl && editingQuizSettings.mode) modeEl.value = editingQuizSettings.mode;
        const timeEl = document.getElementById('modalQuizTime');
        if (timeEl && editingQuizSettings.timeLimit) timeEl.value = editingQuizSettings.timeLimit;
        const shuffleEl = document.getElementById('modalQuizShuffle');
        if (shuffleEl && editingQuizSettings.isShuffle !== undefined) shuffleEl.checked = editingQuizSettings.isShuffle;
    }

    // 4. Lưu danh sách phân loại & render ma trận số câu
    window.currentPublishMcqList = mcqList;
    window.currentPublishMcq4List = mcq4List;
    window.currentPublishMcqOtherList = mcqOtherList;
    window.currentPublishTfList = tfList;
    window.currentPublishSaList = saList;
    window.currentPublishEssayList = essayList;
    window.currentPublishAnomalyList = anomalyList;
    window.currentPublishAuditMap = auditMap;
    publishAuditFilter = 'all';
    filterPublishType('all');

    // 5. Khởi tạo thang điểm & chia điểm từng phần trong modal
    initModalScoringUI(mcqList.length, tfList.length, saList.length, essayList.length, questions.length);
    if (typeof window.initModalCustomSelects === 'function') {
        window.initModalCustomSelects();
    }

    modal.style.display = 'flex';
}

function initModalScoringUI(mcqCount, tfCount, saCount, essayCount, totalCount) {
    const selMode = document.getElementById('modalScoringMode');
    const p1Box = document.getElementById('modalScoringPart1Box');
    if (p1Box) p1Box.style.display = mcqCount > 0 ? 'flex' : 'none';
    const p2Box = document.getElementById('modalScoringPart2Box');
    if (p2Box) p2Box.style.display = tfCount > 0 ? 'flex' : 'none';
    const p3Box = document.getElementById('modalScoringPart3Box');
    if (p3Box) p3Box.style.display = saCount > 0 ? 'flex' : 'none';
    const p4Box = document.getElementById('modalScoringPart4Box');
    if (p4Box) p4Box.style.display = essayCount > 0 ? 'flex' : 'none';

    const b1 = document.getElementById('modalPart1CountBadge');
    if (b1) b1.textContent = `${mcqCount} câu`;
    const b2 = document.getElementById('modalPart2CountBadge');
    if (b2) b2.textContent = `${tfCount} câu (4 ý a, b, c, d)`;
    const b3 = document.getElementById('modalPart3CountBadge');
    if (b3) b3.textContent = `${saCount} câu`;
    const b4 = document.getElementById('modalPart4CountBadge');
    if (b4) b4.textContent = `${essayCount} câu`;

    const emptyNotice = document.getElementById('modalScoringEmptyNotice');
    if (emptyNotice) {
        emptyNotice.style.display = totalCount === 0 ? 'block' : 'none';
    }

    if (selMode) {
        const optGdpt = selMode.querySelector('option[value="gdpt2018"]');
        if (optGdpt) {
            if (totalCount === 0) {
                optGdpt.disabled = true;
                optGdpt.textContent = 'Chuẩn Bộ GD&ĐT (GDPT 2018: tổng 10 điểm)';
            } else if (mcqCount > 0 && tfCount > 0 && saCount > 0) {
                optGdpt.disabled = false;
                optGdpt.textContent = 'Chuẩn Bộ GD&ĐT (GDPT 2018: Phần I: 3đ • Phần II: 4đ • Phần III: 3đ = 10đ)';
            } else if (mcqCount > 0 && tfCount > 0) {
                optGdpt.disabled = false;
                optGdpt.textContent = 'Chuẩn Bộ GD&ĐT (GDPT 2018: Phần I: 6đ • Phần II: 4đ = 10đ)';
            } else if (mcqCount > 0 && saCount > 0) {
                optGdpt.disabled = false;
                optGdpt.textContent = 'Chuẩn Bộ GD&ĐT (GDPT 2018: Phần I: 6đ • Phần III: 4đ = 10đ)';
            } else if (tfCount > 0 && saCount > 0) {
                optGdpt.disabled = false;
                optGdpt.textContent = 'Chuẩn Bộ GD&ĐT (GDPT 2018: Phần II: 6đ • Phần III: 4đ = 10đ)';
            } else {
                optGdpt.disabled = false;
                optGdpt.textContent = 'Chuẩn Bộ GD&ĐT (GDPT 2018: tổng 10 điểm)';
            }
        }
    }

    const existingScoring = editingQuizSettings && editingQuizSettings.scoring;
    if (existingScoring && selMode) {
        selMode.value = existingScoring.mode || 'auto';
        if (existingScoring.part1_point_per_q !== undefined) document.getElementById('modalPtPart1').value = existingScoring.part1_point_per_q;
        if (existingScoring.part2_point_per_q !== undefined) document.getElementById('modalPtPart2').value = existingScoring.part2_point_per_q;
        if (existingScoring.part3_point_per_q !== undefined) document.getElementById('modalPtPart3').value = existingScoring.part3_point_per_q;
        if (existingScoring.part4_point_per_q !== undefined) document.getElementById('modalPtPart4').value = existingScoring.part4_point_per_q;
    } else if (selMode) {
        if (tfCount > 0 || saCount > 0) {
            selMode.value = 'gdpt2018';
        } else {
            selMode.value = 'auto';
        }
        applyModalScoringPreset(mcqCount, tfCount, saCount, essayCount, totalCount);
    }
    updateModalScoringTotal();
}

function onModalScoringModeChange() {
    const mcqCount = (window.currentPublishMcqList && window.currentPublishMcqList.length) || 0;
    const tfCount = (window.currentPublishTfList && window.currentPublishTfList.length) || 0;
    const saCount = (window.currentPublishSaList && window.currentPublishSaList.length) || 0;
    const essayCount = (window.currentPublishEssayList && window.currentPublishEssayList.length) || 0;
    const questions = (typeof currentData !== 'undefined' && Array.isArray(currentData)) ? currentData : [];
    applyModalScoringPreset(mcqCount, tfCount, saCount, essayCount, questions.length);
    updateModalScoringTotal();
}

function onModalScoringInputChanged(part) {
    const selMode = document.getElementById('modalScoringMode');
    if (selMode && selMode.value !== 'custom') {
        selMode.value = 'custom';
    }
    updateModalScoringTotal();
}

function autoBalanceModalScoringTo10() {
    const mcqCount = (window.currentPublishMcqList && window.currentPublishMcqList.length) || 0;
    const tfCount = (window.currentPublishTfList && window.currentPublishTfList.length) || 0;
    const saCount = (window.currentPublishSaList && window.currentPublishSaList.length) || 0;
    const essayCount = (window.currentPublishEssayList && window.currentPublishEssayList.length) || 0;
    const totalCount = mcqCount + tfCount + saCount + essayCount;
    if (totalCount === 0) return;

    const elPt1 = document.getElementById('modalPtPart1');
    const elPt2 = document.getElementById('modalPtPart2');
    const elPt3 = document.getElementById('modalPtPart3');
    const elPt4 = document.getElementById('modalPtPart4');
    if (!elPt1 || !elPt2 || !elPt3 || !elPt4) return;

    const pt1 = parseFloat(elPt1.value) || 0;
    const pt2 = parseFloat(elPt2.value) || 0;
    const pt3 = parseFloat(elPt3.value) || 0;
    const pt4 = parseFloat(elPt4.value) || 0;

    const currentSum = (mcqCount * pt1) + (tfCount * pt2) + (saCount * pt3) + (essayCount * pt4);

    if (currentSum <= 0.01) {
        const eqPt = Math.round((10.0 / totalCount) * 1000) / 1000;
        if (elPt1 && mcqCount > 0) elPt1.value = eqPt;
        if (elPt2 && tfCount > 0) elPt2.value = eqPt;
        if (elPt3 && saCount > 0) elPt3.value = eqPt;
        if (elPt4 && essayCount > 0) elPt4.value = eqPt;
    } else {
        const factor = 10.0 / currentSum;
        if (elPt1 && mcqCount > 0 && pt1 > 0) elPt1.value = Math.round(pt1 * factor * 100) / 100;
        if (elPt2 && tfCount > 0 && pt2 > 0) elPt2.value = Math.round(pt2 * factor * 100) / 100;
        if (elPt3 && saCount > 0 && pt3 > 0) elPt3.value = Math.round(pt3 * factor * 100) / 100;
        if (elPt4 && essayCount > 0 && pt4 > 0) elPt4.value = Math.round(pt4 * factor * 100) / 100;
    }

    updateModalScoringTotal();
    if (typeof showToast === 'function') {
        showToast("✓ Đã cân bằng thang điểm về đúng 10.0 điểm!");
    }
}

function assignExactPointsToEditorQuestions(questions, mode, partPoints) {
    if (!Array.isArray(questions) || questions.length === 0) return;

    const mcqList = [];
    const tfList = [];
    const saList = [];
    const essayList = [];

    questions.forEach(q => {
        const t = (typeof getRealQuestionType === 'function') ? getRealQuestionType(q) : (q.type || 'mcq');
        if (t === 'true_false' || t === 'tf') tfList.push(q);
        else if (t === 'short_answer' || t === 'sa') saList.push(q);
        else if (t === 'essay' || t === 'tu_luan') essayList.push(q);
        else mcqList.push(q);
    });

    const totalCount = questions.length;

    if (mode === 'auto') {
        const totalCents = 1000;
        const baseCents = Math.floor(totalCents / totalCount);
        const remainderCents = totalCents - (baseCents * totalCount);

        questions.forEach((q, idx) => {
            const cents = (idx < remainderCents) ? (baseCents + 1) : baseCents;
            q.points = Math.round(cents) / 100;
        });
        return;
    }

    let t1 = 0, t2 = 0, t3 = 0, t4 = 0;
    if (mode === 'gdpt2018') {
        if (essayList.length > 0) {
            t4 = 3.0;
            if (mcqList.length > 0 && tfList.length > 0 && saList.length > 0) { t1 = 2.5; t2 = 3.0; t3 = 1.5; }
            else if (mcqList.length > 0 && tfList.length > 0) { t1 = 4.0; t2 = 3.0; }
            else if (mcqList.length > 0 && saList.length > 0) { t1 = 4.0; t3 = 3.0; }
            else if (tfList.length > 0 && saList.length > 0) { t2 = 4.0; t3 = 3.0; }
            else if (mcqList.length > 0) t1 = 7.0;
            else if (tfList.length > 0) t2 = 7.0;
            else if (saList.length > 0) t3 = 7.0;
        } else if (mcqList.length > 0 && tfList.length > 0 && saList.length > 0) {
            t1 = 3.0; t2 = 4.0; t3 = 3.0;
        } else if (mcqList.length > 0 && tfList.length > 0) {
            t1 = 6.0; t2 = 4.0;
        } else if (mcqList.length > 0 && saList.length > 0) {
            t1 = 6.0; t3 = 4.0;
        } else if (tfList.length > 0 && saList.length > 0) {
            t2 = 6.0; t3 = 4.0;
        } else if (mcqList.length > 0) t1 = 10.0;
        else if (tfList.length > 0) t2 = 10.0;
        else if (saList.length > 0) t3 = 10.0;
        else if (essayList.length > 0) t4 = 10.0;
    } else {
        const raw1 = mcqList.length * (partPoints.pt1 || 0);
        const raw2 = tfList.length * (partPoints.pt2 || 0);
        const raw3 = saList.length * (partPoints.pt3 || 0);
        const raw4 = essayList.length * (partPoints.pt4 || 0);
        const rawTotal = raw1 + raw2 + raw3 + raw4;
        if (Math.abs(rawTotal - 10.0) < 0.05) {
            t1 = raw1; t2 = raw2; t3 = raw3; t4 = raw4;
        } else if (rawTotal > 0.01) {
            const factor = 10.0 / rawTotal;
            t1 = Math.round(raw1 * factor * 100) / 100;
            t2 = Math.round(raw2 * factor * 100) / 100;
            t3 = Math.round(raw3 * factor * 100) / 100;
            t4 = Math.round(10.0 - t1 - t2 - t3, 2);
        } else {
            t1 = mcqList.length > 0 ? (mcqList.length / totalCount) * 10.0 : 0;
            t2 = tfList.length > 0 ? (tfList.length / totalCount) * 10.0 : 0;
            t3 = saList.length > 0 ? (saList.length / totalCount) * 10.0 : 0;
            t4 = essayList.length > 0 ? (essayList.length / totalCount) * 10.0 : 0;
        }
    }

    function distributePartPoints(list, targetPts) {
        if (list.length === 0) return;
        const partCents = Math.round(targetPts * 100);
        const baseCents = Math.floor(partCents / list.length);
        const remCents = partCents - (baseCents * list.length);
        list.forEach((q, idx) => {
            const cents = (idx < remCents) ? (baseCents + 1) : baseCents;
            q.points = Math.round(cents) / 100;
        });
    }

    distributePartPoints(mcqList, t1);
    distributePartPoints(tfList, t2);
    distributePartPoints(saList, t3);
    distributePartPoints(essayList, t4);
}

function applyModalScoringPreset(mcqCount, tfCount, saCount, essayCount, totalCount) {
    const sel = document.getElementById('modalScoringMode');
    if (!sel) return;
    const mode = sel.value;
    const elPt1 = document.getElementById('modalPtPart1');
    const elPt2 = document.getElementById('modalPtPart2');
    const elPt3 = document.getElementById('modalPtPart3');
    const elPt4 = document.getElementById('modalPtPart4');
    if (!elPt1 || !elPt2 || !elPt3 || !elPt4) return;

    if (mode === 'auto') {
        const pt = totalCount > 0 ? (10.0 / totalCount) : 0;
        const rounded = Math.round(pt * 1000) / 1000;
        elPt1.value = mcqCount > 0 ? rounded : 0;
        elPt2.value = tfCount > 0 ? rounded : 0;
        elPt3.value = saCount > 0 ? rounded : 0;
        elPt4.value = essayCount > 0 ? rounded : 0;
    } else if (mode === 'gdpt2018') {
        let t1 = 0, t2 = 0, t3 = 0, t4 = 0;
        if (essayCount > 0) {
            t4 = 3.0;
            if (mcqCount > 0 && tfCount > 0 && saCount > 0) { t1 = 2.5; t2 = 3.0; t3 = 1.5; }
            else if (mcqCount > 0 && tfCount > 0) { t1 = 4.0; t2 = 3.0; }
            else if (mcqCount > 0 && saCount > 0) { t1 = 4.0; t3 = 3.0; }
            else if (tfCount > 0 && saCount > 0) { t2 = 4.0; t3 = 3.0; }
            else if (mcqCount > 0) t1 = 7.0;
            else if (tfCount > 0) t2 = 7.0;
            else if (saCount > 0) t3 = 7.0;
        } else if (mcqCount > 0 && tfCount > 0 && saCount > 0) {
            t1 = 3.0; t2 = 4.0; t3 = 3.0;
        } else if (mcqCount > 0 && tfCount > 0) {
            t1 = 6.0; t2 = 4.0;
        } else if (mcqCount > 0 && saCount > 0) {
            t1 = 6.0; t3 = 4.0;
        } else if (tfCount > 0 && saCount > 0) {
            t2 = 6.0; t3 = 4.0;
        } else if (mcqCount > 0) t1 = 10.0;
        else if (tfCount > 0) t2 = 10.0;
        else if (saCount > 0) t3 = 10.0;
        else if (essayCount > 0) t4 = 10.0;

        elPt1.value = mcqCount > 0 ? (Math.round((t1 / mcqCount) * 100) / 100) : 0;
        elPt2.value = tfCount > 0 ? (Math.round((t2 / tfCount) * 100) / 100) : 0;
        elPt3.value = saCount > 0 ? (Math.round((t3 / saCount) * 100) / 100) : 0;
        elPt4.value = essayCount > 0 ? (Math.round((t4 / essayCount) * 100) / 100) : 0;
    }
}

function updateModalScoringTotal() {
    const mcqCount = (window.currentPublishMcqList && window.currentPublishMcqList.length) || 0;
    const tfCount = (window.currentPublishTfList && window.currentPublishTfList.length) || 0;
    const saCount = (window.currentPublishSaList && window.currentPublishSaList.length) || 0;
    const essayCount = (window.currentPublishEssayList && window.currentPublishEssayList.length) || 0;
    const totalCount = mcqCount + tfCount + saCount + essayCount;

    const elPt1 = document.getElementById('modalPtPart1');
    const elPt2 = document.getElementById('modalPtPart2');
    const elPt3 = document.getElementById('modalPtPart3');
    const elPt4 = document.getElementById('modalPtPart4');
    if (!elPt1 || !elPt2 || !elPt3 || !elPt4) return 10.0;

    const sel = document.getElementById('modalScoringMode');
    const mode = sel ? sel.value : 'auto';

    const pt1 = parseFloat(elPt1.value) || 0;
    const pt2 = parseFloat(elPt2.value) || 0;
    const pt3 = parseFloat(elPt3.value) || 0;
    const pt4 = parseFloat(elPt4.value) || 0;

    let tot1 = 0, tot2 = 0, tot3 = 0, tot4 = 0, total = 10.0;
    if (mode === 'auto') {
        tot1 = totalCount > 0 ? (mcqCount / totalCount) * 10.0 : 0;
        tot2 = totalCount > 0 ? (tfCount / totalCount) * 10.0 : 0;
        tot3 = totalCount > 0 ? (saCount / totalCount) * 10.0 : 0;
        tot4 = totalCount > 0 ? (essayCount / totalCount) * 10.0 : 0;

        tot1 = Math.round(tot1 * 100) / 100;
        tot2 = Math.round(tot2 * 100) / 100;
        tot3 = Math.round(tot3 * 100) / 100;
        tot4 = Math.round(tot4 * 100) / 100;
        total = 10.0;
    } else if (mode === 'gdpt2018') {
        let t1 = 0, t2 = 0, t3 = 0, t4 = 0;
        if (essayCount > 0) {
            t4 = 3.0;
            if (mcqCount > 0 && tfCount > 0 && saCount > 0) { t1 = 2.5; t2 = 3.0; t3 = 1.5; }
            else if (mcqCount > 0 && tfCount > 0) { t1 = 4.0; t2 = 3.0; }
            else if (mcqCount > 0 && saCount > 0) { t1 = 4.0; t3 = 3.0; }
            else if (tfCount > 0 && saCount > 0) { t2 = 4.0; t3 = 3.0; }
            else if (mcqCount > 0) t1 = 7.0;
            else if (tfCount > 0) t2 = 7.0;
            else if (saCount > 0) t3 = 7.0;
        } else if (mcqCount > 0 && tfCount > 0 && saCount > 0) {
            t1 = 3.0; t2 = 4.0; t3 = 3.0;
        } else if (mcqCount > 0 && tfCount > 0) {
            t1 = 6.0; t2 = 4.0;
        } else if (mcqCount > 0 && saCount > 0) {
            t1 = 6.0; t3 = 4.0;
        } else if (tfCount > 0 && saCount > 0) {
            t2 = 6.0; t3 = 4.0;
        } else if (mcqCount > 0) t1 = 10.0;
        else if (tfCount > 0) t2 = 10.0;
        else if (saCount > 0) t3 = 10.0;
        else if (essayCount > 0) t4 = 10.0;

        tot1 = t1;
        tot2 = t2;
        tot3 = t3;
        tot4 = t4;
        total = 10.0;
    } else {
        tot1 = Math.round(mcqCount * pt1 * 100) / 100;
        tot2 = Math.round(tfCount * pt2 * 100) / 100;
        tot3 = Math.round(saCount * pt3 * 100) / 100;
        tot4 = Math.round(essayCount * pt4 * 100) / 100;
        total = Math.round((tot1 + tot2 + tot3 + tot4) * 100) / 100;
    }

    const t1El = document.getElementById('modalPart1Total');
    if (t1El) t1El.textContent = `= ${tot1}đ`;
    const t2El = document.getElementById('modalPart2Total');
    if (t2El) t2El.textContent = `= ${tot2}đ`;
    const t3El = document.getElementById('modalPart3Total');
    if (t3El) t3El.textContent = `= ${tot3}đ`;
    const t4El = document.getElementById('modalPart4Total');
    if (t4El) t4El.textContent = `= ${tot4}đ`;

    const badge = document.getElementById('modalScoringBadge');
    if (badge) {
        if (Math.abs(total - 10.0) < 0.05) {
            badge.innerHTML = `<i class="ri-checkbox-circle-fill" style="color: #10b981;"></i> Tổng: 10.0 điểm`;
            badge.style.background = '#ecfdf5';
            badge.style.color = '#047857';
            badge.style.borderColor = '#a7f3d0';
        } else {
            badge.innerHTML = `<i class="ri-error-warning-fill" style="color: #f59e0b;"></i> Tổng: ${total} điểm`;
            badge.style.background = '#fef3c7';
            badge.style.color = '#b45309';
            badge.style.borderColor = '#fde68a';
        }
    }

    const helperText = document.getElementById('modalScoringHelperText');
    if (helperText) {
        if (mode === 'auto') {
            helperText.innerHTML = 'Điểm số tự động chia đều theo câu để tổng bài thi đạt đúng <b>10.0 điểm</b>.';
        } else if (mode === 'gdpt2018') {
            const partsDesc = [];
            if (tot1 > 0) partsDesc.push(`Phần I (${tot1}đ)`);
            if (tot2 > 0) partsDesc.push(`Phần II (${tot2}đ)`);
            if (tot3 > 0) partsDesc.push(`Phần III (${tot3}đ)`);
            if (tot4 > 0) partsDesc.push(`Phần IV (${tot4}đ)`);
            helperText.innerHTML = `Phân bổ chuẩn Bộ GD&ĐT: ${partsDesc.join(' • ')} = <b>10.0 điểm</b>.`;
        } else {
            if (Math.abs(total - 10.0) < 0.05) {
                helperText.innerHTML = 'Chế độ tự do: Tổng điểm các phần đạt đúng <b>10.0 điểm</b>.';
            } else {
                helperText.innerHTML = `Chế độ tự do: Tổng điểm hiện là <b>${total} điểm</b>. Bấm <a href="javascript:void(0)" onclick="autoBalanceModalScoringTo10()" style="color: #0284c7; font-weight: 700; text-decoration: underline;">Cân bằng về 10 điểm</a> để tự động chuẩn hóa đạt 10.0 điểm.`;
            }
        }
    }

    return total;
}
window.onModalScoringModeChange = onModalScoringModeChange;
window.onModalScoringInputChanged = onModalScoringInputChanged;
window.updateModalScoringTotal = updateModalScoringTotal;
window.autoBalanceModalScoringTo10 = autoBalanceModalScoringTo10;
window.assignExactPointsToEditorQuestions = assignExactPointsToEditorQuestions;

function getActivePublishFilterIndices() {
    const questions = (typeof currentData !== 'undefined' && Array.isArray(currentData)) ? currentData : [];
    if (publishAuditFilter === 'mcq') return window.currentPublishMcqList || [];
    if (publishAuditFilter === 'mcq_other') return window.currentPublishMcqOtherList || [];
    if (publishAuditFilter === 'anomaly') return window.currentPublishAnomalyList || [];
    if (publishAuditFilter === 'true_false') return window.currentPublishTfList || [];
    if (publishAuditFilter === 'short_answer') return window.currentPublishSaList || [];
    if (publishAuditFilter === 'essay') return window.currentPublishEssayList || [];
    return questions.map((_, i) => i);
}

function filterPublishType(type) {
    publishAuditFilter = type;
    document.querySelectorAll('.pub-type-card').forEach(card => card.classList.remove('active'));
    
    if (type === 'mcq') {
        const c = document.getElementById('cardStatMcq');
        if (c) c.classList.add('active');
        const l = document.getElementById('pubFilterLabel');
        if (l) l.textContent = '(trắc nghiệm nhiều lựa chọn)';
    } else if (type === 'mcq_other') {
        const c = document.getElementById('cardStatMcqOther');
        if (c) c.classList.add('active');
        const l = document.getElementById('pubFilterLabel');
        if (l) l.textContent = '(trắc nghiệm khác — lệch 4 ĐA)';
    } else if (type === 'anomaly') {
        const c = document.getElementById('cardStatAnomaly');
        if (c) c.classList.add('active');
        const l = document.getElementById('pubFilterLabel');
        if (l) l.textContent = '(câu bất thường / cần kiểm tra)';
    } else if (type === 'true_false') {
        const c = document.getElementById('cardStatTf');
        if (c) c.classList.add('active');
        const l = document.getElementById('pubFilterLabel');
        if (l) l.textContent = '(đúng / sai 4 ý a, b, c, d)';
    } else if (type === 'short_answer') {
        const c = document.getElementById('cardStatSa');
        if (c) c.classList.add('active');
        const l = document.getElementById('pubFilterLabel');
        if (l) l.textContent = '(trả lời ngắn điền số)';
    } else if (type === 'essay') {
        const c = document.getElementById('cardStatEssay');
        if (c) c.classList.add('active');
        const l = document.getElementById('pubFilterLabel');
        if (l) l.textContent = '(tự luận)';
    } else {
        const c = document.getElementById('cardStatTotal');
        if (c) c.classList.add('active');
        const l = document.getElementById('pubFilterLabel');
        if (l) l.textContent = '(tất cả các câu)';
    }

    renderPublishQuestionsGrid(type);
}

function renderPublishQuestionsGrid(filter) {
    const grid = document.getElementById('pubQuestionsGrid');
    if (!grid) return;
    grid.replaceChildren();

    const questions = (typeof currentData !== 'undefined' && Array.isArray(currentData)) ? currentData : [];
    if (!questions.length) {
        grid.innerHTML = '<div style="padding: 12px; color: #64748b; font-size: 0.88rem; font-style: italic;">Chưa có câu hỏi nào trong đề thi.</div>';
        return;
    }

    const tfSet = new Set(window.currentPublishTfList || []);
    const saSet = new Set(window.currentPublishSaList || []);
    const essaySet = new Set(window.currentPublishEssayList || []);
    const mcqOtherSet = new Set(window.currentPublishMcqOtherList || []);
    const anomalySet = new Set(window.currentPublishAnomalyList || []);
    const auditMap = window.currentPublishAuditMap || {};

    let matchedCount = 0;

    questions.forEach((q, idx) => {
        const audit = auditMap[idx] || analyzeQuestionAudit(q);
        let isMatch = true;
        let typeClass = 'btn-q-mcq';
        let typeName = audit.typeLabel || 'Trắc nghiệm';

        if (tfSet.has(idx) || audit.baseType === 'true_false') {
            typeClass = 'btn-q-tf';
            if (filter !== 'all' && filter !== 'true_false') isMatch = false;
        } else if (saSet.has(idx) || audit.baseType === 'short_answer') {
            typeClass = 'btn-q-sa';
            if (filter !== 'all' && filter !== 'short_answer') isMatch = false;
        } else if (essaySet.has(idx) || audit.baseType === 'essay') {
            typeClass = 'btn-q-essay';
            if (filter !== 'all' && filter !== 'essay') isMatch = false;
        } else {
            typeClass = 'btn-q-mcq';
            if (filter !== 'all' && filter !== 'mcq') isMatch = false;
        }

        if (filter === 'mcq_other') {
            isMatch = mcqOtherSet.has(idx) || audit.isMcqOther;
        } else if (filter === 'anomaly') {
            isMatch = anomalySet.has(idx) || audit.isAbnormal;
        }

        if (isMatch) {
            matchedCount++;
            const btn = document.createElement('button');
            btn.type = 'button';
            let extraClass = '';
            if (audit.isAbnormal) extraClass += ' btn-q-anomaly';
            else if (audit.isMcqOther) extraClass += ' btn-q-mcq-other';

            const isDetailedMode = (filter === 'mcq_other' || filter === 'anomaly');
            btn.className = `pub-q-btn ${typeClass}${extraClass}${isDetailedMode ? ' pub-q-pill' : ''}`;
            btn.dataset.idx = idx;

            if (isDetailedMode) {
                const reasonText = (filter === 'mcq_other')
                    ? `${audit.optCount} ĐA`
                    : (audit.shortTags.slice(0, 2).join(' · ') || 'Cần kiểm tra');
                btn.innerHTML = `<span>Câu ${idx + 1}</span><span class="pub-q-reason">${escapeHtml(reasonText)}</span>`;
            } else {
                btn.textContent = idx + 1;
            }

            if (audit.isAbnormal) {
                btn.title = `Câu ${idx + 1} (${typeName}): ${audit.anomalies.join(' • ')} — bấm để nhảy đến câu này`;
            } else if (audit.isMcqOther) {
                btn.title = `Câu ${idx + 1} (${typeName}) — bấm để nhảy đến câu này`;
            } else {
                btn.title = `Câu ${idx + 1} (${typeName}) - bấm để nhảy đến câu này`;
            }
            btn.onclick = () => jumpToQuestionFromPublishModal(idx);
            grid.appendChild(btn);
        }
    });

    if (matchedCount === 0) {
        if (filter === 'mcq_other') {
            grid.innerHTML = '<div style="padding: 10px 12px; color: #047857; background: #ecfdf5; border: 1px solid #a7f3d0; border-radius: 8px; font-size: 0.84rem; font-weight: 500;"><i class="ri-checkbox-circle-line"></i> Không có câu trắc nghiệm nào lệch chuẩn 4 đáp án.</div>';
        } else if (filter === 'anomaly') {
            grid.innerHTML = '<div style="padding: 10px 12px; color: #047857; background: #ecfdf5; border: 1px solid #a7f3d0; border-radius: 8px; font-size: 0.84rem; font-weight: 500;"><i class="ri-checkbox-circle-line"></i> Không phát hiện câu hỏi bất thường nào trong đề thi.</div>';
        } else {
            grid.innerHTML = '<div style="padding: 10px 12px; color: #64748b; font-size: 0.84rem; font-style: italic;">Không có câu hỏi nào thuộc nhóm này.</div>';
        }
    }
}

function jumpToQuestionFromPublishModal(qIndex) {
    currentAuditViewingIndex = qIndex;
    
    // Gọi hàm nhảy tới câu hỏi trong Studio Editor
    if (typeof jumpToQuestionCard === 'function') {
        jumpToQuestionCard(qIndex);
    } else {
        const targetCard = document.getElementById(`preview_q_${qIndex}`) || document.getElementById(`card_${qIndex}`);
        if (targetCard) {
            targetCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
            targetCard.classList.remove('publish-audit-highlight');
            void targetCard.offsetWidth;
            targetCard.classList.add('publish-audit-highlight');
            setTimeout(() => {
                targetCard.classList.remove('publish-audit-highlight');
            }, 4000);
        }
    }

    // Đánh dấu active trên chip
    document.querySelectorAll('.pub-q-btn').forEach(btn => {
        btn.classList.toggle('active-viewing', parseInt(btn.dataset.idx) === qIndex);
    });

    // Thu nhỏ modal vào thanh dock nổi
    dockPublishModalToCorner(qIndex);
}

function dockPublishModalToCorner(qIndex) {
    const modal = document.getElementById('publishModal');
    if (modal) modal.style.display = 'none';

    if (qIndex === undefined) qIndex = currentAuditViewingIndex || 0;
    const questions = (typeof currentData !== 'undefined' && Array.isArray(currentData)) ? currentData : [];
    const q = questions[qIndex];
    let typeName = 'Trắc nghiệm';
    if (q) {
        const audit = (window.currentPublishAuditMap && window.currentPublishAuditMap[qIndex]) || analyzeQuestionAudit(q);
        typeName = audit.typeLabel || 'Trắc nghiệm';
    }

    let filterProgress = '';
    if (publishAuditFilter && publishAuditFilter !== 'all') {
        const list = getActivePublishFilterIndices();
        const pos = list.indexOf(qIndex);
        if (pos !== -1) {
            filterProgress = ` • ${pos + 1}/${list.length} câu lọc`;
        }
    }

    const dock = document.getElementById('publishDockBar');
    if (dock) {
        const label = document.getElementById('dockQuestionText');
        if (label) label.textContent = `Đang xem câu ${qIndex + 1} (${typeName})${filterProgress}`;
        dock.style.display = 'flex';
    }
}

function expandPublishModal() {
    const dock = document.getElementById('publishDockBar');
    if (dock) dock.style.display = 'none';
    const modal = document.getElementById('publishModal');
    if (modal) modal.style.display = 'flex';
}

function jumpToAdjacentQuestion(delta) {
    const questions = (typeof currentData !== 'undefined' && Array.isArray(currentData)) ? currentData : [];
    if (!questions.length) return;

    if (publishAuditFilter && publishAuditFilter !== 'all') {
        const list = getActivePublishFilterIndices();
        if (list.length > 0) {
            const pos = list.indexOf(currentAuditViewingIndex);
            let nextIdx;
            if (pos === -1) {
                nextIdx = delta >= 0 ? list[0] : list[list.length - 1];
            } else {
                let nextPos = pos + delta;
                if (nextPos < 0) nextPos = 0;
                if (nextPos >= list.length) nextPos = list.length - 1;
                nextIdx = list[nextPos];
            }
            jumpToQuestionFromPublishModal(nextIdx);
            return;
        }
    }

    let nextIdx = (currentAuditViewingIndex || 0) + delta;
    if (nextIdx < 0) nextIdx = 0;
    if (nextIdx >= questions.length) nextIdx = questions.length - 1;
    jumpToQuestionFromPublishModal(nextIdx);
}

async function proceedToPublishPage() {
    flushPendingEditorChanges();
    const titleInput = document.getElementById('modalQuizTitle');
    const studioTitleEl = document.getElementById('studioQuizTitle');
    const title = (titleInput && titleInput.value.trim()) 
        || (studioTitleEl && studioTitleEl.value.trim())
        || (editingQuizSettings && editingQuizSettings.title)
        || 'Đề thi trắc nghiệm';

    const mode = (document.getElementById('modalQuizMode') && document.getElementById('modalQuizMode').value) || (editingQuizSettings && editingQuizSettings.mode) || 'exam';
    const timeLimit = parseInt(document.getElementById('modalQuizTime') && document.getElementById('modalQuizTime').value) || (editingQuizSettings && editingQuizSettings.timeLimit) || 0;
    const isShuffle = document.getElementById('modalQuizShuffle') ? document.getElementById('modalQuizShuffle').checked : (editingQuizSettings ? !!editingQuizSettings.isShuffle : true);

    const questions = getCleanUnshuffledQuizData((typeof currentData !== 'undefined' && Array.isArray(currentData)) ? currentData : []);
    const missingIndices = [];
    questions.forEach((q, idx) => {
        if (typeof analyzeQuestionAudit === 'function' && analyzeQuestionAudit(q).hasMissingAnswer) {
            missingIndices.push(idx);
        }
    });
    if (missingIndices.length > 0) {
        const listText = missingIndices.slice(0, 10).map(i => `Câu ${i + 1}`).join(', ') + (missingIndices.length > 10 ? '...' : '');
        const proceedAnyway = confirm(
            `Cảnh báo: Đề thi hiện có ${missingIndices.length} câu chưa có đáp án (${listText}).\n\n` +
            `Học sinh làm các câu này sẽ không được chấm điểm chính xác. Bạn nên quay lại thêm đáp án ngay!\n\n` +
            `Bấm "Hủy" để quay lại thêm đáp án, hoặc "OK" nếu bạn vẫn muốn tiếp tục.`
        );
        if (!proceedAnyway) {
            closePublishModal();
            if (typeof focusMissingAnswerQuestions === 'function') {
                focusMissingAnswerQuestions();
            } else if (typeof jumpToPreviewFilteredQuestion === 'function') {
                jumpToPreviewFilteredQuestion(missingIndices[0]);
            }
            return;
        }
    }

    const scoringMode = (document.getElementById('modalScoringMode') && document.getElementById('modalScoringMode').value) || 'auto';
    const mcqCnt = (window.currentPublishMcqList && window.currentPublishMcqList.length) || 0;
    const tfCnt = (window.currentPublishTfList && window.currentPublishTfList.length) || 0;
    const saCnt = (window.currentPublishSaList && window.currentPublishSaList.length) || 0;
    const essayCnt = (window.currentPublishEssayList && window.currentPublishEssayList.length) || 0;
    const totalCount = questions.length;

    let pt1 = parseFloat(document.getElementById('modalPtPart1') && document.getElementById('modalPtPart1').value) || 0;
    let pt2 = parseFloat(document.getElementById('modalPtPart2') && document.getElementById('modalPtPart2').value) || 0;
    let pt3 = parseFloat(document.getElementById('modalPtPart3') && document.getElementById('modalPtPart3').value) || 0;
    let pt4 = parseFloat(document.getElementById('modalPtPart4') && document.getElementById('modalPtPart4').value) || 0;

    if (scoringMode === 'auto') {
        const autoPt = totalCount > 0 ? (Math.round((10.0 / totalCount) * 1000) / 1000) : 0;
        pt1 = mcqCnt > 0 ? autoPt : 0;
        pt2 = tfCnt > 0 ? autoPt : 0;
        pt3 = saCnt > 0 ? autoPt : 0;
        pt4 = essayCnt > 0 ? autoPt : 0;
    }
    let totalScore = (typeof updateModalScoringTotal === 'function') ? updateModalScoringTotal() : 10.0;

    // Đảm bảo tổng trên 1 đề xuất bản phải đủ 10.0 điểm
    if (totalCount > 0 && Math.abs(totalScore - 10.0) >= 0.05) {
        const confirmBal = confirm(
            `Tổng điểm của đề thi hiện tại là ${totalScore} điểm (chưa đạt chuẩn 10.0 điểm).\n\n` +
            `Bạn có muốn hệ thống tự động cân bằng điểm các câu để tổng đạt đúng 10.0 điểm rồi tiếp tục không?`
        );
        if (confirmBal) {
            autoBalanceModalScoringTo10();
            pt1 = parseFloat(document.getElementById('modalPtPart1') && document.getElementById('modalPtPart1').value) || 0;
            pt2 = parseFloat(document.getElementById('modalPtPart2') && document.getElementById('modalPtPart2').value) || 0;
            pt3 = parseFloat(document.getElementById('modalPtPart3') && document.getElementById('modalPtPart3').value) || 0;
            pt4 = parseFloat(document.getElementById('modalPtPart4') && document.getElementById('modalPtPart4').value) || 0;
            totalScore = 10.0;
        } else {
            return;
        }
    }

    const scoringSettings = {
        mode: scoringMode,
        total_score: 10.0,
        part1_point_per_q: pt1,
        part2_point_per_q: pt2,
        part3_point_per_q: pt3,
        part4_point_per_q: pt4
    };

    // Gán điểm từng câu trực tiếp vào danh sách câu hỏi sao cho tổng đúng 10.00 điểm
    assignExactPointsToEditorQuestions(questions, scoringMode, { pt1, pt2, pt3, pt4 });
    
    const payload = {
        title: title,
        data: questions,
        questions: questions,
        mode: mode,
        time_limit: timeLimit,
        is_shuffle: isShuffle,
        creator_id: (typeof authToken !== 'undefined') ? authToken : '',
        status: 'published',
        settings: {
            scoring: scoringSettings
        }
    };

    const targetId = (typeof editingQuizId !== 'undefined' && editingQuizId) ? editingQuizId : null;
    if (targetId) payload.quiz_id = targetId;

    // Khi đang sửa đề đã tồn tại và đã đăng nhập: lưu thẳng bản sửa lên máy chủ trước khi chuyển trang cấu hình
    if (targetId && typeof authToken !== 'undefined' && authToken) {
        showStudioLoader({
            title: "Đang lưu thay đổi đề thi...",
            subtitle: "Đang đồng bộ câu hỏi và đáp án mới lên máy chủ..."
        });
        try {
            const serverPayload = {
                quiz_id: targetId,
                title: title,
                data: questions,
                mode: mode,
                time_limit: timeLimit,
                is_shuffle: isShuffle,
                creator_id: authToken,
                status: 'published',
                settings: {
                    scoring: scoringSettings
                }
            };
            const saveRes = await fetch(`${API_BASE_URL}/api/save_quiz`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${authToken}`
                },
                body: JSON.stringify(serverPayload)
            });
            const saveJson = await saveRes.json().catch(() => ({}));
            if (!saveRes.ok || saveJson.status !== 'success') {
                hideStudioLoader();
                alert("Không thể lưu thay đổi đề thi: " + (saveJson.detail || saveJson.message || "Vui lòng thử lại!"));
                return;
            }
            window.hasUnsavedStudioChanges = false;
            window.isCurrentQuizPublished = true;
            editingQuizSettings = { title, mode, timeLimit, isShuffle };
            try {
                localStorage.removeItem(`quiz_progress_${targetId}`);
                sessionStorage.removeItem(`quiz_progress_${targetId}`);
            } catch (e) {}
            payload.savedToServer = true;
            payload.savedAt = Date.now();
        } catch (saveErr) {
            hideStudioLoader();
            console.error("Save before publish error:", saveErr);
            alert("Lỗi kết nối máy chủ khi lưu thay đổi đề thi! Vui lòng thử lại.");
            return;
        }
        hideStudioLoader();
    }

    pruneStalePublishSessionStorage(targetId);

    let savedPending = false;
    try {
        sessionStorage.setItem('pending_publish_quiz', JSON.stringify(payload));
        savedPending = true;
    } catch (e) {
        try {
            sessionStorage.removeItem('export_quiz_data');
            sessionStorage.removeItem('editor_quiz_data');
            sessionStorage.setItem('pending_publish_quiz', JSON.stringify(payload));
            savedPending = true;
        } catch (err2) {
            console.warn('Could not save pending_publish_quiz to sessionStorage:', err2);
        }
    }

    if (!savedPending && !targetId) {
        alert("Dữ liệu đề thi quá lớn so với bộ nhớ tạm trình duyệt nên chưa thể chuyển sang trang tùy chọn xuất bản. Vui lòng giảm bớt kích thước ảnh hoặc bấm lưu lại.");
        return;
    }

    try {
        sessionStorage.setItem('export_quiz_data', JSON.stringify(payload));
    } catch (e) {}
    if (targetId) {
        try {
            sessionStorage.setItem(`publish_quiz_${targetId}`, JSON.stringify(payload));
        } catch (e) {}
    }

    closePublishModal();
    const dock = document.getElementById('publishDockBar');
    if (dock) dock.style.display = 'none';

    window.allowStudioNavigationWithoutPrompt = true;
    window.isNavigatingToPublish = true;
    if (targetId) {
        window.location.href = `/publish?id=${encodeURIComponent(targetId)}`;
    } else {
        window.location.href = `/publish`;
    }
}

function closePublishModal() {
    const modal = document.getElementById('publishModal');
    if (modal) modal.style.display = 'none';
    const dock = document.getElementById('publishDockBar');
    if (dock) dock.style.display = 'none';
}

async function confirmPublishQuiz() {
    flushPendingEditorChanges();
    const title = document.getElementById('modalQuizTitle').value.trim();
    if (!title) return alert("Vui lòng nhập tên bài kiểm tra!");

    if (!authToken) {
        alert("Vui lòng đăng nhập tài khoản giáo viên để lưu và xuất bản đề thi!");
        window.location.href = "/dang-nhap";
        return;
    }

    const mode = document.getElementById('modalQuizMode').value;
    const timeLimit = parseInt(document.getElementById('modalQuizTime').value) || 0;
    const isShuffle = document.getElementById('modalQuizShuffle').checked;

    const cleanQuestions = getCleanUnshuffledQuizData((typeof currentData !== 'undefined' && Array.isArray(currentData)) ? currentData : []);
    const missingIndices = [];
    cleanQuestions.forEach((q, idx) => {
        if (typeof analyzeQuestionAudit === 'function' && analyzeQuestionAudit(q).hasMissingAnswer) {
            missingIndices.push(idx);
        }
    });
    if (missingIndices.length > 0) {
        const listText = missingIndices.slice(0, 10).map(i => `Câu ${i + 1}`).join(', ') + (missingIndices.length > 10 ? '...' : '');
        const proceedAnyway = confirm(
            `Cảnh báo: Đề thi hiện có ${missingIndices.length} câu chưa có đáp án (${listText}).\n\n` +
            `Học sinh làm các câu này sẽ không được chấm điểm chính xác. Bạn nên quay lại thêm đáp án ngay!\n\n` +
            `Bấm "Hủy" để quay lại thêm đáp án, hoặc "OK" nếu bạn vẫn muốn tiếp tục.`
        );
        if (!proceedAnyway) {
            closePublishModal();
            if (typeof focusMissingAnswerQuestions === 'function') {
                focusMissingAnswerQuestions();
            } else if (typeof jumpToPreviewFilteredQuestion === 'function') {
                jumpToPreviewFilteredQuestion(missingIndices[0]);
            }
            return;
        }
    }
    const scoringMode = (document.getElementById('modalScoringMode') && document.getElementById('modalScoringMode').value) || 'auto';
    const mcqCnt = (window.currentPublishMcqList && window.currentPublishMcqList.length) || 0;
    const tfCnt = (window.currentPublishTfList && window.currentPublishTfList.length) || 0;
    const saCnt = (window.currentPublishSaList && window.currentPublishSaList.length) || 0;
    const essayCnt = (window.currentPublishEssayList && window.currentPublishEssayList.length) || 0;
    const totalCount = cleanQuestions.length;

    let pt1 = parseFloat(document.getElementById('modalPtPart1') && document.getElementById('modalPtPart1').value) || 0;
    let pt2 = parseFloat(document.getElementById('modalPtPart2') && document.getElementById('modalPtPart2').value) || 0;
    let pt3 = parseFloat(document.getElementById('modalPtPart3') && document.getElementById('modalPtPart3').value) || 0;
    let pt4 = parseFloat(document.getElementById('modalPtPart4') && document.getElementById('modalPtPart4').value) || 0;

    let totalScore = (typeof updateModalScoringTotal === 'function') ? updateModalScoringTotal() : 10.0;

    // Đảm bảo tổng trên 1 đề xuất bản phải đủ 10.0 điểm
    if (totalCount > 0 && Math.abs(totalScore - 10.0) >= 0.05) {
        const confirmBal = confirm(
            `Tổng điểm của đề thi hiện tại là ${totalScore} điểm (chưa đạt chuẩn 10.0 điểm).\n\n` +
            `Bạn có muốn hệ thống tự động cân bằng điểm các câu để tổng đạt đúng 10.0 điểm rồi tiếp tục lưu và xuất bản không?`
        );
        if (confirmBal) {
            autoBalanceModalScoringTo10();
            pt1 = parseFloat(document.getElementById('modalPtPart1') && document.getElementById('modalPtPart1').value) || 0;
            pt2 = parseFloat(document.getElementById('modalPtPart2') && document.getElementById('modalPtPart2').value) || 0;
            pt3 = parseFloat(document.getElementById('modalPtPart3') && document.getElementById('modalPtPart3').value) || 0;
            pt4 = parseFloat(document.getElementById('modalPtPart4') && document.getElementById('modalPtPart4').value) || 0;
            totalScore = 10.0;
        } else {
            return;
        }
    }

    const scoringSettings = {
        mode: scoringMode,
        total_score: 10.0,
        part1_point_per_q: pt1,
        part2_point_per_q: pt2,
        part3_point_per_q: pt3,
        part4_point_per_q: pt4
    };

    // Gán điểm từng câu trực tiếp vào danh sách câu hỏi sao cho tổng đúng 10.00 điểm
    assignExactPointsToEditorQuestions(cleanQuestions, scoringMode, { pt1, pt2, pt3, pt4 });

    const btn = document.getElementById('btnConfirmPublish');
    if (btn) {
        btn.innerText = "⏳ Đang lưu đề thi...";
        btn.disabled = true;
    }

    closePublishModal();
    showStudioLoader({
        title: "🚀 Đang lưu & xuất bản đề thi...",
        subtitle: "Đang đồng bộ dữ liệu câu hỏi, hình ảnh và công thức lên máy chủ..."
    });

    try {
        const payload = {
            title: title,
            data: cleanQuestions,
            mode: mode,
            time_limit: timeLimit,
            is_shuffle: isShuffle,
            creator_id: authToken,
            status: "published",
            settings: {
                scoring: scoringSettings
            }
        };
        if (editingQuizId) payload.quiz_id = editingQuizId;

        const response = await fetch(`${API_BASE_URL}/api/save_quiz`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const result = await response.json();

        if (result.status === 'success') {
            editingQuizId = result.quiz_id;
            window.isCurrentQuizPublished = true;
            window.hasUnsavedStudioChanges = false;
            window.draftImageKeys = [];
            sessionStorage.removeItem('editor_draft_images');
            sessionStorage.removeItem('editor_pending_task_id');
            editingQuizSettings = { title, mode, timeLimit, isShuffle };
            document.getElementById('studioQuizTitle').value = title;
            saveDraftToSession(false);

            hideStudioLoader();

            const deleteLabel = document.getElementById('discardOrDeleteLabel');
            if (deleteLabel) deleteLabel.innerText = "Xóa đề";
            const btnDiscard = document.getElementById('btnDiscardOrDelete');
            if (btnDiscard) btnDiscard.title = "Xóa đề thi này khỏi hệ thống";

            showSuccessModal(result.quiz_id);
        } else {
            hideStudioLoader();
            alert("Lỗi lưu đề thi: " + (result.detail || "Không rõ nguyên nhân"));
        }
    } catch(e) {
        hideStudioLoader();
        console.error(e);
        alert("Lỗi khi kết nối với máy chủ!");
    } finally {
        hideStudioLoader();
        if (btn) {
            btn.innerText = "🚀 Lưu & xuất bản ngay";
            btn.disabled = false;
        }
    }
}

function slugifyVietnamese(text) {
    if (!text || typeof text !== 'string') return '';
    return text
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[đĐ]/g, 'd')
        .replace(/[^a-z0-9\s-]/g, '')
        .trim()
        .replace(/[\s_]+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-+|-+$/g, '');
}

function showSuccessModal(quizId) {
    const modal = document.getElementById('successModal');
    if (!modal) return;
    try {
        localStorage.removeItem(`quiz_progress_${quizId}`);
        sessionStorage.removeItem(`quiz_progress_${quizId}`);
    } catch(e) {}

    document.getElementById('successQuizCode').innerText = quizId;
    const origin = (window.location.origin && window.location.origin !== "null") ? window.location.origin : "";
    const title = (document.getElementById('studioQuizTitle')?.value || '').trim();
    const slug = slugifyVietnamese(title);
    const fullShareUrl = slug ? `${origin}/thi/${encodeURIComponent(quizId)}/${slug}` : `${origin}/thi/${encodeURIComponent(quizId)}`;
    
    document.getElementById('successShareLink').value = fullShareUrl;
    modal.style.display = 'flex';
}

function closeSuccessModal() {
    const modal = document.getElementById('successModal');
    if (modal) modal.style.display = 'none';
}

function copyShareLink() {
    const input = document.getElementById('successShareLink');
    if (!input) return;
    input.select();
    navigator.clipboard.writeText(input.value);
    
    const copyBtn = document.getElementById('btnCopyShareLink');
    const origText = copyBtn.innerText;
    copyBtn.innerText = "✓ Đã copy!";
    copyBtn.style.background = "#10b981";
    setTimeout(() => {
        copyBtn.innerText = origText;
        copyBtn.style.background = "";
    }, 2000);
    showToast("Đã sao chép link chia sẻ!");
}

function copyCurrentStudioLink() {
    if (!editingQuizId) {
        alert("Đề thi này chưa được lưu hoặc xuất bản. Vui lòng bấm 'Lưu & xuất bản' trước!");
        return;
    }
    const origin = (window.location.origin && window.location.origin !== "null") ? window.location.origin : "";
    const title = (document.getElementById('studioQuizTitle')?.value || '').trim();
    const slug = slugifyVietnamese(title);
    const fullShareUrl = slug ? `${origin}/thi/${encodeURIComponent(editingQuizId)}/${slug}` : `${origin}/thi/${encodeURIComponent(editingQuizId)}`;
    
    navigator.clipboard.writeText(fullShareUrl).then(() => {
        showToast("✓ Đã sao chép link đề thi!");
    }).catch(() => {
        prompt("Link làm bài của học sinh:", fullShareUrl);
    });
}

function openTestQuizLink() {
    const input = document.getElementById('successShareLink');
    if (input && input.value) {
        window.open(input.value, '_blank');
    }
}

// ----------------------------------------------------
// ĐIỀU HƯỚNG QUAY LẠI & DỌN DẸP DỮ LIỆU
// ----------------------------------------------------
function extractImageKeysFromClient(data) {
    if (!data) return [];
    try {
        const str = JSON.stringify(data);
        const matches = str.match(/(?:quizzes|temp)\/images\/[a-zA-Z0-9\-_.]+\.(?:png|jpg|jpeg|gif|webp|svg)/gi);
        return matches ? Array.from(new Set(matches)) : [];
    } catch(e) {
        return [];
    }
}

async function discardCurrentDraft() {
    try {
        const storedImages = JSON.parse(sessionStorage.getItem('editor_draft_images') || '[]');
        const currentImages = extractImageKeysFromClient(currentData);
        const allImages = Array.from(new Set([...(window.draftImageKeys || []), ...storedImages, ...currentImages]));
        
        await fetch(`${API_BASE_URL}/api/discard_draft`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ images: allImages, quiz_data: currentData })
        });
    } catch(e) {
        console.warn("Lỗi khi hủy draft:", e);
    } finally {
        sessionStorage.removeItem('editor_quiz_id');
        sessionStorage.removeItem('editor_quiz_data');
        sessionStorage.removeItem('editor_quiz_title');
        sessionStorage.removeItem('editor_quiz_settings');
        sessionStorage.removeItem('editor_draft_images');
        sessionStorage.removeItem('editor_pending_task_id');
        window.draftImageKeys = [];
        window.isCurrentQuizPublished = true;
    }
}

async function handleDiscardOrDelete() {
    if (editingQuizId) {
        const confirmDel = confirm(
            "🗑️ XÁC NHẬN XÓA ĐỀ THI:\n\n" +
            "Bạn có chắc chắn muốn đưa đề thi này vào thùng rác không?\n" +
            "Học sinh sẽ không thể tiếp tục truy cập bài thi này."
        );
        if (!confirmDel) return;

        showStudioLoader({
            title: "🗑️ Đang chuyển đề thi vào thùng rác...",
            subtitle: "Đang cập nhật trạng thái đề thi trên máy chủ..."
        });

        try {
            const res = await fetch(`${API_BASE_URL}/api/teacher/quiz_action`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ teacher_token: authToken, quiz_id: editingQuizId, action: 'trash' })
            });
            const data = await res.json();
            if (res.ok && data.status === 'success') {
                alert("Đã đưa đề thi vào thùng rác!");
                window.hasUnsavedStudioChanges = false;
                window.allowStudioNavigationWithoutPrompt = true;
                window.location.href = "/giao-vien";
            } else {
                hideStudioLoader();
                alert("Lỗi khi xóa: " + (data.detail || "Không thể xóa đề thi"));
            }
        } catch(e) {
            hideStudioLoader();
            alert("Lỗi kết nối máy chủ");
        }
        return;
    }

    const confirmDiscard = confirm(
        "⚠️ XÁC NHẬN HỦY BỎ BẢN NHÁP:\n\n" +
        "Toàn bộ câu hỏi và hình ảnh vừa phân tích sẽ bị XÓA VĨNH VIỄN khỏi hệ thống (database và Cloudflare R2).\n" +
        "Hành động này giúp giải phóng hoàn toàn dung lượng lưu trữ.\n\n" +
        "Bạn có chắc chắn muốn hủy bỏ không?"
    );
    if (!confirmDiscard) return;

    showStudioLoader({
        title: "🧹 Đang dọn sạch dữ liệu và hình ảnh tạm...",
        subtitle: "Đang giải phóng dung lượng bộ nhớ và Cloudflare R2..."
    });
    await discardCurrentDraft();
    window.hasUnsavedStudioChanges = false;
    window.allowStudioNavigationWithoutPrompt = true;
    window.location.href = "/giao-vien";
}

async function handleDiscardAndExit() {
    return handleDiscardOrDelete();
}

async function handleBackToDashboard() {
    // Nếu là đề thi mới tải lên chưa xuất bản vào cơ sở dữ liệu
    if (!editingQuizId && !window.isCurrentQuizPublished && currentData && currentData.length > 0) {
        const confirmExit = confirm(
            "⚠️ BẠN CHƯA XUẤT BẢN ĐỀ THI!\n\n" +
            "Nếu quay lại bây giờ mà không xuất bản, toàn bộ câu hỏi và hình ảnh tạm thời sẽ được HỦY BỎ HOÀN TOÀN để tránh làm đầy dữ liệu hệ thống (database và Cloudflare R2).\n\n" +
            "• Chọn [OK]: Hủy đề & dọn sạch dung lượng để về trang chủ.\n" +
            "• Chọn [Cancel]: Ở lại Studio để tiếp tục chỉnh sửa hoặc xuất bản."
        );
        if (!confirmExit) return;

        showStudioLoader({
            title: "🧹 Đang dọn sạch dữ liệu tạm thời...",
            subtitle: "Đang chuẩn bị đưa bạn quay lại bảng điều khiển..."
        });
        await discardCurrentDraft();
        window.hasUnsavedStudioChanges = false;
        window.allowStudioNavigationWithoutPrompt = true;
        window.location.href = "/giao-vien";
        return;
    }

    if (editingQuizId && window.hasUnsavedStudioChanges) {
        const confirmLeaveEdit = confirm(
            "Bạn có thay đổi chưa được lưu hoặc xuất bản lại!\n\n" +
            "Nếu quay lại bảng điều khiển bây giờ, các chỉnh sửa vừa rồi sẽ chưa được cập nhật lên máy chủ.\n\n" +
            "• Chọn [OK]: Bỏ thay đổi và quay lại.\n" +
            "• Chọn [Cancel]: Ở lại Studio để lưu hoặc xuất bản."
        );
        if (!confirmLeaveEdit) return;
        window.allowStudioNavigationWithoutPrompt = true;
    }
    
    window.location.href = "/giao-vien";
}

// Hỏi xác nhận khi giáo viên đóng/tải lại/thoát tab giữa chừng khi chưa lưu hoặc chưa xuất bản
window.addEventListener('beforeunload', (e) => {
    if (hasPendingStudioExitWarning()) {
        e.preventDefault();
        e.returnValue = '';
    }
});

// Tự động dọn dẹp R2 chỉ khi trang thực sự rời đi mà chưa xuất bản (tránh xóa nhầm khi user chọn "Ở lại" hoặc chuyển sang /publish)
window.addEventListener('pagehide', () => {
    if (!window.isNavigatingToPublish && !editingQuizId && !window.isCurrentQuizPublished && currentData && currentData.length > 0) {
        const storedImages = JSON.parse(sessionStorage.getItem('editor_draft_images') || '[]');
        const currentImages = extractImageKeysFromClient(currentData);
        const allImages = Array.from(new Set([...(window.draftImageKeys || []), ...storedImages, ...currentImages]));
        if (allImages.length > 0) {
            const payload = JSON.stringify({ images: allImages, quiz_data: currentData });
            const blob = new Blob([payload], { type: 'application/json' });
            navigator.sendBeacon(`${API_BASE_URL}/api/discard_draft`, blob);
        }
    }
});

// ----------------------------------------------------
// TIỆN ÍCH HIỂN THỊ THÔNG BÁO (TOAST)
// ----------------------------------------------------
function showToast(message) {
    const toast = document.getElementById('studioToast');
    if (!toast) return;
    toast.innerText = message;
    toast.style.display = 'block';
    
    setTimeout(() => {
        toast.style.display = 'none';
    }, 2500);
}

function escapeHtml(text) {
    if (!text) return "";
    return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function formatCrossCheckAnswerHtml(val) {
    if (val === null || val === undefined || val === '') return 'Chưa rõ';
    if (typeof val === 'object') {
        const keys = Object.keys(val);
        const tfKeys = ['a', 'b', 'c', 'd'];
        if (keys.some(k => tfKeys.includes(k.toLowerCase()))) {
            const ordered = [...tfKeys.filter(k => Object.prototype.hasOwnProperty.call(val, k)), ...keys.filter(k => !tfKeys.includes(k.toLowerCase()))];
            return ordered.map(k => {
                const v = val[k];
                const label = v === true ? 'Đúng' : (v === false ? 'Sai' : escapeHtml(String(v)));
                return `${escapeHtml(k)}) ${label}`;
            }).join(' · ');
        }
        return escapeHtml(JSON.stringify(val));
    }
    let safe = escapeHtml(String(val));
    safe = safe.replace(/&lt;(\/?(?:sub|sup|b|strong|i|em|u))&gt;/gi, '<$1>');
    safe = safe.replace(/&lt;br\s*\/?&gt;/gi, '<br>');
    return formatSubscriptsAndFormulas(safe);
}


// Gán nhanh câu lệnh mẫu cho AI rà soát
function setAIQuickPrompt(text) {
    const input = document.getElementById('aiCustomPrompt');
    if (input) {
        input.value = text;
        input.focus();
    }
}

// ----------------------------------------------------
// TÍNH NĂNG AI THÔNG MINH: GỢI Ý ĐÁP ÁN, KIỂM TRA CHÉO & SINH CÂU TƯƠNG TỰ
// ----------------------------------------------------

window.confirmAISuggestedAnswer = function(qIndex, event) {
    if (event) event.stopPropagation();
    if (!currentData[qIndex]) return;
    delete currentData[qIndex].is_ai_suggested;
    delete currentData[qIndex].ai_suggestion_note;
    syncDataToEditor();
    renderPreviewAll();
    saveDraftToSession();
    showToast("Đã xác nhận đáp án do AI đề xuất!");
};

window.runCrossCheckAI = async function() {
    // Fail-fast client check
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        showAIDiagnosticModal({
            error_code: 'OFFLINE_NO_INTERNET',
            error_name: 'Thiết bị mất kết nối Internet',
            cause: 'Máy tính hoặc điện thoại của bạn đang bị ngắt kết nối mạng Internet.',
            solution: 'Vui lòng kiểm tra lại kết nối mạng trước khi kiểm tra chéo.',
            technical_detail: 'navigator.onLine is false'
        });
        return;
    }
    if (!currentData || currentData.length === 0) {
        showAIDiagnosticModal({
            error_code: 'EMPTY_QUIZ_DATA',
            error_name: 'Đề thi trống (0 câu hỏi)',
            cause: 'Hiện tại chưa có câu hỏi nào trong đề thi để kiểm tra chéo.',
            solution: 'Vui lòng thêm ít nhất một câu hỏi trước khi chạy kiểm tra chéo.',
            technical_detail: 'currentData is empty'
        });
        return;
    }
    const btn = document.getElementById('btnCrossCheckAI');
    const origHtml = btn ? btn.innerHTML : '';
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<i class="ri-loader-4-line ri-spin"></i> Đang đối chiếu...';
    }
    let crossProgress = 15;
    if (typeof showStudioLoader === 'function') {
        showStudioLoader({
            title: "Đang giải độc lập & kiểm tra chéo đáp án...",
            subtitle: "Đang nạp câu hỏi và chuẩn bị giải độc lập...",
            showProgress: true,
            progress: crossProgress
        });
    }
    const crossTimer = setInterval(() => {
        if (crossProgress < 45) {
            crossProgress += 9;
            updateStudioLoader({ progress: crossProgress, subtitle: "AI đang tự tính toán và giải từng câu hỏi..." });
        } else if (crossProgress < 85) {
            crossProgress += 5;
            updateStudioLoader({ progress: crossProgress, subtitle: "Đang so khớp kết quả AI với đáp án ban đầu..." });
        }
    }, 600);
    try {
        const lightweightQuiz = buildLightweightAIQuizPayload(currentData);
        const { res, data } = await postAIWithFallback('/api/teacher/cross_check_answers', {
            teacher_token: authToken || '',
            quiz_data: lightweightQuiz
        });
        if (typeof hideStudioLoader === 'function') hideStudioLoader();
        if (typeof crossTimer !== 'undefined') clearInterval(crossTimer);

        if (res.ok && data.status === 'success') {
            const rawQuiz = data.quiz_data || data.data || [];
            if (Array.isArray(rawQuiz) && rawQuiz.length > 0) {
                currentData = rawQuiz.map((q, idx) => mergeAIQuestionPreservingMeta(q, currentData[idx]));
            }
            const totalChecked = data.total_checked || data.total_questions || currentData.length;
            const mismatches = (data.mismatches_found !== undefined) ? data.mismatches_found : ((data.mismatch_count !== undefined) ? data.mismatch_count : (data.mismatches ? data.mismatches.length : 0));
            syncDataToEditor();
            renderPreviewAll();
            saveDraftToSession();
            if (mismatches > 0) {
                setTimeout(() => {
                    const firstWarn = document.querySelector('.cross-check-warning-box');
                    if (firstWarn) {
                        firstWarn.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    }
                }, 300);
                alert(`⚠️ KẾT QUẢ KIỂM TRA CHÉO:\n\nĐã đối soát xong ${totalChecked} câu hỏi.\nPhát hiện ${mismatches} câu hỏi có đáp án AI giải KHÁC với đáp án ban đầu!\n\nHệ thống đã đánh dấu các khung cảnh báo MÀU CAM tại từng câu hỏi tương ứng trong Studio để bạn rà soát và quyết định cập nhật.`);
            } else {
                alert(`✅ KẾT QUẢ KIỂM TRA CHÉO:\n\nĐã đối soát toàn bộ ${totalChecked} câu hỏi.\n100% đáp án của giáo viên trùng khớp hoàn toàn với kết quả AI giải độc lập! Không phát hiện câu nào có nghi vấn.`);
            }
        } else {
            showAIDiagnosticModal(data);
        }
    } catch(err) {
        console.error("Cross-check error:", err);
        showAIDiagnosticModal({
            error_code: 'NETWORK_ERROR',
            error_name: 'Lỗi mạng khi kiểm tra chéo đáp án',
            cause: 'Không thể gửi yêu cầu kiểm tra chéo tới máy chủ do lỗi kết nối mạng.',
            solution: '1. Kiểm tra đường truyền Internet.\n2. Bấm thử lại thao tác.',
            technical_detail: err.message || String(err)
        });
    } finally {
        if (typeof crossTimer !== 'undefined') clearInterval(crossTimer);
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = origHtml || '<i class="ri-scales-3-line"></i> Kiểm tra chéo đáp án';
        }
        if (typeof hideStudioLoader === 'function') hideStudioLoader();
    }
};

window.acceptAICrossCheckAnswer = function(qIndex) {
    if (!currentData[qIndex] || !currentData[qIndex].cross_check_info) return;
    const info = currentData[qIndex].cross_check_info;
    const aiAns = info.ai_answer;
    if (aiAns !== undefined && aiAns !== null) {
        const qType = getRealQuestionType(currentData[qIndex]);
        if (qType === 'mcq' && Array.isArray(currentData[qIndex].options)) {
            const rawAi = String(aiAns).trim();
            const cleanedAi = rawAi.replace(/^(?:đáp\s*án(?:\s*đúng)?|chọn|kết\s*quả|answer|dap\s*an)\s*[:\-]?\s*/i, '').trim();
            const aiLetterMatch = cleanedAi.match(/^\*?\s*([A-F])(?:[\.\:\)]|\s*$)/i);
            const aiLetter = aiLetterMatch ? aiLetterMatch[1].toUpperCase() : '';
            let foundOpt = currentData[qIndex].options.find((opt, optIdx) => {
                if (opt === aiAns || opt === cleanedAi) return true;
                const optLetterMatch = String(opt).trim().match(/^\*?\s*([A-F])(?:[\.\:\)]|\s*$)/i);
                const optLetter = optLetterMatch ? optLetterMatch[1].toUpperCase() : String.fromCharCode(65 + optIdx);
                return Boolean(aiLetter && optLetter === aiLetter);
            });
            currentData[qIndex].correct_answer = foundOpt || aiAns;
        } else {
            currentData[qIndex].correct_answer = aiAns;
        }
        if (info.ai_explain && (!currentData[qIndex].explain || currentData[qIndex].explain.trim().length === 0)) {
            currentData[qIndex].explain = info.ai_explain;
        }
    }
    delete currentData[qIndex].has_cross_check_warning;
    delete currentData[qIndex].cross_check_info;
    syncDataToEditor();
    renderPreviewAll();
    saveDraftToSession();
    showToast("Đã cập nhật sang đáp án do AI giải!");
};

window.dismissAICrossCheck = function(qIndex) {
    if (!currentData[qIndex]) return;
    delete currentData[qIndex].has_cross_check_warning;
    delete currentData[qIndex].cross_check_info;
    renderPreviewAll();
    saveDraftToSession();
    showToast("Đã giữ lại đáp án của giáo viên.");
};

let activeSimilarBaseIndex = null;
let activeGeneratedSimilarQuestions = [];

window.openSimilarModal = function(qIndex) {
    if (!currentData[qIndex]) return;
    activeSimilarBaseIndex = qIndex;
    activeGeneratedSimilarQuestions = [];
    
    const modal = document.getElementById('similarQuestionModal');
    const preview = document.getElementById('similarBaseQPreview');
    const resContainer = document.getElementById('simResultsContainer');
    const addBtn = document.getElementById('btnAddSimilarToQuiz');
    const runBtn = document.getElementById('btnRunGenerateSimilar');

    const baseQ = currentData[qIndex];
    let qClean = (baseQ.question || '').replace(/^(?:(?:\[|\()?\s*(?:Câu|Bài|Question|Q)\s*\d+[\.\:\-\/\)]?\s*(?:\]|\))?|\d+[\.\:\)\/])\s*/i, '');
    let optsHtml = '';
    if (Array.isArray(baseQ.options)) {
        optsHtml = `<div style="margin-top: 6px; display: grid; grid-template-columns: 1fr 1fr; gap: 4px; font-size: 0.85rem; color: #475569;">
            ${baseQ.options.map(o => `<div>• ${formatSubscriptsAndFormulas(escapeHtml(o))}</div>`).join('')}
        </div>`;
    }
    let ansHtml = baseQ.correct_answer ? `<div style="margin-top: 6px; font-size: 0.85rem; font-weight: 600; color: #16a34a;">Đáp án: ${escapeHtml(typeof baseQ.correct_answer === 'object' ? JSON.stringify(baseQ.correct_answer) : String(baseQ.correct_answer))}</div>` : '';

    if (preview) {
        preview.innerHTML = `
            <div style="font-weight: 700; color: #1e293b; margin-bottom: 4px;">Câu gốc (Câu ${qIndex + 1}):</div>
            <div style="color: #334155; line-height: 1.4;">${formatSubscriptsAndFormulas(escapeHtml(qClean))}</div>
            ${optsHtml}
            ${ansHtml}
        `;
    }

    if (resContainer) resContainer.style.display = 'none';
    if (addBtn) addBtn.style.display = 'none';
    if (runBtn) {
        runBtn.disabled = false;
        runBtn.innerHTML = '<i class="ri-sparkling-fill"></i> Tạo ngay với AI';
    }

    if (modal) {
        if (typeof window.initEditorExtraCustomSelects === 'function') {
            window.initEditorExtraCustomSelects();
        }
        modal.style.display = 'flex';
        if (typeof renderMathJax === 'function') renderMathJax(preview);
    }
};

window.closeSimilarModal = function() {
    const modal = document.getElementById('similarQuestionModal');
    if (modal) modal.style.display = 'none';
};

window.submitGenerateSimilar = async function() {
    if (activeSimilarBaseIndex === null || !currentData[activeSimilarBaseIndex]) {
        alert("Không tìm thấy câu hỏi gốc để sinh tương tự.");
        return;
    }
    const modeRadio = document.querySelector('input[name="simMode"]:checked');
    const mode = modeRadio ? modeRadio.value : 'change_numbers';
    const count = parseInt(document.getElementById('simCountSelect')?.value || '3', 10);
    const difficulty = document.getElementById('simDifficultySelect')?.value || 'keep';

    const runBtn = document.getElementById('btnRunGenerateSimilar');
    const resContainer = document.getElementById('simResultsContainer');
    const genList = document.getElementById('simGeneratedList');
    const addBtn = document.getElementById('btnAddSimilarToQuiz');

    if (runBtn) {
        runBtn.disabled = true;
        runBtn.innerHTML = '<i class="ri-loader-4-line ri-spin"></i> Đang sinh câu hỏi...';
    }

    try {
        const payload = {
            teacher_token: authToken || '',
            base_question: currentData[activeSimilarBaseIndex],
            question: currentData[activeSimilarBaseIndex],
            count: count,
            mode: mode,
            difficulty: difficulty
        };
        const res = await fetch(`${API_BASE_URL}/api/teacher/generate_similar_questions`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify(payload)
        });
        const data = await res.json();
        const similarList = (Array.isArray(data.similar_questions) && data.similar_questions) || (Array.isArray(data.data) && data.data);
        if (res.ok && data.status === 'success' && similarList) {
            activeGeneratedSimilarQuestions = similarList;
            if (genList) {
                genList.replaceChildren();
                activeGeneratedSimilarQuestions.forEach((sq, idx) => {
                    let sqCard = document.createElement('div');
                    sqCard.style.cssText = 'padding: 12px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; font-size: 0.9rem;';
                    let opts = Array.isArray(sq.options) ? sq.options.map(o => `<div style="padding: 2px 0;">• ${formatSubscriptsAndFormulas(escapeHtml(o))}</div>`).join('') : '';
                    let ans = sq.correct_answer ? `<div style="margin-top: 6px; font-weight: 700; color: #16a34a;">Đáp án: ${escapeHtml(typeof sq.correct_answer === 'object' ? JSON.stringify(sq.correct_answer) : String(sq.correct_answer))}</div>` : '';
                    let exp = sq.explain ? `<div style="margin-top: 4px; font-size: 0.85rem; color: #64748b;"><b>Lời giải:</b> ${formatSubscriptsAndFormulas(escapeHtml(sq.explain))}</div>` : '';
                    
                    sqCard.innerHTML = `
                        <div style="font-weight: 700; color: #7c3aed; margin-bottom: 4px;">Câu tương tự #${idx + 1}:</div>
                        <div style="color: #1e293b; margin-bottom: 6px;">${formatSubscriptsAndFormulas(escapeHtml(sq.question || ''))}</div>
                        ${opts ? `<div style="margin-left: 8px; color: #475569;">${opts}</div>` : ''}
                        ${ans}
                        ${exp}
                    `;
                    genList.appendChild(sqCard);
                });
                if (typeof renderMathJax === 'function') renderMathJax(genList);
            }
            if (resContainer) resContainer.style.display = 'block';
            if (addBtn) addBtn.style.display = 'inline-flex';
            showToast(`Đã sinh xong ${activeGeneratedSimilarQuestions.length} câu hỏi tương tự!`);
        } else {
            showAIDiagnosticModal(data);
        }
    } catch(err) {
        console.error("Generate similar error:", err);
        showAIDiagnosticModal({
            error_code: 'NETWORK_ERROR',
            error_name: 'Lỗi kết nối khi sinh câu hỏi tương tự',
            cause: 'Không thể kết nối tới máy chủ để sinh câu hỏi tương tự.',
            solution: '1. Kiểm tra lại kết nối mạng.\n2. Bấm thử lại.',
            technical_detail: err.message || String(err)
        });
    } finally {
        if (runBtn) {
            runBtn.disabled = false;
            runBtn.innerHTML = '<i class="ri-sparkling-fill"></i> Tạo lại';
        }
    }
};

window.applySimilarQuestionsToQuiz = function() {
    if (!activeGeneratedSimilarQuestions || activeGeneratedSimilarQuestions.length === 0) {
        alert("Chưa có câu hỏi tương tự nào được sinh.");
        return;
    }
    let insertIndex = activeSimilarBaseIndex !== null ? activeSimilarBaseIndex + 1 : currentData.length;
    currentData.splice(insertIndex, 0, ...activeGeneratedSimilarQuestions);
    
    syncDataToEditor();
    renderPreviewAll();
    updateQCountBadge();
    try {
        const focusRaw = sessionStorage.getItem('editor_focus_question');
        if (focusRaw !== null && focusRaw !== '') {
            sessionStorage.removeItem('editor_focus_question');
            const focusIdx = parseInt(focusRaw, 10);
            if (!Number.isNaN(focusIdx) && focusIdx >= 0 && focusIdx < currentData.length) {
                setTimeout(() => {
                    if (typeof jumpToQuestionCard === 'function') {
                        jumpToQuestionCard(focusIdx);
                    }
                }, 250);
            }
        }
    } catch (e) {}
    saveDraftToSession();
    closeSimilarModal();
    showToast(`Đã thêm ${activeGeneratedSimilarQuestions.length} câu hỏi mới vào đề thi!`);
};

window.openDedicatedExportPage = function() {
    let quizTitle = "Đề thi trắc nghiệm";
    const titleEl = document.getElementById('quizTitle') || document.getElementById('studioQuizTitle');
    if (titleEl && titleEl.value) quizTitle = titleEl.value;
    else if (window.currentQuizTitle) quizTitle = window.currentQuizTitle;

    let questions = [];
    if (typeof window.getParsedQuestions === 'function') {
        try { questions = window.getParsedQuestions(); } catch(e){}
    }
    if (!questions || !questions.length) {
        questions = window.currentQuizData || window.currentData || [];
    }

    const exportData = {
        id: window.currentQuizId || null,
        quiz_id: window.currentQuizId || null,
        title: quizTitle,
        questions: questions,
        time_limit: parseInt(document.getElementById('quizTimeLimit')?.value || '45', 10) || 45
    };

    try {
        sessionStorage.setItem('export_quiz_data', JSON.stringify(exportData));
        if (window.currentQuizId) {
            sessionStorage.setItem(`export_quiz_${window.currentQuizId}`, JSON.stringify(exportData));
        }
    } catch (e) {}

    const targetUrl = window.currentQuizId ? `/export/${encodeURIComponent(window.currentQuizId)}` : '/export';
    window.open(targetUrl, '_blank');
    if (typeof closeExportDocxModal === 'function') closeExportDocxModal();
};

// Hàm chèn Bảng chuẩn / Bảng biến thiên trực tiếp vào Code Editor như Word
function insertTableToEditor(type) {
    const target = getActiveEditableTarget();
    if (!target) return;
    target.focus();
    
    let tableHtml = '';
    if (type === 'bbt') {
        tableHtml = `\n<table class="quiz-table" border="1" style="border-collapse: collapse; margin: 12px auto; text-align: center; min-width: 380px;">
  <thead>
    <tr style="background: #f8fafc;">
      <th style="width: 50px; padding: 6px 12px;">x</th>
      <th style="padding: 6px 12px;">$-\\infty$</th>
      <th style="padding: 6px 12px;"></th>
      <th style="padding: 6px 12px;">-1</th>
      <th style="padding: 6px 12px;"></th>
      <th style="padding: 6px 12px;">1</th>
      <th style="padding: 6px 12px;"></th>
      <th style="padding: 6px 12px;">$+\\infty$</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td style="font-weight: bold; padding: 6px 12px;">y'</td>
      <td style="padding: 6px 12px;"></td>
      <td style="padding: 6px 12px;">+</td>
      <td style="padding: 6px 12px;">0</td>
      <td style="padding: 6px 12px;">-</td>
      <td style="padding: 6px 12px;">0</td>
      <td style="padding: 6px 12px;">+</td>
      <td style="padding: 6px 12px;"></td>
    </tr>
    <tr>
      <td style="font-weight: bold; padding: 6px 12px;">y</td>
      <td style="padding: 6px 12px;">$-\\infty$</td>
      <td style="padding: 6px 12px;">$\\nearrow$</td>
      <td style="padding: 6px 12px; font-weight: bold;">2</td>
      <td style="padding: 6px 12px;">$\\searrow$</td>
      <td style="padding: 6px 12px; font-weight: bold;">-2</td>
      <td style="padding: 6px 12px;">$\\nearrow$</td>
      <td style="padding: 6px 12px;">$+\\infty$</td>
    </tr>
  </tbody>
</table>\n`;
    } else {
        tableHtml = `\n<table class="quiz-table" border="1" style="border-collapse: collapse; margin: 12px auto; text-align: center; min-width: 320px;">
  <thead>
    <tr style="background: #f8fafc;">
      <th style="padding: 6px 14px;">Tiêu đề 1</th>
      <th style="padding: 6px 14px;">Tiêu đề 2</th>
      <th style="padding: 6px 14px;">Tiêu đề 3</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td style="padding: 6px 14px;">Dữ liệu 1</td>
      <td style="padding: 6px 14px;">Dữ liệu 2</td>
      <td style="padding: 6px 14px;">Dữ liệu 3</td>
    </tr>
    <tr>
      <td style="padding: 6px 14px;">Dữ liệu 4</td>
      <td style="padding: 6px 14px;">Dữ liệu 5</td>
      <td style="padding: 6px 14px;">Dữ liệu 6</td>
    </tr>
  </tbody>
</table>\n`;
    }
    
    document.execCommand('insertHTML', false, tableHtml);
    target.dispatchEvent(new Event('input', { bubbles: true }));
    if (typeof showToast === 'function') {
        showToast(type === 'bbt' ? 'Đã chèn khung bảng biến thiên chuẩn!' : 'Đã chèn bảng dữ liệu!');
    }
}


// ==========================================================================
// STUDIO WORD-STYLE FORMATTING ENGINE, IMAGE RESIZER & CANVAS CROPPER
// ==========================================================================

// Biến toàn cục lưu giữ vùng chọn (Selection Range) trong #codeEditor tránh mất dấu khi click thanh công cụ
let savedEditorSelection = null;

function saveCurrentEditorSelection() {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0) {
        const cardContainer = document.getElementById('cardEditorContainer');
        const codeEd = document.getElementById('codeEditor');
        if ((cardContainer && cardContainer.contains(sel.anchorNode)) || (codeEd && codeEd.contains(sel.anchorNode))) {
            savedEditorSelection = sel.getRangeAt(0).cloneRange();
            if (studioEditorViewMode === 'cards') {
                const el = sel.anchorNode.nodeType === Node.ELEMENT_NODE ? sel.anchorNode : sel.anchorNode.parentElement;
                const richEl = el && el.closest ? el.closest('.azota-card-rich-input') : null;
                if (richEl) activeCardFieldEl = richEl;
            }
        }
    }
}

function restoreEditorSelection() {
    const target = getActiveEditableTarget();
    if (!target) return;
    target.focus();
    if (savedEditorSelection && target.contains(savedEditorSelection.commonAncestorContainer)) {
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(savedEditorSelection);
    }
}

// --------------------------------------------------------------------------
// --------------------------------------------------------------------------
// 1. WORD FORMATTING TOOLS (In đậm, In nghiêng, Gạch chân, Căn lề, Hoàn tác)
// --------------------------------------------------------------------------
function formatDoc(cmd, value = null) {
    const editor = getActiveEditableTarget();
    if (!editor) return;
    restoreEditorSelection();
    try {
        const cssCommands = ['foreColor', 'hiliteColor', 'backColor'];
        document.execCommand('styleWithCSS', false, cssCommands.includes(cmd));
        document.execCommand(cmd, false, value);
    } catch (e) {
        console.warn('execCommand failed for:', cmd, e);
    }
    saveCurrentEditorSelection();
    editor.dispatchEvent(new Event('input', { bubbles: true }));
}

window.toggleInlineCode = function() {
    const editor = getActiveEditableTarget();
    if (!editor) return;
    restoreEditorSelection();

    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !editor.contains(sel.anchorNode)) {
        editor.focus();
    }
    const activeSel = window.getSelection();
    if (!activeSel || activeSel.rangeCount === 0) return;

    const range = activeSel.getRangeAt(0);
    if (!editor.contains(range.commonAncestorContainer)) return;

    // Tìm xem vùng chọn có đang nằm trong thẻ <code> của editor hay không
    let node = range.commonAncestorContainer;
    if (node.nodeType === Node.TEXT_NODE) node = node.parentNode;
    let existingCode = null;
    while (node && node !== editor) {
        if (node.tagName === 'CODE') {
            existingCode = node;
            break;
        }
        node = node.parentNode;
    }

    if (existingCode) {
        const plainTextNode = document.createTextNode(existingCode.textContent || '');
        existingCode.parentNode.replaceChild(plainTextNode, existingCode);
        const newRange = document.createRange();
        newRange.selectNodeContents(plainTextNode);
        activeSel.removeAllRanges();
        activeSel.addRange(newRange);
    } else if (!range.collapsed) {
        const selectedText = range.toString();
        const codeEl = document.createElement('code');
        codeEl.appendChild(document.createTextNode(selectedText));
        range.deleteContents();
        range.insertNode(codeEl);
        const newRange = document.createRange();
        newRange.selectNodeContents(codeEl);
        activeSel.removeAllRanges();
        activeSel.addRange(newRange);
    } else {
        const codeEl = document.createElement('code');
        const placeholderNode = document.createTextNode('mã nguồn');
        codeEl.appendChild(placeholderNode);
        range.insertNode(codeEl);
        const newRange = document.createRange();
        newRange.selectNodeContents(placeholderNode);
        activeSel.removeAllRanges();
        activeSel.addRange(newRange);
    }

    saveCurrentEditorSelection();
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    if (typeof saveDraftToSession === 'function') {
        saveDraftToSession();
    }
};

function toggleColorPalette(type, event) {
    if (event) {
        event.stopPropagation();
    }
    saveCurrentEditorSelection();
    const textPal = document.getElementById('textColorPalette');
    const bgPal = document.getElementById('bgColorPalette');
    const imgMenu = document.getElementById('imageInsertMenu');
    if (imgMenu) imgMenu.style.display = 'none';

    if (type === 'text') {
        if (bgPal) bgPal.style.display = 'none';
        if (textPal) {
            textPal.style.display = (textPal.style.display === 'none' || !textPal.style.display) ? 'block' : 'none';
        }
    } else if (type === 'bg') {
        if (textPal) textPal.style.display = 'none';
        if (bgPal) {
            bgPal.style.display = (bgPal.style.display === 'none' || !bgPal.style.display) ? 'block' : 'none';
        }
    }
}

function applyTextColor(color) {
    const ind = document.getElementById('textColorIndicator');
    if (ind) ind.style.backgroundColor = color;
    const pal = document.getElementById('textColorPalette');
    if (pal) pal.style.display = 'none';

    applyColorToEditorSelection('color', color);
}

function applyBgColor(color) {
    const ind = document.getElementById('bgColorIndicator');
    if (ind) ind.style.backgroundColor = color === 'transparent' ? '#f8fafc' : color;
    const pal = document.getElementById('bgColorPalette');
    if (pal) pal.style.display = 'none';

    applyColorToEditorSelection('backgroundColor', color);
}

function applyColorToEditorSelection(styleProp, color) {
    const editor = getActiveEditableTarget();
    if (!editor) return;
    restoreEditorSelection();

    const sel = window.getSelection();
    let range = (sel && sel.rangeCount > 0 && !sel.isCollapsed) ? sel.getRangeAt(0) : savedEditorSelection;

    if (range && !range.collapsed) {
        try {
            document.execCommand('styleWithCSS', false, true);
            if (styleProp === 'color') {
                document.execCommand('foreColor', false, color);
            } else if (styleProp === 'backgroundColor') {
                document.execCommand('hiliteColor', false, color === 'transparent' ? 'inherit' : color);
            }
        } catch (e) {
            console.warn('execCommand color failed, fallback to wrap:', e);
            try {
                const span = document.createElement('span');
                if (styleProp === 'color') span.style.color = color;
                if (styleProp === 'backgroundColor') span.style.backgroundColor = color;
                const contents = range.extractContents();
                span.appendChild(contents);
                range.insertNode(span);
                range.selectNodeContents(span);
            } catch(err) {}
        }
        if (typeof showToast === 'function') {
            const actionName = styleProp === 'color' ? 'Màu chữ' : 'Màu dạ quang';
            showToast('✓ Đã áp dụng ' + actionName + '!');
        }
    } else {
        try {
            document.execCommand('styleWithCSS', false, true);
            if (styleProp === 'color') {
                document.execCommand('foreColor', false, color);
            } else if (styleProp === 'backgroundColor') {
                document.execCommand('hiliteColor', false, color);
            }
        } catch(e) {}
        if (typeof showToast === 'function') {
            const actionName = styleProp === 'color' ? 'Màu chữ' : 'Màu dạ quang';
            showToast('✓ Đã chọn ' + actionName + '. Bôi đen chữ để đổi màu hoặc gõ tiếp.');
        }
    }

    saveCurrentEditorSelection();
    editor.dispatchEvent(new Event('input', { bubbles: true }));
}

function clearEditorFormatting() {
    const editor = getActiveEditableTarget();
    if (!editor) return;
    restoreEditorSelection();

    const sel = window.getSelection();
    let range = (sel && sel.rangeCount > 0 && !sel.isCollapsed) ? sel.getRangeAt(0) : savedEditorSelection;

    if (!range || range.collapsed) {
        try {
            document.execCommand('removeFormat', false, null);
            document.execCommand('unlink', false, null);
        } catch (e) {}
        if (typeof showToast === 'function') {
            showToast('ℹ Vui lòng bôi đen đoạn văn bản cần xóa định dạng');
        }
        return;
    }

    try {
        document.execCommand('removeFormat', false, null);
        document.execCommand('unlink', false, null);
        
        const text = range.toString();
        if (text) {
            range.deleteContents();
            const textNode = document.createTextNode(text);
            range.insertNode(textNode);
            range.selectNodeContents(textNode);
            if (sel) {
                sel.removeAllRanges();
                sel.addRange(range);
            }
            savedEditorSelection = range.cloneRange();
        }
        
        saveCurrentEditorSelection();
        editor.dispatchEvent(new Event('input', { bubbles: true }));
        if (typeof showToast === 'function') {
            showToast('✓ Đã xóa toàn bộ định dạng!');
        }
    } catch (e) {
        console.error('Error clearing format:', e);
    }
}

// --------------------------------------------------------------------------
// --------------------------------------------------------------------------
// 2. MODAL SOẠN THẢO CÔNG THỨC TOÁN HỌC WYSIWYG CORTEXJS + MATHLIVE
// --------------------------------------------------------------------------
let __mathtype_typeset_done = false;
let __activeEditingFormulaRange = null;
let __activeEditingFormulaSpan = null;
let __activeEditingFormulaId = null;
let __activeEditingFormulaOriginalText = null;
let activeEditorFormulaSpan = null;

function cleanupEditingFormulaState() {
    if (__activeEditingFormulaSpan) {
        try {
            __activeEditingFormulaSpan.removeAttribute('data-hntn-editing-formula');
            __activeEditingFormulaSpan.removeAttribute('data-hntn-formula-id');
        } catch (_) {}
        __activeEditingFormulaSpan = null;
    }
    const editor = document.getElementById('codeEditor');
    if (editor) {
        try {
            const marked = editor.querySelectorAll('[data-hntn-editing-formula="true"], [data-hntn-formula-id]');
            marked.forEach(el => {
                el.removeAttribute('data-hntn-editing-formula');
                el.removeAttribute('data-hntn-formula-id');
            });
        } catch (_) {}
    }
    __activeEditingFormulaId = null;
    __activeEditingFormulaOriginalText = null;
    __activeEditingFormulaRange = null;
}

function ensureMathKeyboardReady() {
    try {
        document.documentElement.style.setProperty('--keyboard-zindex', '2147483647');
        document.body.style.setProperty('--keyboard-zindex', '2147483647');

        if (window.mathVirtualKeyboard) {
            window.mathVirtualKeyboard.container = document.body;
        }

        const applyKeyboardLayers = () => {
            const kbs = document.querySelectorAll('.ML__keyboard, div.ML__keyboard, .ML__keyboard-sink');
            kbs.forEach(el => {
                el.style.setProperty('z-index', '2147483647', 'important');
                el.style.setProperty('position', 'fixed', 'important');
                el.style.setProperty('pointer-events', 'none', 'important');
            });
            const backdrops = document.querySelectorAll('.ML__keyboard .MLK__backdrop, .ML__keyboard .MLK__plate, .ML__keyboard .MLK__keycap');
            backdrops.forEach(el => {
                el.style.setProperty('pointer-events', 'all', 'important');
            });
        };

        applyKeyboardLayers();

        if (window.mathVirtualKeyboard && !window._mathVirtualKeyboardListenerAttached) {
            window._mathVirtualKeyboardListenerAttached = true;
            window.mathVirtualKeyboard.addEventListener('virtual-keyboard-toggle', () => {
                setTimeout(applyKeyboardLayers, 10);
                setTimeout(applyKeyboardLayers, 80);
                setTimeout(applyKeyboardLayers, 250);
            });
        }
    } catch (_) {}
}

function openLatexMathModal(customPrefill = null, isEditMode = false) {
    try {
        saveCurrentEditorSelection();
    } catch (_) {}

    const editor = document.getElementById('codeEditor');
    const modal = document.getElementById('latexMathModal');
    if (!modal) {
        console.warn("Không tìm thấy modal latexMathModal");
        return;
    }

    // Tự động phát hiện xem con trỏ chuột hoặc vùng chọn có đang nằm ở công thức nào không
    let targetSpan = null;
    if (__activeEditingFormulaSpan && editor && editor.contains(__activeEditingFormulaSpan)) {
        targetSpan = __activeEditingFormulaSpan;
    } else if (activeEditorFormulaSpan && editor && editor.contains(activeEditorFormulaSpan)) {
        targetSpan = activeEditorFormulaSpan;
    } else if (editor) {
        const sel = window.getSelection();
        let anchor = (sel && sel.anchorNode && editor.contains(sel.anchorNode)) ? sel.anchorNode : (savedEditorSelection ? savedEditorSelection.commonAncestorContainer : null);
        if (anchor) {
            targetSpan = (anchor.nodeType === Node.ELEMENT_NODE)
                ? (anchor.classList && anchor.classList.contains('editor-formula') ? anchor : anchor.closest('.editor-formula'))
                : (anchor.parentElement ? anchor.parentElement.closest('.editor-formula') : null);
        }
    }

    if (targetSpan && editor && editor.contains(targetSpan)) {
        isEditMode = true;
        const formulaId = 'formula_' + Date.now();
        targetSpan.setAttribute('data-hntn-editing-formula', 'true');
        targetSpan.setAttribute('data-hntn-formula-id', formulaId);
        __activeEditingFormulaSpan = targetSpan;
        __activeEditingFormulaId = formulaId;
        __activeEditingFormulaOriginalText = targetSpan.textContent.trim();

        if (customPrefill === null) {
            const rawFormula = targetSpan.textContent.trim();
            customPrefill = rawFormula.replace(/^(\$\$|\$|\\\[|\\\()/, '').replace(/(\$\$|\$|\\\]|\\\))$/, '').trim();
            const isDisplay = rawFormula.startsWith('$$') || rawFormula.startsWith('\\[');
            const radioDisplay = document.querySelector('input[name="latexDisplayType"][value="display"]');
            const radioInline = document.querySelector('input[name="latexDisplayType"][value="inline"]');
            if (isDisplay && radioDisplay) {
                radioDisplay.checked = true;
            } else if (radioInline) {
                radioInline.checked = true;
            }
        }
    }

    // 1. Cập nhật tiêu đề & nút bấm theo đúng chuẩn Sentence case tiếng Việt
    const titleEl = document.getElementById('latexModalTitleText');
    const confirmBtn = document.getElementById('btnConfirmLatexInsert');
    if (titleEl) {
        titleEl.textContent = isEditMode ? 'Chỉnh sửa công thức' : 'Soạn thảo công thức';
    }
    if (confirmBtn) {
        confirmBtn.textContent = isEditMode ? 'Cập nhật' : 'Chèn';
    }

    if (typeof hideEditorFormulaActionPill === 'function') {
        hideEditorFormulaActionPill();
    }

    // 2. Hiển thị modal (neo ở trên cùng, chừa 340px đáy cho bàn phím ảo MathLive)
    modal.style.display = 'flex';
    modal.style.alignItems = 'flex-start';
    modal.style.paddingTop = '24px';
    modal.style.paddingBottom = '340px';
    modal.style.overflowY = 'auto';

    // 3. Tự động bật bàn phím ảo MathLive trượt lên từ đáy màn hình
    ensureMathKeyboardReady();
    setTimeout(() => {
        try {
            if (window.mathVirtualKeyboard) {
                window.mathVirtualKeyboard.show({ animate: true });
            }
            ensureMathKeyboardReady();
        } catch (_) {}
    }, 80);

    // 4. Lấy nội dung công thức cần điền sẵn
    let prefill = customPrefill;
    if (prefill === null) {
        prefill = '';
        try {
            if (savedEditorSelection && !savedEditorSelection.collapsed) {
                const selectedText = savedEditorSelection.toString().trim();
                if (selectedText) {
                    prefill = selectedText.replace(/^\[|^\(|^\$\$|^\$/, '').replace(/\]$|\)$|\$\$$|\$$/, '').trim();
                }
            }
        } catch (_) {}
    }

    const mf = document.getElementById('mathLiveEditor');
    if (mf) {
        try {
            mf.mathVirtualKeyboardPolicy = 'manual';
            if (typeof mf.setValue === 'function') {
                mf.setValue(prefill || '', { format: 'latex' });
            } else {
                mf.value = prefill || '';
            }
        } catch (e) {
            console.warn("Lỗi set value mathLiveEditor:", e);
            try { mf.value = prefill || ''; } catch (_) {}
        }
        
        // Ẩn kết quả tính nhẩm cũ và kiểm tra cú pháp ban đầu
        hideLatexEvalResult();
        validateLatexSyntax();

        setTimeout(() => {
            try {
                if (typeof mf.focus === 'function') {
                    mf.focus();
                }
            } catch (_) {}
        }, 150);
    }
}

function closeLatexMathModal() {
    const modal = document.getElementById('latexMathModal');
    if (modal) modal.style.display = 'none';

    cleanupEditingFormulaState();

    try {
        if (window.mathVirtualKeyboard) {
            window.mathVirtualKeyboard.hide({ animate: true });
        }
    } catch (_) {}
}

function toggleLatexVirtualKeyboard() {
    ensureMathKeyboardReady();
    try {
        if (!window.mathVirtualKeyboard) return;
        if (window.mathVirtualKeyboard.visible) {
            window.mathVirtualKeyboard.hide({ animate: true });
        } else {
            window.mathVirtualKeyboard.show({ animate: true });
            ensureMathKeyboardReady();
            const mf = document.getElementById('mathLiveEditor');
            if (mf && typeof mf.focus === 'function') mf.focus();
        }
    } catch (e) {
        console.warn("Lỗi toggle bàn phím ảo:", e);
    }
}

function insertShortcutSymbol(type) {
    const mf = document.getElementById('mathLiveEditor');
    if (!mf) return;
    try {
        if (typeof mf.focus === 'function') mf.focus();
        if (type === 'frac') {
            if (typeof mf.executeCommand === 'function') mf.executeCommand(['insert', '\\frac{#@}{#?}']);
            else mf.insert('\\frac{}{}', { format: 'latex' });
        } else if (type === 'pow') {
            if (typeof mf.executeCommand === 'function') mf.executeCommand(['insert', '^{#?}']);
            else mf.insert('^{}', { format: 'latex' });
        } else if (type === 'sub') {
            if (typeof mf.executeCommand === 'function') mf.executeCommand(['insert', '_{#?}']);
            else mf.insert('_{}', { format: 'latex' });
        } else if (type === 'sqrt') {
            if (typeof mf.executeCommand === 'function') mf.executeCommand(['insert', '\\sqrt{#?}']);
            else mf.insert('\\sqrt{}', { format: 'latex' });
        } else if (type === 'pi') {
            if (typeof mf.executeCommand === 'function') mf.executeCommand(['insert', '\\pi ']);
            else mf.insert('\\pi', { format: 'latex' });
        } else if (type === 'paren') {
            if (typeof mf.executeCommand === 'function') mf.executeCommand(['insert', '\\left(#?\\right)']);
            else mf.insert('\\left(\\right)', { format: 'latex' });
        }
        validateLatexSyntax();
    } catch (e) {
        console.warn("Lỗi insertShortcutSymbol:", e);
    }
}


// Kiểm tra cú pháp thời gian thực với Compute Engine
function validateLatexSyntax() {
    const mf = document.getElementById('mathLiveEditor');
    const statusEl = document.getElementById('latexSyntaxStatus');
    const wrapper = document.getElementById('mathFieldWrapper');
    if (!mf || !statusEl) return;

    const val = (mf.value || '').trim();
    if (!val) {
        statusEl.innerHTML = '<i class="ri-checkbox-circle-line" style="color: #64748b;"></i> <span style="color: #64748b; font-weight: 500;">Sẵn sàng nhập</span>';
        if (wrapper) wrapper.classList.remove('has-error');
        return;
    }

    try {
        if (window.ce) {
            const expr = window.ce.parse(val);
            const jsonStr = JSON.stringify(expr.json);
            if (jsonStr.includes('"Error"') || jsonStr.includes('["Error"')) {
                statusEl.innerHTML = '<i class="ri-alert-line" style="color: #d97706;"></i> <span style="color: #d97706; font-weight: 600;">Cú pháp chưa hoàn chỉnh</span>';
                if (wrapper) wrapper.classList.remove('has-error');
            } else {
                statusEl.innerHTML = '<i class="ri-checkbox-circle-fill" style="color: #059669;"></i> <span style="color: #059669; font-weight: 600;">Cú pháp hợp lệ</span>';
                if (wrapper) wrapper.classList.remove('has-error');
            }
        } else {
            statusEl.innerHTML = '<i class="ri-checkbox-circle-fill" style="color: #059669;"></i> <span style="color: #059669; font-weight: 600;">Cú pháp hợp lệ</span>';
        }
    } catch (e) {
        statusEl.innerHTML = '<i class="ri-error-warning-line" style="color: #ef4444;"></i> <span style="color: #ef4444; font-weight: 600;">Lỗi công thức</span>';
        if (wrapper) wrapper.classList.add('has-error');
    }
}

// Rút gọn / Tính nhanh biểu thức bằng CortexJS Compute Engine
function handleLatexComputeSimplify() {
    const mf = document.getElementById('mathLiveEditor');
    if (!mf) return;

    if (!window.ce) {
        if (typeof showToast === 'function') {
            showToast('Bộ máy Compute Engine đang nạp, vui lòng bấm lại sau 1 giây!');
        }
        return;
    }

    const val = (mf.value || '').trim();
    if (!val) {
        if (typeof showToast === 'function') {
            showToast('Vui lòng nhập biểu thức trước khi tính toán!');
        }
        return;
    }

    try {
        const expr = window.ce.parse(val);
        let resultExpr = expr.simplify();
        if (resultExpr.latex === expr.latex) {
            resultExpr = expr.evaluate();
        }

        const resultLatex = resultExpr.latex;
        if (resultLatex && resultLatex !== val) {
            showLatexEvalResult(resultLatex, '(Đã rút gọn)');
        } else {
            const numVal = expr.N();
            if (numVal && numVal.latex && numVal.latex !== val) {
                showLatexEvalResult(numVal.latex, '(Giá trị xấp xỉ)');
            } else {
                showLatexEvalResult(val, '(Đã ở dạng tối giản)');
            }
        }
    } catch (err) {
        console.warn('Lỗi tính toán Compute Engine:', err);
        if (typeof showToast === 'function') {
            showToast('Không thể rút gọn biểu thức này');
        }
    }
}

// Tính đạo hàm tự động f'(x) theo biến x
function handleLatexDerivative() {
    const mf = document.getElementById('mathLiveEditor');
    if (!mf) return;

    if (!window.ce) {
        if (typeof showToast === 'function') {
            showToast('Bộ máy Compute Engine đang nạp, vui lòng bấm lại sau 1 giây!');
        }
        return;
    }

    const val = (mf.value || '').trim();
    if (!val) {
        if (typeof showToast === 'function') {
            showToast('Vui lòng nhập biểu thức cần tính đạo hàm!');
        }
        return;
    }

    try {
        const expr = window.ce.parse(val);
        const deriv = window.ce.box(['D', expr, 'x']).evaluate();
        const derivLatex = deriv.latex;

        if (derivLatex) {
            showLatexEvalResult(derivLatex, '(Đạo hàm theo x)');
        } else {
            if (typeof showToast === 'function') {
                showToast('Không thể tính đạo hàm cho biểu thức này');
            }
        }
    } catch (err) {
        console.warn('Lỗi tính đạo hàm Compute Engine:', err);
        if (typeof showToast === 'function') {
            showToast('Không thể tính đạo hàm: ' + err.message);
        }
    }
}

// Khai triển đa thức tự động
function handleLatexExpand() {
    const mf = document.getElementById('mathLiveEditor');
    if (!mf) return;

    if (!window.ce) {
        if (typeof showToast === 'function') {
            showToast('Bộ máy Compute Engine đang nạp, vui lòng bấm lại sau 1 giây!');
        }
        return;
    }

    const val = (mf.value || '').trim();
    if (!val) {
        if (typeof showToast === 'function') {
            showToast('Vui lòng nhập đa thức cần khai triển!');
        }
        return;
    }

    try {
        const expr = window.ce.parse(val);
        let expanded = window.ce.box(['Expand', expr]).evaluate();
        if (expanded.latex === expr.latex) {
            expanded = expr.simplify();
        }
        const resLatex = expanded.latex;

        if (resLatex && resLatex !== val) {
            showLatexEvalResult(resLatex, '(Đã khai triển)');
        } else {
            showLatexEvalResult(val, '(Đã ở dạng khai triển tối giản)');
        }
    } catch (err) {
        console.warn('Lỗi khai triển Compute Engine:', err);
        if (typeof showToast === 'function') {
            showToast('Không thể khai triển đa thức: ' + err.message);
        }
    }
}

// Chuẩn hóa kết quả công thức theo đúng chuẩn quy ước SGK Việt Nam (GDPT 2018)
function formatLatexForVietnameseCurriculum(latex) {
    if (!latex || typeof latex !== 'string') return '';
    let res = latex;

    // 1. Chuyển hàm \exp(...) hoặc \exp\left(...\right) thành dạng lũy thừa e^{...} quen thuộc
    res = res.replace(/\\exp\s*\\left\(([\s\S]*?)\\right\)/g, 'e^{$1}');
    let prev = '';
    while (prev !== res) {
        prev = res;
        res = res.replace(/\\exp\s*\(([^()]*)\)/g, 'e^{$1}');
        res = res.replace(/\\exp\s*\{([^{}]*)\}/g, 'e^{$1}');
    }

    // 2. Chuyển ký hiệu hằng số e của CAS: \exponentialE -> e
    res = res.replace(/\\exponentialE\b/g, 'e');

    // 3. Rút gọn dấu nhân thô giữa số và e: 2 \cdot e^{...} -> 2e^{...}
    res = res.replace(/(\d+)\s*\\cdot\s*e\^/g, '$1e^');

    // 4. Rút gọn dấu nhân thô giữa số và biến: 2 \cdot x -> 2x
    res = res.replace(/(\d+)\s*\\cdot\s*([a-zA-Z])/g, '$1$2');

    return res;
}

function showLatexEvalResult(latexCode, noteText = '') {
    const card = document.getElementById('latexEvalResultCard');
    const mathEl = document.getElementById('latexEvalResultMath');
    const noteEl = document.getElementById('latexEvalResultNote');
    const legacyText = document.getElementById('latexEvalResultText');

    const cleanCode = formatLatexForVietnameseCurriculum(latexCode);

    if (card) {
        if (mathEl) {
            try {
                if (typeof mathEl.setValue === 'function') {
                    mathEl.setValue(cleanCode, { format: 'latex' });
                } else {
                    mathEl.value = cleanCode;
                }
            } catch (_) {
                mathEl.value = cleanCode;
            }
        }
        if (noteEl) {
            noteEl.textContent = noteText ? ' ' + noteText : '';
        }
        if (legacyText) {
            legacyText.textContent = cleanCode + (noteText ? ' ' + noteText : '');
        }
        card.style.display = 'flex';
    }
}

function hideLatexEvalResult() {
    const card = document.getElementById('latexEvalResultCard');
    if (card) card.style.display = 'none';
}

function applyLatexEvalResult() {
    const mathEl = document.getElementById('latexEvalResultMath');
    const legacyText = document.getElementById('latexEvalResultText');
    const mf = document.getElementById('mathLiveEditor');
    if (!mf) return;

    let res = '';
    if (mathEl) {
        res = (typeof mathEl.getValue === 'function' ? mathEl.getValue('latex') : mathEl.value) || '';
    }
    if (!res && legacyText) {
        res = legacyText.textContent.replace(/\s*\([^)]*\)/g, '').trim();
    }
    if (res) {
        if (typeof mf.setValue === 'function') {
            mf.setValue(res, { format: 'latex' });
        } else {
            mf.value = res;
        }
        if (typeof mf.focus === 'function') mf.focus();
        hideLatexEvalResult();
        validateLatexSyntax();
        if (typeof showToast === 'function') {
            showToast('✓ Đã áp dụng kết quả tính toán!');
        }
    }
}

function clearMathField() {
    const mf = document.getElementById('mathLiveEditor');
    if (mf) {
        try {
            if (typeof mf.setValue === 'function') {
                mf.setValue('', { format: 'latex' });
            } else {
                mf.value = '';
            }
            if (typeof mf.focus === 'function') mf.focus();
        } catch (_) {
            mf.value = '';
        }
        hideLatexEvalResult();
        validateLatexSyntax();
    }
    if (typeof showToast === 'function') {
        showToast('Đã xóa trắng công thức');
    }
}

function backspaceMathField() {
    const mf = document.getElementById('mathLiveEditor');
    if (mf) {
        try {
            if (typeof mf.executeCommand === 'function') {
                mf.executeCommand(['deleteBackward']);
            } else {
                mf.value = (mf.value || '').slice(0, -1);
            }
            if (typeof mf.focus === 'function') mf.focus();
        } catch (_) {
            mf.value = (mf.value || '').slice(0, -1);
        }
        hideLatexEvalResult();
        validateLatexSyntax();
    }
}

function copyMathField(format = 'latex') {
    const mf = document.getElementById('mathLiveEditor');
    if (!mf) return;

    let val = '';
    try {
        if (format === 'mathml') {
            val = (typeof mf.getValue === 'function') ? mf.getValue('math-ml') : '';
        } else {
            val = (typeof mf.getValue === 'function') ? mf.getValue('latex') : mf.value;
        }
    } catch (_) {
        val = mf.value || '';
    }

    val = (val || '').trim();
    if (!val) {
        if (typeof showToast === 'function') showToast('Chưa có công thức để sao chép');
        return;
    }

    const toastMsg = (format === 'mathml')
        ? 'Đã sao chép MathML (sẵn sàng dán vào Word)'
        : 'Đã sao chép mã LaTeX';

    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(val).then(() => {
            if (typeof showToast === 'function') showToast(toastMsg);
        }).catch(() => {
            fallbackCopy(val, toastMsg);
        });
    } else {
        fallbackCopy(val, toastMsg);
    }

    function fallbackCopy(text, msg) {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        try {
            document.execCommand('copy');
            if (typeof showToast === 'function') showToast(msg);
        } catch (_) {}
        document.body.removeChild(ta);
    }
}

// Aliases cho tương thích ngược
function switchMathTypeTab() {}
function insertMathSnippet(snippet) {
    const mf = document.getElementById('mathLiveEditor');
    if (!mf) return;
    try {
        if (typeof mf.executeCommand === 'function') {
            mf.executeCommand(['insert', snippet]);
        } else if (typeof mf.insert === 'function') {
            mf.insert(snippet);
        } else {
            mf.value = (mf.value || '') + snippet;
        }
        if (typeof mf.focus === 'function') mf.focus();
    } catch (_) {}
}
function clearLatexFormula() { clearMathField(); }
function backspaceLatexFormula() { backspaceMathField(); }
function copyLatexFormula() { copyMathField(); }
function insertLatexSnippet(s) { insertMathSnippet(s); }
function updateLatexLivePreview() {}

function createEditorFormulaSpan(formula) {
    const span = document.createElement('span');
    span.className = 'editor-formula';
    span.setAttribute('contenteditable', 'false');
    span.setAttribute('draggable', 'true');
    span.style.cssText = 'color: #c026d3; font-weight: 600;';
    span.title = 'Nhấn để chọn và sửa công thức, kéo thả để di chuyển';
    span.textContent = formula;
    return span;
}

function selectEditorFormula(span) {
    if (!span) return;
    if (activeEditorFormulaSpan && activeEditorFormulaSpan !== span) {
        activeEditorFormulaSpan.classList.remove('editor-formula-selected');
    }
    activeEditorFormulaSpan = span;
    activeEditorFormulaSpan.classList.add('editor-formula-selected');
    updateFormulaActionPillPosition();
}

function deselectEditorFormula() {
    if (activeEditorFormulaSpan) {
        activeEditorFormulaSpan.classList.remove('editor-formula-selected');
        activeEditorFormulaSpan = null;
    }
    hideEditorFormulaActionPill();
}

function updateFormulaActionPillPosition() {
    let pill = document.getElementById('editorFormulaActionPill');
    const editor = document.getElementById('codeEditor');
    if (!editor || !activeEditorFormulaSpan || !editor.contains(activeEditorFormulaSpan)) {
        if (pill) pill.style.display = 'none';
        return;
    }

    if (!pill) {
        pill = document.createElement('div');
        pill.id = 'editorFormulaActionPill';
        pill.className = 'editor-formula-action-pill';
        pill.style.display = 'none';
        pill.setAttribute('onmousedown', 'event.preventDefault();');
        pill.innerHTML = `
            <button type="button" class="formula-pill-btn formula-pill-btn-edit" onclick="editSelectedEditorFormula()" title="Chỉnh sửa công thức">
                <i class="ri-edit-line"></i> Sửa công thức
            </button>
            <button type="button" class="formula-pill-btn formula-pill-btn-delete" onclick="deleteSelectedEditorFormula()" title="Xóa công thức khỏi bài">
                <i class="ri-delete-bin-line"></i> Xóa
            </button>
        `;
        const wrapper = document.getElementById('codeEditorWrapper') || editor.parentElement;
        if (wrapper) wrapper.appendChild(pill);
        else document.body.appendChild(pill);
    }

    const wrapper = document.getElementById('codeEditorWrapper') || editor.parentElement;
    if (!wrapper) return;

    const wrapperRect = wrapper.getBoundingClientRect();
    const spanRect = activeEditorFormulaSpan.getBoundingClientRect();

    let top = spanRect.top - wrapperRect.top - 34;
    let left = spanRect.left - wrapperRect.left + (spanRect.width / 2) - 80;

    if (top < 4) {
        top = spanRect.bottom - wrapperRect.top + 6;
    }
    if (left < 8) left = 8;
    if (left + 175 > wrapperRect.width) {
        left = Math.max(8, wrapperRect.width - 185);
    }

    pill.style.top = top + 'px';
    pill.style.left = left + 'px';
    pill.style.display = 'flex';
}

function hideEditorFormulaActionPill() {
    const pill = document.getElementById('editorFormulaActionPill');
    if (pill) pill.style.display = 'none';
}

function editSelectedEditorFormula() {
    if (!activeEditorFormulaSpan) return;
    const formulaSpan = activeEditorFormulaSpan;
    const rawFormula = formulaSpan.textContent.trim();
    const isDisplay = rawFormula.startsWith('$$') || rawFormula.startsWith('\\[');
    const cleanLatex = rawFormula.replace(/^(\$\$|\$|\\\[|\\\()/, '').replace(/(\$\$|\$|\\\]|\\\))$/, '').trim();

    const formulaId = 'formula_' + Date.now();
    formulaSpan.setAttribute('data-hntn-editing-formula', 'true');
    formulaSpan.setAttribute('data-hntn-formula-id', formulaId);
    __activeEditingFormulaSpan = formulaSpan;
    __activeEditingFormulaId = formulaId;
    __activeEditingFormulaOriginalText = rawFormula;

    const radioDisplay = document.querySelector('input[name="latexDisplayType"][value="display"]');
    const radioInline = document.querySelector('input[name="latexDisplayType"][value="inline"]');
    if (isDisplay && radioDisplay) {
        radioDisplay.checked = true;
    } else if (radioInline) {
        radioInline.checked = true;
    }

    hideEditorFormulaActionPill();
    openLatexMathModal(cleanLatex, true);
}

function deleteSelectedEditorFormula() {
    if (!activeEditorFormulaSpan) return;
    const span = activeEditorFormulaSpan;
    const parent = span.parentNode;
    if (parent) {
        parent.removeChild(span);
    }
    deselectEditorFormula();
    const editor = document.getElementById('codeEditor');
    if (editor) {
        editor.dispatchEvent(new Event('input', { bubbles: true }));
    }
    if (typeof showToast === 'function') {
        showToast('✓ Đã xóa công thức!');
    }
}

function confirmInsertLatexFormula() {
    const mf = document.getElementById('mathLiveEditor');
    if (!mf) return;
    let raw = ((typeof mf.getValue === 'function' ? mf.getValue('latex') : mf.value) || '').trim();

    let clean = raw.replace(/^\[|^\(|^\$\$|^\$/, '').replace(/\]$|\)$|\$\$$|\$$/, '').trim();

    const editor = getActiveEditableTarget();
    if (!editor) {
        closeLatexMathModal();
        return;
    }

    // Tìm thẻ công thức mục tiêu đang được chỉnh sửa
    let targetSpan = null;
    if (__activeEditingFormulaSpan && editor.contains(__activeEditingFormulaSpan)) {
        targetSpan = __activeEditingFormulaSpan;
    } else if (__activeEditingFormulaId) {
        targetSpan = editor.querySelector(`[data-hntn-formula-id="${__activeEditingFormulaId}"]`);
    }
    if (!targetSpan) {
        targetSpan = editor.querySelector('[data-hntn-editing-formula="true"]');
    }
    if (!targetSpan && __activeEditingFormulaOriginalText) {
        const allSpans = editor.querySelectorAll('.editor-formula');
        for (const sp of allSpans) {
            if (sp.textContent.trim() === __activeEditingFormulaOriginalText.trim()) {
                targetSpan = sp;
                break;
            }
        }
    }

    // Trường hợp: Người dùng xóa sạch ký tự công thức trong khi đang sửa
    if (!clean) {
        if (targetSpan && targetSpan.parentNode) {
            const parent = targetSpan.parentNode;
            const nextNode = targetSpan.nextSibling;
            parent.removeChild(targetSpan);
            if (nextNode) {
                const r = document.createRange();
                r.setStartBefore(nextNode);
                r.collapse(true);
                const s = window.getSelection();
                if (s) { s.removeAllRanges(); s.addRange(r); }
                savedEditorSelection = r.cloneRange();
            }
            deselectEditorFormula();
            cleanupEditingFormulaState();
            closeLatexMathModal();
            editor.dispatchEvent(new Event('input', { bubbles: true }));
            if (typeof showToast === 'function') {
                showToast('✓ Đã xóa công thức khỏi đề thi!');
            }
            return;
        } else {
            if (typeof showToast === 'function') {
                showToast('Vui lòng nhập công thức toán học!');
            }
            return;
        }
    }

    const isDisplay = document.querySelector('input[name="latexDisplayType"]:checked')?.value === 'display';
    const formula = isDisplay ? ('$$' + clean + '$$') : ('$' + clean + '$');
    let isUpdated = false;

    if (targetSpan && targetSpan.parentNode) {
        // 1. Chế độ cập nhật trực tiếp tại chỗ (In-place atomic replace)
        const newSpan = createEditorFormulaSpan(formula);
        targetSpan.parentNode.replaceChild(newSpan, targetSpan);

        // Đặt con trỏ ngay sau công thức vừa cập nhật
        const newRange = document.createRange();
        newRange.setStartAfter(newSpan);
        newRange.collapse(true);
        const sel = window.getSelection();
        if (sel) {
            sel.removeAllRanges();
            sel.addRange(newRange);
        }
        savedEditorSelection = newRange.cloneRange();
        isUpdated = true;

        selectEditorFormula(newSpan);
    } else if (__activeEditingFormulaRange && editor.contains(__activeEditingFormulaRange.commonAncestorContainer)) {
        // 2. Chế độ thay thế bằng Range hợp lệ
        try {
            __activeEditingFormulaRange.deleteContents();
            const formulaSpan = createEditorFormulaSpan(formula);
            __activeEditingFormulaRange.insertNode(formulaSpan);
            __activeEditingFormulaRange.setStartAfter(formulaSpan);
            __activeEditingFormulaRange.collapse(true);
            const sel = window.getSelection();
            if (sel) {
                sel.removeAllRanges();
                sel.addRange(__activeEditingFormulaRange);
            }
            savedEditorSelection = __activeEditingFormulaRange.cloneRange();
            isUpdated = true;
            selectEditorFormula(formulaSpan);
        } catch (e) {
            console.warn("Lỗi thay thế Range công thức đang sửa:", e);
            const formulaSpan = createEditorFormulaSpan(formula);
            editor.appendChild(formulaSpan);
        }
    } else {
        // 3. Chèn công thức mới vào vị trí con trỏ
        restoreEditorSelection();
        editor.focus();

        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0 && editor.contains(sel.anchorNode)) {
            const range = sel.getRangeAt(0);
            range.deleteContents();
            const formulaSpan = createEditorFormulaSpan(formula);
            range.insertNode(formulaSpan);

            range.setStartAfter(formulaSpan);
            range.collapse(true);
            sel.removeAllRanges();
            sel.addRange(range);
            savedEditorSelection = range.cloneRange();
            selectEditorFormula(formulaSpan);
        } else {
            const formulaSpan = createEditorFormulaSpan(formula);
            editor.appendChild(formulaSpan);
            saveCurrentEditorSelection();
            selectEditorFormula(formulaSpan);
        }
    }

    cleanupEditingFormulaState();
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    closeLatexMathModal();

    if (typeof showToast === 'function') {
        showToast(isUpdated ? '✓ Đã cập nhật công thức vào đề thi!' : '✓ Đã chèn công thức vào đề thi!');
    }
}

// Alias tương thích
function insertLatexMathFormula() {
    openLatexMathModal();
}

// Tìm công thức toán học tại vị trí con trỏ chuột trong TextNode hoặc thẻ cha
function findFormulaAtPosition(targetNode, offset) {
    if (!targetNode) return null;

    let node = targetNode;
    let localOffset = offset;

    // Nếu click vào thẻ Element (chẳng hạn thẻ div bao ngoài dòng), tìm text node con tương ứng
    if (node.nodeType !== Node.TEXT_NODE) {
        if (node.childNodes && node.childNodes.length > 0) {
            let acc = 0;
            for (let i = 0; i < node.childNodes.length; i++) {
                const child = node.childNodes[i];
                if (child.nodeType === Node.TEXT_NODE) {
                    const len = child.textContent.length;
                    if (localOffset >= acc && localOffset <= acc + len) {
                        node = child;
                        localOffset = localOffset - acc;
                        break;
                    }
                    acc += len;
                }
            }
        }
    }

    if (!node || node.nodeType !== Node.TEXT_NODE) return null;

    const text = node.textContent || '';
    if (!text.includes('$') && !text.includes('\\(') && !text.includes('\\[') && !text.includes('\\begin')) {
        return null;
    }

    // Các dạng công thức: $$...$$, $...$, \[...\], \(...\), \begin{...}...\end{...}
    const regex = /(\$\$[\s\S]*?\$\$|\$(?!\$)(?:[^\$\n\r\\]|\\.)+?\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\\begin\{(?:array|matrix|pmatrix|bmatrix|cases|aligned|align\*?)\}[\s\S]*?\\end\{(?:array|matrix|pmatrix|bmatrix|cases|aligned|align\*?)\})/g;
    let match;
    while ((match = regex.exec(text)) !== null) {
        const start = match.index;
        const end = start + match[0].length;
        if (localOffset >= start && localOffset <= end) {
            const rawFormula = match[0];
            const isDisplay = rawFormula.startsWith('$$') || rawFormula.startsWith('\\[');
            const cleanLatex = rawFormula.replace(/^(\$\$|\$|\\\[|\\\()/, '').replace(/(\$\$|\$|\\\]|\\\))$/, '').trim();

            const formulaRange = document.createRange();
            formulaRange.setStart(node, start);
            formulaRange.setEnd(node, end);

            return {
                range: formulaRange,
                rawFormula: rawFormula,
                cleanLatex: cleanLatex,
                isDisplay: isDisplay
            };
        }
    }
    return null;
}

// Bắt sự kiện bấm vào mã công thức trong khung soạn thảo để tự động chuyển sang sửa công thức
function initFormulaClickToEdit() {
    const editor = document.getElementById('codeEditor');
    if (!editor) return;

    // 1. Nhấp chuột đơn (Single Click): Chọn công thức và hiển thị thanh tác vụ nổi
    editor.addEventListener('click', function(e) {
        const formulaSpan = e.target ? (e.target.classList && e.target.classList.contains('editor-formula') ? e.target : (e.target.closest ? e.target.closest('.editor-formula') : null)) : null;
        if (formulaSpan && editor.contains(formulaSpan)) {
            e.stopPropagation();
            selectEditorFormula(formulaSpan);
        } else {
            const pill = document.getElementById('editorFormulaActionPill');
            if (pill && !pill.contains(e.target)) {
                deselectEditorFormula();
            }
        }
    });

    // 2. Nhấp đúp chuột (Double Click): Mở ngay modal soạn thảo để chỉnh sửa
    editor.addEventListener('dblclick', function(e) {
        const formulaSpan = e.target ? (e.target.classList && e.target.classList.contains('editor-formula') ? e.target : (e.target.closest ? e.target.closest('.editor-formula') : null)) : null;
        if (formulaSpan && editor.contains(formulaSpan)) {
            e.preventDefault();
            e.stopPropagation();
            selectEditorFormula(formulaSpan);
            editSelectedEditorFormula();
            return;
        }

        let node = null;
        let offset = 0;
        const caret = getCaretRangeFromPoint(e.clientX, e.clientY);
        if (caret && editor.contains(caret.startContainer)) {
            node = caret.startContainer;
            offset = caret.startOffset;
        } else {
            const sel = window.getSelection();
            if (sel && sel.rangeCount > 0 && editor.contains(sel.anchorNode)) {
                node = sel.anchorNode;
                offset = sel.anchorOffset;
            }
        }

        if (!node) return;
        const formulaInfo = findFormulaAtPosition(node, offset);
        if (formulaInfo) {
            e.preventDefault();
            e.stopPropagation();
            const newSpan = createEditorFormulaSpan(formulaInfo.rawFormula);
            formulaInfo.range.deleteContents();
            formulaInfo.range.insertNode(newSpan);

            selectEditorFormula(newSpan);
            editSelectedEditorFormula();
        }
    });

    // 3. Cuộn trang & thay đổi kích thước: Cập nhật vị trí thanh tác vụ nổi
    editor.addEventListener('scroll', function() {
        if (activeEditorFormulaSpan) {
            updateFormulaActionPillPosition();
        }
    });
    window.addEventListener('resize', function() {
        if (activeEditorFormulaSpan) {
            updateFormulaActionPillPosition();
        }
    });
}

// Giữ lại alias để tương thích ngược
const initFormulaDoubleClickToEdit = initFormulaClickToEdit;

// Expose toàn bộ các hàm ra window để inline onclick luôn gọi được
window.openLatexMathModal = openLatexMathModal;
window.closeLatexMathModal = closeLatexMathModal;
window.toggleLatexVirtualKeyboard = toggleLatexVirtualKeyboard;
window.validateLatexSyntax = validateLatexSyntax;
window.handleLatexComputeSimplify = handleLatexComputeSimplify;
window.applyLatexEvalResult = applyLatexEvalResult;
window.switchMathTypeTab = switchMathTypeTab;
window.insertMathSnippet = insertMathSnippet;
window.clearMathField = clearMathField;
window.backspaceMathField = backspaceMathField;
window.copyMathField = copyMathField;
window.confirmInsertLatexFormula = confirmInsertLatexFormula;
window.insertLatexMathFormula = insertLatexMathFormula;
window.clearLatexFormula = clearLatexFormula;
window.backspaceLatexFormula = backspaceLatexFormula;
window.copyLatexFormula = copyLatexFormula;
window.insertLatexSnippet = insertLatexSnippet;
window.updateLatexLivePreview = updateLatexLivePreview;
window.selectEditorFormula = selectEditorFormula;
window.deselectEditorFormula = deselectEditorFormula;
window.editSelectedEditorFormula = editSelectedEditorFormula;
window.deleteSelectedEditorFormula = deleteSelectedEditorFormula;
window.updateFormulaActionPillPosition = updateFormulaActionPillPosition;
window.hideEditorFormulaActionPill = hideEditorFormulaActionPill;
window.__activeEditingFormulaSpan = null;

// Khởi tạo các listener khi trang tải xong
document.addEventListener('DOMContentLoaded', function() {
    const btn = document.getElementById('btnInsertLatex');
    if (btn) {
        btn.addEventListener('click', function(e) {
            openLatexMathModal();
        });
    }

    const mf = document.getElementById('mathLiveEditor');
    if (mf) {
        mf.mathVirtualKeyboardPolicy = 'manual';
        mf.addEventListener('input', function() {
            validateLatexSyntax();
            hideLatexEvalResult();
        });
        const showKb = function() {
            ensureMathKeyboardReady();
            if (window.mathVirtualKeyboard) {
                window.mathVirtualKeyboard.show({ animate: true });
                ensureMathKeyboardReady();
            }
        };
        mf.addEventListener('click', showKb);
        mf.addEventListener('focus', showKb);
    }

    initFormulaDoubleClickToEdit();
});

function toggleImageMenu() {
    const textPal = document.getElementById('textColorPalette');
    const bgPal = document.getElementById('bgColorPalette');
    if (textPal) textPal.style.display = 'none';
    if (bgPal) bgPal.style.display = 'none';

    const menu = document.getElementById('imageInsertMenu');
    if (menu) menu.style.display = (menu.style.display === 'none' || !menu.style.display) ? 'block' : 'none';
}

function triggerImageUpload() {
    const input = document.getElementById('editorHiddenImageInput');
    const menu = document.getElementById('imageInsertMenu');
    if (menu) menu.style.display = 'none';
    if (input) {
        input.value = '';
        input.click();
    }
}

function handleImageFileSelected(input) {
    if (!input || !input.files || input.files.length === 0) return;
    const file = input.files[0];
    if (!file.type.startsWith('image/')) {
        showToast('Vui lòng chọn một tệp hình ảnh hợp lệ (PNG, JPG, WEBP, ...)!');
        return;
    }
    const reader = new FileReader();
    reader.onload = function(e) {
        const dataUrl = e.target.result;
        insertImageToEditor(dataUrl);
    };
    reader.readAsDataURL(file);
}

function promptImageUrl() {
    const menu = document.getElementById('imageInsertMenu');
    if (menu) menu.style.display = 'none';
    const url = prompt('Nhập đường dẫn liên kết (URL) của hình ảnh:');
    if (url && url.trim()) {
        insertImageToEditor(url.trim());
    }
}

const DEFAULT_EDITOR_IMG_STYLE = 'max-width: 100%; height: auto; border-radius: 6px; margin: 6px 4px; display: inline-block; vertical-align: middle; float: none;';

function normalizeEditorImageElement(img, options = {}) {
    if (!img || img.tagName !== 'IMG') return;
    img.setAttribute('draggable', 'true');
    if (img.hasAttribute('contenteditable')) {
        img.removeAttribute('contenteditable');
    }
    img.classList.remove('editor-img-dragging');
    if (options.stripActive) {
        img.classList.remove('editor-img-active');
    }

    const blockingProps = [
        '-webkit-user-drag',
        'user-drag',
        'pointer-events',
        'position',
        'left',
        'top',
        'right',
        'bottom',
        'transform'
    ];
    blockingProps.forEach(prop => img.style.removeProperty(prop));

    img.style.maxWidth = '100%';
    img.style.height = 'auto';
    if (!img.style.borderRadius) {
        img.style.borderRadius = '6px';
    }

    if (options.resetCenter) {
        img.style.display = 'inline-block';
        img.style.verticalAlign = 'middle';
        img.style.float = 'none';
        img.style.margin = '6px 4px';
        if (options.stripActive || (img.dataset && img.dataset.imgAlign !== 'center')) {
            img.removeAttribute('data-img-align');
        }
    }
}

function insertImageToEditor(srcUrl) {
    const editor = getActiveEditableTarget();
    if (!editor) return;
    restoreEditorSelection();
    editor.focus();
    const imgHtml = `<img src="${srcUrl}" draggable="true" style="${DEFAULT_EDITOR_IMG_STYLE}" alt="hình minh họa">`;
    document.execCommand('insertHTML', false, imgHtml);
    editor.querySelectorAll('img').forEach(im => normalizeEditorImageElement(im));
    saveCurrentEditorSelection();
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    showToast('✓ Đã chèn ảnh vào bài! Bấm vào ảnh để kéo thả, co giãn hoặc cắt ảnh.');
}

function insertImageAtRange(srcUrl, range) {
    const editor = document.getElementById('codeEditor');
    if (!editor) return;
    editor.focus();

    let targetRange = range;
    if (!targetRange || !editor.contains(targetRange.startContainer)) {
        restoreEditorSelection();
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0 && editor.contains(sel.anchorNode)) {
            targetRange = sel.getRangeAt(0);
        }
    }

    const img = document.createElement('img');
    img.src = srcUrl;
    img.setAttribute('draggable', 'true');
    img.style.maxWidth = '100%';
    img.style.height = 'auto';
    img.style.borderRadius = '6px';
    img.style.margin = '6px 4px';
    img.style.display = 'inline-block';
    img.style.verticalAlign = 'middle';
    img.style.float = 'none';
    img.alt = 'hình minh họa';

    if (targetRange && editor.contains(targetRange.startContainer)) {
        targetRange.insertNode(img);
        const newRange = document.createRange();
        newRange.setStartAfter(img);
        newRange.collapse(true);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(newRange);
        saveCurrentEditorSelection();
    } else {
        editor.appendChild(img);
    }

    selectEditorImage(img);
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    saveDraftToSession();

    if (typeof showToast === 'function') {
        showToast('✓ Đã chèn ảnh vào bài! Bấm vào ảnh để kéo thả, co giãn hoặc cắt ảnh.');
    }
}

function insertTextAtRange(text, range) {
    const editor = document.getElementById('codeEditor');
    if (!editor || !text) return;
    editor.focus();

    let targetRange = range;
    if (!targetRange || !editor.contains(targetRange.startContainer)) {
        restoreEditorSelection();
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0 && editor.contains(sel.anchorNode)) {
            targetRange = sel.getRangeAt(0);
        }
    }

    if (!targetRange || !editor.contains(targetRange.startContainer)) {
        targetRange = document.createRange();
        targetRange.selectNodeContents(editor);
        targetRange.collapse(false);
    }

    targetRange.deleteContents();

    let lastNode = null;
    if (text.includes('$') || text.includes('\\(') || text.includes('\\[')) {
        const safeText = escapeHtml(text).replace(/\r\n|\r|\n/g, '<br>');
        const formattedHtml = highlightFormulasInHtml(safeText);
        const tempDiv = document.createElement('div');
        tempDiv.innerHTML = formattedHtml;
        const frag = document.createDocumentFragment();
        while (tempDiv.firstChild) {
            lastNode = tempDiv.firstChild;
            frag.appendChild(tempDiv.firstChild);
        }
        targetRange.insertNode(frag);
    } else {
        const textNode = document.createTextNode(text);
        lastNode = textNode;
        targetRange.insertNode(textNode);
    }

    if (lastNode) {
        const newRange = document.createRange();
        newRange.setStartAfter(lastNode);
        newRange.collapse(true);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(newRange);
        saveCurrentEditorSelection();
    }

    editor.dispatchEvent(new Event('input', { bubbles: true }));
    saveDraftToSession();

    if (typeof showToast === 'function') {
        showToast('✓ Đã chèn văn bản vào bài!');
    }
}

// --------------------------------------------------------------------------
// 2. IN-EDITOR IMAGE INTERACTIVE RESIZE & FLOATING BAR
// --------------------------------------------------------------------------
let activeEditorImg = null;
let isResizingImage = false;
let resizeHandleDir = '';
let resizeStartX = 0, resizeStartY = 0;
let resizeStartWidth = 0, resizeStartHeight = 0, resizeAspect = 1;
let draggedEditorImg = null;
let draggedEditorFormula = null;
let isDraggingEditorText = false;
let draggedEditorTextRange = null;
let draggedEditorTextContent = '';
let currentDropRange = null;

function getCaretRangeFromPoint(clientX, clientY) {
    if (document.caretRangeFromPoint) {
        return document.caretRangeFromPoint(clientX, clientY);
    } else if (document.caretPositionFromPoint) {
        const pos = document.caretPositionFromPoint(clientX, clientY);
        if (pos) {
            const range = document.createRange();
            range.setStart(pos.offsetNode, pos.offset);
            range.collapse(true);
            return range;
        }
    }
    return null;
}

function updateEditorDropCaret(clientX, clientY) {
    const editor = document.getElementById('codeEditor');
    const wrapper = editor ? editor.closest('.studio-editor-wrapper') : null;
    const caret = document.getElementById('editorDropCaret');
    if (!editor || !wrapper || !caret) return;

    const range = getCaretRangeFromPoint(clientX, clientY);
    if (!range || !editor.contains(range.startContainer)) {
        hideEditorDropCaret();
        return;
    }

    currentDropRange = range;

    const wrapperRect = wrapper.getBoundingClientRect();
    let rect = null;

    const rects = range.getClientRects();
    if (rects.length > 0 && rects[0].height > 0) {
        rect = rects[0];
    } else {
        const bRect = range.getBoundingClientRect();
        if (bRect && bRect.height > 0) {
            rect = bRect;
        }
    }

    // Nếu range bị collapsed trong khối rỗng hoặc cuối dòng, chèn span ẩn tạm thời để đo vị trí chính xác 100%
    if (!rect || rect.height === 0) {
        try {
            const marker = document.createElement('span');
            marker.textContent = '\uFEFF';
            marker.style.cssText = 'display:inline-block; width:0; height:1.4em; padding:0; margin:0; border:0; line-height:inherit; font-size:inherit;';
            const clone = range.cloneRange();
            clone.insertNode(marker);
            const mRect = marker.getBoundingClientRect();
            marker.remove();
            if (mRect && mRect.height > 0) {
                rect = mRect;
            }
        } catch (e) {}
    }

    // Fallback nếu vẫn chưa lấy được rect
    if (!rect || rect.height === 0) {
        let node = range.startContainer;
        if (node.nodeType === Node.TEXT_NODE) {
            node = node.parentNode;
        }
        if (node && node.getBoundingClientRect) {
            const nodeRect = node.getBoundingClientRect();
            rect = {
                top: nodeRect.top,
                left: clientX,
                bottom: nodeRect.bottom,
                right: clientX + 2,
                height: Math.min(26, Math.max(18, nodeRect.height))
            };
        }
    }

    if (!rect) {
        hideEditorDropCaret();
        return;
    }

    const top = rect.top - wrapperRect.top + wrapper.scrollTop;
    const left = rect.left - wrapperRect.left + wrapper.scrollLeft;
    const height = Math.max(18, Math.min(36, rect.height || 22));

    caret.style.display = 'block';
    caret.style.top = top + 'px';
    caret.style.left = left + 'px';
    caret.style.height = height + 'px';
}

function hideEditorDropCaret() {
    const caret = document.getElementById('editorDropCaret');
    if (caret) caret.style.display = 'none';
    currentDropRange = null;
}

function initEditorImageInteractions() {
    const editor = document.getElementById('codeEditor');
    if (!editor) return;

    // Single click: Select image & show resizer overlay
    editor.addEventListener('click', function(e) {
        if (e.target && e.target.tagName === 'IMG') {
            e.stopPropagation();
            selectEditorImage(e.target);
        } else {
            // Click outside image inside editor -> hide overlay if not clicking overlay
            if (!isResizingImage) {
                hideEditorImageResizer();
            }
        }
    });

    // Double click: Open cropper directly
    editor.addEventListener('dblclick', function(e) {
        if (e.target && e.target.tagName === 'IMG') {
            e.stopPropagation();
            selectEditorImage(e.target);
            openCropperForActiveImage();
        }
    });

    // Scroll editor -> update overlay position
    editor.addEventListener('scroll', function() {
        if (activeEditorImg && !isResizingImage) {
            updateResizerOverlayPosition();
        }
    });

    // Support Paste image directly from clipboard (Ctrl + V) & auto-highlight math formulas
    editor.addEventListener('paste', function(e) {
        if (e.clipboardData && e.clipboardData.items) {
            const items = e.clipboardData.items;
            for (let i = 0; i < items.length; i++) {
                if (items[i].type.indexOf('image') !== -1) {
                    const file = items[i].getAsFile();
                    if (file) {
                        e.preventDefault();
                        const reader = new FileReader();
                        reader.onload = function(evt) {
                            insertImageToEditor(evt.target.result);
                        };
                        reader.readAsDataURL(file);
                        return;
                    }
                }
            }
        }

        // Chống dán HTML rác mang style in đậm từ Word/Web; chỉ giữ HTML khi có <table> hoặc <img>
        if (e.clipboardData) {
            const htmlData = e.clipboardData.getData('text/html') || '';
            const hasTableOrImage = /<(?:table|img)\b/i.test(htmlData);
            if (hasTableOrImage) {
                e.preventDefault();
                const wrapper = document.createElement('div');
                wrapper.innerHTML = htmlData;

                // Tháo bọc <a> hoặc <center> quanh ảnh để không cản trở kéo thả hoặc ép căn giữa
                wrapper.querySelectorAll('a, center').forEach(el => {
                    if (el.querySelector('img') && el.parentNode) {
                        const frag = document.createDocumentFragment();
                        while (el.firstChild) {
                            frag.appendChild(el.firstChild);
                        }
                        el.parentNode.replaceChild(frag, el);
                    }
                });

                wrapper.querySelectorAll('[contenteditable]').forEach(el => {
                    if (!el.classList || !el.classList.contains('editor-formula')) {
                        el.removeAttribute('contenteditable');
                    }
                });

                wrapper.querySelectorAll('[align]').forEach(el => {
                    if (!el.closest('table') && el.querySelector('img') && (el.getAttribute('align') || '').toLowerCase() === 'center') {
                        el.removeAttribute('align');
                    }
                });

                wrapper.querySelectorAll('[style]').forEach(el => {
                    if (!el.closest('table')) {
                        el.style.removeProperty('font-weight');
                        if (el.tagName !== 'IMG' && el.querySelector('img')) {
                            if ((el.style.textAlign || '').toLowerCase() === 'center') {
                                el.style.removeProperty('text-align');
                            }
                            if ((el.style.justifyContent || '').toLowerCase() === 'center') {
                                el.style.removeProperty('justify-content');
                            }
                            if ((el.style.marginLeft || '').toLowerCase() === 'auto') {
                                el.style.removeProperty('margin-left');
                            }
                            if ((el.style.marginRight || '').toLowerCase() === 'auto') {
                                el.style.removeProperty('margin-right');
                            }
                        }
                        if (!el.getAttribute('style') || !el.getAttribute('style').trim()) {
                            el.removeAttribute('style');
                        }
                    }
                });

                wrapper.querySelectorAll('img').forEach(img => {
                    normalizeEditorImageElement(img, { resetCenter: true, stripActive: true });
                });

                document.execCommand('insertHTML', false, highlightFormulasInHtml(wrapper.innerHTML));
                editor.querySelectorAll('img').forEach(im => normalizeEditorImageElement(im));
                editor.dispatchEvent(new Event('input', { bubbles: true }));
                saveDraftToSession();
                return;
            }
            const text = e.clipboardData.getData('text/plain');
            if (text) {
                e.preventDefault();
                const safeText = escapeHtml(text).replace(/\r\n|\r|\n/g, '<br>');
                const formattedHtml = highlightFormulasInHtml(safeText);
                document.execCommand('insertHTML', false, formattedHtml);
                editor.dispatchEvent(new Event('input', { bubbles: true }));
                saveDraftToSession();
                return;
            }
        }
    });

    // Hỗ trợ bấm chọn ảnh rồi Ctrl+C để sao chép ảnh sạch vào clipboard
    document.addEventListener('copy', function(e) {
        if (!activeEditorImg || !editor.contains(activeEditorImg)) return;
        const activeTag = document.activeElement ? document.activeElement.tagName : '';
        if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') return;
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;
        if (!e.clipboardData) return;

        const cleanClone = activeEditorImg.cloneNode(true);
        normalizeEditorImageElement(cleanClone, { stripActive: true });
        e.clipboardData.setData('text/html', cleanClone.outerHTML);
        e.clipboardData.setData('text/plain', '');
        e.preventDefault();
        if (typeof showToast === 'function') {
            showToast('Đã sao chép hình ảnh!');
        }
    });

    // Tự động gán draggable="true" và contenteditable="false" cho mọi ảnh và công thức toán
    editor.addEventListener('mouseenter', function(e) {
        if (e.target && e.target.tagName === 'IMG') {
            if (e.target.getAttribute('draggable') !== 'true') {
                e.target.setAttribute('draggable', 'true');
            }
            normalizeEditorImageElement(e.target);
        }
        if (e.target && e.target.classList && e.target.classList.contains('editor-formula')) {
            if (!e.target.hasAttribute('draggable')) e.target.setAttribute('draggable', 'true');
            if (e.target.getAttribute('contenteditable') !== 'false') e.target.setAttribute('contenteditable', 'false');
        }
    }, true);

    editor.addEventListener('mouseover', function(e) {
        const formulaEl = e.target ? (e.target.classList && e.target.classList.contains('editor-formula') ? e.target : (e.target.closest ? e.target.closest('.editor-formula') : null)) : null;
        if (formulaEl) {
            if (!formulaEl.hasAttribute('draggable')) formulaEl.setAttribute('draggable', 'true');
            if (formulaEl.getAttribute('contenteditable') !== 'false') formulaEl.setAttribute('contenteditable', 'false');
        }
    });

    // Mousedown: Đảm bảo ảnh và công thức sẵn sàng kéo thả
    editor.addEventListener('mousedown', function(e) {
        if (e.button !== 0) return; // Chỉ xử lý chuột trái
        if (e.target && e.target.tagName === 'IMG') {
            normalizeEditorImageElement(e.target);
            const sel = window.getSelection();
            if (sel && !sel.isCollapsed && sel.rangeCount > 0) {
                try {
                    if (sel.containsNode && sel.containsNode(e.target, true)) {
                        sel.removeAllRanges();
                    }
                } catch (_) {
                    sel.removeAllRanges();
                }
            }
            return;
        }
        const formulaEl = e.target ? (e.target.classList && e.target.classList.contains('editor-formula') ? e.target : (e.target.closest ? e.target.closest('.editor-formula') : null)) : null;
        if (formulaEl) {
            if (!formulaEl.hasAttribute('draggable')) formulaEl.setAttribute('draggable', 'true');
            if (formulaEl.getAttribute('contenteditable') !== 'false') formulaEl.setAttribute('contenteditable', 'false');
            return;
        }

        const caret = getCaretRangeFromPoint(e.clientX, e.clientY);
        if (caret && editor.contains(caret.startContainer)) {
            const formulaInfo = findFormulaAtPosition(caret.startContainer, caret.startOffset);
            if (formulaInfo && formulaInfo.range) {
                const span = createEditorFormulaSpan(formulaInfo.rawFormula);
                formulaInfo.range.deleteContents();
                formulaInfo.range.insertNode(span);
            }
        }
    });

    // 1. Kéo bắt đầu từ ảnh, công thức toán hoặc văn bản bôi đen trong editor (Drag Start)
    editor.addEventListener('dragstart', function(e) {
        const imgEl = (e.target && e.target.tagName === 'IMG')
            ? e.target
            : (e.target && e.target.closest ? e.target.closest('img') : null);
        if (imgEl && editor.contains(imgEl)) {
            normalizeEditorImageElement(imgEl);
            draggedEditorImg = imgEl;
            draggedEditorFormula = null;
            isDraggingEditorText = false;
            draggedEditorTextRange = null;
            draggedEditorTextContent = '';
            hideEditorImageResizer();
            e.dataTransfer.effectAllowed = 'move';
            try {
                const srcVal = imgEl.src || '';
                if (srcVal.startsWith('data:') && srcVal.length > 2048) {
                    e.dataTransfer.setData('text/plain', 'hntn-internal-img');
                } else {
                    e.dataTransfer.setData('text/plain', srcVal);
                    e.dataTransfer.setData('text/html', imgEl.outerHTML || '');
                }
            } catch (err) {}

            setTimeout(() => {
                if (draggedEditorImg) {
                    draggedEditorImg.classList.add('editor-img-dragging');
                }
            }, 0);
            return;
        }

        // Kéo công thức toán trực tiếp mà không cần bôi đen trước
        const formulaEl = e.target ? (e.target.classList && e.target.classList.contains('editor-formula') ? e.target : (e.target.closest ? e.target.closest('.editor-formula') : null)) : null;
        const sel = window.getSelection();
        const isMultiNodeSelection = sel && !sel.isCollapsed && sel.rangeCount > 0 && formulaEl && sel.containsNode && sel.containsNode(formulaEl, true) && (sel.toString().trim() !== formulaEl.textContent.trim());

        if (formulaEl && editor.contains(formulaEl) && !isMultiNodeSelection) {
            draggedEditorImg = null;
            draggedEditorFormula = formulaEl;
            isDraggingEditorText = false;
            draggedEditorTextRange = null;
            draggedEditorTextContent = '';
            hideEditorFormulaActionPill();
            e.dataTransfer.effectAllowed = 'move';
            try {
                e.dataTransfer.setData('text/plain', formulaEl.textContent || '');
                e.dataTransfer.setData('text/html', formulaEl.outerHTML || '');
            } catch (err) {}

            setTimeout(() => {
                if (draggedEditorFormula) {
                    draggedEditorFormula.classList.add('editor-formula-dragging');
                }
            }, 0);
            return;
        }

        // Kéo đoạn văn bản đã được bôi đen trong editor (có thể chứa chữ và công thức)
        draggedEditorImg = null;
        draggedEditorFormula = null;
        if (sel && !sel.isCollapsed && sel.rangeCount > 0) {
            const range = sel.getRangeAt(0);
            if (editor.contains(range.commonAncestorContainer)) {
                isDraggingEditorText = true;
                draggedEditorTextRange = range.cloneRange();
                draggedEditorTextContent = sel.toString();
                e.dataTransfer.effectAllowed = 'move';
                try {
                    e.dataTransfer.setData('text/plain', draggedEditorTextContent);
                    const tempDiv = document.createElement('div');
                    tempDiv.appendChild(range.cloneContents());
                    e.dataTransfer.setData('text/html', tempDiv.innerHTML);
                } catch (_) {}
            }
        }
    });

    // 2. Kéo kết thúc (Drag End)
    editor.addEventListener('dragend', function(e) {
        if (draggedEditorImg) {
            draggedEditorImg.classList.remove('editor-img-dragging');
            draggedEditorImg = null;
        }
        if (draggedEditorFormula) {
            draggedEditorFormula.classList.remove('editor-formula-dragging');
            draggedEditorFormula = null;
        }
        isDraggingEditorText = false;
        draggedEditorTextRange = null;
        draggedEditorTextContent = '';
        hideEditorDropCaret();
    });

    // 3. Rê chuột khi đang kéo (Drag Over) - hiển thị dấu nháy chuột định vị chính xác vị trí thả
    editor.addEventListener('dragover', function(e) {
        const isInternalImg = !!draggedEditorImg;
        const isInternalFormula = !!draggedEditorFormula;
        const isInternalText = isDraggingEditorText;
        const isFiles = e.dataTransfer && e.dataTransfer.types && Array.from(e.dataTransfer.types).includes('Files');
        const hasTextOrHtml = e.dataTransfer && e.dataTransfer.types && (
            Array.from(e.dataTransfer.types).includes('text/html') || 
            Array.from(e.dataTransfer.types).includes('text/plain') ||
            Array.from(e.dataTransfer.types).includes('text/uri-list')
        );

        if (isInternalImg || isInternalFormula || isInternalText || isFiles || hasTextOrHtml) {
            e.preventDefault();
            e.dataTransfer.dropEffect = (isInternalImg || isInternalFormula || isInternalText) ? 'move' : 'copy';
            updateEditorDropCaret(e.clientX, e.clientY);
        }
    });

    // 4. Rời khỏi editor khi đang kéo
    editor.addEventListener('dragleave', function(e) {
        if (!editor.contains(e.relatedTarget)) {
            hideEditorDropCaret();
        }
    });

    // 5. Thả vào vị trí dấu nháy (Drop)
    editor.addEventListener('drop', function(e) {
        const targetDropRange = getCaretRangeFromPoint(e.clientX, e.clientY) || currentDropRange;
        hideEditorDropCaret();

        // TRƯỜNG HỢP 1: Kéo ảnh có sẵn trong bài sang vị trí mới
        if (draggedEditorImg) {
            e.preventDefault();
            e.stopPropagation();

            const targetImg = draggedEditorImg;
            draggedEditorImg = null;
            targetImg.classList.remove('editor-img-dragging');

            let resolvedRange = targetDropRange;
            if (!resolvedRange || !editor.contains(resolvedRange.startContainer) || targetImg.contains(resolvedRange.startContainer)) {
                if (currentDropRange && editor.contains(currentDropRange.startContainer) && !targetImg.contains(currentDropRange.startContainer)) {
                    resolvedRange = currentDropRange;
                } else {
                    resolvedRange = document.createRange();
                    resolvedRange.selectNodeContents(editor);
                    resolvedRange.collapse(false);
                }
            }

            // Tránh chèn ảnh vào bên trong thẻ công thức hoặc nhãn in đậm không cho phép sửa
            const startNode = resolvedRange.startContainer;
            const startEl = startNode.nodeType === Node.ELEMENT_NODE ? startNode : startNode.parentElement;
            const protectedSpan = startEl && startEl.closest
                ? startEl.closest('.editor-formula, .editor-prefix, .editor-group-prefix')
                : null;
            if (protectedSpan && editor.contains(protectedSpan) && protectedSpan.parentNode) {
                const adjustedRange = document.createRange();
                const spanRect = protectedSpan.getBoundingClientRect();
                const isPrefix = protectedSpan.classList.contains('editor-prefix') || protectedSpan.classList.contains('editor-group-prefix');
                if (!isPrefix && e.clientX < spanRect.left + spanRect.width / 2) {
                    adjustedRange.setStartBefore(protectedSpan);
                } else {
                    adjustedRange.setStartAfter(protectedSpan);
                }
                adjustedRange.collapse(true);
                resolvedRange = adjustedRange;
            }

            const oldParent = targetImg.parentElement;
            const hasLegacyAutoBlock = (targetImg.style.display === 'block') &&
                ((targetImg.style.marginLeft === 'auto' && targetImg.style.marginRight === 'auto') ||
                 /\bauto\b/i.test(targetImg.style.margin || ''));
            if (targetImg.dataset.imgAlign !== 'center' && hasLegacyAutoBlock) {
                normalizeEditorImageElement(targetImg, { resetCenter: true });
            } else {
                normalizeEditorImageElement(targetImg);
            }

            // Chèn ảnh vào đúng vị trí dấu nháy
            resolvedRange.insertNode(targetImg);

            if (oldParent && oldParent !== editor && oldParent.tagName === 'DIV' && oldParent.childNodes.length === 0) {
                oldParent.remove();
            }

            // Đặt con trỏ chuột ngay sau ảnh vừa thả
            const newRange = document.createRange();
            newRange.setStartAfter(targetImg);
            newRange.collapse(true);
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(newRange);
            saveCurrentEditorSelection();

            // Hiển thị khung chọn và nút điều khiển cho ảnh tại vị trí mới
            selectEditorImage(targetImg);

            // Kích hoạt re-parse đề thi và cập nhật xem trước ngay lập tức
            editor.dispatchEvent(new Event('input', { bubbles: true }));
            saveDraftToSession();

            if (typeof showToast === 'function') {
                showToast('✓ Đã di chuyển hình ảnh đến vị trí mới!');
            }
            return;
        }

        // TRƯỜNG HỢP 2: Kéo thả công thức toán trực tiếp sang vị trí mới mà không cần bôi đen
        if (draggedEditorFormula) {
            e.preventDefault();
            e.stopPropagation();

            const targetFormula = draggedEditorFormula;
            draggedEditorFormula = null;
            targetFormula.classList.remove('editor-formula-dragging');

            if (!targetDropRange || !editor.contains(targetDropRange.startContainer)) {
                return;
            }

            // Tránh thả công thức vào chính nó
            if (targetFormula.contains(targetDropRange.startContainer)) {
                return;
            }

            // Tránh thả lồng vào bên trong một thẻ công thức khác
            let dropNode = targetDropRange.startContainer;
            let formulaHost = dropNode.nodeType === Node.ELEMENT_NODE ? dropNode.closest('.editor-formula') : (dropNode.parentElement ? dropNode.parentElement.closest('.editor-formula') : null);
            if (formulaHost && formulaHost !== targetFormula && editor.contains(formulaHost)) {
                formulaHost.parentNode.insertBefore(targetFormula, formulaHost.nextSibling);
            } else {
                targetDropRange.insertNode(targetFormula);
            }

            // Đặt con trỏ chuột ngay sau công thức vừa thả
            const newRange = document.createRange();
            newRange.setStartAfter(targetFormula);
            newRange.collapse(true);
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(newRange);
            saveCurrentEditorSelection();
            selectEditorFormula(targetFormula);

            // Kích hoạt re-parse đề thi và cập nhật xem trước ngay lập tức
            editor.dispatchEvent(new Event('input', { bubbles: true }));
            saveDraftToSession();

            if (typeof showToast === 'function') {
                showToast('✓ Đã di chuyển công thức đến vị trí mới!');
            }
            return;
        }

        // TRƯỜNG HỢP 3: Kéo thả văn bản đã bôi đen trong chính editor sang vị trí mới
        if (isDraggingEditorText && draggedEditorTextRange) {
            e.preventDefault();
            e.stopPropagation();

            const sourceRange = draggedEditorTextRange;
            isDraggingEditorText = false;
            draggedEditorTextRange = null;

            if (!targetDropRange || !editor.contains(targetDropRange.startContainer)) {
                return;
            }

            // Kiểm tra nếu thả vào chính bên trong vùng văn bản đang bôi đen
            let isInsideSource = false;
            try {
                const startsAfterOrAt = targetDropRange.compareBoundaryPoints(Range.START_TO_START, sourceRange) >= 0;
                const endsBeforeOrAt = targetDropRange.compareBoundaryPoints(Range.START_TO_END, sourceRange) <= 0;
                if (startsAfterOrAt && endsBeforeOrAt) {
                    isInsideSource = true;
                }
            } catch (_) {}

            if (isInsideSource) {
                return;
            }

            try {
                const isTargetBeforeSource = targetDropRange.compareBoundaryPoints(Range.START_TO_START, sourceRange) < 0;

                if (isTargetBeforeSource) {
                    // Target ở trước Source: Trích xuất Source trước (vì Source ở sau nên không làm xê dịch Target)
                    const extractedFrag = sourceRange.extractContents();
                    let lastInsertedNode = extractedFrag.lastChild;
                    targetDropRange.insertNode(extractedFrag);

                    if (lastInsertedNode) {
                        const newRange = document.createRange();
                        newRange.setStartAfter(lastInsertedNode);
                        newRange.collapse(true);
                        const sel = window.getSelection();
                        sel.removeAllRanges();
                        sel.addRange(newRange);
                        saveCurrentEditorSelection();
                    }
                } else {
                    // Target ở sau Source: Cắm marker tại Target trước (vì Target ở sau nên không làm xê dịch Source)
                    const marker = document.createElement('span');
                    marker.id = '__editor_text_drop_marker__';
                    targetDropRange.insertNode(marker);

                    const extractedFrag = sourceRange.extractContents();
                    let lastInsertedNode = extractedFrag.lastChild;

                    if (marker.parentNode) {
                        marker.parentNode.insertBefore(extractedFrag, marker);
                        marker.remove();
                    }

                    if (lastInsertedNode) {
                        const newRange = document.createRange();
                        newRange.setStartAfter(lastInsertedNode);
                        newRange.collapse(true);
                        const sel = window.getSelection();
                        sel.removeAllRanges();
                        sel.addRange(newRange);
                        saveCurrentEditorSelection();
                    }
                }

                // Cập nhật lại giao diện và lưu bản nháp
                editor.dispatchEvent(new Event('input', { bubbles: true }));
                saveDraftToSession();

                if (typeof showToast === 'function') {
                    showToast('✓ Đã di chuyển văn bản đến vị trí mới!');
                }
            } catch (err) {
                console.warn("Lỗi kéo thả văn bản:", err);
            }
            return;
        }

        // TRƯỜNG HỢP 3: Thả tệp ảnh từ máy tính vào đúng vị trí dấu nháy
        if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
            const file = e.dataTransfer.files[0];
            if (file && file.type.startsWith('image/')) {
                e.preventDefault();
                e.stopPropagation();

                const reader = new FileReader();
                reader.onload = function(evt) {
                    insertImageAtRange(evt.target.result, targetDropRange);
                };
                reader.readAsDataURL(file);
                return;
            }
        }

        // TRƯỜNG HỢP 4: Kéo ảnh từ khung Xem trước (Giao diện học sinh) hoặc web khác vào
        if (e.dataTransfer) {
            const html = e.dataTransfer.getData('text/html');
            if (html && /<img\b[^>]*>/i.test(html)) {
                e.preventDefault();
                e.stopPropagation();
                const temp = document.createElement('div');
                temp.innerHTML = html;
                const img = temp.querySelector('img');
                if (img && img.src) {
                    insertImageAtRange(img.src, targetDropRange);
                    return;
                }
            }
        }

        // TRƯỜNG HỢP 5: Thả văn bản từ bên ngoài vào editor (từ file, web khác,...)
        if (e.dataTransfer) {
            const text = e.dataTransfer.getData('text/plain');
            if (text) {
                e.preventDefault();
                e.stopPropagation();
                insertTextAtRange(text, targetDropRange);
                return;
            }
        }
    });

    // Global click listener to close dropdowns & overlay
    document.addEventListener('click', function(e) {
        const overlay = document.getElementById('editorImgResizerOverlay');
        const isClickInsideOverlay = overlay && overlay.contains(e.target);
        const isClickEditor = editor && editor.contains(e.target);

        if (!isClickInsideOverlay && !isClickEditor && !isResizingImage) {
            hideEditorImageResizer();
        }

        // Close palettes if clicked outside
        const textPal = document.getElementById('textColorPalette');
        const bgPal = document.getElementById('bgColorPalette');
        const imgMenu = document.getElementById('imageInsertMenu');
        if (textPal && !e.target.closest('#textColorPalette') && !e.target.closest('#btnTextColorPicker') && !e.target.closest('.toolbar-btn-color')) {
            textPal.style.display = 'none';
        }
        if (bgPal && !e.target.closest('#bgColorPalette') && !e.target.closest('#btnBgColorPicker') && !e.target.closest('.toolbar-btn-color')) {
            bgPal.style.display = 'none';
        }
        if (imgMenu && !e.target.closest('#imageInsertMenu') && !e.target.closest('.toolbar-btn-highlighted')) {
            imgMenu.style.display = 'none';
        }
    });

    // Setup drag events for 4 resize handles
    const overlay = document.getElementById('editorImgResizerOverlay');
    if (overlay) {
        const handles = overlay.querySelectorAll('.img-resize-handle');
        handles.forEach(handle => {
            handle.addEventListener('mousedown', function(e) {
                e.preventDefault();
                e.stopPropagation();
                if (!activeEditorImg) return;

                isResizingImage = true;
                resizeHandleDir = this.dataset.handle;
                resizeStartX = e.clientX;
                resizeStartY = e.clientY;
                resizeStartWidth = activeEditorImg.offsetWidth;
                resizeStartHeight = activeEditorImg.offsetHeight;
                resizeAspect = resizeStartWidth / (resizeStartHeight || 1);

                document.body.style.cursor = window.getComputedStyle(this).cursor;

                function onMouseMove(moveEvent) {
                    if (!isResizingImage || !activeEditorImg) return;
                    const dx = moveEvent.clientX - resizeStartX;
                    let newWidth = resizeStartWidth;

                    if (resizeHandleDir === 'se' || resizeHandleDir === 'ne') {
                        newWidth = Math.max(50, resizeStartWidth + dx);
                    } else if (resizeHandleDir === 'sw' || resizeHandleDir === 'nw') {
                        newWidth = Math.max(50, resizeStartWidth - dx);
                    }

                    // Giới hạn max-width theo container editor
                    const maxAllowed = editor.clientWidth - 40;
                    if (newWidth > maxAllowed) newWidth = maxAllowed;

                    activeEditorImg.style.width = Math.round(newWidth) + 'px';
                    activeEditorImg.style.height = 'auto';

                    updateResizerOverlayPosition();
                    const tooltip = document.getElementById('imgDimTooltip');
                    if (tooltip) {
                        tooltip.innerText = `${Math.round(activeEditorImg.offsetWidth)} × ${Math.round(activeEditorImg.offsetHeight)} px`;
                    }
                }

                function onMouseUp() {
                    if (isResizingImage) {
                        isResizingImage = false;
                        document.body.style.cursor = '';
                        window.removeEventListener('mousemove', onMouseMove);
                        window.removeEventListener('mouseup', onMouseUp);
                        editor.dispatchEvent(new Event('input', { bubbles: true }));
                    }
                }

                window.addEventListener('mousemove', onMouseMove);
                window.addEventListener('mouseup', onMouseUp);
            });
        });
    }
}

function selectEditorImage(img) {
    if (!img) return;
    if (activeEditorImg && activeEditorImg !== img) {
        activeEditorImg.classList.remove('editor-img-active');
    }
    activeEditorImg = img;
    activeEditorImg.classList.add('editor-img-active');
    updateResizerOverlayPosition();
}

function updateResizerOverlayPosition() {
    const overlay = document.getElementById('editorImgResizerOverlay');
    const editor = document.getElementById('codeEditor');
    const wrapper = editor ? editor.closest('.studio-editor-wrapper') : null;
    if (!overlay || !activeEditorImg || !editor || !wrapper) return;

    const imgRect = activeEditorImg.getBoundingClientRect();
    const wrapperRect = wrapper.getBoundingClientRect();

    const top = imgRect.top - wrapperRect.top + wrapper.scrollTop;
    const left = imgRect.left - wrapperRect.left + wrapper.scrollLeft;
    const width = imgRect.width;
    const height = imgRect.height;

    overlay.style.display = 'block';
    overlay.style.top = top + 'px';
    overlay.style.left = left + 'px';
    overlay.style.width = width + 'px';
    overlay.style.height = height + 'px';

    const tooltip = document.getElementById('imgDimTooltip');
    if (tooltip) {
        tooltip.innerText = `${Math.round(width)} × ${Math.round(height)} px`;
    }
}

function hideEditorImageResizer() {
    const overlay = document.getElementById('editorImgResizerOverlay');
    if (overlay) overlay.style.display = 'none';
    if (activeEditorImg) {
        activeEditorImg.classList.remove('editor-img-active');
        activeEditorImg = null;
    }
}

function setImgWidthPreset(preset) {
    if (!activeEditorImg) return;
    activeEditorImg.style.width = preset;
    activeEditorImg.style.height = 'auto';
    updateResizerOverlayPosition();
    const editor = document.getElementById('codeEditor');
    if (editor) editor.dispatchEvent(new Event('input', { bubbles: true }));
}

function setImgAlign(align) {
    if (!activeEditorImg) return;
    if (align === 'left') {
        activeEditorImg.style.display = 'inline-block';
        activeEditorImg.style.float = 'none';
        activeEditorImg.style.verticalAlign = 'middle';
        activeEditorImg.style.margin = '6px 8px 6px 0';
        activeEditorImg.dataset.imgAlign = 'left';
    } else if (align === 'center') {
        activeEditorImg.style.display = 'block';
        activeEditorImg.style.float = 'none';
        activeEditorImg.style.verticalAlign = '';
        activeEditorImg.style.margin = '10px auto';
        activeEditorImg.dataset.imgAlign = 'center';
    } else if (align === 'right') {
        activeEditorImg.style.display = 'block';
        activeEditorImg.style.float = 'none';
        activeEditorImg.style.verticalAlign = '';
        activeEditorImg.style.margin = '8px 0 8px auto';
        activeEditorImg.dataset.imgAlign = 'right';
    }
    updateResizerOverlayPosition();
    const editor = document.getElementById('codeEditor');
    if (editor) editor.dispatchEvent(new Event('input', { bubbles: true }));
}

function deleteActiveEditorImage() {
    if (!activeEditorImg) return;
    const confirmDelete = confirm('Bạn có chắc chắn muốn xóa hình ảnh này khỏi bài không?');
    if (confirmDelete) {
        const editor = document.getElementById('codeEditor');
        activeEditorImg.remove();
        hideEditorImageResizer();
        if (editor) editor.dispatchEvent(new Event('input', { bubbles: true }));
        showToast('Đã xóa hình ảnh.');
    }
}

// --------------------------------------------------------------------------
// 3. CANVAS-BASED IMAGE CROPPER MODAL ENGINE
// --------------------------------------------------------------------------
let cropperTargetImg = null;
let cropperRotation = 0; // 0, 90, 180, 270
let cropperFlipH = 1;
let cropperCropRatio = 'free'; // 'free', 1, 4/3, 16/9
let cropperBox = { x: 0, y: 0, w: 100, h: 100 };
let isDraggingCrop = false;
let isResizingCrop = false;
let cropResizeDir = '';
let cropDragStartX = 0, cropDragStartY = 0;
let cropBoxStart = { x: 0, y: 0, w: 0, h: 0 };

function openCropperForActiveImage(img = null) {
    cropperTargetImg = img || activeEditorImg;
    if (!cropperTargetImg) {
        showToast('Vui lòng chọn một hình ảnh cần cắt!');
        return;
    }

    const modal = document.getElementById('imageCropperModal');
    const sourceImg = document.getElementById('cropperSourceImg');
    if (!modal || !sourceImg) return;

    cropperRotation = 0;
    cropperFlipH = 1;
    cropperCropRatio = 'free';

    modal.style.display = 'flex';
    sourceImg.style.transform = 'none';
    sourceImg.src = cropperTargetImg.src;

    sourceImg.onload = function() {
        initCropBox();
    };

    if (sourceImg.complete && sourceImg.naturalWidth > 0) {
        initCropBox();
    }
}

function closeImageCropperModal() {
    const modal = document.getElementById('imageCropperModal');
    if (modal) modal.style.display = 'none';
    cropperTargetImg = null;
}

function initCropBox() {
    const sourceImg = document.getElementById('cropperSourceImg');
    const boxEl = document.getElementById('cropperBox');
    if (!sourceImg || !boxEl) return;

    const imgW = sourceImg.clientWidth || 300;
    const imgH = sourceImg.clientHeight || 200;

    // Default crop box: centered, 80% of image
    const w = Math.round(imgW * 0.8);
    const h = Math.round(imgH * 0.8);
    const x = Math.round((imgW - w) / 2);
    const y = Math.round((imgH - h) / 2);

    cropperBox = { x, y, w, h };
    renderCropBox();
    setupCropBoxInteractions();
}

function renderCropBox() {
    const boxEl = document.getElementById('cropperBox');
    if (!boxEl) return;
    boxEl.style.left = cropperBox.x + 'px';
    boxEl.style.top = cropperBox.y + 'px';
    boxEl.style.width = cropperBox.w + 'px';
    boxEl.style.height = cropperBox.h + 'px';
}

function setupCropBoxInteractions() {
    const boxEl = document.getElementById('cropperBox');
    const sourceImg = document.getElementById('cropperSourceImg');
    if (!boxEl || !sourceImg) return;

    // 1. Move Crop Box by dragging inside
    boxEl.onmousedown = function(e) {
        if (e.target.classList.contains('crop-h')) return; // handled by handle mousedown
        e.preventDefault();
        isDraggingCrop = true;
        cropDragStartX = e.clientX;
        cropDragStartY = e.clientY;
        cropBoxStart = { ...cropperBox };

        function onBoxMouseMove(evt) {
            if (!isDraggingCrop) return;
            const dx = evt.clientX - cropDragStartX;
            const dy = evt.clientY - cropDragStartY;

            const maxW = sourceImg.clientWidth;
            const maxH = sourceImg.clientHeight;

            let nx = Math.max(0, Math.min(maxW - cropBoxStart.w, cropBoxStart.x + dx));
            let ny = Math.max(0, Math.min(maxH - cropBoxStart.h, cropBoxStart.y + dy));

            cropperBox.x = nx;
            cropperBox.y = ny;
            renderCropBox();
        }

        function onBoxMouseUp() {
            isDraggingCrop = false;
            window.removeEventListener('mousemove', onBoxMouseMove);
            window.removeEventListener('mouseup', onBoxMouseUp);
        }

        window.addEventListener('mousemove', onBoxMouseMove);
        window.addEventListener('mouseup', onBoxMouseUp);
    };

    // 2. Resize Crop Box by dragging handles
    const handles = boxEl.querySelectorAll('.crop-h');
    handles.forEach(h => {
        h.onmousedown = function(e) {
            e.preventDefault();
            e.stopPropagation();
            isResizingCrop = true;
            cropResizeDir = this.dataset.dir;
            cropDragStartX = e.clientX;
            cropDragStartY = e.clientY;
            cropBoxStart = { ...cropperBox };

            function onHandleMouseMove(evt) {
                if (!isResizingCrop) return;
                const dx = evt.clientX - cropDragStartX;
                const dy = evt.clientY - cropDragStartY;
                const maxW = sourceImg.clientWidth;
                const maxH = sourceImg.clientHeight;

                let { x, y, w, h } = cropBoxStart;

                if (cropResizeDir.includes('e')) {
                    w = Math.min(maxW - x, Math.max(30, cropBoxStart.w + dx));
                }
                if (cropResizeDir.includes('s')) {
                    h = Math.min(maxH - y, Math.max(30, cropBoxStart.h + dy));
                }
                if (cropResizeDir.includes('w')) {
                    const proposedW = cropBoxStart.w - dx;
                    if (proposedW >= 30 && (cropBoxStart.x + dx) >= 0) {
                        x = cropBoxStart.x + dx;
                        w = proposedW;
                    }
                }
                if (cropResizeDir.includes('n')) {
                    const proposedH = cropBoxStart.h - dy;
                    if (proposedH >= 30 && (cropBoxStart.y + dy) >= 0) {
                        y = cropBoxStart.y + dy;
                        h = proposedH;
                    }
                }

                // Enforce fixed ratio if selected
                if (cropperCropRatio !== 'free' && typeof cropperCropRatio === 'number') {
                    h = Math.round(w / cropperCropRatio);
                    if (y + h > maxH) {
                        h = maxH - y;
                        w = Math.round(h * cropperCropRatio);
                    }
                }

                cropperBox = { x, y, w, h };
                renderCropBox();
            }

            function onHandleMouseUp() {
                isResizingCrop = false;
                window.removeEventListener('mousemove', onHandleMouseMove);
                window.removeEventListener('mouseup', onHandleMouseUp);
            }

            window.addEventListener('mousemove', onHandleMouseMove);
            window.addEventListener('mouseup', onHandleMouseUp);
        };
    });
}

function setCropRatio(ratio, btn) {
    cropperCropRatio = ratio;
    const btns = document.querySelectorAll('.cropper-ctrl-btn[data-ratio]');
    btns.forEach(b => b.classList.remove('active'));
    if (btn) btn.classList.add('active');

    const sourceImg = document.getElementById('cropperSourceImg');
    if (!sourceImg) return;
    const maxW = sourceImg.clientWidth;
    const maxH = sourceImg.clientHeight;

    if (ratio !== 'free' && typeof ratio === 'number') {
        let w = cropperBox.w;
        let h = Math.round(w / ratio);
        if (h > maxH) {
            h = maxH * 0.8;
            w = Math.round(h * ratio);
        }
        if (cropperBox.x + w > maxW) cropperBox.x = Math.max(0, maxW - w);
        if (cropperBox.y + h > maxH) cropperBox.y = Math.max(0, maxH - h);
        cropperBox.w = w;
        cropperBox.h = h;
        renderCropBox();
    }
}

function rotateCropper(deg) {
    cropperRotation = (cropperRotation + deg + 360) % 360;
    applyImgTransform();
}

function flipCropper(dir) {
    if (dir === 'h') {
        cropperFlipH = cropperFlipH * -1;
    }
    applyImgTransform();
}

function applyImgTransform() {
    const sourceImg = document.getElementById('cropperSourceImg');
    if (!sourceImg) return;
    sourceImg.style.transform = `rotate(${cropperRotation}deg) scaleX(${cropperFlipH})`;
}

function resetCropBox() {
    cropperRotation = 0;
    cropperFlipH = 1;
    applyImgTransform();
    initCropBox();
}

function applyImageCrop() {
    if (!cropperTargetImg) return;
    const sourceImg = document.getElementById('cropperSourceImg');
    if (!sourceImg || !sourceImg.naturalWidth) return;

    // Tỷ lệ giữa kích thước thật và kích thước hiển thị trên màn hình
    const scaleX = sourceImg.naturalWidth / sourceImg.clientWidth;
    const scaleY = sourceImg.naturalHeight / sourceImg.clientHeight;

    const realCropX = Math.round(cropperBox.x * scaleX);
    const realCropY = Math.round(cropperBox.y * scaleY);
    const realCropW = Math.round(cropperBox.w * scaleX);
    const realCropH = Math.round(cropperBox.h * scaleY);

    if (realCropW <= 0 || realCropH <= 0) {
        showToast('Vùng cắt không hợp lệ!');
        return;
    }

    // 1. Tạo canvas offscreen để cắt ảnh và áp dụng biến đổi
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');

    if (cropperRotation === 90 || cropperRotation === 270) {
        canvas.width = realCropH;
        canvas.height = realCropW;
    } else {
        canvas.width = realCropW;
        canvas.height = realCropH;
    }

    ctx.save();

    // Di chuyển tâm canvas và xoay/lật
    if (cropperRotation === 90) {
        ctx.translate(canvas.width, 0);
        ctx.rotate(Math.PI / 2);
        ctx.drawImage(sourceImg, realCropX, realCropY, realCropW, realCropH, 0, 0, realCropW, realCropH);
    } else if (cropperRotation === 180) {
        ctx.translate(canvas.width, canvas.height);
        ctx.rotate(Math.PI);
        ctx.drawImage(sourceImg, realCropX, realCropY, realCropW, realCropH, 0, 0, realCropW, realCropH);
    } else if (cropperRotation === 270) {
        ctx.translate(0, canvas.height);
        ctx.rotate((3 * Math.PI) / 2);
        ctx.drawImage(sourceImg, realCropX, realCropY, realCropW, realCropH, 0, 0, realCropW, realCropH);
    } else {
        if (cropperFlipH === -1) {
            ctx.translate(canvas.width, 0);
            ctx.scale(-1, 1);
        }
        ctx.drawImage(sourceImg, realCropX, realCropY, realCropW, realCropH, 0, 0, realCropW, realCropH);
    }

    ctx.restore();

    // 2. Xuất ảnh đã cắt sang Data URL
    const croppedDataUrl = canvas.toDataURL('image/png');

    // 3. Cập nhật trực tiếp vào thẻ IMG đang chọn trong editor
    cropperTargetImg.src = croppedDataUrl;
    cropperTargetImg.style.maxWidth = '100%';
    cropperTargetImg.style.height = 'auto';

    closeImageCropperModal();
    updateResizerOverlayPosition();

    // 4. Báo cho editor biết nội dung đã thay đổi để lưu draft & render preview
    const editor = document.getElementById('codeEditor');
    if (editor) {
        editor.dispatchEvent(new Event('input', { bubbles: true }));
    }
    showToast('✓ Đã cắt và cập nhật ảnh thành công!');
}


window.insertSampleDemoImage = function() {
    const svgSample = '<svg xmlns="http://www.w3.org/2000/svg" width="380" height="220" viewBox="0 0 380 220">' +
        '<rect width="100%" height="100%" fill="#f8fafc" stroke="#94a3b8" stroke-width="1.5" rx="8"/>' +
        '<line x1="30" y1="180" x2="350" y2="180" stroke="#475569" stroke-width="2"/>' +
        '<line x1="190" y1="20" x2="190" y2="200" stroke="#475569" stroke-width="2"/>' +
        '<path d="M 50 170 Q 190 30 330 170" fill="none" stroke="#2563eb" stroke-width="3"/>' +
        '<text x="340" y="174" font-family="sans-serif" font-size="14" fill="#1e293b" font-weight="bold">x</text>' +
        '<text x="198" y="34" font-family="sans-serif" font-size="14" fill="#1e293b" font-weight="bold">y</text>' +
        '<text x="190" y="120" font-family="sans-serif" font-size="13" fill="#2563eb" text-anchor="middle" font-weight="bold">y = f(x)</text>' +
    '</svg>';
    const dataUri = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgSample);
    insertImageToEditor(dataUri);
    showToast('✓ Đã chèn ảnh mẫu! Bấm vào ảnh để kéo góc giãn ảnh hoặc bấm "Cắt ảnh".');
};

// Lắng nghe sự kiện click / double-click ảnh ở khung XEM TRƯỚC (Giao diện học sinh)
document.addEventListener('DOMContentLoaded', function() {
    const previewContent = document.getElementById('preview-content');
    if (previewContent) {
        previewContent.addEventListener('mouseenter', function(e) {
            if (e.target && e.target.tagName === 'IMG' && e.target.getAttribute('draggable') !== 'true') {
                e.target.setAttribute('draggable', 'true');
            }
        }, true);
        previewContent.addEventListener('dblclick', function(e) {
            if (e.target && e.target.tagName === 'IMG') {
                const targetSrc = e.target.getAttribute('src');
                const editorImgs = document.querySelectorAll('#codeEditor img');
                let matchImg = null;
                for (let img of editorImgs) {
                    if (img.getAttribute('src') === targetSrc) {
                        matchImg = img;
                        break;
                    }
                }
                if (matchImg) {
                    selectEditorImage(matchImg);
                    openCropperForActiveImage(matchImg);
                } else {
                    openCropperForActiveImage(e.target);
                }
            }
        });
    }
});

function toggleAddQuestionMenu(e) {
    if (e) {
        e.preventDefault();
        e.stopPropagation();
    }
    const menu = document.getElementById('addQuestionMenuDropdown');
    if (!menu) return;
    menu.style.display = (menu.style.display === 'none' || !menu.style.display) ? 'block' : 'none';
}

function closeAddQuestionMenu() {
    const menu = document.getElementById('addQuestionMenuDropdown');
    if (menu) menu.style.display = 'none';
}

window.toggleAddQuestionMenu = toggleAddQuestionMenu;
window.closeAddQuestionMenu = closeAddQuestionMenu;

document.addEventListener('click', function(e) {
    const group = document.getElementById('btnAddQuestionDropdownGroup');
    if (group && !group.contains(e.target)) {
        closeAddQuestionMenu();
    }
});
