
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
    // Phục vụ trực tiếp từ server backend Render/Koyeb hoặc tunnel ngrok
    API_BASE_URL = window.location.origin;
} else if (currentHost.includes('hocnhanhtn.online') || currentHost.includes('pages.dev')) {
    // Tận dụng Cloudflare Worker Edge Cache & Reverse Proxy (/api/...) để giảm tải Render và tăng tốc tại Việt Nam
    API_BASE_URL = window.location.origin;
} else {
    // Tất cả tên miền production tĩnh khác kết nối tới Cloud Backend Render chính thức (CORS đã cấu hình đầy đủ)
    API_BASE_URL = PROD_BACKEND_URL;
}

// Hỗ trợ override linh hoạt qua localStorage nếu cần trỏ đến máy chủ khác
if (typeof localStorage !== 'undefined' && localStorage.getItem('CUSTOM_API_BASE_URL')) {
    API_BASE_URL = localStorage.getItem('CUSTOM_API_BASE_URL');
}

// Tự động gửi tín hiệu đánh thức máy chủ Backend ngay khi mở trang (tận dụng Edge Cache 60s của Worker)
fetch(`${API_BASE_URL}/api/health`, { method: 'GET' }).catch(() => {});

function buildQuizApiUrl(quizId, baseUrl = API_BASE_URL) {
    const token = (typeof getTeacherTokenParam === 'function') ? String(getTeacherTokenParam() || '').trim() : '';
    const encodedId = encodeURIComponent(quizId);
    if (token) {
        return {
            url: `${baseUrl}/api/get_quiz/${encodedId}?teacher_token=${encodeURIComponent(token)}&_t=${Date.now()}`,
            cacheMode: 'no-store'
        };
    }
    return {
        url: `${baseUrl}/api/get_quiz/${encodedId}`,
        cacheMode: 'no-cache'
    };
}

async function fetchWithRetry(url, fetchOptions = {}, retryOptions = {}) {
    const retries = retryOptions.retries !== undefined ? retryOptions.retries : 2;
    const baseDelayMs = retryOptions.baseDelayMs !== undefined ? retryOptions.baseDelayMs : 350;
    const timeoutMs = retryOptions.timeoutMs !== undefined ? retryOptions.timeoutMs : 15000;
    const fallbackUrl = retryOptions.fallbackUrl || null;
    const retryStatuses = new Set([429, 502, 503, 504, 520, 522, 524]);

    const runAttempt = async (targetUrl) => {
        const opts = Object.assign({}, fetchOptions);
        if (timeoutMs > 0) {
            if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
                const timeoutSignal = AbortSignal.timeout(timeoutMs);
                if (opts.signal && typeof AbortSignal.any === 'function') {
                    opts.signal = AbortSignal.any([opts.signal, timeoutSignal]);
                } else if (!opts.signal) {
                    opts.signal = timeoutSignal;
                }
                return await fetch(targetUrl, opts);
            }
            const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
            try {
                if (controller && !opts.signal) {
                    opts.signal = controller.signal;
                }
                return await fetch(targetUrl, opts);
            } finally {
                if (timer) clearTimeout(timer);
            }
        }
        return await fetch(targetUrl, opts);
    };

    let lastErr = null;
    let lastRes = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
        try {
            const res = await runAttempt(url);
            lastRes = res;
            if (!retryStatuses.has(res.status) || attempt >= retries) {
                if (retryStatuses.has(res.status) && fallbackUrl && fallbackUrl !== url) {
                    break;
                }
                return res;
            }
        } catch (err) {
            lastErr = err;
            if (attempt >= retries) break;
        }
        const waitMs = baseDelayMs * Math.pow(2, attempt) + Math.floor(Math.random() * 250);
        await new Promise(resolve => setTimeout(resolve, waitMs));
    }

    if (fallbackUrl && fallbackUrl !== url) {
        try {
            return await runAttempt(fallbackUrl);
        } catch (fbErr) {
            lastErr = fbErr;
        }
    }

    if (lastRes) return lastRes;
    throw lastErr || new Error('Lỗi kết nối máy chủ');
}

// Cờ tính năng WebLLM (mặc định tắt theo yêu cầu, bật lại bằng cách đặt ENABLE_WEBLLM = true)
window.ENABLE_WEBLLM = (typeof window.ENABLE_WEBLLM !== 'undefined') ? window.ENABLE_WEBLLM : false;

let currentData = [];
let serverData = []; // Lưu trữ dữ liệu gốc mới nhất từ Server để phục hồi khi làm lại
let currentMode = 'edit';
let inlineCodeEditTimeout = null;
window.hasPendingInlineCodeParse = false;

function syncEditedCurrentDataToServerData() {
    window.hasUnsavedIndexQuiz = true;
    try {
        serverData = structuredClone(Array.isArray(currentData) ? currentData : []);
    } catch (e) {
        serverData = Array.isArray(currentData) ? currentData.slice() : [];
    }
}

function flushInlineCodeEditorIfNeeded() {
    if (inlineCodeEditTimeout || window.hasPendingInlineCodeParse) {
        clearTimeout(inlineCodeEditTimeout);
        inlineCodeEditTimeout = null;
        window.hasPendingInlineCodeParse = false;
        const codeEditor = document.getElementById('codeEditor');
        if (codeEditor && typeof codeEditor.value === 'string') {
            currentData = parseEditorText(codeEditor.value, currentData);
            if (typeof updateSyntaxHighlight === 'function') updateSyntaxHighlight();
            syncEditedCurrentDataToServerData();
            if (typeof renderPreviewAll === 'function') renderPreviewAll();
        }
    }
}

function getLatestUnshuffledQuizDataForPublish() {
    flushInlineCodeEditorIfNeeded();
    let rawQuestions = [];
    if ((currentMode === 'edit' || window.hasUnsavedIndexQuiz) && Array.isArray(currentData) && currentData.length > 0) {
        rawQuestions = currentData;
    } else if (typeof serverData !== 'undefined' && Array.isArray(serverData) && serverData.length > 0) {
        rawQuestions = serverData;
    } else if (typeof currentData !== 'undefined' && Array.isArray(currentData)) {
        rawQuestions = currentData;
    }
    return getCleanUnshuffledQuizData(rawQuestions);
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
let currentQuestionIndex = 0;
let practiceScore = 0;
let practiceAnswered = false;
let timerInterval;
let currentTimeLimit = 0;
let editingQuizId = null;

let studentName = "";
let startTime = 0;
let isStudentMode = false;
let currentDataMode = 'practice';
let isShuffleEnabled = false;
let quizProgress = {};
let currentQuizServerUpdatedAt = 0;
let adminApiKeys = [];
let isShowingTrash = false;

// UI States
let activeQuizFilter = 'all'; // 'all' | 'published' | 'unpublished' | 'trashed'
let rawTeacherQuizzes = [];
let flaggedQuestions = {}; // { [qIndex]: true/false }

function showToast(message, type = 'info') {
    const container = document.getElementById('azotaToastContainer');
    if (!container) return;
    const toast = document.createElement('div');
    toast.className = `azota-toast toast-${type}`;
    let icon = 'ri-information-line';
    if (type === 'success') icon = 'ri-checkbox-circle-line';
    else if (type === 'error') icon = 'ri-error-warning-line';
    else if (type === 'warning') icon = 'ri-alert-line';
    
    toast.innerHTML = `<i class="${icon}" style="font-size: 1.25rem;"></i> <span>${escapeHtml(message)}</span>`;
    container.appendChild(toast);
    setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transform = 'translateY(10px)';
        toast.style.transition = 'all 0.3s ease';
        setTimeout(() => toast.remove(), 300);
    }, 3200);
}
window.showToast = showToast;

// ========================================================
// HOCNHANHTN BRAND LOADER SYSTEM
// ========================================================
function getHntnLoaderSvgHtml(uniqueId = 'hntn_' + Math.random().toString(36).substr(2, 6)) {
    return `<svg class="hntn-loader-svg" viewBox="0 0 500 500" xmlns="http://www.w3.org/2000/svg">
        <defs>
            <linearGradient id="pGrad_${uniqueId}" x1="0%" x2="100%" y1="100%" y2="0%">
                <stop offset="0%" stop-color="#2d4af3"></stop>
                <stop offset="50%" stop-color="#2d79f3"></stop>
                <stop offset="100%" stop-color="#00d2ff"></stop>
            </linearGradient>
            <linearGradient id="blGrad_${uniqueId}" x1="0%" x2="100%" y1="0%" y2="100%">
                <stop offset="0%" stop-color="#00b4ff"></stop>
                <stop offset="100%" stop-color="#3b46e8"></stop>
            </linearGradient>
            <linearGradient id="brGrad_${uniqueId}" x1="0%" x2="100%" y1="0%" y2="100%">
                <stop offset="0%" stop-color="#00e5ff"></stop>
                <stop offset="100%" stop-color="#2b59f5"></stop>
            </linearGradient>
            <linearGradient id="cGrad_${uniqueId}" x1="0%" x2="100%" y1="0%" y2="100%">
                <stop offset="0%" stop-color="#00d2ff"></stop>
                <stop offset="50%" stop-color="#2d79f3"></stop>
                <stop offset="100%" stop-color="#1d4ed8"></stop>
            </linearGradient>
            <filter id="glow_${uniqueId}" x="-20%" y="-20%" width="140%" height="140%">
                <feGaussianBlur stdDeviation="3.5" result="blur"></feGaussianBlur>
                <feComposite in="SourceGraphic" in2="blur" operator="over"></feComposite>
            </filter>
            <style>
                @keyframes fadeAndSlideDownDisappear {
                    0% { opacity: 1; transform: translateY(0px); }
                    35% { opacity: 1; transform: translateY(0px); }
                    60% { opacity: 0.5; transform: translateY(35px); }
                    90%, 100% { opacity: 0; transform: translateY(90px); visibility: hidden; }
                }
                .disappearing-elements {
                    animation: fadeAndSlideDownDisappear 1.7s cubic-bezier(0.4, 0, 0.2, 1) forwards;
                }
                @keyframes checkmarkKickUp {
                    0% { transform: translateY(0px) rotate(0deg); }
                    10% { transform: translateY(6px) rotate(-2deg); }
                    24% { transform: translateY(-24px) rotate(5deg) scale(1.05); }
                    40% { transform: translateY(-4px) rotate(1deg); }
                    55%, 100% { transform: translateY(0px) rotate(0deg); }
                }
                @keyframes capKickedJumpSpin {
                    0% { transform: translateY(0px) rotate(0deg) scale(1); }
                    10% { transform: translateY(4px) rotate(-1deg) scale(1.01, 0.98); }
                    26% { transform: translateY(-56px) rotate(90deg) scale(1.12); }
                    48% { transform: translateY(-44px) rotate(240deg) scale(1.08); }
                    68% { transform: translateY(3px) rotate(360deg) scale(0.97, 1.03); }
                    78% { transform: translateY(-5px) rotate(360deg) scale(1.01); }
                    88%, 100% { transform: translateY(0px) rotate(360deg) scale(1); }
                }
                .tick-interactive-group {
                    transform-box: view-box;
                    transform-origin: 250px 280px;
                    animation: checkmarkKickUp 2.2s cubic-bezier(0.34, 1.3, 0.64, 1) infinite;
                    animation-delay: 1.1s;
                }
                .cap-kicked-group {
                    transform-box: view-box;
                    transform-origin: 250px 185px;
                    animation: capKickedJumpSpin 2.2s cubic-bezier(0.34, 1.25, 0.64, 1) infinite;
                    animation-delay: 1.1s;
                }
            </style>
        </defs>
        <g id="loaderGroup_${uniqueId}">
            <g class="disappearing-elements">
                <path d="M 250 372 L 140 334 C 134 332 130 326 130 320 L 130 216 C 130 210 137 206 143 208 L 148 210 L 148 316 L 250 352 L 352 316 L 352 210 L 357 208 C 363 206 370 210 370 216 L 370 320 C 370 326 366 332 360 334 Z" fill="url(#blGrad_${uniqueId})"></path>
                <path d="M 250 354 L 158 322 C 153 320 150 315 150 310 L 150 196 C 150 190 157 186 162 188 L 168 190 L 168 306 L 250 335 L 332 306 L 332 190 L 338 188 C 343 186 350 190 350 196 L 350 310 C 350 315 347 320 342 322 Z" fill="url(#brGrad_${uniqueId})"></path>
                <path d="M 250 336 L 178 310 L 178 198 L 188 202 L 188 298 L 250 320 L 312 298 L 312 202 L 322 198 L 322 310 Z" fill="#2d6ef3" opacity="0.95"></path>
                <path d="M 176 194 C 176 190 180 186 186 188 L 206 195 L 206 312 L 176 302 Z" fill="url(#pGrad_${uniqueId})"></path>
                <path d="M 294 228 L 324 216 L 324 302 L 294 312 Z" fill="url(#brGrad_${uniqueId})"></path>
                <path d="M 366 128 Q 366 146 384 146 Q 366 146 366 164 Q 366 146 348 146 Q 366 146 366 128 Z" fill="#00e5ff"></path>
                <path d="M 326 128 Q 326 138 336 138 Q 326 138 326 148 Q 326 138 316 138 Q 326 138 326 128 Z" fill="#38bdf8"></path>
                <path d="M 364 178 Q 364 188 374 188 Q 364 188 364 198 Q 364 188 354 188 Q 364 188 364 178 Z" fill="#38bdf8"></path>
            </g>
            <g class="tick-interactive-group">
                <path d="M 186 260 L 230 262 L 250 300 C 251 302 254 302 255 300 L 358 160 C 362 154 358 146 350 152 L 250 274 L 226 246 C 224 244 220 244 218 246 L 186 256 Z" fill="url(#pGrad_${uniqueId})" filter="url(#glow_${uniqueId})"></path>
                <path d="M 250 300 L 358 160 C 362 154 358 146 350 152 L 250 274 Z" fill="#00f5ff" opacity="0.6"></path>
            </g>
            <g class="cap-kicked-group">
                <polygon fill="url(#cGrad_${uniqueId})" filter="url(#glow_${uniqueId})" points="250,138 324,168 250,198 176,168"></polygon>
                <polygon fill="#1e40af" opacity="0.9" points="250,198 324,168 324,178 250,208 176,178 176,168"></polygon>
                <path d="M 210 184 L 210 224 C 210 236 226 244 250 244 C 274 244 290 236 290 224 L 290 184 C 278 193 264 198 250 198 C 236 198 222 193 210 184 Z" fill="#1d4ed8"></path>
                <path d="M 292 180 L 302 186 L 302 204 L 298 204 L 298 186 Z" fill="#00e5ff"></path>
                <circle cx="250" cy="168" fill="#00f5ff" r="4.5"></circle>
            </g>
        </g>
    </svg>`;
}

function renderHntnInlineLoader(title = "Đang tải dữ liệu...", subtitle = "", size = 80) {
    const uniqueId = 'inline_' + Math.random().toString(36).substr(2, 6);
    return `
    <div class="hntn-inline-loader">
        <div class="hntn-loader-wrapper" style="width: ${size}px; height: ${size}px; margin-bottom: 12px;">
            <div class="hntn-loader-glow" style="width: ${Math.round(size * 0.75)}px; height: ${Math.round(size * 0.75)}px;"></div>
            ${getHntnLoaderSvgHtml(uniqueId)}
        </div>
        <div class="hntn-inline-title">${title}</div>
        ${subtitle ? `<div class="hntn-inline-sub">${subtitle}</div>` : ''}
    </div>`;
}

function resetHntnLoader(container) {
    if (!container) return;
    const svg = container.querySelector('.hntn-loader-svg');
    if (svg && svg.parentNode) {
        const clone = svg.cloneNode(true);
        svg.parentNode.replaceChild(clone, svg);
    }
}

function showGlobalLoader(options = {}) {
    const title = (typeof options === 'string') ? options : (options.title || "Đang xử lý...");
    const subtitle = (typeof options === 'string') ? "" : (options.subtitle || "Vui lòng chờ trong giây lát...");
    const showProgress = (typeof options === 'object' && options.showProgress === true);
    const progress = (typeof options === 'object' && typeof options.progress === 'number') ? options.progress : 0;
    
    const overlay = document.getElementById('loadingOverlay');
    if (!overlay) return;
    
    const titleEl = document.getElementById('loadingStatusText');
    const subEl = document.getElementById('loadingStatusSub');
    const progText = document.getElementById('progressText');
    const progBar = document.getElementById('progressBar');
    const progContainer = document.getElementById('progressBarContainer') || (progBar ? progBar.parentElement : null);
    
    if (titleEl) titleEl.innerHTML = title;
    if (subEl) {
        subEl.innerHTML = subtitle;
        subEl.style.display = subtitle ? 'block' : 'none';
    }
    
    if (progContainer) {
        progContainer.style.display = showProgress ? 'block' : 'none';
    }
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

function updateGlobalLoader(options = {}) {
    const overlay = document.getElementById('loadingOverlay');
    if (!overlay || overlay.style.display === 'none') return;
    
    if (options.title) {
        const titleEl = document.getElementById('loadingStatusText');
        if (titleEl) titleEl.innerHTML = options.title;
    }
    if (options.subtitle !== undefined) {
        const subEl = document.getElementById('loadingStatusSub');
        if (subEl) {
            subEl.innerHTML = options.subtitle;
            subEl.style.display = options.subtitle ? 'block' : 'none';
        }
    }
    if (typeof options.progress === 'number') {
        const progText = document.getElementById('progressText');
        const progBar = document.getElementById('progressBar');
        const progContainer = document.getElementById('progressBarContainer') || (progBar ? progBar.parentElement : null);
        if (progContainer) progContainer.style.display = 'block';
        if (progText) {
            progText.style.display = 'block';
            progText.innerText = `${Math.round(options.progress)}%`;
        }
        if (progBar) {
            progBar.style.width = `${Math.round(options.progress)}%`;
        }
    }
}

function hideGlobalLoader() {
    const overlay = document.getElementById('loadingOverlay');
    if (overlay) {
        overlay.style.display = 'none';
    }
}

function hidePageInitialLoader() {
    const preloader = document.getElementById('pageInitialLoader');
    if (!preloader) return;
    preloader.classList.add('hntn-loaded');
    setTimeout(() => {
        if (preloader.parentNode) preloader.parentNode.removeChild(preloader);
    }, 450);
}

window.getHntnLoaderSvgHtml = getHntnLoaderSvgHtml;
window.renderHntnInlineLoader = renderHntnInlineLoader;
window.resetHntnLoader = resetHntnLoader;
window.showGlobalLoader = showGlobalLoader;
window.updateGlobalLoader = updateGlobalLoader;
window.hideGlobalLoader = hideGlobalLoader;
window.hidePageInitialLoader = hidePageInitialLoader;

// Khởi tạo bộ nhớ tạm để thu gọn mã Base64 ảnh trong Code Editor
let globalEditorImageStorage = {};
let globalEditorImageCounter = 0;

// Lưu trữ danh sách gợi ý sửa lỗi của AI gắn với từng câu hỏi
window.activeAIFeedbacks = {};

let authToken = '';
let authRole = '';
let authName = '';
let authClass = '';
let authSchool = '';
try {
    if (typeof localStorage !== 'undefined') {
        authToken = localStorage.getItem('auth_token') || '';
        authRole = localStorage.getItem('auth_role') || '';
        authName = localStorage.getItem('auth_name') || '';
        authClass = localStorage.getItem('auth_class') || '';
        authSchool = localStorage.getItem('auth_school') || '';
    }
} catch (e) {
    console.warn("localStorage không khả dụng hoặc bị chặn:", e);
}

function getTeacherTokenParam() {
    return (authRole === 'teacher' || authRole === 'admin') && authToken ? authToken : '';
}

function syncAuthVarsFromStorage() {
    try {
        if (typeof localStorage === 'undefined') return authToken || '';
        authToken = localStorage.getItem('auth_token') || '';
        authRole = localStorage.getItem('auth_role') || '';
        authName = localStorage.getItem('auth_name') || '';
        authClass = localStorage.getItem('auth_class') || '';
        authSchool = localStorage.getItem('auth_school') || '';
    } catch (e) {}
    return authToken || '';
}

function getLatestAuthToken() {
    return syncAuthVarsFromStorage();
}

function isJwtTokenExpired(token, skewSeconds = 60) {
    if (!token || typeof token !== 'string') return false;
    const parts = token.trim().split('.');
    if (parts.length !== 3) return false;
    try {
        if (typeof atob !== 'function') return false;
        let base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
        while (base64.length % 4 !== 0) {
            base64 += '=';
        }
        const payload = JSON.parse(atob(base64));
        if (payload && typeof payload.exp === 'number') {
            return (Date.now() / 1000) >= (payload.exp - skewSeconds);
        }
    } catch (e) {
        return false;
    }
    return false;
}

function persistAuthSession(data) {
    if (!data || typeof data !== 'object') return;
    const token = data.token || data.access_token || '';
    const role = data.role || '';
    const fullName = data.full_name || '';
    const className = data.class_name || '';
    const schoolName = data.school || '';

    authToken = token;
    authRole = role;
    authName = fullName;
    authClass = className;
    authSchool = schoolName;

    try {
        if (typeof localStorage === 'undefined') return;
        if (token) localStorage.setItem('auth_token', token);
        else localStorage.removeItem('auth_token');

        if (data.refresh_token) {
            localStorage.setItem('auth_refresh_token', data.refresh_token);
        } else if (!token || data.refresh_token === '' || data.refresh_token === null) {
            localStorage.removeItem('auth_refresh_token');
        }

        if (role) localStorage.setItem('auth_role', role);
        else localStorage.removeItem('auth_role');

        if (fullName) localStorage.setItem('auth_name', fullName);
        else localStorage.removeItem('auth_name');

        if (className) localStorage.setItem('auth_class', className);
        else localStorage.removeItem('auth_class');

        if (schoolName) localStorage.setItem('auth_school', schoolName);
        else localStorage.removeItem('auth_school');

        if (data.phone !== undefined) {
            if (data.phone) localStorage.setItem('auth_phone', data.phone);
            else localStorage.removeItem('auth_phone');
        }
        if (data.email !== undefined) {
            if (data.email) localStorage.setItem('auth_email', data.email);
            else localStorage.removeItem('auth_email');
        }
    } catch (e) {
        console.warn("Không thể lưu phiên đăng nhập vào localStorage:", e);
    }
}

function clearAuthStorageKeys() {
    authToken = '';
    authRole = '';
    authName = '';
    authClass = '';
    authSchool = '';
    try {
        if (typeof localStorage === 'undefined') return;
        [
            'auth_token',
            'auth_refresh_token',
            'auth_role',
            'auth_name',
            'auth_class',
            'auth_school',
            'auth_phone',
            'auth_email'
        ].forEach(k => localStorage.removeItem(k));
    } catch (e) {}
}

async function safeReadJsonResponse(res) {
    if (!res) return null;
    try {
        return await res.json();
    } catch (e) {
        return null;
    }
}

window.isExamAuthModalOpen = function() {
    if (window._examAuthPopupInProgress) return true;
    const authBox = document.getElementById('authContainer');
    const forgotModal = document.getElementById('forgotPasswordModal');
    const authOpen = Boolean(authBox && authBox.classList.contains('modal-mode') && !authBox.classList.contains('hidden') && authBox.style.display !== 'none');
    const forgotOpen = Boolean(forgotModal && forgotModal.style.display === 'flex');
    return authOpen || forgotOpen;
};

let _activeRefreshTokenPromise = null;

async function tryRefreshAuthToken() {
    if (_activeRefreshTokenPromise) {
        return _activeRefreshTokenPromise;
    }

    let refreshToken = '';
    try {
        if (typeof localStorage !== 'undefined') {
            refreshToken = localStorage.getItem('auth_refresh_token') || '';
        }
    } catch (e) {}
    if (!refreshToken) return false;

    const doRefreshRequest = async (baseUrl) => {
        if (typeof fetchWithRetry === 'function') {
            return fetchWithRetry(
                `${baseUrl}/api/auth/refresh`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ refresh_token: refreshToken })
                },
                { retries: 1, baseDelayMs: 400, timeoutMs: 12000 }
            );
        }
        return fetch(`${baseUrl}/api/auth/refresh`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ refresh_token: refreshToken })
        });
    };

    _activeRefreshTokenPromise = (async () => {
        try {
            let res;
            try {
                res = await doRefreshRequest(API_BASE_URL);
            } catch (networkErr) {
                if (typeof PROD_BACKEND_URL === 'string' && API_BASE_URL !== PROD_BACKEND_URL) {
                    res = await doRefreshRequest(PROD_BACKEND_URL);
                } else {
                    throw networkErr;
                }
            }
            if (res.status === 401) {
                try {
                    if (typeof localStorage !== 'undefined') {
                        localStorage.removeItem('auth_refresh_token');
                    }
                } catch (e) {}
                return false;
            }
            if (!res.ok) return false;
            const data = await safeReadJsonResponse(res);
            if (data && data.status === 'success' && (data.token || data.access_token)) {
                authToken = data.token || data.access_token;
                try {
                    if (typeof localStorage !== 'undefined') {
                        localStorage.setItem('auth_token', authToken);
                        if (data.refresh_token) {
                            localStorage.setItem('auth_refresh_token', data.refresh_token);
                        }
                    }
                } catch (e) {}
                return true;
            }
        } catch (e) {
            console.warn("Không thể làm mới token:", e);
        }
        return false;
    })();

    try {
        return await _activeRefreshTokenPromise;
    } finally {
        _activeRefreshTokenPromise = null;
    }
}

async function ensureFreshAuthToken(options = {}) {
    const forceRefresh = Boolean(options && options.forceRefresh);
    const currentToken = getLatestAuthToken();
    let hasRefreshToken = false;
    try {
        if (typeof localStorage !== 'undefined') {
            hasRefreshToken = Boolean(localStorage.getItem('auth_refresh_token'));
        }
    } catch (e) {}

    const shouldRefresh = forceRefresh || (currentToken && isJwtTokenExpired(currentToken, 60)) || (!currentToken && hasRefreshToken);
    if (!shouldRefresh) {
        return currentToken || '';
    }
    await tryRefreshAuthToken();
    return getLatestAuthToken();
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', function(e) {
        if (!e || !e.key || e.key.startsWith('auth_')) {
            syncAuthVarsFromStorage();
            if (typeof applyExamStudentAuthContext === 'function' && typeof getCurrentQuizId === 'function' && getCurrentQuizId()) {
                applyExamStudentAuthContext();
            }
        }
    });
}

// Sinh ID ngẫu nhiên cho phiên làm việc để phục vụ Giám sát thi
let clientSessionId = sessionStorage.getItem('client_session_id');
if (!clientSessionId) {
    clientSessionId = 'sess_' + Math.random().toString(36).substr(2, 9);
    sessionStorage.setItem('client_session_id', clientSessionId);
}
let heartbeatInterval;

// Biến quản lý xác thực Google Sign-In
let googleClientId = '';
let googleTokenClient = null;

function renderMath(targetElement) {
    // Nếu không truyền targetElement cụ thể và đang ở chế độ sửa thì bỏ qua để bảo toàn textarea Code Editor
    if (!targetElement && currentMode === 'edit') return;
    
    if (window.MathJax && typeof window.MathJax.typesetPromise === 'function') {
        try {
            if (targetElement && typeof window.MathJax.typesetClear === 'function') {
                window.MathJax.typesetClear([targetElement]);
            }
            const promise = targetElement 
                ? window.MathJax.typesetPromise([targetElement]) 
                : window.MathJax.typesetPromise();
            if (promise && typeof promise.catch === 'function') {
                promise.catch((err) => console.warn('MathJax typeset error:', err));
            }
        } catch (e) {
            console.warn('MathJax invocation error:', e);
        }
    } else if (typeof window.ensureMathJaxLoaded === 'function') {
        window.ensureMathJaxLoaded().then(() => {
            renderMath(targetElement);
        }).catch((err) => console.warn('MathJax lazy load failed:', err));
    } else {
        // Chờ MathJax tải xong (do thẻ script là async)
        setTimeout(() => renderMath(targetElement), 400);
    }
}

// Khởi tạo ngay lập tức khi DOM vừa sẵn sàng (DOMContentLoaded) để loại bỏ hoàn toàn FOUC / độ trễ
document.addEventListener('DOMContentLoaded', function() {
    checkAuthState();
    if (window.__pendingAuthAction) {
        const pendingAuth = window.__pendingAuthAction;
        window.__pendingAuthAction = null;
        if (window.__pendingAuthTimer) {
            clearTimeout(window.__pendingAuthTimer);
            window.__pendingAuthTimer = null;
        }
        if (pendingAuth.type === 'modal' && typeof openExamLoginModal === 'function') {
            openExamLoginModal();
        } else if (pendingAuth.type === 'page' && typeof openAuthPage === 'function') {
            openAuthPage(pendingAuth.tab || 'login');
        }
    }
    initGoogleAuth();
    updateAdPassUI();
    initOfflineDetection();
    initKeyboardShortcuts();
    if (typeof window.initDashboardCustomSelects === 'function') {
        window.initDashboardCustomSelects();
    }
});

window.onload = async function() {
    // Đảm bảo đồng bộ lại nếu có tài nguyên tải chậm
    checkAuthState();
    setTimeout(hidePageInitialLoader, 4000);
};

function escapeHtml(str) {
    if (typeof str !== 'string') return str;
    return str.replace(/&/g, '&amp;')
              .replace(/</g, '&lt;')
              .replace(/>/g, '&gt;')
              .replace(/"/g, '&quot;')
              .replace(/'/g, '&#039;');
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
    let safe = String(val).replace(/</g, '&lt;').replace(/>/g, '&gt;');
    safe = safe.replace(/&lt;(\/?(?:sub|sup|b|strong|i|em|u))&gt;/gi, '<$1>');
    safe = safe.replace(/&lt;br\s*\/?&gt;/gi, '<br>');
    return formatRichContent(safe);
}

// Hàm chuyển đổi bảng Markdown (| ... | ... |) thành bảng HTML chuyên nghiệp
function renderMarkdownTables(text) {
    if (!text || typeof text !== 'string' || text.indexOf('|') === -1) return text;
    text = text.replace(/\\?earrow\b/g, '\\nearrow');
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

// Hàm chuẩn hóa & hiển thị nội dung phong phú (LaTeX, In đậm, In nghiêng, Hình ảnh Base64/URL, Xuống dòng)
function formatRichContent(content) {
    if (content === null || content === undefined) return '';
    let str = String(content).trim();
    if (!str) return '';

    // 0. Bảo vệ khối mã nguồn <pre><code>...</code></pre>, <code>...</code> và <pre>...</pre> (escape an toàn nếu bên trong còn thẻ thô)
    // Tuyệt đối KHÔNG giải mã ngược &lt;b&gt;, &lt;p&gt;, &lt;table&gt;... thành thẻ HTML thật để giữ nguyên đề Tin học
    const codeBlocks = [];
    str = str.replace(/<pre\b[^>]*>\s*<code\b[^>]*>([\s\S]*?)<\/code>\s*<\/pre>/gi, (m, inner) => {
        const safeInner = inner.replace(/</g, '&lt;').replace(/>/g, '&gt;');
        codeBlocks.push(`<pre><code>${safeInner}</code></pre>`);
        return `\uFFF0CODE${codeBlocks.length - 1}\uFFF1`;
    });
    str = str.replace(/<(code|pre)\b[^>]*>([\s\S]*?)<\/\1>/gi, (m, tagName, inner) => {
        const lowerTag = tagName.toLowerCase();
        const safeInner = inner.replace(/</g, '&lt;').replace(/>/g, '&gt;');
        codeBlocks.push(`<${lowerTag}>${safeInner}</${lowerTag}>`);
        return `\uFFF0CODE${codeBlocks.length - 1}\uFFF1`;
    });

    // 0.5. Bảo vệ thẻ HTML dạng entity (vd: &lt;H1&gt;, &lt;div id="x1"&gt;, &lt;img src="a_1.png"&gt;) để không bị hỏng bởi regex hóa học/chỉ số dưới/markdown
    const entityTagBlocks = [];
    str = str.replace(/&lt;\/?(?:!--|!DOCTYPE|[a-zA-Z][a-zA-Z0-9:-]*)(?:\s(?:(?!&lt;|&gt;)[^\r\n])*?)?\/?&gt;/g, (m) => {
        entityTagBlocks.push(m);
        return `\uFFF0ETAG${entityTagBlocks.length - 1}\uFFF1`;
    });

    // 1. Bảo vệ toàn bộ công thức toán LaTeX ($$...$$, \[...\], \(...\), $...$)
    const mathBlocks = [];
    str = str.replace(/\$\$([\s\S]*?)\$\$/g, (m) => {
        mathBlocks.push(m);
        return `\uFFF0MATH${mathBlocks.length - 1}\uFFF1`;
    });
    str = str.replace(/\\\[([\s\S]*?)\\\]/g, (m) => {
        mathBlocks.push(m);
        return `\uFFF0MATH${mathBlocks.length - 1}\uFFF1`;
    });
    str = str.replace(/\\\(([\s\S]*?)\\\)/g, (m) => {
        mathBlocks.push(m);
        return `\uFFF0MATH${mathBlocks.length - 1}\uFFF1`;
    });
    str = str.replace(/\\begin\{(?:array|matrix|pmatrix|bmatrix|cases|aligned|align\*?)\}[\s\S]*?\\end\{(?:array|matrix|pmatrix|bmatrix|cases|aligned|align\*?)\}/gi, (m) => {
        mathBlocks.push(m);
        return `\uFFF0MATH${mathBlocks.length - 1}\uFFF1`;
    });
    str = str.replace(/(^|[^\\])\$([^\$\n]+?)\$/g, (m, prefix, mathContent) => {
        mathBlocks.push(`$${mathContent}$`);
        return `${prefix}\uFFF0MATH${mathBlocks.length - 1}\uFFF1`;
    });

    // 1.5. Chuyển đổi bảng Markdown sang bảng HTML có cấu trúc
    str = renderMarkdownTables(str);

    // 2. Phục hồi ảnh từ bộ nhớ tạm Code Editor nếu có placeholder [HÌNH_ẢNH_X]
    if (typeof globalEditorImageStorage === 'object' && globalEditorImageStorage !== null) {
        for (let key in globalEditorImageStorage) {
            str = str.split(key).join(globalEditorImageStorage[key]);
        }
    }

    // 3. Bảo vệ thẻ <img> (tránh regex ảnh hưởng đến chuỗi Base64 dài)
    const imgBlocks = [];
    str = str.replace(/<img[^>]+src=['"][^'"]+['"][^>]*\/?>/gi, (m) => {
        let safeImg = m;
        if (!/style\s*=/i.test(safeImg)) {
            safeImg = safeImg.replace(/<img/i, '<img style="max-width:100%; max-height:360px; height:auto; border-radius:8px; display:block; margin:8px auto; object-fit:contain;"');
        } else {
            safeImg = safeImg.replace(/style=['"]([^'"]*)['"]/i, (sm, st) => {
                return `style="${st}; max-width:100%; border-radius:8px; object-fit:contain;"`;
            });
        }
        imgBlocks.push(safeImg);
        return `\uFFF0IMG${imgBlocks.length - 1}\uFFF1`;
    });

    // 4. Chuyển đổi cú pháp ảnh Markdown ![alt](url)
    str = str.replace(/!\[([^\]]*)\]\((https?:\/\/[^\s\)]+|data:image\/[^\s\)]+)\)/gi, (m, alt, url) => {
        const imgTag = `<img src="${url}" alt="${alt || ''}" style="max-width:100%; max-height:360px; height:auto; border-radius:8px; display:block; margin:8px auto; object-fit:contain;">`;
        imgBlocks.push(imgTag);
        return `\uFFF0IMG${imgBlocks.length - 1}\uFFF1`;
    });

    // 4.3. Bảo vệ các đại lượng: nồng độ %, nồng độ mol, đơn vị đo (tránh nhầm số phần trăm thành chỉ số dưới hóa học, ví dụ: NaOH 30% -> không thành NaOH30)
    const unitBlocks = [];
    const HNTN_UNITS_REGEX_LOCAL = /(?:^|[^a-zA-Z\u00C0-\u1EF90-9_])\d+(?:[.,]\d+)?\s*(?:[%‰]|M\b|mol(?:\/[Ll])?\b|gam\b|kg\b|mg\b|g(?:\/(?:mL|ml|cm3))?\b|mL\b|ml\b|l\b|lít\b|lit\b|atm\b|bar\b|mmHg\b|torr\b|ppm\b|ppb\b|V\b|W\b|J\b|kJ\b|cal\b|kcal\b|[°℃]|oC\b|độ\b)/g;
    str = str.replace(HNTN_UNITS_REGEX_LOCAL, (full) => {
        const m = full.match(/^([^a-zA-Z\u00C0-\u1EF90-9_])(.*)$/);
        if (m) {
            unitBlocks.push(m[2]);
            return m[1] + `\uFFF0UNIT${unitBlocks.length - 1}\uFFF1`;
        }
        unitBlocks.push(full);
        return `\uFFF0UNIT${unitBlocks.length - 1}\uFFF1`;
    });

    // 4.5. Chuẩn hóa chỉ số dưới / chỉ số trên Unicode, công thức hóa học và biến số toán học
    const UNICODE_SUB_MAP_LOCAL = {
        '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4',
        '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9',
        '₊': '+', '₋': '-', 'ₐ': 'a', 'ₑ': 'e', 'ₒ': 'o',
        'ₓ': 'x', 'ₕ': 'h', 'ₖ': 'k', 'ₗ': 'l', 'ₘ': 'm',
        'ₙ': 'n', 'ₚ': 'p', 'ₛ': 's', 'ₜ': 't'
    };
    const UNICODE_SUP_MAP_LOCAL = {
        '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4',
        '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9',
        '⁺': '+', '⁻': '-'
    };
    const CHEM_ELEM_LOCAL = 'He|Li|Be|Ne|Na|Mg|Al|Si|Cl|Ar|Ca|Sc|Ti|Cr|Mn|Fe|Co|Ni|Cu|Zn|Ga|Ge|As|Se|Br|Kr|Rb|Sr|Zr|Nb|Mo|Tc|Ru|Rh|Pd|Ag|Cd|In|Sn|Sb|Te|Xe|Cs|Ba|Pt|Au|Hg|Pb|Bi|H|B|C|N|O|F|P|S|K|I|U|V|Y|W';

    str = str.replace(/[₀₁₂₃₄₅₆₇₈₉₊₋ₐₑₒₓₕₖₗₘₙₚₛₜ]+/g, m => '<sub>' + m.split('').map(c => UNICODE_SUB_MAP_LOCAL[c] || c).join('') + '</sub>');
    str = str.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]+/g, m => '<sup>' + m.split('').map(c => UNICODE_SUP_MAP_LOCAL[c] || c).join('') + '</sup>');

    str = str.replace(new RegExp('\\((?=[^)]*[A-Za-z])((?:' + CHEM_ELEM_LOCAL + '|\\d+|\\s)+)\\)(?=\\s*\\d)', 'g'), (m, inner) => {
        return '(' + inner.replace(new RegExp('((?:' + CHEM_ELEM_LOCAL + '))\\s+(\\d+)', 'g'), '$1$2').replace(/\s+/g, '') + ')';
    });
    str = str.replace(/\)\s+(\d+)/g, ')$1');
    str = str.replace(new RegExp('(^|[^a-zA-Z\\u00C0-\\u1EF90-9_])((?:' + CHEM_ELEM_LOCAL + ')+)\\s+(\\d+)(?![a-zA-Z\\u00C0-\\u1EF9])', 'g'), '$1$2$3');
    str = str.replace(new RegExp('(\\)\\d+)\\s+((?:' + CHEM_ELEM_LOCAL + '))(?![a-z\\u00C0-\\u1EF9])', 'g'), '$1$2');
    str = str.replace(new RegExp('(^|[^a-zA-Z\\u00C0-\\u1EF90-9_])((?:' + CHEM_ELEM_LOCAL + ')\\d+)\\s+((?:' + CHEM_ELEM_LOCAL + ')\\d*)(?![a-z\\u00C0-\\u1EF9])', 'g'), '$1$2$3');
    str = str.replace(new RegExp('(^|[^a-zA-Z\\u00C0-\\u1EF90-9_])((?:' + CHEM_ELEM_LOCAL + ')\\d+)\\s+(\\((?:' + CHEM_ELEM_LOCAL + '|\\d+)+\\)\\d*)', 'g'), '$1$2$3');
    str = str.replace(new RegExp('(^|[^a-zA-Z\\u00C0-\\u1EF90-9_])((?:' + CHEM_ELEM_LOCAL + '))\\s+((?:' + CHEM_ELEM_LOCAL + ')\\d+)(?![a-z\\u00C0-\\u1EF9])', 'g'), '$1$2$3');

    str = str.replace(/([A-Za-z0-9\)\>\]])\s*_\s*\{([^}]+)\}/g, '$1<sub>$2</sub>');
    str = str.replace(/([A-Za-z0-9\)\>\]])\s*_\s*([0-9]+)/g, '$1<sub>$2</sub>');
    str = str.replace(/(^|[^a-zA-Z\u00C0-\u1EF90-9_])([A-Z][a-z]?|[uvxyzmkn])\s*_\s*([a-z0-9]+)/g, '$1$2<sub>$3</sub>');
    str = str.replace(/([A-Za-z0-9\)\>\]])\s*\^\s*\{([^}]+)\}/g, '$1<sup>$2</sup>');
    str = str.replace(/([A-Za-z0-9\)\>\]])\s*\^\s*([0-9\+\-]+)/g, '$1<sup>$2</sup>');

    // Nhận diện công thức hóa học tương thích 100% mọi trình duyệt (Cross-browser, KHÔNG dùng lookbehind)
    const chemFormulaRegexLocal = new RegExp('(^|[^a-zA-Z\\u00C0-\\u1EF90-9_])((?:\\((?:' + CHEM_ELEM_LOCAL + '|\\d+)+\\)\\d*|(?:' + CHEM_ELEM_LOCAL + ')\\d*)*(?:(?:' + CHEM_ELEM_LOCAL + ')\\d+|\\)\\d+)(?:(?:' + CHEM_ELEM_LOCAL + ')\\d*|\\\\)*)(?![a-zA-Z\\u00C0-\\u1EF9])', 'g');
    const chemReplaceRegexLocal = new RegExp('(?:(' + CHEM_ELEM_LOCAL + ')|(\\)))\\s*(\\d+)', 'g');
    str = str.replace(chemFormulaRegexLocal, (full, pfx, tok) => {
        if (tok.includes('<sub>') || tok.includes('<sup>')) return full;
        return (pfx || '') + tok.replace(chemReplaceRegexLocal, (m, el, par, num) => (el || par) + '<sub>' + num + '</sub>');
    });

    // Biến số toán học tương thích mọi trình duyệt (Safari cũ / WebView Zalo, FB)
    str = str.replace(/(^|[^a-zA-Z\u00C0-\u1EF90-9_])([xyz])\s*([1-9])(?![a-zA-Z\u00C0-\u1EF90-9])/g, '$1$2<sub>$3</sub>');
    str = str.replace(/(^|[^a-zA-Z\u00C0-\u1EF90-9_])([uS])\s*([1-9]|n)(?![a-zA-Z\u00C0-\u1EF90-9])/g, '$1$2<sub>$3</sub>');
    str = str.replace(/(^|[^a-zA-Z\u00C0-\u1EF90-9_])(v)\s*(0)(?![a-zA-Z\u00C0-\u1EF90-9])/g, '$1$2<sub>$3</sub>');
    str = str.replace(/\b(cm|dm|mm|m|km)\s*([23])\b/g, '$1<sup>$2</sup>');

    // 5. Bảo vệ khối <table>...</table> hoàn chỉnh (có <tr> và <td>/<th>) trước; mọi thẻ <table>/<tr>/<th>/<td> mồ côi bên ngoài sẽ bị escape ở bước 6
    const tableBlocks = [];
    str = str.replace(/<table\b[^>]*>[\s\S]*?<\/table>/gi, (m) => {
        if (/<tr\b/i.test(m) && /<(?:td|th)\b/i.test(m)) {
            tableBlocks.push(m);
            return `\uFFF0TBL${tableBlocks.length - 1}\uFFF1`;
        }
        return m;
    });

    // Bảo vệ các thẻ HTML định dạng hợp lệ: <b>, <i>, <u>, <s>, <sub>, <sup>, <span>, <mark>, <font>, <p>, <div>, <br>
    const tagBlocks = [];
    str = str.replace(/<\/?(?:b|strong|i|em|u|s|strike|sub|sup|span|mark|font|p|div|br)\b[^>]*>/gi, (m) => {
        tagBlocks.push(m);
        return `\uFFF0TAG${tagBlocks.length - 1}\uFFF1`;
    });

    // 6. Thoát các ký tự so sánh < và > còn sót lại trên văn bản thuần (ví dụ: x < 5, 0 < m < 2)
    str = str.replace(/</g, '&lt;').replace(/>/g, '&gt;');

    // 7. Xử lý Markdown formatting trên văn bản thuần:
    str = str.replace(/\*\*([^\*\n]+?)\*\*/g, '<b>$1</b>');
    str = str.replace(/__([^_\n]+?)__/g, '<u>$1</u>');

    // 8. Chuyển đổi xuống dòng: \r\n, \r, \n, \\n -> <br>
    str = str.replace(/(?:\r\n|\r|\n|\\n)/g, '<br>');

    // 9. Phục hồi lại các khối đã bảo vệ
    tagBlocks.forEach((tag, idx) => {
        str = str.split(`\uFFF0TAG${idx}\uFFF1`).join(tag);
    });
    tableBlocks.forEach((tbl, idx) => {
        str = str.split(`\uFFF0TBL${idx}\uFFF1`).join(tbl);
    });
    imgBlocks.forEach((img, idx) => {
        str = str.split(`\uFFF0IMG${idx}\uFFF1`).join(img);
    });
    mathBlocks.forEach((math, idx) => {
        str = str.split(`\uFFF0MATH${idx}\uFFF1`).join(math);
    });
    unitBlocks.forEach((unit, idx) => {
        str = str.split(`\uFFF0UNIT${idx}\uFFF1`).join(unit);
    });
    for (let idx = entityTagBlocks.length - 1; idx >= 0; idx--) {
        str = str.split(`\uFFF0ETAG${idx}\uFFF1`).join(entityTagBlocks[idx]);
    }
    for (let idx = codeBlocks.length - 1; idx >= 0; idx--) {
        str = str.split(`\uFFF0CODE${idx}\uFFF1`).join(codeBlocks[idx]);
    }

    // 9.5. Dọn dẹp khoảng trắng thừa giữa chữ cái và thẻ sub/sup
    str = str.replace(/<sub>\s*([^<]+?)\s*<\/sub>/gi, '<sub>$1</sub>');
    str = str.replace(/<sup>\s*([^<]+?)\s*<\/sup>/gi, '<sup>$1</sup>');
    str = str.replace(/([A-Za-z\)\>\]])\s+<sub>/gi, '$1<sub>');
    str = str.replace(/([A-Za-z\)\>\]])\s+<sup>/gi, '$1<sup>');
    str = str.replace(/<\/sub>\s+([A-Z])/g, '</sub>$1');

    // 10. Lọc bỏ các thẻ nguy hiểm (XSS security)
    str = str.replace(/<\s*(?:script|style|iframe|object|embed|applet)[\s\S]*?<\/\s*(?:script|style|iframe|object|embed|applet)\s*>/gi, '')
             .replace(/<\s*(?:script|style|iframe|object|embed|applet)[^>]*\/?>/gi, '')
             .replace(/\son[a-zA-Z]+\s*=\s*(?:'[^']*'|"[^"]*"|[^\s>]+)/gi, '')
             .replace(/(\b(?:href|src)\s*=\s*['"]?)\s*javascript:[^'"]*/gi, '$1#');

    return str;
}

// Cập nhật tên học sinh lên thanh tiêu đề bài thi (tự động chạy chữ nếu tên quá dài)
function updateStudentNameDisplay(name) {
    const el = document.getElementById('studentNameDisplay');
    if (!el) return;
    const finalName = (name && typeof name === 'string' && name.trim()) ? name.trim() : (quizProgress.studentName || 'Thí sinh');
    
    // Nếu tên dài hơn 12 ký tự -> Chạy chữ mượt mà liên tục (Seamless Loop Ticker)
    if (finalName.length > 12) {
        el.innerHTML = `
            <span class="meta-item-inner" style="display:inline-flex; align-items:center; gap:4px; min-width:0;">
                <i class="ri-user-line" style="flex-shrink:0;"></i>
                <span class="student-name-marquee-box" title="${escapeHtml(finalName)}">
                    <span class="student-name-marquee-track">
                        ${escapeHtml(finalName)} &nbsp;&nbsp;✦&nbsp;&nbsp; ${escapeHtml(finalName)} &nbsp;&nbsp;✦&nbsp;&nbsp;
                    </span>
                </span>
            </span>
        `;
    } else {
        el.innerHTML = `<i class="ri-user-line"></i> <span>${escapeHtml(finalName)}</span>`;
    }
}

// Xóa và ẩn toàn bộ các thành phần hiển thị kết quả / review sau khi nộp bài
function resetSubmissionReviewUI() {
    // 1. Ẩn và làm trống bộ lọc câu hỏi sau nộp bài
    const filterContainer = document.getElementById('reviewFilterBarContainer');
    if (filterContainer) {
        filterContainer.style.display = 'none';
        filterContainer.replaceChildren();
    }
    // 2. Ẩn tabs chuyển đổi kết quả sau nộp bài
    const tabNav = document.getElementById('resultNavTabs');
    if (tabNav) {
        tabNav.style.display = 'none';
    }
    // 3. Ẩn và làm trống bảng điểm kết quả
    const scoreBoard = document.getElementById('score-board');
    if (scoreBoard) {
        scoreBoard.style.display = 'none';
        scoreBoard.replaceChildren();
    }
    // 4. Ẩn bảng xếp hạng
    const lb = document.getElementById('leaderboard');
    if (lb) {
        lb.style.display = 'none';
    }
    // 5. Gỡ bỏ trạng thái quiz-completed trên body
    document.body.classList.remove('quiz-completed');
    
    // 6. Đảm bảo layout bài thi hiển thị bình thường
    const examLayout = document.getElementById('azotaExamLayout');
    if (examLayout) {
        examLayout.style.display = '';
    }
    const quizContainer = document.getElementById('quiz-container');
    if (quizContainer) {
        quizContainer.style.display = '';
    }

    // 7. Hiển thị lại nút nộp bài nếu đang ở chế độ exam
    const stickySubmit = document.getElementById('stickySubmitBtn');
    if (stickySubmit) {
        stickySubmit.style.display = (currentMode === 'exam') ? 'inline-flex' : 'none';
    }
    const mainSubmit = document.getElementById('submitBtn');
    if (mainSubmit) {
        mainSubmit.style.display = 'none';
    }

    // 8. Phục hồi thanh điều hướng và nút "Câu tiếp" trên mobile (chỉ hiển thị khi màn hình <= 960px)
    const mobileBar = document.getElementById('azotaMobileExamBar');
    if (mobileBar) {
        if (currentMode !== 'edit' && window.innerWidth <= 960) {
            mobileBar.style.display = 'flex';
        } else {
            mobileBar.style.display = 'none';
        }
    }
    const mobileNextBtn = document.getElementById('mobileNextBtn');
    if (mobileNextBtn) {
        mobileNextBtn.style.display = 'inline-flex';
        mobileNextBtn.innerHTML = 'Câu tiếp <i class="ri-arrow-right-line"></i>';
    }
    toggleMobileNavSheet(false);
}

function initGoogleAuth() {
    console.log("Firebase Authentication initialized.");
}

let currentPendingUserId = null;
let selectedUserRole = 'student';

function selectRoleTab(role) {
    selectedUserRole = role;
    const studentCard = document.getElementById('chooseStudentCard');
    const teacherCard = document.getElementById('chooseTeacherCard');
    const notice = document.getElementById('teacherApprovalNotice');
    const btn = document.getElementById('btnSubmitRoleChoice');
    const btnText = document.getElementById('btnSubmitRoleText');
    const classLabel = document.getElementById('roleClassLabel');
    
    if (role === 'teacher') {
        if (studentCard) {
            studentCard.classList.remove('selected');
            const mark = studentCard.querySelector('.role-check-icon');
            if (mark) mark.className = 'ri-checkbox-blank-circle-line role-check-icon';
        }
        if (teacherCard) {
            teacherCard.classList.add('selected');
            const mark = teacherCard.querySelector('.role-check-icon');
            if (mark) mark.className = 'ri-checkbox-circle-fill role-check-icon';
        }
        if (notice) notice.style.display = 'block';
        if (btn) btn.style.backgroundColor = '#4f46e5';
        if (btnText) btnText.innerHTML = '🚀 Hoàn tất & bắt đầu soạn đề';
        if (classLabel) classLabel.innerHTML = 'Bộ môn / trường công tác <span style="font-weight: 400; color: #9ca3af; font-size: 12px;">(không bắt buộc)</span>';
    } else {
        if (teacherCard) {
            teacherCard.classList.remove('selected');
            const mark = teacherCard.querySelector('.role-check-icon');
            if (mark) mark.className = 'ri-checkbox-blank-circle-line role-check-icon';
        }
        if (studentCard) {
            studentCard.classList.add('selected');
            const mark = studentCard.querySelector('.role-check-icon');
            if (mark) mark.className = 'ri-checkbox-circle-fill role-check-icon';
        }
        if (notice) notice.style.display = 'none';
        if (btn) btn.style.backgroundColor = '#2563eb';
        if (btnText) btnText.innerHTML = '🚀 Hoàn tất & vào học ngay';
        if (classLabel) classLabel.innerHTML = 'Lớp học / đơn vị <span style="font-weight: 400; color: #9ca3af; font-size: 12px;">(không bắt buộc)</span>';
    }
}
window.selectRoleTab = selectRoleTab;

function showRoleSelection(userId, fullName, email, avatar, className, phone, school) {
    currentPendingUserId = userId;

    const authBox = document.getElementById('authContainer');
    const isModal = authBox && authBox.classList.contains('modal-mode');

    if (!isModal) {
        const mainApp = document.getElementById('mainAppContainer');
        const adminBox = document.getElementById('adminContainer');
        const azotaNav = document.getElementById('azotaNavbar');
        const pubHeader = document.getElementById('publicHeader');
        const landingHero = document.getElementById('landingHero');
        const landingStats = document.getElementById('landingStats');
        const landingExtra = document.getElementById('publicLandingExtras');

        if (pubHeader) pubHeader.style.display = 'none';
        if (landingHero) landingHero.style.display = 'none';
        if (landingStats) landingStats.style.display = 'none';
        if (landingExtra) landingExtra.style.display = 'none';
        if (mainApp) mainApp.style.display = 'none';
        if (adminBox) adminBox.style.display = 'none';
        if (azotaNav) azotaNav.style.display = 'none';
    }

    if (authBox) {
        authBox.classList.remove('hidden');
        if (!isModal) {
            authBox.classList.add('page-mode');
            authBox.classList.remove('modal-mode');
            authBox.style.removeProperty('display');
            authBox.style.display = 'block';
        } else {
            authBox.classList.add('modal-mode');
            authBox.classList.remove('page-mode');
            authBox.style.removeProperty('display');
            authBox.style.setProperty('display', 'flex', 'important');
        }
    }

    const dualGrid = document.getElementById('authDualGrid');
    const mobileTabs = document.getElementById('authMobileTabs');
    const pageIntro = document.querySelector('.auth-page-intro');
    if (dualGrid) dualGrid.style.setProperty('display', 'none', 'important');
    if (mobileTabs) mobileTabs.style.setProperty('display', 'none', 'important');
    if (pageIntro) pageIntro.style.setProperty('display', 'none', 'important');

    const loginForm = document.getElementById('loginForm');
    const registerForm = document.getElementById('registerForm');
    const roleCard = document.getElementById('roleSelectionCard');
    const pendingCard = document.getElementById('pendingApprovalCard');
    
    if (loginForm) loginForm.style.setProperty('display', 'none', 'important');
    if (registerForm) registerForm.style.setProperty('display', 'none', 'important');
    if (pendingCard) pendingCard.style.setProperty('display', 'none', 'important');
    
    if (roleCard) {
        roleCard.style.setProperty('display', 'flex', 'important');
        roleCard.classList.remove('hidden');
    }
    
    const nameInput = document.getElementById('roleFullNameInput');
    const classInput = document.getElementById('roleClassNameInput');
    const phoneInput = document.getElementById('rolePhoneInput');
    const schoolInput = document.getElementById('roleSchoolInput');
    const emailElem = document.getElementById('roleUserEmail');

    if (nameInput) nameInput.value = fullName || '';
    if (classInput) classInput.value = className || '';
    if (phoneInput) phoneInput.value = phone || '';
    if (schoolInput) schoolInput.value = school || '';
    if (emailElem) emailElem.innerText = email || '';
    
    const initials = (fullName || email || 'U').charAt(0).toUpperCase();
    const initElem = document.getElementById('roleUserInitials');
    const imgElem = document.getElementById('roleUserImg');
    if (avatar && imgElem) {
        imgElem.src = avatar;
        imgElem.style.display = 'block';
        if (initElem) initElem.style.display = 'none';
    } else {
        if (initElem) {
            initElem.innerText = initials;
            initElem.style.display = 'inline';
        }
        if (imgElem) imgElem.style.display = 'none';
    }

    // Mặc định chọn Học sinh
    selectRoleTab('student');
}
window.showRoleSelection = showRoleSelection;

function showPendingApproval(userId, fullName, email, className, school, phone) {
    if (userId) currentPendingUserId = userId;

    const authBox = document.getElementById('authContainer');
    const isModal = authBox && authBox.classList.contains('modal-mode');

    if (!isModal) {
        const mainApp = document.getElementById('mainAppContainer');
        const adminBox = document.getElementById('adminContainer');
        const azotaNav = document.getElementById('azotaNavbar');
        const pubHeader = document.getElementById('publicHeader');
        const landingHero = document.getElementById('landingHero');
        const landingStats = document.getElementById('landingStats');
        const landingExtra = document.getElementById('publicLandingExtras');

        if (pubHeader) pubHeader.style.display = 'none';
        if (landingHero) landingHero.style.display = 'none';
        if (landingStats) landingStats.style.display = 'none';
        if (landingExtra) landingExtra.style.display = 'none';
        if (mainApp) mainApp.style.display = 'none';
        if (adminBox) adminBox.style.display = 'none';
        if (azotaNav) azotaNav.style.display = 'none';
    }

    if (authBox) {
        authBox.classList.remove('hidden');
        if (!isModal) {
            authBox.classList.add('page-mode');
            authBox.classList.remove('modal-mode');
            authBox.style.removeProperty('display');
            authBox.style.display = 'block';
        } else {
            authBox.classList.add('modal-mode');
            authBox.classList.remove('page-mode');
            authBox.style.removeProperty('display');
            authBox.style.setProperty('display', 'flex', 'important');
        }
    }

    const dualGrid = document.getElementById('authDualGrid');
    const mobileTabs = document.getElementById('authMobileTabs');
    const pageIntro = document.querySelector('.auth-page-intro');
    if (dualGrid) dualGrid.style.setProperty('display', 'none', 'important');
    if (mobileTabs) mobileTabs.style.setProperty('display', 'none', 'important');
    if (pageIntro) pageIntro.style.setProperty('display', 'none', 'important');

    const loginForm = document.getElementById('loginForm');
    const registerForm = document.getElementById('registerForm');
    const roleCard = document.getElementById('roleSelectionCard');
    const pendingCard = document.getElementById('pendingApprovalCard');
    
    if (loginForm) loginForm.style.setProperty('display', 'none', 'important');
    if (registerForm) registerForm.style.setProperty('display', 'none', 'important');
    if (roleCard) roleCard.style.setProperty('display', 'none', 'important');
    
    if (pendingCard) {
        pendingCard.style.setProperty('display', 'flex', 'important');
        pendingCard.classList.remove('hidden');
    }
    
    const nameElem = document.getElementById('pendingTeacherName');
    const emailElem = document.getElementById('pendingTeacherEmail');
    const infoElem = document.getElementById('pendingTeacherInfo');

    if (nameElem) nameElem.innerText = fullName || 'Thầy/Cô';
    if (emailElem) emailElem.innerText = email || '';

    if (infoElem) {
        let details = [];
        if (className) details.push(`Lớp/Môn: <b>${escapeHtml(className)}</b>`);
        if (school) details.push(`Trường: <b>${escapeHtml(school)}</b>`);
        if (phone) details.push(`SĐT: <b>${escapeHtml(phone)}</b>`);
        if (details.length > 0) {
            infoElem.innerHTML = details.join(' &nbsp;&bull;&nbsp; ');
            infoElem.style.display = 'block';
        } else {
            infoElem.style.display = 'none';
        }
    }
}
window.showPendingApproval = showPendingApproval;

function hideRoleScreens() {
    const roleCard = document.getElementById('roleSelectionCard');
    const pendingCard = document.getElementById('pendingApprovalCard');
    if (roleCard) roleCard.style.setProperty('display', 'none', 'important');
    if (pendingCard) pendingCard.style.setProperty('display', 'none', 'important');

    const dualGrid = document.getElementById('authDualGrid');
    const mobileTabs = document.getElementById('authMobileTabs');
    const pageIntro = document.querySelector('.auth-page-intro');
    if (dualGrid) dualGrid.style.removeProperty('display');
    if (pageIntro) pageIntro.style.removeProperty('display');
    if (mobileTabs) mobileTabs.style.removeProperty('display');
}
window.hideRoleScreens = hideRoleScreens;

async function submitUserProfileAndRole() {
    if (!currentPendingUserId) {
        alert("Lỗi phiên chọn vai trò. Vui lòng thử đăng nhập lại với Google.");
        cancelRoleSelection();
        return;
    }

    const fullName = (document.getElementById('roleFullNameInput')?.value || '').trim();
    const className = (document.getElementById('roleClassNameInput')?.value || '').trim();
    const phone = (document.getElementById('rolePhoneInput')?.value || '').trim();
    const school = (document.getElementById('roleSchoolInput')?.value || '').trim();

    if (!fullName) {
        alert("Vui lòng nhập họ và tên của bạn.");
        document.getElementById('roleFullNameInput')?.focus();
        return;
    }

    const roleConsent = document.getElementById('roleConsentPdpd');
    if (roleConsent && !roleConsent.checked) {
        alert("Vui lòng đánh dấu đồng ý với điều khoản sử dụng và chính sách bảo vệ dữ liệu cá nhân (Nghị định 13/2023/NĐ-CP) trước khi tiếp tục.");
        roleConsent.focus();
        return;
    }

    const btn = document.getElementById('btnSubmitRoleChoice');
    const oldBtnHtml = btn ? btn.innerHTML : '';
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = `<i class="ri-loader-4-line ri-spin"></i> Đang lưu thông tin...`;
    }
    
    showGlobalLoader({
        title: "Đang lưu hồ sơ tài khoản...",
        subtitle: "Đang đồng bộ vai trò và thông tin cá nhân lên hệ thống..."
    });

    try {
        const res = await fetchWithRetry(
            `${API_BASE_URL}/api/auth/select_role`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    user_id: currentPendingUserId,
                    role: selectedUserRole,
                    full_name: fullName,
                    class_name: className,
                    phone: phone,
                    school: school
                })
            },
            {
                retries: 1,
                timeoutMs: 15000,
                fallbackUrl: API_BASE_URL !== PROD_BACKEND_URL ? `${PROD_BACKEND_URL}/api/auth/select_role` : null
            }
        );
        const data = (await safeReadJsonResponse(res)) || {};
        hideGlobalLoader();
        if (res.ok) {
            if (data.status === 'success') {
                persistAuthSession(data);
                const authBox = document.getElementById('authContainer');
                const isModal = authBox && authBox.classList.contains('modal-mode');
                window._examAuthPopupInProgress = true;
                setTimeout(() => { window._examAuthPopupInProgress = false; }, 1500);
                if (isModal) {
                    closeExamLoginModal(true);
                } else {
                    closeAuthPage(true);
                }
                hideRoleScreens();
                checkAuthState();
                if (typeof applyExamStudentAuthContext === 'function') {
                    applyExamStudentAuthContext();
                }
                if (typeof refreshExamStateAfterLogin === 'function') {
                    await refreshExamStateAfterLogin();
                }
                const roleDesc = data.role === 'teacher' ? 'giáo viên' : 'học sinh';
                if (isModal && typeof showToast === 'function') {
                    showToast(`🎉 Chúc mừng ${data.full_name}! Bạn đã đăng ký thành công với vai trò ${roleDesc}.`, 'success');
                } else {
                    alert(`🎉 Chúc mừng ${data.full_name}! Bạn đã đăng ký thành công với vai trò ${roleDesc}.`);
                }
            } else if (data.status === 'pending_approval') {
                showPendingApproval(currentPendingUserId, data.full_name, data.email, data.class_name, data.school, data.phone);
                alert("⏳ Đã gửi thông tin đăng ký giáo viên! Tài khoản của bạn đang chờ quản trị viên xét duyệt.");
            }
        } else {
            alert("Lỗi: " + (data.detail || "Không thể lưu thông tin tài khoản"));
        }
    } catch(err) {
        hideGlobalLoader();
        console.error(err);
        alert("Lỗi kết nối khi lưu thông tin. Vui lòng thử lại sau giây lát.");
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = oldBtnHtml;
        }
    }
}
window.submitUserProfileAndRole = submitUserProfileAndRole;

async function submitRoleChoice(role) {
    selectRoleTab(role);
    submitUserProfileAndRole();
}
window.submitRoleChoice = submitRoleChoice;

async function checkCurrentApprovalStatus() {
    if (!currentPendingUserId) {
        alert("Không tìm thấy mã tài khoản. Vui lòng thử đăng nhập lại.");
        cancelRoleSelection();
        return;
    }
    
    const btn = document.getElementById('btnCheckApproval');
    if (btn) {
        btn.innerHTML = `<i class="ri-loader-4-line ri-spin"></i> Đang kiểm tra...`;
        btn.disabled = true;
    }
    
    showGlobalLoader({
        title: "Đang kiểm tra phê duyệt...",
        subtitle: "Đang xác thực trạng thái tài khoản từ máy chủ..."
    });

    try {
        const res = await fetch(`${API_BASE_URL}/api/auth/check_approval_status?user_id=${currentPendingUserId}`);
        const data = await res.json();
        hideGlobalLoader();
        if (res.ok) {
            if (data.status === 'approved') {
                persistAuthSession(data);
                hideRoleScreens();
                checkAuthState();
                if (typeof applyExamStudentAuthContext === 'function') {
                    applyExamStudentAuthContext();
                }
                if (typeof refreshExamStateAfterLogin === 'function') {
                    await refreshExamStateAfterLogin();
                }
                alert(`🎉 Chúc mừng! Tài khoản giáo viên của bạn đã được quản trị viên phê duyệt thành công.`);
            } else {
                alert("⏳ Tài khoản của bạn vẫn đang chờ quản trị viên xét duyệt. Vui lòng liên hệ quản trị viên (admin@hocnhanhtn.online) nếu cần hỗ trợ gấp.");
            }
        } else {
            alert("Lỗi kiểm tra trạng thái: " + (data.detail || "Không rõ nguyên nhân"));
        }
    } catch(err) {
        hideGlobalLoader();
        alert("Lỗi kết nối máy chủ khi kiểm tra trạng thái");
    } finally {
        if (btn) {
            btn.innerHTML = `<i class="ri-refresh-line"></i> Kiểm tra trạng thái duyệt`;
            btn.disabled = false;
        }
    }
}
window.checkCurrentApprovalStatus = checkCurrentApprovalStatus;

function cancelRoleSelection() {
    currentPendingUserId = null;
    hideRoleScreens();
    const authBox = document.getElementById('authContainer');
    if (authBox && authBox.classList.contains('page-mode')) {
        if (window.innerWidth >= 992) {
            const loginForm = document.getElementById('loginForm');
            const registerForm = document.getElementById('registerForm');
            if (loginForm) loginForm.style.setProperty('display', 'flex', 'important');
            if (registerForm) registerForm.style.setProperty('display', 'flex', 'important');
        } else {
            switchMobileAuthTab('login');
        }
    } else {
        const loginForm = document.getElementById('loginForm');
        if (loginForm) loginForm.style.setProperty('display', 'flex', 'important');
    }
    if (window.firebaseAuth && typeof window.firebaseAuth.signOut === 'function') {
        window.firebaseAuth.signOut().catch(() => {});
    }
}
window.cancelRoleSelection = cancelRoleSelection;

let _googleSignInInFlight = false;

async function triggerGoogleSignIn() {
    if (_googleSignInInFlight) return;
    _googleSignInInFlight = true;
    const googleBtns = Array.from(document.querySelectorAll('.auth-social-row .btn.google'));
    googleBtns.forEach((btn) => {
        btn.disabled = true;
        btn.setAttribute('aria-busy', 'true');
        btn.style.opacity = '0.7';
    });

    try {
        if (!window.signInWithPopup || !window.firebaseAuth || !window.googleProvider) {
            const waitStart = Date.now();
            while (Date.now() - waitStart < 3000) {
                if (window.signInWithPopup && window.firebaseAuth && window.googleProvider) break;
                await new Promise((r) => setTimeout(r, 150));
            }
        }
        if (!window.signInWithPopup || !window.firebaseAuth || !window.googleProvider) {
            alert("Đang nạp thư viện Firebase Google Sign-In. Vui lòng thử lại sau giây lát.");
            return;
        }

        showGlobalLoader({
            title: "Đang kết nối Google & Firebase...",
            subtitle: "Vui lòng chọn tài khoản trên cửa sổ đăng nhập Google..."
        });

        // Mở popup đăng nhập bằng tài khoản Google chính chủ Firebase (miễn trừ giám sát focus tạm thời)
        window._examAuthPopupInProgress = true;
        let result;
        try {
            result = await window.signInWithPopup(window.firebaseAuth, window.googleProvider);
        } catch (popupErr) {
            setTimeout(() => { window._examAuthPopupInProgress = false; }, 1200);
            throw popupErr;
        }
        const user = result.user;
        const idToken = await user.getIdToken();

        updateGlobalLoader({
            title: "Đang xác thực tài khoản...",
            subtitle: "Đang đồng bộ hồ sơ người dùng với máy chủ..."
        });

        // Gửi token về Backend để đồng bộ tài khoản và tạo JWT Token
        const res = await fetchWithRetry(
            `${API_BASE_URL}/api/auth/google`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ credential: idToken })
            },
            {
                retries: 1,
                timeoutMs: 15000,
                fallbackUrl: API_BASE_URL !== PROD_BACKEND_URL ? `${PROD_BACKEND_URL}/api/auth/google` : null
            }
        );

        const data = (await safeReadJsonResponse(res)) || {};
        hideGlobalLoader();
        if (res.ok) {
            if (data.status === 'success') {
                persistAuthSession(data);
                const authBox = document.getElementById('authContainer');
                const isModal = authBox && authBox.classList.contains('modal-mode');
                setTimeout(() => { window._examAuthPopupInProgress = false; }, 1500);
                if (isModal) {
                    closeExamLoginModal(true);
                } else {
                    closeAuthPage(true);
                }
                hideRoleScreens();
                checkAuthState();
                if (typeof applyExamStudentAuthContext === 'function') {
                    applyExamStudentAuthContext();
                }
                if (typeof refreshExamStateAfterLogin === 'function') {
                    await refreshExamStateAfterLogin();
                }

                const roleDesc = data.role === 'admin' ? '🛡️ Quản trị viên' : (data.role === 'teacher' ? '👨‍🏫 Giáo viên' : '👨‍🎓 Học sinh');
                if (isModal && typeof showToast === 'function') {
                    showToast(`🎉 Đăng nhập Google thành công! Xin chào ${data.full_name}.`, 'success');
                } else {
                    alert(`🎉 Đăng nhập thành công với Google!\nXin chào: ${data.full_name}\nVai trò: ${roleDesc}`);
                }
            } else if (data.status === 'needs_role_selection') {
                setTimeout(() => { window._examAuthPopupInProgress = false; }, 1200);
                // Hiển thị giao diện nhập thông tin & chọn vai trò
                showRoleSelection(data.user_id, data.full_name, data.email, data.avatar, data.class_name, data.phone, data.school);
            } else if (data.status === 'pending_approval') {
                setTimeout(() => { window._examAuthPopupInProgress = false; }, 1200);
                // Hiển thị màn hình chờ quản trị viên duyệt
                showPendingApproval(data.user_id, data.full_name, data.email, data.class_name, data.school, data.phone);
            } else {
                setTimeout(() => { window._examAuthPopupInProgress = false; }, 1200);
                alert("Lỗi: " + (data.message || data.detail || "Không thể xác minh tài khoản."));
            }
        } else {
            setTimeout(() => { window._examAuthPopupInProgress = false; }, 1200);
            alert("Lỗi máy chủ xác thực: " + (data.detail || `Không thể xác minh tài khoản (mã lỗi ${res.status}).`));
        }
    } catch (err) {
        hideGlobalLoader();
        setTimeout(() => { window._examAuthPopupInProgress = false; }, 1200);
        console.error("Firebase Google Sign-In Error:", err);
        if (err.code === 'auth/popup-closed-by-user' || err.code === 'auth/cancelled-popup-request') {
            return; // Người dùng chủ động đóng popup
        }
        if (err.code === 'auth/popup-blocked') {
            alert("⚠️ Trình duyệt đang chặn cửa sổ bật lên (popup) đăng nhập Google.\n\nVui lòng cho phép popup cho trang này hoặc đăng nhập bằng tài khoản/mật khẩu bên trên.");
            return;
        }
        if (err.code === 'auth/operation-not-supported-in-this-environment' || err.code === 'auth/web-storage-unsupported') {
            alert("⚠️ Trình duyệt hiện tại (ví dụ trình duyệt mở trong Zalo/Messenger/Facebook) không hỗ trợ cửa sổ đăng nhập Google.\n\n👉 Vui lòng mở liên kết bài thi bằng Chrome hoặc Safari, hoặc đăng nhập bằng tên đăng nhập và mật khẩu.");
            return;
        }
        if (err.code === 'auth/unauthorized-domain') {
            alert("⚠️ Tên miền hiện tại (" + window.location.hostname + ") chưa được cấp phép trong Firebase Auth.\n\n👉 Cách cấp phép:\n1. Mở Firebase Console > Authentication > Settings > Authorized domains\n2. Nhấn 'Add domain' và thêm: " + window.location.hostname);
            return;
        }
        alert("Lỗi đăng nhập Google: " + (err.message || err));
    } finally {
        _googleSignInInFlight = false;
        googleBtns.forEach((btn) => {
            btn.disabled = false;
            btn.removeAttribute('aria-busy');
            btn.style.opacity = '';
        });
    }
}
window.triggerGoogleSignIn = triggerGoogleSignIn;

function togglePasswordVisibility(inputId, btn) {
    const input = document.getElementById(inputId);
    if (!input) return;
    const isPassword = input.type === 'password';
    input.type = isPassword ? 'text' : 'password';
    const icon = btn ? btn.querySelector('i') : null;
    if (icon) {
        icon.className = isPassword ? 'ri-eye-off-line' : 'ri-eye-line';
    }
}
window.togglePasswordVisibility = togglePasswordVisibility;

function setRegisterRole(role) {
    const sel = document.getElementById('regRole');
    if (sel) sel.value = role;
    
    const pillStudent = document.getElementById('rolePillStudent');
    const pillTeacher = document.getElementById('rolePillTeacher');
    if (pillStudent && pillTeacher) {
        if (role === 'teacher') {
            pillStudent.classList.remove('selected');
            pillTeacher.classList.add('selected');
            const iconS = pillStudent.querySelector('.role-pill-check');
            const iconT = pillTeacher.querySelector('.role-pill-check');
            if (iconS) iconS.className = 'ri-checkbox-blank-circle-line role-pill-check';
            if (iconT) iconT.className = 'ri-checkbox-circle-fill role-pill-check';
        } else {
            pillStudent.classList.add('selected');
            pillTeacher.classList.remove('selected');
            const iconS = pillStudent.querySelector('.role-pill-check');
            const iconT = pillTeacher.querySelector('.role-pill-check');
            if (iconS) iconS.className = 'ri-checkbox-circle-fill role-pill-check';
            if (iconT) iconT.className = 'ri-checkbox-blank-circle-line role-pill-check';
        }
    }
}
window.setRegisterRole = setRegisterRole;

function switchMobileAuthTab(tab) {
    const tabLogin = document.getElementById('tabMobileLogin');
    const tabRegister = document.getElementById('tabMobileRegister');
    const loginCard = document.querySelector('.auth-login-card');
    const registerCard = document.querySelector('.auth-register-card');
    const loginForm = document.getElementById('loginForm');
    const registerForm = document.getElementById('registerForm');

    if (tab === 'register') {
        if (tabLogin) tabLogin.classList.remove('active');
        if (tabRegister) tabRegister.classList.add('active');
        if (loginCard) loginCard.style.setProperty('display', 'none', 'important');
        if (registerCard) registerCard.style.setProperty('display', 'block', 'important');
        if (loginForm) loginForm.style.setProperty('display', 'none', 'important');
        if (registerForm) registerForm.style.setProperty('display', 'flex', 'important');
        
        const authBox = document.getElementById('authContainer');
        if (authBox && authBox.classList.contains('page-mode')) {
            history.replaceState({ page: 'auth', tab: 'register' }, '', '/register');
        }
    } else {
        if (tabLogin) tabLogin.classList.add('active');
        if (tabRegister) tabRegister.classList.remove('active');
        if (loginCard) loginCard.style.setProperty('display', 'block', 'important');
        if (registerCard) registerCard.style.setProperty('display', 'none', 'important');
        if (loginForm) loginForm.style.setProperty('display', 'flex', 'important');
        if (registerForm) registerForm.style.setProperty('display', 'none', 'important');
        
        const authBox = document.getElementById('authContainer');
        if (authBox && authBox.classList.contains('page-mode')) {
            history.replaceState({ page: 'auth', tab: 'login' }, '', '/login');
        }
    }
}
window.switchMobileAuthTab = switchMobileAuthTab;

function ensureNativeScrollUnlocked() {
    if (window.Stage && typeof window.Stage.unsmooth === 'function') {
        window.Stage.unsmooth();
    }
    const root = document.documentElement;
    if (root) {
        root.classList.remove('is-smooth', 'lenis', 'lenis-smooth', 'lenis-stopped', 'lenis-scrolling');
        if (root.style.overflow === 'hidden' || root.style.overflow === 'clip') {
            root.style.removeProperty('overflow');
        }
    }
    if (document.body && (document.body.style.overflow === 'hidden' || document.body.style.overflow === 'clip')) {
        document.body.style.removeProperty('overflow');
    }
}
window.ensureNativeScrollUnlocked = ensureNativeScrollUnlocked;

function openAuthPage(initialTab = 'login', pushHistory = true) {
    const authBox = document.getElementById('authContainer');
    if (!authBox) return;

    // Nếu đang trong phòng thi kiểm tra thì ưu tiên modal để tránh mất phiên thi
    const urlParams = new URLSearchParams(window.location.search);
    const activeQuizId = (typeof getCurrentQuizId === 'function') ? getCurrentQuizId() : (urlParams.get('quiz_id') || urlParams.get('id'));
    const isExamRoute = activeQuizId || /^\/(quiz|thi)(\/|$)/i.test(window.location.pathname);
    if (isExamRoute) {
        openExamLoginModal();
        return;
    }

    ensureNativeScrollUnlocked();
    document.documentElement.classList.add('hntn-not-home-route', 'hntn-is-auth-route');

    // Ẩn giao diện Landing Page
    const pubHeader = document.getElementById('publicHeader');
    const mainLanding = document.getElementById('mainLandingContent');
    const landingHero = document.getElementById('landingHero');
    const landingStats = document.getElementById('landingStats');
    const landingExtra = document.getElementById('publicLandingExtras');
    const mainApp = document.getElementById('mainAppContainer');
    const adminBox = document.getElementById('adminContainer');

    if (pubHeader) pubHeader.style.display = 'none';
    if (mainLanding) mainLanding.style.display = 'none';
    if (landingHero) landingHero.style.display = 'none';
    if (landingStats) landingStats.style.display = 'none';
    if (landingExtra) landingExtra.style.display = 'none';
    if (mainApp) mainApp.style.display = 'none';
    if (adminBox) adminBox.style.display = 'none';

    // Kích hoạt authContainer ở chế độ Trang Riêng
    authBox.classList.remove('modal-mode');
    authBox.classList.add('page-mode');
    authBox.classList.remove('hidden');
    authBox.style.removeProperty('display');
    authBox.style.display = 'block';

    hideRoleScreens();

    if (window.innerWidth < 992) {
        switchMobileAuthTab(initialTab);
    } else {
        // Desktop: Hiển thị 2 form song song (Login & Register)
        const loginCard = document.querySelector('.auth-login-card');
        const registerCard = document.querySelector('.auth-register-card');
        const loginForm = document.getElementById('loginForm');
        const registerForm = document.getElementById('registerForm');
        const dualGrid = document.getElementById('authDualGrid');
        if (dualGrid) dualGrid.style.removeProperty('display');
        if (loginCard) loginCard.style.removeProperty('display');
        if (registerCard) registerCard.style.removeProperty('display');
        if (loginForm) loginForm.style.setProperty('display', 'flex', 'important');
        if (registerForm) registerForm.style.setProperty('display', 'flex', 'important');
    }

    setTimeout(() => {
        if (initialTab === 'register') {
            const regInput = document.getElementById('regFullName');
            if (regInput && window.innerWidth >= 992) regInput.focus();
        } else {
            const loginInput = document.getElementById('email');
            if (loginInput) loginInput.focus();
        }
    }, 120);

    if (pushHistory) {
        const targetPath = initialTab === 'register' ? '/register' : '/dang-nhap';
        if (window.location.pathname !== targetPath) {
            history.pushState({ page: 'auth', tab: initialTab }, '', targetPath);
        }
    }

    window.scrollTo(0, 0);
}
window.openAuthPage = openAuthPage;

function closeAuthPage(updateHistory = true) {
    const authBox = document.getElementById('authContainer');
    if (authBox) {
        authBox.classList.remove('page-mode');
        authBox.classList.remove('modal-mode');
        authBox.classList.add('hidden');
        authBox.style.setProperty('display', 'none', 'important');
    }

    hideRoleScreens();
    document.documentElement.classList.remove('hntn-is-auth-route');
    ensureNativeScrollUnlocked();

    // Chỉ khôi phục Landing Page khi không đang ở trong phòng thi và chưa đăng nhập
    const activeQuizId = (typeof getCurrentQuizId === 'function') ? getCurrentQuizId() : null;
    const isExam = activeQuizId || /^\/(quiz|thi)(\/|$)/i.test(window.location.pathname);
    if (!isExam && !authToken) {
        document.documentElement.classList.remove(
            'hntn-not-home-route',
            'hntn-is-quiz-route',
            'hntn-is-auth-route',
            'hntn-is-teacher-route',
            'hntn-is-admin-route',
            'hntn-is-student-route'
        );

        const pubHeader = document.getElementById('publicHeader');
        const mainLanding = document.getElementById('mainLandingContent');
        const landingHero = document.getElementById('landingHero');
        const landingStats = document.getElementById('landingStats');
        const landingExtra = document.getElementById('publicLandingExtras');

        if (pubHeader) pubHeader.style.display = 'flex';
        if (mainLanding) mainLanding.style.display = 'block';
        if (landingHero) landingHero.style.display = 'block';
        if (landingStats) landingStats.style.display = 'block';
        if (landingExtra) landingExtra.style.display = 'block';

        if (updateHistory) {
            const p = window.location.pathname || '/';
            if (['/dang-nhap', '/login', '/register', '/auth', '/giao-vien', '/lich-su', '/admin'].includes(p) || p.startsWith('/giao-vien/')) {
                history.pushState({ page: 'home' }, '', '/');
            }
        }

        if (window.Stage && typeof window.Stage.syncHomeScroll === 'function') {
            window.Stage.syncHomeScroll();
        }
        window.scrollTo(0, 0);
    }
}
window.closeAuthPage = closeAuthPage;

function openExamLoginModal() {
    if (window.Stage && typeof window.Stage.unsmooth === 'function') {
        window.Stage.unsmooth();
    }
    window._examLeaveTimestamp = null;
    const shield = document.getElementById('examScreenShield');
    if (shield) {
        shield.classList.remove('active');
        shield.style.display = 'none';
    }
    const authBox = document.getElementById('authContainer');
    if (!authBox) return;
    authBox.classList.remove('page-mode');
    authBox.classList.remove('hidden');
    authBox.classList.add('modal-mode');
    authBox.style.removeProperty('display');
    authBox.style.setProperty('display', 'flex', 'important');
    
    // Đảm bảo mở form đăng nhập nếu không đang ở quy trình khác
    const roleCard = document.getElementById('roleSelectionCard');
    const pendingCard = document.getElementById('pendingApprovalCard');
    
    if (roleCard && roleCard.style.display !== 'none' && typeof currentPendingUserId !== 'undefined' && currentPendingUserId) {
        // Giữ nguyên roleCard nếu đang chọn vai trò
    } else if (pendingCard && pendingCard.style.display !== 'none') {
        // Giữ nguyên pendingCard nếu đang chờ duyệt
    } else {
        hideRoleScreens();
        switchMobileAuthTab('login');
    }
}
window.openExamLoginModal = openExamLoginModal;

function closeExamLoginModal(preservePendingSubmit = false) {
    if (!preservePendingSubmit) {
        window._pendingExamSubmitAfterLogin = false;
        if (window._examTimerPausedForAuthLogin) {
            window._examTimerPausedForAuthLogin = false;
            if (document.body.classList.contains('minimal-mode') && !document.body.classList.contains('quiz-completed') && typeof startTimer === 'function') {
                startTimer(currentTimeLimit);
            }
        }
    }
    const authBox = document.getElementById('authContainer');
    if (!authBox) return;
    authBox.classList.remove('modal-mode');
    if (!authBox.classList.contains('page-mode')) {
        authBox.classList.add('hidden');
        authBox.style.setProperty('display', 'none', 'important');
    }
}
window.closeExamLoginModal = closeExamLoginModal;

function applyExamStudentAuthContext() {
    const st = window.currentQuizSettings || {};
    const isRequireLogin = Boolean(st.require_login || st.req_login);
    const loginNotice = document.getElementById('examLoginRequiredNotice');
    const verifiedBadge = document.getElementById('examVerifiedStudentBadge');
    const verifiedText = document.getElementById('verifiedStudentInfoText');
    const sNameInput = document.getElementById('studentNameInput');
    const sClassInput = document.getElementById('studentClassInput');
    const classGrp = document.getElementById('studentClassGroup');
    const sSchoolInput = document.getElementById('studentSchoolInput');
    const schoolGrp = document.getElementById('studentSchoolGroup');
    const guestNotice = document.getElementById('guestNoticeStrip');
    const stickyGuestBtn = document.getElementById('stickyGuestLoginBtn');

    // Đồng bộ biến auth mới nhất từ localStorage (tránh bám token cũ khi đăng xuất ở tab khác)
    syncAuthVarsFromStorage();

    const isUserLoggedIn = Boolean(authToken);
    const displayAuthName = authName || 'Học sinh';

    if (isRequireLogin) {
        if (guestNotice) guestNotice.style.display = 'none';
        if (stickyGuestBtn) stickyGuestBtn.style.display = isUserLoggedIn ? 'none' : 'inline-flex';

        if (isUserLoggedIn) {
            if (loginNotice) loginNotice.style.display = 'none';
            if (verifiedBadge) {
                verifiedBadge.style.display = 'block';
                let infoStr = `Học sinh: <b>${escapeHtml(displayAuthName)}</b>`;
                if (authClass) infoStr += ` &bull; Lớp: <b>${escapeHtml(authClass)}</b>`;
                if (authSchool) infoStr += ` &bull; Trường: <b>${escapeHtml(authSchool)}</b>`;
                if (verifiedText) verifiedText.innerHTML = infoStr;
            }

            // Tự động điền Họ tên và khóa sửa để chống mạo danh
            if (sNameInput) {
                sNameInput.value = displayAuthName;
                sNameInput.readOnly = true;
                sNameInput.style.backgroundColor = '#f1f5f9';
                sNameInput.style.borderColor = '#94a3b8';
                sNameInput.style.cursor = 'not-allowed';
                sNameInput.title = 'Họ và tên đã được xác minh theo tài khoản học sinh, không thể chỉnh sửa.';
                sNameInput.onclick = null;
            }

            // Tự động điền Lớp
            if (classGrp) {
                classGrp.style.display = (authClass || st.req_class) ? 'block' : 'none';
            }
            if (sClassInput && authClass) {
                sClassInput.value = authClass;
                sClassInput.readOnly = true;
                sClassInput.style.backgroundColor = '#f1f5f9';
                sClassInput.style.borderColor = '#94a3b8';
                sClassInput.style.cursor = 'not-allowed';
                sClassInput.title = 'Lớp học đã được xác minh theo tài khoản học sinh.';
            }

            // Tự động điền Trường học nếu có
            if (schoolGrp && (authSchool || st.req_school)) {
                schoolGrp.style.display = 'block';
                if (sSchoolInput && authSchool) {
                    sSchoolInput.value = authSchool;
                    sSchoolInput.readOnly = true;
                    sSchoolInput.style.backgroundColor = '#f1f5f9';
                    sSchoolInput.style.borderColor = '#94a3b8';
                    sSchoolInput.style.cursor = 'not-allowed';
                }
            }

            studentName = displayAuthName;
            updateStudentNameDisplay(displayAuthName);
        } else {
            // Chưa đăng nhập -> Hiện hộp cảnh báo bắt buộc đăng nhập
            if (loginNotice) loginNotice.style.display = 'block';
            if (verifiedBadge) verifiedBadge.style.display = 'none';
            if (sNameInput) {
                sNameInput.value = '';
                sNameInput.readOnly = true;
                sNameInput.placeholder = '🔒 Vui lòng đăng nhập tài khoản để vào thi...';
                sNameInput.style.backgroundColor = '#fef2f2';
                sNameInput.style.borderColor = '#fca5a5';
                sNameInput.style.cursor = 'pointer';
                sNameInput.title = 'Bấm để đăng nhập xác minh danh tính';
                sNameInput.onclick = function() { openExamLoginModal(); };
            }
        }
    } else {
        // Không yêu cầu đăng nhập
        if (loginNotice) loginNotice.style.display = 'none';
        if (verifiedBadge) verifiedBadge.style.display = 'none';
        if (sNameInput) {
            sNameInput.readOnly = false;
            sNameInput.style.backgroundColor = '';
            sNameInput.style.borderColor = '';
            sNameInput.style.cursor = '';
            sNameInput.title = '';
            sNameInput.onclick = null;
            if (!sNameInput.value && isUserLoggedIn) {
                sNameInput.value = authName;
            }
        }
    }
}
window.applyExamStudentAuthContext = applyExamStudentAuthContext;

// Đóng modal khi bấm ra ngoài vùng tối hoặc phím ESC
document.addEventListener('click', function(e) {
    const authBox = document.getElementById('authContainer');
    if (authBox && authBox.classList.contains('modal-mode')) {
        if (e.target === authBox || e.target.classList.contains('auth-page-wrapper') || e.target.classList.contains('auth-dual-grid')) {
            closeExamLoginModal();
        }
    }
});
document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape') {
        const authBox = document.getElementById('authContainer');
        if (authBox && authBox.classList.contains('modal-mode')) {
            closeExamLoginModal();
        }
    }
});

window.addEventListener('resize', function() {
    const authBox = document.getElementById('authContainer');
    if (!authBox || !authBox.classList.contains('page-mode')) return;
    
    const roleCard = document.getElementById('roleSelectionCard');
    const pendingCard = document.getElementById('pendingApprovalCard');
    if ((roleCard && roleCard.style.display !== 'none') || (pendingCard && pendingCard.style.display !== 'none')) {
        return;
    }

    const loginCard = document.querySelector('.auth-login-card');
    const registerCard = document.querySelector('.auth-register-card');
    const loginForm = document.getElementById('loginForm');
    const registerForm = document.getElementById('registerForm');

    if (window.innerWidth >= 992) {
        if (loginCard) loginCard.style.removeProperty('display');
        if (registerCard) registerCard.style.removeProperty('display');
        if (loginForm) loginForm.style.setProperty('display', 'flex', 'important');
        if (registerForm) registerForm.style.setProperty('display', 'flex', 'important');
    } else {
        const isReg = document.getElementById('tabMobileRegister')?.classList.contains('active');
        switchMobileAuthTab(isReg ? 'register' : 'login');
    }
});

window.addEventListener('popstate', function(e) {
    const path = window.location.pathname;
    const hash = window.location.hash;
    const legalRoutes = ['/privacy', '/terms', '/about', '/contact'];
    if (['/dang-nhap', '/login', '/register', '/auth'].includes(path) || ['#auth', '#login', '#register'].includes(hash)) {
        openAuthPage(path === '/register' || hash === '#register' ? 'register' : 'login', false);
    } else if (legalRoutes.includes(path)) {
        openLegalModal(path.substring(1), false);
    } else if (path === '/' || path === '/index.html') {
        const authBox = document.getElementById('authContainer');
        if (authBox && authBox.classList.contains('page-mode')) {
            closeAuthPage(false);
        }
        closeLegalModal(false);
        checkAuthState();
    } else {
        checkAuthState();
    }
});

function renderGuestNavbarBadge() {
    const userBadge = document.getElementById('azotaUserBadge');
    if (!userBadge) return;
    userBadge.innerHTML = `
        <div style="display:flex; align-items:center; gap:10px;">
            <span style="font-size: 0.88rem; color: #b45309; background: #fef3c7; border: 1px solid #fde68a; padding: 4px 10px; border-radius: 20px; font-weight: 600; display: inline-flex; align-items: center; gap: 5px;">
                <i class="ri-user-smile-line"></i> Thí sinh tự do
            </span>
            <button type="button" class="btn-primary" id="btnExamTopLogin" onclick="openExamLoginModal()" style="padding: 7px 16px; font-size: 0.88rem; font-weight: 700; border-radius: 8px; display: inline-flex; align-items: center; gap: 6px; box-shadow: 0 2px 8px rgba(25, 118, 210, 0.25); cursor: pointer;" title="Đăng nhập tài khoản để lưu bài thi vĩnh viễn">
                <i class="ri-login-box-line"></i> Đăng nhập
            </button>
        </div>`;
}

function checkAuthState() {
    const urlParams = new URLSearchParams(window.location.search);
    const quizId = getCurrentQuizId();
    const path = window.location.pathname;
    const hash = window.location.hash;
    const authBox = document.getElementById('authContainer');
    const azotaNav = document.getElementById('azotaNavbar');
    const mainApp = document.getElementById('mainAppContainer');
    const adminBox = document.getElementById('adminContainer');

    // Đảm bảo không bị ám trang chủ trên các route chức năng
    if (path !== '/' || urlParams.has('id') || urlParams.has('quiz_id') || authToken) {
        document.documentElement.classList.add('hntn-not-home-route');
    }

    // 0. ROUTE PHÒNG VỆ: STUDIO BIÊN TẬP (/editor hoặc /editor/{id})
    if (path === '/editor' || path.startsWith('/editor/')) {
        const pathMatch = path.match(/^\/editor\/([^\/?#]+)/);
        const qId = urlParams.get('id') || urlParams.get('quiz_id') || (pathMatch ? pathMatch[1] : null);
        if (qId) {
            window.location.replace('/editor?id=' + encodeURIComponent(qId));
        } else {
            window.location.replace('/editor');
        }
        return;
    }

    // 1. ROUTE: BẢNG XẾP HẠNG (/xep-hang/{ma_de})
    if (path.startsWith('/xep-hang/')) {
        ensureNativeScrollUnlocked();
        document.documentElement.classList.remove('hntn-is-auth-route');
        const pubHeader = document.getElementById('publicHeader');
        if (pubHeader) pubHeader.style.display = 'none';
        const mainLanding = document.getElementById('mainLandingContent');
        if (mainLanding) mainLanding.style.display = 'none';
        const landingHero = document.getElementById('landingHero');
        if (landingHero) landingHero.style.display = 'none';
        const landingStats = document.getElementById('landingStats');
        if (landingStats) landingStats.style.display = 'none';
        const landingExtra = document.getElementById('publicLandingExtras');
        if (landingExtra) landingExtra.style.display = 'none';
        if (authBox) {
            authBox.classList.remove('page-mode');
            authBox.classList.remove('modal-mode');
            authBox.classList.add('hidden');
            authBox.style.setProperty('display', 'none', 'important');
        }
        if (adminBox) adminBox.style.display = 'none';
        if (mainApp) mainApp.style.display = 'block';
        hideRoleScreens();
        showLeaderboardOnly();
        hidePageInitialLoader();
        return;
    }

    // 2. ROUTE: KẾT QUẢ & ĐÁP ÁN CHI TIẾT (/ket-qua/{id})
    if (path.startsWith('/ket-qua/')) {
        const subId = path.split('/ket-qua/')[1].split('/')[0];
        hidePageInitialLoader();
        if (subId) {
            openStudentHistoryReview(subId);
        }
    }

    // 3. ROUTE: PHÒNG THI / LÀM BÀI (/thi/{ma_de} hoặc /quiz/{id} hoặc ?id=...)
    const isTeacherRoute = path.startsWith('/giao-vien');
    const isExamPath = path.startsWith('/thi/') || path.startsWith('/quiz/') || (quizId && path === '/' && urlParams.has('id')) || (quizId && !isTeacherRoute && path !== '/lich-su' && path !== '/admin' && path !== '/de-thi' && path !== '/dang-nhap');
    if (isExamPath && quizId) {
        ensureNativeScrollUnlocked();
        document.documentElement.classList.remove('hntn-is-auth-route');
        const pubHeader = document.getElementById('publicHeader');
        if (pubHeader) pubHeader.style.display = 'none';
        const mainLanding = document.getElementById('mainLandingContent');
        if (mainLanding) mainLanding.style.display = 'none';
        const landingHero = document.getElementById('landingHero');
        if (landingHero) landingHero.style.display = 'none';
        const landingStats = document.getElementById('landingStats');
        if (landingStats) landingStats.style.display = 'none';
        const landingExtra = document.getElementById('publicLandingExtras');
        if (landingExtra) landingExtra.style.display = 'none';
        const keepExamAuthModal = !authToken && authBox && authBox.classList.contains('modal-mode') && !authBox.classList.contains('hidden');
        if (authBox && !keepExamAuthModal) {
            authBox.classList.remove('page-mode');
            authBox.classList.remove('modal-mode');
            authBox.classList.add('hidden');
            authBox.style.setProperty('display', 'none', 'important');
        }
        if (adminBox) adminBox.style.display = 'none';
        if (mainApp) mainApp.style.display = 'block';
        if (azotaNav) {
            azotaNav.style.display = document.body.classList.contains('minimal-mode') ? 'none' : 'block';
        }

        // Ẩn thanh tab chuyển đổi khi đang thi
        const navLinks = document.getElementById('azotaNavLinks');
        if (navLinks) navLinks.style.display = 'none';

        const guestNotice = document.getElementById('guestNoticeStrip');
        const stickyGuestBtn = document.getElementById('stickyGuestLoginBtn');

        if (authToken) {
            const displayNavName = authName || 'Học sinh';
            updateNavbarUser(displayNavName, authRole || 'student');
            const sNameInput = document.getElementById('studentNameInput');
            if (sNameInput && !sNameInput.value) sNameInput.value = displayNavName;
            if (guestNotice) guestNotice.style.display = 'none';
            if (stickyGuestBtn) stickyGuestBtn.style.display = 'none';
            studentName = displayNavName;
            updateStudentNameDisplay(displayNavName);
        } else {
            // Khách tự do vào làm bài -> Nút đăng nhập trên cùng bên phải
            renderGuestNavbarBadge();
            if (guestNotice) guestNotice.style.display = 'block';
            if (stickyGuestBtn) stickyGuestBtn.style.display = 'inline-flex';
        }

        if (!currentData || currentData.length === 0) {
            initApp();
        }
        return;
    }

    if (authToken && (['/login', '/register', '/auth', '/dang-nhap'].includes(path))) {
        const targetPath = (authRole === 'admin') ? '/admin' : (authRole === 'teacher' ? '/giao-vien' : '/lich-su');
        history.replaceState(null, '', targetPath);
    }

    if (!authToken) {
        if (azotaNav) azotaNav.style.display = 'none';
        if (mainApp) mainApp.style.display = 'none';
        if (adminBox) adminBox.style.display = 'none';

        const isAuthRoute = (path === '/login' || path === '/register' || path === '/auth' || path === '/dang-nhap' || hash === '#auth' || hash === '#login' || hash === '#register');

        if (isAuthRoute) {
            hidePageInitialLoader();
            openAuthPage(path === '/register' || hash === '#register' ? 'register' : 'login', false);
            return;
        }

        if (path === '/giao-vien' || path.startsWith('/giao-vien/') || path === '/lich-su' || path === '/admin') {
            hidePageInitialLoader();
            if (typeof showToast === 'function') {
                showToast("Vui lòng đăng nhập để truy cập tính năng này.", "info");
            }
            openAuthPage('login', false);
            return;
        }

        const legalRoutes = ['/privacy', '/terms', '/about', '/contact'];
        const matchedLegal = legalRoutes.find(r => path === r || hash === '#' + r.substring(1));
        if (matchedLegal) {
            const tabName = matchedLegal.replace('/', '').replace('#', '');
            setTimeout(() => { openLegalModal(tabName, false); }, 50);
        }

        document.documentElement.classList.remove('hntn-not-home-route', 'hntn-is-quiz-route', 'hntn-is-auth-route', 'hntn-is-teacher-route', 'hntn-is-admin-route', 'hntn-is-student-route');
        if (document.documentElement.style.overflow === 'hidden' || document.documentElement.style.overflow === 'clip') {
            document.documentElement.style.removeProperty('overflow');
        }
        if (document.body && (document.body.style.overflow === 'hidden' || document.body.style.overflow === 'clip')) {
            document.body.style.removeProperty('overflow');
        }
        const pubHeader = document.getElementById('publicHeader');
        if (pubHeader) pubHeader.style.display = 'flex';
        const mainLanding = document.getElementById('mainLandingContent');
        if (mainLanding) mainLanding.style.display = 'block';
        const landingHero = document.getElementById('landingHero');
        if (landingHero) landingHero.style.display = 'block';
        const landingStats = document.getElementById('landingStats');
        if (landingStats) landingStats.style.display = 'block';
        const landingExtra = document.getElementById('publicLandingExtras');
        if (landingExtra) landingExtra.style.display = 'block';
        if (authBox) {
            authBox.classList.remove('page-mode');
            authBox.classList.remove('modal-mode');
            authBox.classList.add('hidden');
            authBox.style.setProperty('display', 'none', 'important');
        }
        
        hideRoleScreens();
        hidePageInitialLoader();
        if (window.Stage && typeof window.Stage.syncHomeScroll === 'function') {
            window.Stage.syncHomeScroll();
        }

        if (path === '/de-thi') {
            setTimeout(() => {
                const target = document.getElementById('landingHero') || document.getElementById('heroQuizCodeInput');
                if (target) target.scrollIntoView({ behavior: 'smooth' });
                if (typeof showToast === 'function') {
                    showToast("Khám phá kho đề thi: Nhập mã phòng thi hoặc chọn làm bài trải nghiệm!", "info");
                }
            }, 300);
        }
    } else if (authRole === 'admin') {
        ensureNativeScrollUnlocked();
        document.documentElement.classList.remove('hntn-is-auth-route');
        const pubHeader = document.getElementById('publicHeader');
        if (pubHeader) pubHeader.style.display = 'none';
        const mainLanding = document.getElementById('mainLandingContent');
        if (mainLanding) mainLanding.style.display = 'none';
        const landingHero = document.getElementById('landingHero');
        if (landingHero) landingHero.style.display = 'none';
        const landingStats = document.getElementById('landingStats');
        if (landingStats) landingStats.style.display = 'none';
        const landingExtra = document.getElementById('publicLandingExtras');
        if (landingExtra) landingExtra.style.display = 'none';
        if (authBox) {
            authBox.classList.add('hidden');
            authBox.style.setProperty('display', 'none', 'important');
        }
        if (mainApp) mainApp.style.display = 'none';
        if (adminBox) adminBox.style.display = 'block';
        if (azotaNav) {
            azotaNav.style.display = 'block';
            updateNavbarUser(authName, 'admin');
            const navAdmin = document.getElementById('navTabAdmin');
            if (navAdmin) navAdmin.style.display = 'inline-flex';
        }
        loadAdminUsers();
        loadAdminSettings();
        hidePageInitialLoader();
    } else {
        ensureNativeScrollUnlocked();
        document.documentElement.classList.remove('hntn-is-auth-route');
        const pubHeader = document.getElementById('publicHeader');
        if (pubHeader) pubHeader.style.display = 'none';
        const mainLanding = document.getElementById('mainLandingContent');
        if (mainLanding) mainLanding.style.display = 'none';
        const landingHero = document.getElementById('landingHero');
        if (landingHero) landingHero.style.display = 'none';
        const landingStats = document.getElementById('landingStats');
        if (landingStats) landingStats.style.display = 'none';
        const landingExtra = document.getElementById('publicLandingExtras');
        if (landingExtra) landingExtra.style.display = 'none';
        if (authBox) {
            authBox.classList.add('hidden');
            authBox.style.setProperty('display', 'none', 'important');
        }
        if (adminBox) adminBox.style.display = 'none';
        if (mainApp) mainApp.style.display = 'block';
        if (azotaNav) {
            azotaNav.style.display = 'block';
            updateNavbarUser(authName, authRole);
        }

        const studentInput = document.getElementById('studentNameInput');
        if (studentInput) studentInput.value = authName;

        if (authRole === 'student') {
            if (path.startsWith('/giao-vien/de/')) {
                const qId = path.split('/giao-vien/de/')[1].split('/')[0];
                if (qId) {
                    if (typeof showToast === 'function') {
                        showToast("Đang chuyển bạn đến phòng thi...", "info");
                    }
                    window.location.replace(`/thi/${encodeURIComponent(qId)}`);
                    return;
                }
            } else if (path.startsWith('/giao-vien')) {
                window.location.replace('/lich-su');
                return;
            }
            document.getElementById('creationHub').style.display = 'none';
            document.getElementById('teacherDashboard').style.display = 'none';
            document.getElementById('studentDashboard').style.display = 'block';
            const welcomeEl = document.getElementById('welcomeScreen');
            if (welcomeEl) welcomeEl.style.display = 'none';
            const navCreate = document.getElementById('navTabCreate');
            if (navCreate) navCreate.style.display = 'none';
            const navStudio = document.getElementById('navTabStudio');
            if (navStudio) navStudio.style.display = 'none';
            const navDash = document.getElementById('navTabDashboard');
            if (navDash) navDash.innerHTML = '<i class="ri-dashboard-3-line"></i> Góc học tập & lịch sử';
            loadStudentHistory();
        } else if (authRole === 'teacher') {
            document.getElementById('studentDashboard').style.display = 'none';
            const welcomeEl = document.getElementById('welcomeScreen');
            if (welcomeEl) welcomeEl.style.display = 'none';
            const navCreate = document.getElementById('navTabCreate');
            if (navCreate) navCreate.style.display = 'inline-flex';
            const navStudio = document.getElementById('navTabStudio');
            if (navStudio) navStudio.style.display = 'inline-flex';
            const navDash = document.getElementById('navTabDashboard');
            if (navDash) navDash.innerHTML = '<i class="ri-dashboard-3-line"></i> Đề thi của tôi';

            if (path.startsWith('/giao-vien/de/')) {
                const qId = path.split('/giao-vien/de/')[1].split('/')[0];
                if (qId) {
                    document.getElementById('teacherDashboard').style.display = 'none';
                    openQuizStats(qId);
                } else {
                    document.getElementById('teacherDashboard').style.display = 'block';
                    loadTeacherQuizzes();
                }
            } else {
                const statsDash = document.getElementById('quizStatsDashboard');
                if (statsDash) statsDash.style.display = 'none';
                document.getElementById('teacherDashboard').style.display = 'block';
                loadTeacherQuizzes();
            }
        }
        hidePageInitialLoader();
    }
}

function updateNavbarUser(name, role) {
    const userBadge = document.getElementById('azotaUserBadge');
    if (userBadge && (!document.getElementById('navUserName') || !document.getElementById('navUserAvatar'))) {
        userBadge.innerHTML = `
            <div class="user-avatar" id="navUserAvatar">U</div>
            <div class="user-info">
                <span class="user-name" id="navUserName">Tài khoản</span>
                <span class="azota-role-pill" id="navUserRole">Học sinh</span>
            </div>
            <button class="btn-azota-sub" style="padding: 6px 12px; margin-left: 8px;" onclick="logout()" title="Đăng xuất khỏi hệ thống">
                <i class="ri-logout-box-r-line"></i> Đăng xuất
            </button>
        `;
    }
    const navName = document.getElementById('navUserName');
    const navAvatar = document.getElementById('navUserAvatar');
    const navRole = document.getElementById('navUserRole');
    if (navName) navName.innerText = name || 'Tài khoản';
    if (navAvatar) navAvatar.innerText = (name || 'U').charAt(0).toUpperCase();
    if (navRole) {
        if (role === 'admin') {
            navRole.innerText = 'Quản trị viên';
            navRole.style.background = '#fef2f2';
            navRole.style.color = '#dc2626';
        } else if (role === 'teacher') {
            navRole.innerText = 'Giáo viên';
            navRole.style.background = '#eff6ff';
            navRole.style.color = '#1d4ed8';
        } else {
            navRole.innerText = 'Học sinh';
            navRole.style.background = '#f0fdf4';
            navRole.style.color = '#15803d';
        }
    }
}

function showDashboardView() {
    document.getElementById('navTabDashboard')?.classList.add('active');
    document.getElementById('navTabCreate')?.classList.remove('active');
    const statsDash = document.getElementById('quizStatsDashboard');
    if (statsDash) statsDash.style.display = 'none';
    const welcomeEl = document.getElementById('welcomeScreen');
    if (welcomeEl) welcomeEl.style.display = 'none';
    if (window.location.pathname.startsWith('/giao-vien/de/')) {
        history.pushState({ page: 'teacher' }, '', '/giao-vien');
    }
    if (authRole === 'student') {
        document.getElementById('studentDashboard').style.display = 'block';
        document.getElementById('creationHub').style.display = 'none';
        loadStudentHistory();
    } else {
        document.getElementById('teacherDashboard').style.display = 'block';
        document.getElementById('creationHub').style.display = 'none';
        loadTeacherQuizzes();
    }
    const examLayout = document.getElementById('azotaExamLayout');
    if (examLayout) examLayout.style.display = 'none';
    document.getElementById('adminContainer').style.display = 'none';
    document.getElementById('mainAppContainer').style.display = 'block';
}

function showCreateView() {
    document.getElementById('navTabCreate')?.classList.add('active');
    document.getElementById('navTabDashboard')?.classList.remove('active');
    const statsDash = document.getElementById('quizStatsDashboard');
    if (statsDash) statsDash.style.display = 'none';
    const welcomeEl = document.getElementById('welcomeScreen');
    if (welcomeEl) welcomeEl.style.display = 'none';
    if (window.location.pathname.startsWith('/giao-vien/de/')) {
        history.pushState({ page: 'teacher' }, '', '/giao-vien');
    }
    document.getElementById('creationHub').style.display = 'grid';
    document.getElementById('teacherDashboard').style.display = 'none';
    document.getElementById('studentDashboard').style.display = 'none';
    const examLayout = document.getElementById('azotaExamLayout');
    if (examLayout) examLayout.style.display = 'none';
}

function showAdminView() {
    document.getElementById('mainAppContainer').style.display = 'none';
    document.getElementById('adminContainer').style.display = 'block';
    if (typeof loadAdminUsers === 'function') loadAdminUsers();
    if (typeof loadAdminSettings === 'function') loadAdminSettings();
}

function toggleAuth(type) {
    hideRoleScreens();
    const authBox = document.getElementById('authContainer');
    const isModal = authBox && authBox.classList.contains('modal-mode');
    if (window.innerWidth < 992 || isModal) {
        switchMobileAuthTab(type);
    } else {
        if (type === 'register') {
            const regInput = document.getElementById('regFullName');
            if (regInput) regInput.focus();
        } else {
            const loginInput = document.getElementById('email');
            if (loginInput) loginInput.focus();
        }
    }
}
window.toggleAuth = toggleAuth;

let _loginSubmitting = false;

async function handleLogin() {
    if (_loginSubmitting) return;
    const uInput = document.getElementById('email') || document.getElementById('loginUsername');
    const pInput = document.getElementById('password') || document.getElementById('loginPassword');
    const u = uInput ? uInput.value.trim() : '';
    const p = pInput ? pInput.value.trim() : '';
    if(!u || !p) return alert("Vui lòng nhập đầy đủ email/tên đăng nhập và mật khẩu");

    _loginSubmitting = true;
    const submitBtn = document.querySelector('#loginForm .btn-login-submit');
    if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.setAttribute('aria-busy', 'true');
        submitBtn.style.opacity = '0.7';
    }
    
    showGlobalLoader({
        title: "Đang đăng nhập...",
        subtitle: "Đang xác thực thông tin tài khoản với máy chủ..."
    });

    try {
        const res = await fetchWithRetry(
            `${API_BASE_URL}/api/auth/login`,
            {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({username: u, password: p})
            },
            {
                retries: 2,
                baseDelayMs: 600,
                timeoutMs: 15000,
                fallbackUrl: API_BASE_URL !== PROD_BACKEND_URL ? `${PROD_BACKEND_URL}/api/auth/login` : null
            }
        );
        const data = (await safeReadJsonResponse(res)) || {};
        hideGlobalLoader();
        if(res.ok && data.status === 'success') {
            persistAuthSession(data);
            const authBox = document.getElementById('authContainer');
            const isModal = authBox && authBox.classList.contains('modal-mode');
            window._examAuthPopupInProgress = true;
            setTimeout(() => { window._examAuthPopupInProgress = false; }, 1200);
            if (isModal) {
                closeExamLoginModal(true);
            } else {
                closeAuthPage(true);
            }
            hideRoleScreens();
            checkAuthState();
            if (typeof applyExamStudentAuthContext === 'function') {
                applyExamStudentAuthContext();
            }
            if (typeof refreshExamStateAfterLogin === 'function') {
                await refreshExamStateAfterLogin();
            }
            showToast(`🎉 Đăng nhập thành công! Xin chào ${data.full_name || u}.`, 'success');
        } else {
            if ((res.status === 403 || data.status === 'pending_approval') && (data.detail || '').includes("chờ quản trị viên")) {
                showPendingApproval(null, u, u);
            } else if (res.status === 429) {
                alert(data.detail || "Hệ thống đang có nhiều người đăng nhập cùng lúc. Vui lòng đợi vài giây rồi thử lại.");
            } else if (res.status >= 500) {
                alert("Máy chủ đang bận hoặc đang khởi động lại. Vui lòng đợi vài giây rồi bấm đăng nhập lại.");
            } else {
                alert("Lỗi: " + (data.detail || data.message || "Đăng nhập thất bại."));
            }
        }
    } catch(e) { 
        hideGlobalLoader();
        console.error(e);
        alert("Không thể kết nối đến máy chủ đăng nhập. Vui lòng kiểm tra lại kết nối mạng Internet và thử lại sau giây lát."); 
    } finally {
        _loginSubmitting = false;
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.removeAttribute('aria-busy');
            submitBtn.style.opacity = '';
        }
    }
}

async function handleRegister() {
    const u = document.getElementById('regUsername').value.trim();
    const p = document.getElementById('regPassword').value.trim();
    const fn = document.getElementById('regFullName').value.trim();
    const r = document.getElementById('regRole').value;
    if(!u || !p || !fn) return alert("Vui lòng nhập đủ thông tin");
    const regConsent = document.getElementById('regConsentPdpd');
    if (regConsent && !regConsent.checked) {
        alert("Vui lòng đánh dấu đồng ý với điều khoản sử dụng và chính sách bảo vệ dữ liệu cá nhân (Nghị định 13/2023/NĐ-CP) trước khi tạo tài khoản.");
        regConsent.focus();
        return;
    }
    
    showGlobalLoader({
        title: "Đang tạo tài khoản...",
        subtitle: "Hệ thống đang ghi nhận thông tin đăng ký..."
    });

    try {
        const res = await fetchWithRetry(
            `${API_BASE_URL}/api/auth/register`,
            {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({username: u, password: p, full_name: fn, role: r})
            },
            {
                retries: 2,
                baseDelayMs: 600,
                timeoutMs: 15000,
                fallbackUrl: API_BASE_URL !== PROD_BACKEND_URL ? `${PROD_BACKEND_URL}/api/auth/register` : null
            }
        );
        const data = (await safeReadJsonResponse(res)) || {};
        hideGlobalLoader();
        if(res.ok && data.status === 'success') {
            alert(data.message || "Đăng ký thành công! Bạn có thể đăng nhập ngay.");
            toggleAuth('login');
            const emailInput = document.getElementById('email');
            if (emailInput) {
                emailInput.value = u;
                const pwdInput = document.getElementById('password');
                if (pwdInput) pwdInput.focus();
            }
        } else { alert("Lỗi: " + (data.detail || "Đăng ký thất bại.")); }
    } catch(e) { 
        hideGlobalLoader();
        alert("Lỗi kết nối máy chủ. Vui lòng thử lại sau giây lát."); 
    }
}

function showForgotPasswordStep(step) {
    const step1 = document.getElementById('forgotPwdStep1');
    const step2 = document.getElementById('forgotPwdStep2');
    if (step1) step1.style.display = step === 1 ? 'block' : 'none';
    if (step2) step2.style.display = step === 2 ? 'block' : 'none';
}

function openForgotPasswordModal() {
    const modal = document.getElementById('forgotPasswordModal');
    if (!modal) return;
    const loginEmailEl = document.getElementById('email') || document.getElementById('loginUsername');
    const forgotEmailEl = document.getElementById('forgotPwdEmail');
    if (forgotEmailEl && loginEmailEl && loginEmailEl.value && loginEmailEl.value.includes('@')) {
        forgotEmailEl.value = loginEmailEl.value.trim();
    }
    const otpEl = document.getElementById('forgotPwdOtp');
    const newEl = document.getElementById('forgotPwdNew');
    const confirmEl = document.getElementById('forgotPwdConfirm');
    if (otpEl) otpEl.value = '';
    if (newEl) newEl.value = '';
    if (confirmEl) confirmEl.value = '';
    showForgotPasswordStep(1);
    modal.style.display = 'flex';
    if (forgotEmailEl) forgotEmailEl.focus();
}

function closeForgotPasswordModal() {
    const modal = document.getElementById('forgotPasswordModal');
    if (modal) modal.style.display = 'none';
}

async function handleRequestPasswordResetOtp() {
    const emailEl = document.getElementById('forgotPwdEmail');
    const email = (emailEl ? emailEl.value : '').trim();
    if (!email || !email.includes('@')) {
        alert('Vui lòng nhập địa chỉ email hợp lệ.');
        if (emailEl) emailEl.focus();
        return;
    }

    const btn = document.getElementById('btnRequestForgotPwdOtp');
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<i class="ri-loader-4-line ri-spin"></i> Đang gửi...';
    }

    try {
        const res = await fetch(`${API_BASE_URL}/api/auth/forgot-password`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email })
        });
        const data = await res.json();
        if (res.ok && data.status === 'success') {
            const infoBox = document.getElementById('forgotPwdInfoBox');
            if (infoBox && data.message) {
                infoBox.textContent = data.message;
            }
            showForgotPasswordStep(2);
            const otpEl = document.getElementById('forgotPwdOtp');
            if (otpEl) otpEl.focus();
        } else {
            alert('Lỗi: ' + (data.detail || data.message || 'Không thể gửi mã xác nhận lúc này.'));
        }
    } catch (e) {
        alert('Lỗi kết nối máy chủ khi gửi yêu cầu đặt lại mật khẩu.');
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = '<i class="ri-mail-send-line"></i> Gửi mã xác nhận';
        }
    }
}

async function handleConfirmPasswordReset() {
    const email = (document.getElementById('forgotPwdEmail')?.value || '').trim();
    const otp = (document.getElementById('forgotPwdOtp')?.value || '').trim();
    const newPassword = (document.getElementById('forgotPwdNew')?.value || '');
    const confirmPassword = (document.getElementById('forgotPwdConfirm')?.value || '');

    if (!/^\d{6}$/.test(otp)) {
        alert('Vui lòng nhập đúng mã xác nhận gồm 6 chữ số.');
        document.getElementById('forgotPwdOtp')?.focus();
        return;
    }
    if (newPassword.length < 6) {
        alert('Mật khẩu mới phải có tối thiểu 6 ký tự.');
        document.getElementById('forgotPwdNew')?.focus();
        return;
    }
    if (newPassword !== confirmPassword) {
        alert('Mật khẩu xác nhận không khớp.');
        document.getElementById('forgotPwdConfirm')?.focus();
        return;
    }

    const btn = document.getElementById('btnConfirmForgotPwd');
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<i class="ri-loader-4-line ri-spin"></i> Đang cập nhật...';
    }

    try {
        const res = await fetch(`${API_BASE_URL}/api/auth/reset-password`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                email,
                otp,
                new_password: newPassword
            })
        });
        const data = await res.json();
        if (res.ok && data.status === 'success') {
            closeForgotPasswordModal();
            const loginEmailEl = document.getElementById('email') || document.getElementById('loginUsername');
            if (loginEmailEl) loginEmailEl.value = email;
            const loginPwdEl = document.getElementById('password') || document.getElementById('loginPassword');
            if (loginPwdEl) loginPwdEl.focus();
            showToast(data.message || 'Đặt lại mật khẩu thành công! Bạn có thể đăng nhập ngay.', 'success');
        } else {
            alert('Lỗi: ' + (data.detail || data.message || 'Không thể đặt lại mật khẩu.'));
        }
    } catch (e) {
        alert('Lỗi kết nối máy chủ khi đặt lại mật khẩu.');
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = '<i class="ri-check-line"></i> Đặt lại mật khẩu';
        }
    }
}

window.openForgotPasswordModal = openForgotPasswordModal;
window.closeForgotPasswordModal = closeForgotPasswordModal;
window.showForgotPasswordStep = showForgotPasswordStep;
window.handleRequestPasswordResetOtp = handleRequestPasswordResetOtp;
window.handleConfirmPasswordReset = handleConfirmPasswordReset;

function logout() {
    ensureNativeScrollUnlocked();
    const quizId = getCurrentQuizId();
    const path = window.location.pathname || '/';
    clearAuthStorageKeys();
    if (window.firebaseAuth && typeof window.firebaseAuth.signOut === 'function') {
        window.firebaseAuth.signOut().catch(() => {});
    }
    if (quizId) {
        window.location.reload();
    } else if (path === '/giao-vien' || path.startsWith('/giao-vien/') || path === '/lich-su' || path === '/admin' || path.startsWith('/ket-qua/')) {
        window.location.href = '/';
    } else {
        window.location.href = path || '/'; // Tải lại trang xóa query param
    }
}

window.addEventListener('pageshow', function(event) {
    if (event && event.persisted) {
        const path = window.location.pathname || '/';
        const isHome = !authToken && (path === '/' || path === '/de-thi') && !getCurrentQuizId();
        if (!isHome) {
            ensureNativeScrollUnlocked();
        }
    }
});

/* ========================================================
   GOOGLE SIGN-IN CLIENT LOGIC (ĐÃ CHUYỂN SANG FIREBASE AUTH)
   ======================================================== */




// Hàm trợ giúp trích xuất mã đề thi từ query param (?id=, ?quiz_id=) hoặc URL path (/quiz/..., /thi/...)
function getCurrentQuizId() {
    const urlParams = new URLSearchParams(window.location.search);
    let quizId = urlParams.get('quiz_id') || urlParams.get('id');
    if (!quizId) {
        const path = window.location.pathname.replace(/^\/|\/$/g, '');
        const segments = path.split('/');
        const prefix = (segments[0] || '').toLowerCase();
        if (prefix === 'quiz' || prefix === 'thi' || prefix === 'xep-hang') {
            quizId = decodeURIComponent(segments[1] || '');
        } else if (path.startsWith('giao-vien/de/')) {
            quizId = decodeURIComponent(segments[2] || '');
        } else if (path && path.length >= 5 && path.length <= 15 && !path.includes('.html') && !path.includes('/')) {
            const reserved = ['login', 'admin', 'auth', 'register', 'dang-nhap', 'giao-vien', 'lich-su', 'editor', 'privacy', 'terms', 'about', 'contact', 'de-thi'];
            if (!reserved.includes(path.toLowerCase())) {
                quizId = path;
            }
        }
    }
    if (quizId) {
        quizId = quizId.replace(/\.html$/i, '').trim();
    }
    return quizId || null;
}

async function syncExamUserProfileFromServer() {
    window._lastAuthMeStatus = 0;
    if (!authToken || typeof fetch === 'undefined') return null;
    try {
        const callMe = () => fetch(`${API_BASE_URL}/api/auth/me?token=${encodeURIComponent(authToken)}`, {
            headers: { 'Authorization': `Bearer ${authToken}` }
        });
        let res = await callMe();
        if (res.status === 401 && typeof tryRefreshAuthToken === 'function') {
            const refreshed = await tryRefreshAuthToken();
            if (refreshed) {
                res = await callMe();
            }
        }
        window._lastAuthMeStatus = res.status;
        if (!res.ok) return null;
        const meData = await safeReadJsonResponse(res);
        if (meData && meData.status === 'success') {
            if (meData.class_name) {
                authClass = meData.class_name;
                try { localStorage.setItem('auth_class', meData.class_name); } catch (e) {}
            }
            if (meData.school) {
                authSchool = meData.school;
                try { localStorage.setItem('auth_school', meData.school); } catch (e) {}
            }
            if (meData.full_name && !authName) {
                authName = meData.full_name;
                try { localStorage.setItem('auth_name', meData.full_name); } catch (e) {}
            }
            if (typeof applyExamStudentAuthContext === 'function') {
                applyExamStudentAuthContext();
            }
        }
        return meData;
    } catch (e) {
        console.warn('Lỗi đồng bộ hồ sơ học sinh:', e);
        return null;
    }
}

async function refreshExamStateAfterLogin() {
    const quizId = getCurrentQuizId();
    getLatestAuthToken();
    if (!quizId || !authToken) return;

    const triggerPendingExamSubmitIfNeeded = () => {
        if (window._pendingExamSubmitAfterLogin && authToken) {
            window._pendingExamSubmitAfterLogin = false;
            window._examTimerPausedForAuthLogin = false;
            if (Array.isArray(currentData) && currentData.length > 0 && typeof submitExam === 'function') {
                setTimeout(() => { submitExam(false, true); }, 50);
            }
            return true;
        }
        return false;
    };

    if (!authClass || !authSchool) {
        await syncExamUserProfileFromServer();
    }

    if (document.body.classList.contains('minimal-mode')) {
        if (authName) {
            studentName = authName;
            if (quizProgress) quizProgress.studentName = authName;
            updateStudentNameDisplay(authName);
        }
        const stickyGuestBtn = document.getElementById('stickyGuestLoginBtn');
        if (stickyGuestBtn) stickyGuestBtn.style.display = 'none';
        triggerPendingExamSubmitIfNeeded();
        return;
    }

    if (triggerPendingExamSubmitIfNeeded()) {
        return;
    }

    try {
        const pRes = await fetch(`${API_BASE_URL}/api/student/get_progress/${encodeURIComponent(quizId)}?student_token=${encodeURIComponent(authToken)}`);
        const pData = await pRes.json();
        if (pRes.ok && pData && pData.status === 'success') {
            if (typeof pData.attempts_used === 'number') {
                window.serverAttemptsUsed = Math.max(window.serverAttemptsUsed || 0, pData.attempts_used);
            }
            const cloudProgress = pData.data;
            if (cloudProgress && typeof cloudProgress === 'object') {
                const localAnswersCount = Object.keys((quizProgress && quizProgress.answers) || {}).length;
                const cloudAnswersCount = Object.keys(cloudProgress.answers || {}).length;
                if (!quizProgress || (!quizProgress.startedAt && cloudProgress.startedAt) || cloudAnswersCount > localAnswersCount) {
                    const mergedHist = Array.isArray(cloudProgress.history) ? cloudProgress.history : [];
                    const localHist = (quizProgress && Array.isArray(quizProgress.history)) ? quizProgress.history : [];
                    quizProgress = { ...cloudProgress };
                    if (localHist.length > mergedHist.length) {
                        quizProgress.history = localHist;
                    }
                    try { localStorage.setItem(`quiz_progress_${quizId}`, JSON.stringify(quizProgress)); } catch (e) {}
                } else if (Array.isArray(cloudProgress.history) && cloudProgress.history.length > (quizProgress.history || []).length) {
                    quizProgress.history = cloudProgress.history;
                    try { localStorage.setItem(`quiz_progress_${quizId}`, JSON.stringify(quizProgress)); } catch (e) {}
                }

                const sBtn = document.getElementById('startBtn');
                if (sBtn && !sBtn.disabled) {
                    if (quizProgress.completed) {
                        sBtn.innerText = "🔄 Làm lại bài mới (xóa dữ liệu cũ)";
                    } else if (quizProgress.startedAt) {
                        sBtn.innerText = "🚀 Tiếp tục làm bài đang dở";
                    }
                }
            }
        }
    } catch (e) {
        console.warn("Không thể đồng bộ tiến độ cloud sau đăng nhập:", e);
    }

    const maxAttemptsLimit = getMaxAttemptsLimit();
    if (maxAttemptsLimit > 0) {
        const attemptsCount = getCompletedAttemptsCount();
        const attemptsNotice = document.getElementById('examAttemptsNotice');
        if (attemptsNotice) {
            attemptsNotice.style.display = 'block';
            attemptsNotice.innerHTML = `<i class="ri-history-line"></i> Đã làm: <b>${attemptsCount} / ${maxAttemptsLimit}</b> lượt cho phép.`;
        }
        const hasOngoingUnfinished = Boolean(quizProgress && quizProgress.startedAt && !quizProgress.completed && (window.serverAttemptsUsed || 0) < maxAttemptsLimit);
        if (attemptsCount >= maxAttemptsLimit && !hasOngoingUnfinished) {
            const timeNotice = document.getElementById('examTimeWindowNotice');
            if (timeNotice) {
                timeNotice.style.display = 'block';
                timeNotice.style.background = '#fffbeb';
                timeNotice.style.border = '1.5px solid #fde68a';
                timeNotice.style.color = '#92400e';
                timeNotice.innerHTML = `<i class="ri-alert-line" style="font-size: 1.2rem; color: #d97706;"></i> <b>Bạn đã sử dụng hết số lượt làm bài!</b><br>Đề thi này chỉ cho phép làm tối đa <b>${maxAttemptsLimit}</b> lần.`;
            }
            disableRetryButtonsUI(attemptsCount, maxAttemptsLimit);
        }
    }
}
window.refreshExamStateAfterLogin = refreshExamStateAfterLogin;

async function initApp() {
    const path = window.location.pathname;
    if (path.startsWith('/giao-vien') || path.startsWith('/admin') || path === '/lich-su') {
        return;
    }
    const quizId = getCurrentQuizId();
    if (quizId) {
        document.getElementById('creationHub').style.display = 'none';
        document.getElementById('btnEdit').style.display = 'none'; 
        document.getElementById('quiz-container').innerHTML = renderHntnInlineLoader('Đang tải dữ liệu bài thi...', 'Vui lòng chờ trong giây lát...', 85);
        try {
            const primaryQuizReq = buildQuizApiUrl(quizId, API_BASE_URL);
            const fallbackQuizReq = API_BASE_URL !== PROD_BACKEND_URL ? buildQuizApiUrl(quizId, PROD_BACKEND_URL) : null;
            const response = await fetchWithRetry(
                primaryQuizReq.url,
                { cache: primaryQuizReq.cacheMode },
                { retries: 2, timeoutMs: 15000, fallbackUrl: fallbackQuizReq ? fallbackQuizReq.url : null }
            );
            const result = await response.json();
            if (result.status === 'success') {
                const appBox = document.getElementById('mainAppContainer');
                if (appBox) appBox.style.display = 'block';
                document.getElementById('quiz-container').replaceChildren();
                currentData = normalizeImageUrls(result.data);
                currentData.forEach((q, i) => { q._originalIndex = i; });
                serverData = structuredClone(currentData);
                const serverUpdatedAt = result.updated_at || 0;
                currentQuizServerUpdatedAt = serverUpdatedAt;
                
                // Cập nhật tiêu đề trang web & URL thân thiện kèm slug tiêu đề
                if (result.title) {
                    document.title = `${result.title} - HocNhanhTN`;
                    try {
                        const slug = slugifyVietnamese(result.title);
                        const curPath = window.location.pathname;
                        if (slug && (curPath === `/thi/${quizId}` || curPath === `/thi/${quizId}/` || curPath === `/quiz/${quizId}` || curPath === `/quiz/${quizId}/`)) {
                            history.replaceState({ page: 'exam', quizId: quizId }, '', `/thi/${encodeURIComponent(quizId)}/${slug}`);
                        }
                    } catch(e) {}
                }

                // --- Thiết lập Giao diện Dành riêng cho Học sinh ---
                const oldHeader = document.querySelector('.header');
                if (oldHeader) oldHeader.style.display = 'none';
                document.getElementById('studentHeader').style.display = 'none'; // Chỉ hiển thị sau khi bấm Bắt đầu
                document.getElementById('studentQuizTitle').innerText = result.title;
                window.currentQuizTitle = result.title || '';
                const sQCount = document.getElementById('studentQCount');
                if (sQCount) sQCount.style.display = 'none';
                
                currentTimeLimit = parseInt(result.time_limit, 10) || 0;
                currentDataMode = result.mode || 'practice';
                const examTimerVal = document.getElementById('examTimerVal');
                if (currentTimeLimit > 0) {
                    if (examTimerVal) examTimerVal.innerText = `${currentTimeLimit}:00`;
                } else {
                    if (examTimerVal) examTimerVal.innerText = `00:00`;
                }
                const initialDisplayName = (authToken && authName) ? authName : 'Thí sinh';
                updateStudentNameDisplay(initialDisplayName);
                if (authToken && authName) {
                    const sNameInput = document.getElementById('studentNameInput');
                    if (sNameInput && !sNameInput.value) sNameInput.value = authName;
                }
                
                // Cập nhật thông tin đề thi lên thẻ Chào mừng
                const welcomeMsg = document.getElementById('welcomeMsgText');
                if (welcomeMsg) {
                    const welcomePracticeMaxLives = (currentDataMode === 'practice') ? getPracticeMaxLives(result.settings || {}, 'practice') : 0;
                    const livesBadgeHtml = welcomePracticeMaxLives > 0
                        ? `<span style="color: #e11d48;"><i class="ri-heart-fill"></i> Thử thách <b>${welcomePracticeMaxLives}</b> mạng (hết mạng làm lại từ đầu)</span>`
                        : '';
                    welcomeMsg.innerHTML = `<span style="font-size: 1.25rem; font-weight: 800; color: #1976d2; display: block; margin-bottom: 6px;">${escapeHtml(result.title)}</span>
                    <span style="display: inline-flex; flex-wrap: wrap; justify-content: center; gap: 14px; font-weight: 600; color: #475569; font-size: 0.95rem;">
                        <span><i class="ri-hashtag"></i> <b>${currentData.length}</b> câu hỏi</span>
                        <span><i class="ri-time-line"></i> <b>${currentTimeLimit > 0 ? currentTimeLimit + ' phút' : 'Tự do'}</b></span>
                        ${result.is_shuffle ? '<span style="color: #059669;"><i class="ri-shuffle-line"></i> Đã đảo câu</span>' : ''}
                        ${livesBadgeHtml}
                    </span>`;
                }

                // Lưu trữ lời dặn & cấu hình nâng cao toàn cục
                window.currentQuizDescription = result.description || '';
                window.currentQuizSettings = result.settings || {};
                window.currentQuizHasPassword = Boolean(result.has_password || result.password);
                window.serverAttemptsUsed = 0;
                window.currentExamSessionId = null;

                // 1. Áp dụng lời dặn của giáo viên / hướng dẫn
                const examNoteBanner = document.getElementById('examTeacherNoteBanner');
                const examNoteContent = document.getElementById('examTeacherNoteBannerContent');
                const btnViewNote = document.getElementById('btnViewTeacherNote');
                if (window.currentQuizDescription && window.currentQuizDescription.trim()) {
                    if (examNoteContent) examNoteContent.textContent = window.currentQuizDescription.trim();
                    if (examNoteBanner) examNoteBanner.style.display = 'block';
                    if (btnViewNote) btnViewNote.style.display = 'inline-flex';
                } else {
                    if (examNoteBanner) examNoteBanner.style.display = 'none';
                    if (btnViewNote) btnViewNote.style.display = 'none';
                }

                // 2. Áp dụng Mật khẩu đề thi
                const pwdGroup = document.getElementById('examPasswordGroup');
                if (pwdGroup) {
                    pwdGroup.style.display = window.currentQuizHasPassword ? 'block' : 'none';
                }

                // 3. Áp dụng Thu thập thông tin thí sinh & Xác minh danh tính
                const st = window.currentQuizSettings || {};
                const classGrp = document.getElementById('studentClassGroup');
                const schoolGrp = document.getElementById('studentSchoolGroup');
                const sbdGrp = document.getElementById('studentSbdGroup');
                if (classGrp) classGrp.style.display = st.req_class ? 'block' : 'none';
                if (schoolGrp) schoolGrp.style.display = st.req_school ? 'block' : 'none';
                if (sbdGrp) sbdGrp.style.display = st.req_sbd ? 'block' : 'none';

                // Áp dụng xác minh danh tính nếu có bật require_login
                applyExamStudentAuthContext();
                if (authToken && (!authClass || !authSchool)) {
                    syncExamUserProfileFromServer();
                }

                // 4. Áp dụng Lịch mở / đóng ca thi (start_time, end_time)
                const timeNotice = document.getElementById('examTimeWindowNotice');
                const startBtn = document.getElementById('startBtn');
                let isTimeBlocked = false;
                if (timeNotice) {
                    timeNotice.style.display = 'none';
                    const now = Date.now();
                    if (st.start_time) {
                        const startTs = new Date(st.start_time).getTime();
                        if (now < startTs) {
                            isTimeBlocked = true;
                            const startStr = new Date(st.start_time).toLocaleString('vi-VN');
                            timeNotice.style.display = 'block';
                            timeNotice.style.background = '#fef2f2';
                            timeNotice.style.border = '1.5px solid #fecaca';
                            timeNotice.style.color = '#991b1b';
                            timeNotice.innerHTML = `<i class="ri-time-line" style="font-size: 1.2rem; color: #dc2626;"></i> <b>Chưa đến giờ mở đề thi!</b><br>Ca thi sẽ bắt đầu vào lúc: <b>${startStr}</b>. Vui lòng quay lại sau!`;
                            if (startBtn) {
                                startBtn.disabled = true;
                                startBtn.innerHTML = '<i class="ri-lock-line"></i> Chưa đến giờ thi';
                                startBtn.style.opacity = '0.6';
                                startBtn.style.cursor = 'not-allowed';
                            }
                        }
                    }
                    if (!isTimeBlocked && st.end_time) {
                        const endTs = new Date(st.end_time).getTime();
                        if (now > endTs) {
                            isTimeBlocked = true;
                            const endStr = new Date(st.end_time).toLocaleString('vi-VN');
                            timeNotice.style.display = 'block';
                            timeNotice.style.background = '#fef2f2';
                            timeNotice.style.border = '1.5px solid #fecaca';
                            timeNotice.style.color = '#991b1b';
                            timeNotice.innerHTML = `<i class="ri-error-warning-line" style="font-size: 1.2rem; color: #dc2626;"></i> <b>Ca thi đã kết thúc!</b><br>Hệ thống đã ngừng nhận bài thi từ: <b>${endStr}</b>.`;
                            if (startBtn) {
                                startBtn.disabled = true;
                                startBtn.innerHTML = '<i class="ri-lock-line"></i> Ca thi đã kết thúc';
                                startBtn.style.opacity = '0.6';
                                startBtn.style.cursor = 'not-allowed';
                            }
                        }
                    }
                }

                // 5. Áp dụng Bảng xếp hạng (leaderboard)
                const viewLbBtn = document.getElementById('viewLbBtn');
                if (viewLbBtn) {
                    viewLbBtn.style.display = (st.leaderboard === false) ? 'none' : 'inline-flex';
                }
                
                document.getElementById('modeSwitch').style.display = 'none'; // Ẩn hoàn toàn các nút công cụ
                
                isShuffleEnabled = result.is_shuffle;
                
                // KHÔI PHỤC TIẾN TRÌNH TỪ CLOUD HOẶC LOCAL STORAGE
                let localProgress = null;
                const localP = localStorage.getItem(`quiz_progress_${quizId}`);
                if (localP) { try { localProgress = JSON.parse(localP); } catch(e){} }
                
                let cloudProgress = null;
                if (authRole === 'student' && authToken) {
                    try {
                        const freshToken = await ensureFreshAuthToken();
                        if (freshToken) {
                            const pRes = await fetch(`${API_BASE_URL}/api/student/get_progress/${encodeURIComponent(quizId)}?student_token=${encodeURIComponent(freshToken)}`);
                            const pData = await safeReadJsonResponse(pRes);
                            if (pData && pData.status === 'success') {
                                if (pData.data) cloudProgress = pData.data;
                                if (typeof pData.attempts_used === 'number') {
                                    window.serverAttemptsUsed = Math.max(window.serverAttemptsUsed || 0, pData.attempts_used);
                                }
                            }
                        }
                    } catch(e) { console.log("Lỗi tải tiến trình cloud", e); }
                }
                
                let loadedProgress = null;
                if (localProgress && cloudProgress) {
                    const localAnswersCount = Object.keys(localProgress.answers || {}).length;
                    const cloudAnswersCount = Object.keys(cloudProgress.answers || {}).length;
                    loadedProgress = (localAnswersCount >= cloudAnswersCount) ? localProgress : cloudProgress;
                    const localHist = Array.isArray(localProgress.history) ? localProgress.history : [];
                    const cloudHist = Array.isArray(cloudProgress.history) ? cloudProgress.history : [];
                    if (cloudHist.length > localHist.length) {
                        loadedProgress.history = cloudHist;
                    } else if (localHist.length > cloudHist.length) {
                        loadedProgress.history = localHist;
                    }
                } else {
                    loadedProgress = localProgress || cloudProgress;
                }
                
                if (loadedProgress) {
                    try {
                        let localTs = loadedProgress.quizUpdatedAt || 0;
                        if (serverUpdatedAt > 0 && (!localTs || localTs < serverUpdatedAt)) {
                            showToast("⚠️ Đề thi đã được giáo viên cập nhật mới. Tiến trình làm bài cũ đã được làm mới.", "info");
                            let oldHistory = loadedProgress.history || [];
                            let sName = loadedProgress.studentName || "";
                            loadedProgress = { 
                                history: oldHistory, 
                                studentName: sName, 
                                quizUpdatedAt: serverUpdatedAt, 
                                timeLimit: currentTimeLimit,
                                answers: {},
                                flagged: {},
                                practiceResults: {}
                            };
                            localStorage.setItem(`quiz_progress_${quizId}`, JSON.stringify(loadedProgress));
                        } else {
                            if (!loadedProgress.quizUpdatedAt) loadedProgress.quizUpdatedAt = serverUpdatedAt;
                        }
                        
                        quizProgress = loadedProgress;
                        
                        // KIỂM TRA ĐIỀU KIỆN RESET THEO YÊU CẦU:
                        // 1. Nếu đề có giới hạn thời gian: chỉ reset khi hết thời gian làm bài kể cả thoát ra
                        // 2. Nếu đề không để thời gian: chỉ reset sau 3 tiếng kể từ khi nhấn vào làm đề
                        let isExpired = false;
                        let expireReason = '';
                        if (!quizProgress.completed && quizProgress.startedAt) {
                            const elapsedMs = Date.now() - quizProgress.startedAt;
                            if (currentTimeLimit > 0) {
                                const totalAllowedMs = currentTimeLimit * 60 * 1000;
                                if (elapsedMs >= totalAllowedMs) {
                                    isExpired = true;
                                    expireReason = 'time_limit';
                                }
                            } else {
                                const threeHoursMs = 3 * 3600 * 1000; // 3 tiếng
                                if (elapsedMs >= threeHoursMs) {
                                    isExpired = true;
                                    expireReason = 'three_hours';
                                }
                            }
                        }
                        
                        if (isExpired) {
                            // Đã hết thời gian cho phép -> Reset tiến trình đang dở
                            let oldHistory = quizProgress.history || [];
                            let sName = quizProgress.studentName || "";
                            quizProgress = { 
                                history: oldHistory, 
                                studentName: sName, 
                                quizUpdatedAt: serverUpdatedAt, 
                                timeLimit: currentTimeLimit 
                            };
                            flaggedQuestions = {};
                            localStorage.setItem(`quiz_progress_${quizId}`, JSON.stringify(quizProgress));
                            if (expireReason === 'time_limit') {
                                showToast("⏳ Đã hết thời gian làm bài (tính cả khi bạn thoát ra). Bài thi đã được làm mới.", "warning");
                            } else {
                                showToast("⏳ Đã quá 3 tiếng kể từ khi bắt đầu làm đề tự do. Tiến trình làm bài đã được làm mới.", "warning");
                            }
                        } else {
                            // Tiến trình còn hiệu lực -> Phục hồi
                            if (quizProgress.studentName) {
                                studentName = quizProgress.studentName;
                                const sNameInput = document.getElementById('studentNameInput');
                                if (sNameInput) sNameInput.value = studentName;
                            }
                            if (quizProgress.shuffledData) currentData = quizProgress.shuffledData;
                            if (!quizProgress.quizUpdatedAt) quizProgress.quizUpdatedAt = serverUpdatedAt;
                            flaggedQuestions = (quizProgress.flagged && typeof quizProgress.flagged === 'object') ? quizProgress.flagged : {};
                            
                            // Phục hồi trạng thái luyện tập (Đúng / Sai) của từng câu nếu có
                            if (quizProgress.practiceResults && Array.isArray(currentData)) {
                                try {
                                    currentData.forEach((q, idx) => {
                                        if (q && quizProgress.practiceResults[idx]) {
                                            q._practiceStatus = quizProgress.practiceResults[idx];
                                            if (quizProgress.answers && quizProgress.answers[idx] !== undefined) {
                                                q.user_answer_practice = quizProgress.answers[idx];
                                            }
                                        }
                                    });
                                    currentQuestionIndex = (typeof quizProgress.practiceIndex === 'number' && quizProgress.practiceIndex >= 0 && quizProgress.practiceIndex < currentData.length)
                                        ? quizProgress.practiceIndex
                                        : 0;
                                } catch (pErr) {
                                    console.warn('Lỗi khi khôi phục đáp án chi tiết từ tiến trình:', pErr);
                                }
                            }
                            
                            // Cập nhật lại thời gian chính xác cho timer theo thời gian thực
                            if (!quizProgress.completed && quizProgress.startedAt) {
                                const elapsedSec = Math.floor((Date.now() - quizProgress.startedAt) / 1000);
                                if (currentTimeLimit > 0) {
                                    quizProgress.timeRemaining = Math.max(0, (currentTimeLimit * 60) - elapsedSec);
                                    quizProgress.timeElapsed = Math.min(currentTimeLimit * 60, elapsedSec);
                                } else {
                                    quizProgress.timeElapsed = elapsedSec;
                                }
                            }
                        }
                        
                        if (quizProgress.history && quizProgress.history.length > 0) {
                            const histSec = document.getElementById('historySection');
                            histSec.style.display = 'block';
                            
                            let hHtml = `<p style="color: var(--success); font-weight: 700; margin-bottom: 10px; font-size: 1.1rem;">✅ Bạn đã làm bài này ${quizProgress.history.length} lần</p>`;
                            hHtml += `<div style="max-height: 150px; overflow-y: auto; margin-bottom: 15px; text-align: left; background: #f9fafb; padding: 10px; border-radius: 8px; border: 1px solid var(--border); font-size: 0.9rem;">`;
                            quizProgress.history.toReversed().forEach((h, i) => { // Đảo ngược để lần mới nhất lên đầu
                                hHtml += `<div style="border-bottom: 1px solid #e5e7eb; padding: 8px 0; ${i === quizProgress.history.length - 1 ? 'border-bottom: none;' : ''}">
                                    <strong>Lần ${quizProgress.history.length - i} (${h.mode || 'Thi thử'}):</strong> <span style="color: var(--primary); font-weight: bold;">${h.score} / ${h.total}</span> câu - ⏱ ${formatTime(h.timeElapsed)} <br><span style="color: #6b7280; font-size: 0.8rem;">📅 ${h.date}</span>
                                </div>`;
                            });
                            hHtml += `</div>`;
                            
                            if (quizProgress.completed) {
                                hHtml += `<button class="btn-outline" style="font-size: 1rem; padding: 8px 15px; margin-right: 10px; background: white;" onclick="reviewHistory()">🔍 Xem lại bài làm gần nhất</button>`;
                                document.getElementById('startBtn').innerText = "🔄 Làm lại vòng mới";
                                document.getElementById('startBtn').style.backgroundColor = "var(--text-muted)";
                            } else if (!isExpired && quizProgress.startedAt) {
                                document.getElementById('startBtn').innerText = "🚀 Tiếp tục làm bài đang dở";
                            }
                            histSec.innerHTML = hHtml;
                        } else if (quizProgress.completed) {
                            const histSec = document.getElementById('historySection');
                            histSec.style.display = 'block';
                            histSec.innerHTML = `
                                <p style="color: var(--success); font-weight: 700; margin-bottom: 10px; font-size: 1.1rem;">✅ Hệ thống ghi nhận bạn đã làm bài này trước đó!</p>
                                <p style="margin-bottom: 15px; color: var(--text-muted);">Điểm lần trước: <b style="color: var(--primary); font-size: 1.3rem;">${quizProgress.score} / ${currentData.length}</b></p>
                                <button class="btn-outline" style="font-size: 1rem; padding: 10px 20px; margin-right: 10px; background: white;" onclick="reviewHistory()">🔍 Xem lại bài đã nộp</button>
                            `;
                            document.getElementById('startBtn').innerText = "🔄 Làm lại bài mới (xóa dữ liệu cũ)";
                            document.getElementById('startBtn').style.backgroundColor = "var(--text-muted)";
                        } else if (!isExpired && quizProgress.startedAt) {
                            document.getElementById('startBtn').innerText = "🚀 Tiếp tục làm bài đang dở";
                        }
                    } catch(e){ console.error("Lỗi phục hồi tiến trình:", e); }
                }

                // Kiểm tra giới hạn số lần làm bài (max_attempts)
                const maxAttemptsLimit = getMaxAttemptsLimit();
                if (maxAttemptsLimit > 0) {
                    const attemptsCount = getCompletedAttemptsCount();
                    const attemptsNotice = document.getElementById('examAttemptsNotice');
                    if (attemptsNotice) {
                        attemptsNotice.style.display = 'block';
                        attemptsNotice.innerHTML = `<i class="ri-history-line"></i> Đã làm: <b>${attemptsCount} / ${maxAttemptsLimit}</b> lượt cho phép.`;
                    }
                    const hasOngoingUnfinished = Boolean(quizProgress && quizProgress.startedAt && !quizProgress.completed && (window.serverAttemptsUsed || 0) < maxAttemptsLimit);
                    if (attemptsCount >= maxAttemptsLimit && !hasOngoingUnfinished) {
                        const timeNotice = document.getElementById('examTimeWindowNotice');
                        if (timeNotice) {
                            timeNotice.style.display = 'block';
                            timeNotice.style.background = '#fffbeb';
                            timeNotice.style.border = '1.5px solid #fde68a';
                            timeNotice.style.color = '#92400e';
                            timeNotice.innerHTML = `<i class="ri-alert-line" style="font-size: 1.2rem; color: #d97706;"></i> <b>Bạn đã sử dụng hết số lượt làm bài!</b><br>Đề thi này chỉ cho phép làm tối đa <b>${maxAttemptsLimit}</b> lần.`;
                        }
                        const sBtn = document.getElementById('startBtn');
                        if (sBtn) {
                            sBtn.disabled = true;
                            sBtn.innerHTML = '<i class="ri-forbid-line"></i> Đã hết lượt làm bài';
                            sBtn.style.opacity = '0.6';
                            sBtn.style.cursor = 'not-allowed';
                        }
                    }
                }
                
                if ((!quizProgress || !quizProgress.shuffledData) && isShuffleEnabled) {
                    shuffleQuiz(true); // Trộn đề ngầm, không render lại ngay
                }
                
                isStudentMode = true;
                currentDataMode = result.mode || 'practice';
                
                // Đảm bảo mở khung ứng dụng và khung chào mừng phòng thi
                const appContainerEl = document.getElementById('mainAppContainer');
                if (appContainerEl) appContainerEl.style.display = 'block';

                // TỰ ĐỘNG KHÔI PHỤC KHI LỠ THOÁT RA (NẾU ĐANG LÀM DỞ, CHƯA HẾT HẠN VÀ KHÔNG BẤM NÚT THOÁT CHỦ ĐỘNG):
                const canAutoResume = quizProgress && !quizProgress.completed && quizProgress.startedAt && !quizProgress.paused && !(maxAttemptsLimit > 0 && getCompletedAttemptsCount() >= maxAttemptsLimit);
                if (canAutoResume) {
                    if (quizProgress.sessionId) {
                        window.currentExamSessionId = quizProgress.sessionId;
                    }
                    hidePageInitialLoader();
                    try { updateAdPassUI(); } catch(e){}
                    if (window.ENABLE_WEBLLM && window.WebLLMTutor) {
                        try { window.WebLLMTutor.preload(); } catch(e){}
                    }
                    try {
                        const resumedOk = await startStudentQuiz(true); // Chờ xác thực phiên/đăng nhập xong trước khi return
                        if (resumedOk) {
                            showToast("🔄 Đã tự động khôi phục bài thi đang làm dở của bạn!", "info");
                            return;
                        }
                    } catch (resumeErr) {
                        console.warn("Lỗi khi tự động tiếp tục bài thi, chuyển về màn hình bắt đầu:", resumeErr);
                    }
                }
                
                const welcomeEl = document.getElementById('welcomeScreen');
                if (welcomeEl) welcomeEl.style.display = 'block'; // Hiển thị khung nhập tên
                updateAdPassUI(); // Cập nhật trạng thái vé 12h làm bài

                // Kích hoạt nạp ngầm mô hình WebLLM qua Web Worker ngay khi học sinh vào phòng thi (nếu bật tính năng)
                if (window.ENABLE_WEBLLM && window.WebLLMTutor) {
                    window.WebLLMTutor.preload();
                }
                hidePageInitialLoader();
            } else { 
                hidePageInitialLoader();
                const appBox = document.getElementById('mainAppContainer');
                if (appBox) appBox.style.display = 'block';
                const qBox = document.getElementById('quiz-container');
                const errMsg = (result && (result.detail || result.message)) || "Bài thi không tồn tại hoặc đã bị xóa.";
                const isLocked = typeof errMsg === 'string' && (errMsg.includes("khóa") || errMsg.includes("xuất bản"));
                const iconClass = isLocked ? "ri-lock-2-line" : "ri-error-warning-line";
                const iconColor = isLocked ? "#ef4444" : "#f59e0b";
                if (qBox) qBox.innerHTML = `<div class='card' style='text-align:center; padding: 28px; max-width: 600px; margin: 40px auto;'><p style='font-size: 1.1rem; color: #475569; font-weight: 600;'><i class='${iconClass}' style='font-size: 1.6rem; color: ${iconColor}; vertical-align: middle; margin-right: 6px;'></i> ${escapeHtml(errMsg)}</p><a href='/' class='btn-primary' style='display:inline-block; margin-top: 14px; text-decoration: none;'>Về trang chủ</a></div>`; 
            }
        } catch (e) {
            console.error("Lỗi khi tải đề thi initApp:", e);
            hidePageInitialLoader();
            const appBox = document.getElementById('mainAppContainer');
            if (appBox) appBox.style.display = 'block';
            const qBox = document.getElementById('quiz-container');
            if (qBox) {
                qBox.innerHTML = `<div class='card' style='text-align:center; padding: 28px; max-width: 600px; margin: 40px auto;'><p style='font-size: 1.1rem; color: var(--danger); font-weight: 600;'><i class='ri-alert-line' style='font-size: 1.5rem; vertical-align: middle;'></i> Không thể tải bài thi: ${escapeHtml(e.message || "Lỗi kết nối máy chủ")}</p><button class='btn-primary' style='margin-top: 14px;' onclick='location.reload()'><i class='ri-refresh-line'></i> Thử lại</button></div>`;
            }
        }
    }
};

function sendPing() {
    if (!quizProgress || quizProgress.completed || !studentName) return;
    
    const quizId = getCurrentQuizId();
    if (!quizId) return;

    // Tính toán số câu đã làm (Answers count)
    const answersCount = Object.keys(quizProgress.answers || {}).length;

    fetch(`${API_BASE_URL}/api/monitor/ping`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            quiz_id: quizId,
            session_id: clientSessionId,
            student_name: studentName,
            answers_count: answersCount,
            time_remaining: quizProgress.timeRemaining || 0,
            completed: false
        })
    }).catch(e => console.error("Ping error:", e));
}

// =========================================================================
// HỆ THỐNG MỞ KHÓA 12H LÀM BÀI QUA QUẢNG CÁO (REWARDED ADS)
// CỜ BẬT/TẮT: Tạm tắt (false) trong giai đoạn chờ Google AdSense xét duyệt.
// Sau khi được duyệt, chỉ cần đổi thành true để tự động kích hoạt lại 100%!
// =========================================================================
window.ENABLE_REWARD_ADS = false;

const AD_PASS_STORAGE_KEY = 'hocnhanhtn_pass_until';
const AD_PASS_DURATION_MS = 12 * 60 * 60 * 1000; // 12 tiếng = 43,200,000 ms
let adCountdownTimer = null;
let isAdSenseScriptLoaded = false;

// Nạp Google AdSense SDK theo nhu cầu - CHỈ KHI Ở LINK LÀM BÀI & KHI BẬT QUẢNG CÁO
function loadAdSenseScriptOnlyForQuiz() {
    if (!window.ENABLE_REWARD_ADS) return; // Tạm tắt khi chưa được Google duyệt
    const quizId = getCurrentQuizId();
    if (!quizId) return; // Tuyệt đối không nạp nếu ở trang chủ, đăng nhập, v.v.
    if (isAdSenseScriptLoaded || document.getElementById('adsense-sdk-script') || document.querySelector('script[src*="pagead2.googlesyndication.com"]')) {
        isAdSenseScriptLoaded = true;
        return;
    }

    try {
        const script = document.createElement('script');
        script.id = 'adsense-sdk-script';
        script.async = true;
        script.src = "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-5865046257484388";
        script.crossOrigin = "anonymous";
        document.head.appendChild(script);
        isAdSenseScriptLoaded = true;
        console.log("Đã kích hoạt AdSense cho link làm đề thi:", quizId);
    } catch (e) {
        console.warn("Không thể tải AdSense SDK:", e);
    }
}

// Kiểm tra vé 12h còn hiệu lực không
function hasValid12hPass() {
    if (!window.ENABLE_REWARD_ADS) return true; // Khi tắt quảng cáo, luôn coi như có quyền truy cập
    try {
        const expiresAt = localStorage.getItem(AD_PASS_STORAGE_KEY);
        if (!expiresAt) return false;
        const expireTs = parseInt(expiresAt, 10);
        return (!isNaN(expireTs) && Date.now() < expireTs);
    } catch (e) {
        return false;
    }
}

// Cấp quyền 12h vào localStorage
function grant12hPass() {
    try {
        const expireTime = Date.now() + AD_PASS_DURATION_MS;
        localStorage.setItem(AD_PASS_STORAGE_KEY, expireTime.toString());
        updateAdPassUI();
    } catch (e) {
        console.error("Lỗi lưu vé 12h:", e);
    }
}

// Lấy chuỗi thời gian còn lại (VD: "11 giờ 45 phút")
function getRemainingPassTimeStr() {
    try {
        const expiresAt = localStorage.getItem(AD_PASS_STORAGE_KEY);
        if (!expiresAt) return "";
        const diffMs = parseInt(expiresAt, 10) - Date.now();
        if (diffMs <= 0) return "";
        const hours = Math.floor(diffMs / (3600 * 1000));
        const minutes = Math.floor((diffMs % (3600 * 1000)) / (60 * 1000));
        if (hours > 0) return `${hours} giờ ${minutes} phút`;
        return `${minutes} phút`;
    } catch (e) {
        return "";
    }
}

// Cập nhật giao diện badge & banner quảng cáo trên màn hình chờ
function updateAdPassUI() {
    const quizId = getCurrentQuizId();
    const container = document.getElementById('adPassBadgeContainer');
    const lobbyBox = document.getElementById('lobbyAdBox');
    const activeBadge = document.getElementById('adPassActiveBadge');
    const inactiveBadge = document.getElementById('adPassInactiveBadge');
    const timeRemainingEl = document.getElementById('adPassTimeRemaining');

    // NẾU TÍNH NĂNG ĐANG TẮT HOẶC KHÔNG PHẢI LINK LÀM BÀI -> ẨN TOÀN BỘ QUẢNG CÁO & VÉ
    if (!window.ENABLE_REWARD_ADS || !quizId) {
        if (container) container.style.display = 'none';
        if (lobbyBox) lobbyBox.style.display = 'none';
        try {
            document.querySelectorAll('.google-auto-placed, ins.adsbygoogle:not(#modalAdContainer ins):not(#lobbyAdBox ins)').forEach(el => {
                el.style.setProperty('display', 'none', 'important');
            });
        } catch(e) {}
        return;
    }

    // CHỈ KHI BẬT QUẢNG CÁO VÀ Ở LINK LÀM BÀI: Tải SDK và hiển thị
    loadAdSenseScriptOnlyForQuiz();

    if (container) container.style.display = 'block';
    if (lobbyBox) {
        lobbyBox.style.display = 'block';
        try {
            (adsbygoogle = window.adsbygoogle || []).push({});
        } catch(e) {}
    }

    if (hasValid12hPass()) {
        if (timeRemainingEl) timeRemainingEl.innerText = getRemainingPassTimeStr() || "12 giờ";
        if (activeBadge) activeBadge.style.display = 'inline-flex';
        if (inactiveBadge) inactiveBadge.style.display = 'none';
    } else {
        if (activeBadge) activeBadge.style.display = 'none';
        if (inactiveBadge) inactiveBadge.style.display = 'inline-flex';
    }
}

// Mở modal (chỉ khi có quizId và tính năng bật)
function openRewardAdModal() {
    if (!window.ENABLE_REWARD_ADS) return;
    const quizId = getCurrentQuizId();
    if (!quizId) return; // Không mở nếu không ở link bài thi

    loadAdSenseScriptOnlyForQuiz();
    const modal = document.getElementById('rewardAdModal');
    const promptView = document.getElementById('rewardAdPromptView');
    const watchingView = document.getElementById('rewardAdWatchingView');
    if (!modal) return;
    if (promptView) promptView.style.display = 'block';
    if (watchingView) watchingView.style.display = 'none';
    modal.style.display = 'flex';
}

// Đóng modal
function closeRewardAdModal() {
    const modal = document.getElementById('rewardAdModal');
    if (modal) modal.style.display = 'none';
    if (adCountdownTimer) {
        clearInterval(adCountdownTimer);
        adCountdownTimer = null;
    }
}

// Xử lý khi bấm nút "Bắt đầu làm bài thi"
function handleStartQuizWithAdCheck() {
    const startBtn = document.getElementById('startBtn');
    const isContinuing = Boolean(startBtn && startBtn.innerText.includes('Tiếp tục'));
    // NẾU TÍNH NĂNG QUẢNG CÁO ĐANG TẠM ẨN -> CHO HỌC SINH VÀO LÀM BÀI NGAY LẬP TỨC 100%
    if (!window.ENABLE_REWARD_ADS) {
        startStudentQuiz(isContinuing);
        return;
    }
    // Nếu học sinh đã có vé 12h hợp lệ -> Cho vào làm bài ngay lập tức
    if (hasValid12hPass()) {
        startStudentQuiz(isContinuing);
        return;
    }
    // Nếu chưa có vé -> Mở popup xem quảng cáo
    openRewardAdModal();
}

// Khi học sinh chọn xem quảng cáo
function startWatchingAdProcess() {
    const promptView = document.getElementById('rewardAdPromptView');
    const watchingView = document.getElementById('rewardAdWatchingView');
    if (promptView) promptView.style.display = 'none';
    if (watchingView) watchingView.style.display = 'block';

    // Đẩy quảng cáo AdSense vào khung modal nếu có
    try {
        if (window.adsbygoogle && Array.isArray(window.adsbygoogle)) {
            window.adsbygoogle.push({});
        }
    } catch(e) {}

    let totalSeconds = 30;
    let secondsLeft = totalSeconds;
    const countdownText = document.getElementById('adCountdownText');
    const progressBar = document.getElementById('adProgressBar');
    const finishBtn = document.getElementById('btnFinishAd');

    if (countdownText) countdownText.innerText = `${secondsLeft}s`;
    if (progressBar) progressBar.style.width = '0%';
    if (finishBtn) {
        finishBtn.disabled = true;
        finishBtn.style.cursor = 'not-allowed';
        finishBtn.style.background = '#94a3b8';
        finishBtn.innerText = 'Vui lòng xem hết để mở khóa...';
    }

    if (adCountdownTimer) clearInterval(adCountdownTimer);
    adCountdownTimer = setInterval(() => {
        secondsLeft--;
        const progressPercent = Math.round(((totalSeconds - secondsLeft) / totalSeconds) * 100);
        
        if (countdownText) countdownText.innerText = `${secondsLeft}s`;
        if (progressBar) progressBar.style.width = `${progressPercent}%`;

        if (secondsLeft <= 0) {
            clearInterval(adCountdownTimer);
            adCountdownTimer = null;
            if (countdownText) countdownText.innerText = '✓ Hoàn thành!';
            if (progressBar) progressBar.style.width = '100%';
            if (finishBtn) {
                finishBtn.disabled = false;
                finishBtn.style.cursor = 'pointer';
                finishBtn.style.background = 'linear-gradient(135deg, #10b981 0%, #059669 100%)';
                finishBtn.innerText = '✓ Đã mở khóa 12h! Bấm để vào làm bài ngay';
            }
            // Tự động chuyển vào làm bài sau 1.2 giây
            setTimeout(() => {
                finishRewardAndEnterQuiz();
            }, 1200);
        }
    }, 1000);
}

// Hoàn thành nhận thưởng và vào làm bài
function finishRewardAndEnterQuiz() {
    grant12hPass();
    closeRewardAdModal();
    const startBtn = document.getElementById('startBtn');
    const isContinuing = Boolean(startBtn && startBtn.innerText.includes('Tiếp tục'));
    startStudentQuiz(isContinuing);
}

// Bỏ qua khẩn cấp (cho học sinh đang thi gấp)
function bypassAdOnceForEmergency() {
    closeRewardAdModal();
    const startBtn = document.getElementById('startBtn');
    const isContinuing = Boolean(startBtn && startBtn.innerText.includes('Tiếp tục'));
    startStudentQuiz(isContinuing);
}

window.serverAttemptsUsed = window.serverAttemptsUsed || 0;

function getMaxAttemptsLimit() {
    const st = window.currentQuizSettings || {};
    const parsed = parseInt(st.max_attempts, 10);
    return (!isNaN(parsed) && parsed > 0) ? parsed : 0;
}

function getCompletedAttemptsCount() {
    const localHistCount = (quizProgress && Array.isArray(quizProgress.history)) ? quizProgress.history.length : 0;
    const serverCount = Number(window.serverAttemptsUsed || 0);
    return Math.max(localHistCount, isNaN(serverCount) ? 0 : serverCount);
}

function hasRemainingAttempts() {
    const maxAttempts = getMaxAttemptsLimit();
    if (maxAttempts <= 0) return true;
    return getCompletedAttemptsCount() < maxAttempts;
}

function shouldEnforceExamFullscreen(mode) {
    const st = window.currentQuizSettings || {};
    return Boolean(st.full_screen || mode === 'exam');
}

function shouldActivateExamSecurity(mode) {
    const st = window.currentQuizSettings || {};
    return mode === 'exam' || Boolean(st.anti_copy) || Boolean(st.full_screen) || Boolean(st.detect_tab);
}

function requestExamFullscreenIfNeeded(mode) {
    if (shouldEnforceExamFullscreen(mode) && !document.fullscreenElement && document.documentElement && document.documentElement.requestFullscreen) {
        document.documentElement.requestFullscreen().catch(err => console.log("Fullscreen error:", err));
    }
}

function disableRetryButtonsUI(attemptsUsed, maxAttempts) {
    document.querySelectorAll('.result-btn-retry').forEach(btn => {
        btn.disabled = true;
        btn.style.opacity = '0.55';
        btn.style.cursor = 'not-allowed';
        btn.title = 'Bạn đã hết số lượt làm bài cho phép';
        btn.innerHTML = `<i class="ri-forbid-line"></i> <span>Đã hết lượt làm bài (${attemptsUsed}/${maxAttempts})</span>`;
    });
    const sBtn = document.getElementById('startBtn');
    if (sBtn) {
        sBtn.disabled = true;
        sBtn.innerHTML = '<i class="ri-forbid-line"></i> Đã hết lượt làm bài';
        sBtn.style.opacity = '0.6';
        sBtn.style.cursor = 'not-allowed';
    }
}

async function createFreshServerExamSession(quizId, extraInfo = {}) {
    // Xóa sạch phiên thi cũ trước khi xin cấp phiên thi mới từ máy chủ
    window.currentExamSessionId = null;
    if (quizProgress) {
        delete quizProgress.sessionId;
    }
    if (!quizId) {
        return { ok: true, sessionId: null };
    }

    const latestToken = await ensureFreshAuthToken();
    const payload = {
        quiz_id: quizId,
        student_name: extraInfo.studentName || studentName || 'Thí sinh',
        student_token: latestToken || '',
        class_name: extraInfo.studentClass || (quizProgress && quizProgress.studentClass) || '',
        school_name: extraInfo.studentSchool || (quizProgress && quizProgress.studentSchool) || '',
        sbd: extraInfo.studentSbd || (quizProgress && quizProgress.studentSbd) || ''
    };

    const callStartExam = async () => {
        const res = await fetchWithRetry(
            `${API_BASE_URL}/api/student/start_exam`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            },
            {
                retries: 2,
                timeoutMs: 15000,
                fallbackUrl: API_BASE_URL !== PROD_BACKEND_URL ? `${PROD_BACKEND_URL}/api/student/start_exam` : null
            }
        );
        let data = null;
        try {
            data = await res.json();
        } catch (parseErr) {
            data = null;
        }
        return { res, data };
    };

    try {
        let { res, data } = await callStartExam();
        if (res.status === 401 && typeof tryRefreshAuthToken === 'function') {
            const refreshed = await tryRefreshAuthToken();
            if (refreshed && getLatestAuthToken()) {
                payload.student_token = authToken;
                ({ res, data } = await callStartExam());
            }
        }
        if (!res.ok) {
            const detailMsg = (data && (data.detail || data.message)) || `Không thể khởi tạo phiên thi mới (mã lỗi ${res.status}).`;
            return { ok: false, status: res.status, detail: detailMsg };
        }
        if (data && data.status === 'success' && data.data) {
            window.currentExamSessionId = data.data.session_id || null;
            if (quizProgress && window.currentExamSessionId) {
                quizProgress.sessionId = window.currentExamSessionId;
            }
            if (typeof data.data.attempts_used === 'number') {
                window.serverAttemptsUsed = Math.max(window.serverAttemptsUsed || 0, data.data.attempts_used);
            }
            if (window.examAntiCheatActive && typeof initExamWatermark === 'function') {
                initExamWatermark();
            }
            return { ok: true, sessionId: window.currentExamSessionId, data: data.data };
        }
        return { ok: true, sessionId: null };
    } catch (err) {
        console.warn("Lỗi khởi tạo phiên thi server:", err);
        return { ok: true, sessionId: null, networkError: true };
    }
}

async function startStudentQuiz(isResume = false) {
    const st = window.currentQuizSettings || {};
    const quizId = getCurrentQuizId();

    // 0. Kiểm tra yêu cầu đăng nhập xác minh danh tính (require_login / req_login)
    getLatestAuthToken();
    const isRequireLogin = Boolean(st.require_login || st.req_login);
    if (isRequireLogin) {
        const hadToken = Boolean(authToken);
        if (!authToken || isJwtTokenExpired(authToken, 60)) {
            await ensureFreshAuthToken();
        }
        if (!authToken || isJwtTokenExpired(authToken, 0)) {
            if (hadToken) {
                alert("⚠️ Phiên đăng nhập chưa có hoặc đã hết hạn.\nBạn cần đăng nhập tài khoản học sinh trước khi bắt đầu làm bài.");
            } else {
                alert("⚠️ Đề thi này yêu cầu xác minh danh tính!\nBạn bắt buộc phải đăng nhập tài khoản học sinh trước khi bắt đầu làm bài.");
            }
            if (typeof openExamLoginModal === 'function') {
                openExamLoginModal();
            }
            return false;
        }
    }

    // 1. Kiểm tra giới hạn số lần làm bài (max_attempts)
    const maxAttemptsLimit = getMaxAttemptsLimit();
    if (maxAttemptsLimit > 0 && !isResume && !hasRemainingAttempts()) {
        const used = getCompletedAttemptsCount();
        disableRetryButtonsUI(used, maxAttemptsLimit);
        alert(`⚠️ Bạn đã hết số lượt làm bài cho phép (tối đa ${maxAttemptsLimit} lần).`);
        return false;
    }

    // 2. Kiểm tra Họ và Tên
    const nameInput = document.getElementById('studentNameInput');
    let inputVal = nameInput ? nameInput.value.trim() : '';
    if (isRequireLogin && authName) {
        inputVal = authName;
        if (nameInput) nameInput.value = authName;
    }
    if (st.req_name !== false) {
        if (!inputVal && (!quizProgress || !quizProgress.studentName) && !authName) {
            alert("Vui lòng nhập họ và tên của bạn để bắt đầu làm bài thi!");
            if (nameInput) nameInput.focus();
            return false;
        }
    }

    // 3. Kiểm tra Lớp học nếu bắt buộc
    let studentClass = '';
    if (isRequireLogin && authClass) {
        studentClass = authClass;
        const classInput = document.getElementById('studentClassInput');
        if (classInput) classInput.value = authClass;
    } else if (st.req_class) {
        const classInput = document.getElementById('studentClassInput');
        studentClass = classInput ? classInput.value.trim() : '';
        if (!studentClass && (!quizProgress || !quizProgress.studentClass)) {
            alert("Vui lòng nhập lớp học của bạn trước khi làm bài!");
            if (classInput) classInput.focus();
            return false;
        }
        if (!studentClass && quizProgress && quizProgress.studentClass) {
            studentClass = quizProgress.studentClass;
        }
    }

    // 4. Kiểm tra Trường học nếu bắt buộc
    let studentSchool = '';
    if (st.req_school) {
        const schoolInput = document.getElementById('studentSchoolInput');
        studentSchool = schoolInput ? schoolInput.value.trim() : '';
        if (!studentSchool && (!quizProgress || !quizProgress.studentSchool)) {
            alert("Vui lòng nhập tên trường học của bạn trước khi làm bài!");
            if (schoolInput) schoolInput.focus();
            return false;
        }
        if (!studentSchool && quizProgress && quizProgress.studentSchool) {
            studentSchool = quizProgress.studentSchool;
        }
    }

    // 5. Kiểm tra Số báo danh (SBD) nếu bắt buộc
    let studentSbd = '';
    if (st.req_sbd) {
        const sbdInput = document.getElementById('studentSbdInput');
        studentSbd = sbdInput ? sbdInput.value.trim() : '';
        if (!studentSbd && (!quizProgress || !quizProgress.studentSbd)) {
            alert("Vui lòng nhập số báo danh (SBD) của bạn trước khi làm bài!");
            if (sbdInput) sbdInput.focus();
            return false;
        }
        if (!studentSbd && quizProgress && quizProgress.studentSbd) {
            studentSbd = quizProgress.studentSbd;
        }
    }

    // 6. Kiểm tra Mật khẩu bài thi nếu có
    if (window.currentQuizHasPassword && (!quizProgress || !quizProgress.passwordVerified)) {
        const pwdInput = document.getElementById('examPasswordInput');
        const pwdVal = pwdInput ? pwdInput.value.trim() : '';
        if (!pwdVal) {
            alert("Đề thi này yêu cầu mật khẩu. Vui lòng nhập mật khẩu do giáo viên cung cấp!");
            if (pwdInput) pwdInput.focus();
            return false;
        }
        try {
            const vRes = await fetch(`${API_BASE_URL}/api/verify_quiz_password`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ quiz_id: quizId, password: pwdVal })
            });
            const vData = await vRes.json();
            if (!vData.valid) {
                alert(vData.detail || "Mật khẩu bài thi không chính xác! Vui lòng kiểm tra lại.");
                if (pwdInput) { pwdInput.focus(); pwdInput.select(); }
                return false;
            }
            if (quizProgress) quizProgress.passwordVerified = true;
        } catch(err) {
            console.error("Lỗi xác thực mật khẩu:", err);
            alert("Lỗi kết nối kiểm tra mật khẩu. Vui lòng thử lại!");
            return false;
        }
    }

    if (isRequireLogin && authName) {
        studentName = authName;
    } else if (inputVal) {
        studentName = inputVal;
    } else if (quizProgress && quizProgress.studentName) {
        studentName = quizProgress.studentName;
    } else if (authName) {
        studentName = authName;
    } else {
        studentName = 'Thí sinh';
    }

    // Kích hoạt toàn màn hình sớm trong cùng thao tác bấm nút (nếu không phải chờ xác thực mật khẩu)
    if (!window.currentQuizHasPassword || (quizProgress && quizProgress.passwordVerified)) {
        requestExamFullscreenIfNeeded(currentDataMode);
    }

    // Nếu không phải tiếp tục bài đang dở: dọn trạng thái bảo mật/phiên cũ trước khi tạo phiên mới
    if (!isResume) {
        window.examTabSwitchCount = 0;
        window.examAwayTimeTotal = 0;
        window._examLeaveTimestamp = null;
        destroyExamAntiCheat();
        destroyExamSessionUnique();
    } else if (!window.currentExamSessionId && quizProgress && quizProgress.sessionId) {
        window.currentExamSessionId = quizProgress.sessionId;
    }

    // Nếu cần phiên thi server mới (chế độ thi thử, giới hạn lượt hoặc yêu cầu đăng nhập): xác thực trước khi vào làm
    const needsServerSession = (currentDataMode === 'exam' || maxAttemptsLimit > 0 || isRequireLogin) && quizId && (!isResume || !window.currentExamSessionId);
    if (needsServerSession) {
        const sessionRes = await createFreshServerExamSession(quizId, {
            studentName: studentName,
            studentClass: studentClass || (quizProgress && quizProgress.studentClass) || '',
            studentSchool: studentSchool || (quizProgress && quizProgress.studentSchool) || '',
            studentSbd: studentSbd || (quizProgress && quizProgress.studentSbd) || ''
        });
        if (!sessionRes.ok) {
            if (document.fullscreenElement && document.exitFullscreen) {
                document.exitFullscreen().catch(() => {});
            }
            if (sessionRes.status === 403 && maxAttemptsLimit > 0) {
                window.serverAttemptsUsed = Math.max(window.serverAttemptsUsed || 0, maxAttemptsLimit);
                disableRetryButtonsUI(getCompletedAttemptsCount(), maxAttemptsLimit);
            }
            alert(`⚠️ ${sessionRes.detail}`);
            if (sessionRes.status === 401 && typeof openExamLoginModal === 'function') {
                openExamLoginModal();
            }
            return false;
        }
    } else if (isRequireLogin && quizId) {
        // Đang tiếp tục bài làm dở (đã có sessionId cũ): vẫn xác thực token với server để không bị lỗi 401 lúc nộp bài
        const verifiedMe = await syncExamUserProfileFromServer();
        if (!verifiedMe && (window._lastAuthMeStatus === 401 || !authToken || isJwtTokenExpired(authToken, 0))) {
            if (document.fullscreenElement && document.exitFullscreen) {
                document.exitFullscreen().catch(() => {});
            }
            alert("⚠️ Phiên đăng nhập đã hết hạn hoặc không hợp lệ.\nVui lòng đăng nhập lại để tiếp tục làm bài.");
            if (typeof openExamLoginModal === 'function') {
                openExamLoginModal();
            }
            return false;
        }
    }

    // Nếu bấm nút khi đã hoàn thành -> Có nghĩa là muốn Xóa lịch sử làm lại từ đầu
    if (quizProgress && quizProgress.completed && !isResume) {
        const startBtn = document.getElementById('startBtn');
        const originalText = startBtn ? startBtn.innerText : '';
        if (startBtn) {
            startBtn.innerText = "⏳ Đang tải dữ liệu mới...";
            startBtn.disabled = true;
        }
        showGlobalLoader({
            title: "Đang tải dữ liệu bài thi mới...",
            subtitle: "Đang nạp câu hỏi và thiết lập lại lượt thi mới..."
        });
        
        if (quizId && (!serverData || !serverData.length)) {
            try {
                const primaryQuizReq = buildQuizApiUrl(quizId, API_BASE_URL);
                const fallbackQuizReq = API_BASE_URL !== PROD_BACKEND_URL ? buildQuizApiUrl(quizId, PROD_BACKEND_URL) : null;
                const response = await fetchWithRetry(
                    primaryQuizReq.url,
                    { cache: primaryQuizReq.cacheMode },
                    { retries: 2, timeoutMs: 15000, fallbackUrl: fallbackQuizReq ? fallbackQuizReq.url : null }
                );
                const result = await response.json();
                if (result.status === 'success') {
                    serverData = normalizeImageUrls(result.data);
                    serverData.forEach((q, i) => { q._originalIndex = i; });
                    isShuffleEnabled = result.is_shuffle;
                    quizProgress.quizUpdatedAt = result.updated_at || 0;
                    currentTimeLimit = parseInt(result.time_limit, 10) || 0;
                    currentDataMode = result.mode || 'practice';
                    window.currentQuizSettings = result.settings || window.currentQuizSettings || {};
                }
            } catch(e) { console.error(e); }
        }

        let oldHistory = quizProgress.history || [];
        let updatedTs = quizProgress.quizUpdatedAt || currentQuizServerUpdatedAt;
        quizProgress = { 
            history: oldHistory, 
            quizUpdatedAt: updatedTs,
            startedAt: Date.now(),
            timeLimit: currentTimeLimit,
            studentName: studentName,
            studentClass: studentClass || (quizProgress && quizProgress.studentClass) || '',
            studentSchool: studentSchool || (quizProgress && quizProgress.studentSchool) || '',
            studentSbd: studentSbd || (quizProgress && quizProgress.studentSbd) || '',
            passwordVerified: true,
            sessionId: window.currentExamSessionId || '',
            tabSwitchCount: 0,
            answers: {},
            flagged: {},
            practiceResults: {},
            practiceIndex: 0,
            practiceScore: 0,
            practiceOutOfLives: false,
            completed: false,
            paused: false
        };
        currentQuestionIndex = 0;
        practiceScore = 0;
        window.currentPracticeTF = {};
        flaggedQuestions = {};
        currentData = structuredClone(serverData); // KHÔI PHỤC DATA MỚI NHẤT TỪ SERVER
        if (isShuffleEnabled) shuffleQuiz(true);
        quizProgress.shuffledData = currentData;
        
        hideGlobalLoader();
        if (startBtn) {
            startBtn.innerText = originalText;
            startBtn.disabled = false;
        }
    } else {
        // Lần đầu vào hoặc tiếp tục bài làm đang dở
        if (!quizProgress.startedAt || !isResume) {
            quizProgress.startedAt = Date.now();
        }
        quizProgress.timeLimit = currentTimeLimit;
        quizProgress.quizUpdatedAt = quizProgress.quizUpdatedAt || currentQuizServerUpdatedAt;
        quizProgress.completed = false;
        quizProgress.paused = false;
        if (window.currentExamSessionId) {
            quizProgress.sessionId = window.currentExamSessionId;
        }
        if (!isResume) {
            // Người dùng bắt đầu một lượt làm bài mới (không phải tiếp tục bài làm dở): khởi tạo sạch đáp án
            quizProgress.answers = {};
            quizProgress.flagged = {};
            quizProgress.practiceResults = {};
            quizProgress.practiceIndex = 0;
            quizProgress.practiceScore = 0;
            quizProgress.practiceOutOfLives = false;
            quizProgress.tabSwitchCount = 0;
            currentQuestionIndex = 0;
            practiceScore = 0;
            window.currentPracticeTF = {};
            flaggedQuestions = {};
            if (Array.isArray(currentData)) {
                currentData.forEach(q => {
                    delete q._practiceStatus;
                    delete q.user_answer_practice;
                });
            }
        } else {
            if (!quizProgress.answers) quizProgress.answers = {};
            if (!quizProgress.flagged) quizProgress.flagged = {};
            flaggedQuestions = quizProgress.flagged;
        }
        if (!quizProgress.shuffledData || !isResume) quizProgress.shuffledData = currentData;
    }
    
    quizProgress.studentName = studentName;
    if (studentClass) quizProgress.studentClass = studentClass;
    if (studentSchool) quizProgress.studentSchool = studentSchool;
    if (studentSbd) quizProgress.studentSbd = studentSbd;
    quizProgress.passwordVerified = true;
    saveProgressToLocal();
    
    document.getElementById('welcomeScreen').style.display = 'none';
    resetSubmissionReviewUI();
    document.getElementById('studentHeader').style.display = 'block';
    updateStudentNameDisplay(studentName);
    document.body.classList.add('minimal-mode');
    document.body.classList.remove('quiz-completed');
    window.allowExamExitWithoutPrompt = false;
    toggleMobileNavSheet(false);
    const mobileBar = document.getElementById('azotaMobileExamBar');
    if (mobileBar) {
        if ((currentDataMode === 'exam' || currentDataMode === 'practice') && window.innerWidth <= 960) {
            mobileBar.style.display = 'flex';
        } else {
            mobileBar.style.display = 'none';
        }
    }
    
    // Kích hoạt toàn màn hình nếu bài thi yêu cầu hoặc ở chế độ thi thử
    requestExamFullscreenIfNeeded(currentDataMode);
    
    const isContinuing = Boolean(isResume);
    switchMode(currentDataMode, isContinuing); 
    startTimer(currentTimeLimit);

    if (shouldActivateExamSecurity(currentDataMode)) {
        initExamAntiCheat();
        if (quizId) initExamSessionUnique(quizId);
    } else {
        destroyExamAntiCheat();
        destroyExamSessionUnique();
    }
    
    // Đảm bảo WebLLM được nạp ngầm qua Web Worker (nếu bật tính năng)
    if (window.ENABLE_WEBLLM && window.WebLLMTutor) {
        window.WebLLMTutor.preload();
    }
    
    const quizContainer = document.getElementById('quiz-container');
    if (quizContainer && typeof quizContainer.scrollTo === 'function') quizContainer.scrollTo({ top: 0, behavior: 'smooth' });
    if (typeof window.scrollTo === 'function') window.scrollTo({ top: 0, behavior: 'smooth' });
    
    clearInterval(heartbeatInterval);
    return true;
}

function restartPractice() {
    fetchLatestDataAndRestart('practice');
}

function restartExam() {
    fetchLatestDataAndRestart('exam');
}

async function fetchLatestDataAndRestart(mode) {
    const st = window.currentQuizSettings || {};
    const maxAttemptsLimit = getMaxAttemptsLimit();
    const attemptsUsed = getCompletedAttemptsCount();

    // 1. Kiểm tra giới hạn số lượt làm bài trước khi cho phép làm lại
    if (maxAttemptsLimit > 0 && attemptsUsed >= maxAttemptsLimit) {
        disableRetryButtonsUI(attemptsUsed, maxAttemptsLimit);
        alert(`⚠️ Bạn đã sử dụng hết số lượt làm bài cho phép (tối đa ${maxAttemptsLimit} lần).`);
        return;
    }

    // 2. Kiểm tra thời gian đóng ca thi (nếu có)
    if (st.end_time) {
        const endTs = new Date(st.end_time).getTime();
        if (!isNaN(endTs) && Date.now() > endTs) {
            alert("⚠️ Ca thi đã kết thúc. Không thể làm lại bài thi.");
            return;
        }
    }

    // 3. Kích hoạt toàn màn hình đồng bộ ngay trong thao tác nhấn nút (trước khi await)
    requestExamFullscreenIfNeeded(mode);

    const quizId = getCurrentQuizId();
    showGlobalLoader({
        title: "Đang tải dữ liệu bài thi mới...",
        subtitle: "Đang thiết lập lại phiên thi và chế độ bảo mật..."
    });

    try {
        // Dọn dẹp triệt để trạng thái bảo mật/vi phạm cũ trước khi mở lượt mới
        destroyExamAntiCheat();
        destroyExamSessionUnique();
        window.examTabSwitchCount = 0;
        window.examAwayTimeTotal = 0;
        window._examLeaveTimestamp = null;

        // 4. Tạo phiên thi mới trên server nếu là chế độ thi thử hoặc đề có giới hạn lượt
        if ((mode === 'exam' || maxAttemptsLimit > 0) && quizId) {
            const sessionRes = await createFreshServerExamSession(quizId);
            if (!sessionRes.ok) {
                if (document.fullscreenElement && document.exitFullscreen) {
                    document.exitFullscreen().catch(() => {});
                }
                if (sessionRes.status === 403 && maxAttemptsLimit > 0) {
                    window.serverAttemptsUsed = Math.max(window.serverAttemptsUsed || 0, maxAttemptsLimit);
                    disableRetryButtonsUI(getCompletedAttemptsCount(), maxAttemptsLimit);
                }
                alert(`⚠️ ${sessionRes.detail}`);
                return;
            }
        } else {
            window.currentExamSessionId = null;
            if (quizProgress) delete quizProgress.sessionId;
        }

        const container = document.getElementById('quiz-container');
        if (container) container.innerHTML = renderHntnInlineLoader('Đang tải dữ liệu mới nhất...', 'Hệ thống đang đồng bộ với máy chủ...', 85);

        if (quizId && (!serverData || !serverData.length)) {
            try {
                const primaryQuizReq = buildQuizApiUrl(quizId, API_BASE_URL);
                const fallbackQuizReq = API_BASE_URL !== PROD_BACKEND_URL ? buildQuizApiUrl(quizId, PROD_BACKEND_URL) : null;
                const response = await fetchWithRetry(
                    primaryQuizReq.url,
                    { cache: primaryQuizReq.cacheMode },
                    { retries: 2, timeoutMs: 15000, fallbackUrl: fallbackQuizReq ? fallbackQuizReq.url : null }
                );
                const result = await response.json();
                if (result.status === 'success') {
                    serverData = normalizeImageUrls(result.data);
                    serverData.forEach((q, i) => { q._originalIndex = i; });
                    isShuffleEnabled = result.is_shuffle;
                    if (quizProgress) quizProgress.quizUpdatedAt = result.updated_at || 0;
                    currentTimeLimit = parseInt(result.time_limit, 10) || 0;
                    window.currentQuizSettings = result.settings || window.currentQuizSettings || {};
                }
            } catch(e) { console.error("Lỗi cập nhật data mới", e); }
        }

        const oldHistory = (quizProgress && Array.isArray(quizProgress.history)) ? quizProgress.history : [];
        const updatedTs = (quizProgress && quizProgress.quizUpdatedAt) || currentQuizServerUpdatedAt;
        const prevClass = (quizProgress && quizProgress.studentClass) || '';
        const prevSchool = (quizProgress && quizProgress.studentSchool) || '';
        const prevSbd = (quizProgress && quizProgress.studentSbd) || '';
        const prevPwdOk = Boolean(quizProgress && quizProgress.passwordVerified);

        quizProgress = { 
            history: oldHistory, 
            studentName: studentName, 
            studentClass: prevClass,
            studentSchool: prevSchool,
            studentSbd: prevSbd,
            passwordVerified: prevPwdOk,
            sessionId: window.currentExamSessionId || '',
            tabSwitchCount: 0,
            quizUpdatedAt: updatedTs,
            startedAt: Date.now(),
            timeLimit: currentTimeLimit,
            answers: {},
            flagged: {},
            practiceResults: {},
            practiceIndex: 0,
            practiceScore: 0,
            practiceOutOfLives: false,
            completed: false,
            paused: false
        };
        currentQuestionIndex = 0;
        practiceScore = 0;
        window.currentPracticeTF = {};
        flaggedQuestions = {};
        currentData = structuredClone(serverData); // KHÔI PHỤC DATA MỚI NHẤT TỪ SERVER
        
        if (isShuffleEnabled) {
            shuffleQuiz(true);
        }
        
        quizProgress.shuffledData = currentData;
        saveProgressToLocal();
        
        updateStudentNameDisplay(studentName);
        resetSubmissionReviewUI();
        document.body.classList.add('minimal-mode');
        document.body.classList.remove('quiz-completed');
        window.allowExamExitWithoutPrompt = false;
        toggleMobileNavSheet(false);
        
        switchMode(mode, false);
        const sideCol = document.getElementById('azotaSideExamCol');
        if (sideCol) sideCol.style.display = '';
        const mobileBar = document.getElementById('azotaMobileExamBar');
        if (mobileBar) {
            if ((mode === 'exam' || mode === 'practice') && window.innerWidth <= 960) {
                mobileBar.style.display = 'flex';
            } else {
                mobileBar.style.display = 'none';
            }
        }
        const mobileNextBtn = document.getElementById('mobileNextBtn');
        if (mobileNextBtn) {
            mobileNextBtn.style.display = 'inline-flex';
            mobileNextBtn.innerHTML = 'Câu tiếp <i class="ri-arrow-right-line"></i>';
        }
        updateNavProgressBadge();
        
        startTimer(currentTimeLimit);

        // 5. Kích hoạt lại toàn bộ hệ thống bảo mật phòng thi cho lượt mới
        requestExamFullscreenIfNeeded(mode);
        if (shouldActivateExamSecurity(mode)) {
            initExamAntiCheat();
            if (quizId) initExamSessionUnique(quizId);
        } else {
            destroyExamAntiCheat();
            destroyExamSessionUnique();
        }
        
        if (container && typeof container.scrollTo === 'function') container.scrollTo({ top: 0, behavior: 'smooth' });
        window.scrollTo({ top: 0, behavior: 'smooth' });
        
        sendPing();
    } finally {
        hideGlobalLoader();
    }
}

function reviewHistory() {
    document.getElementById('welcomeScreen').style.display = 'none';
    studentName = quizProgress.studentName;
    currentMode = 'exam'; 
    document.getElementById('modeSwitch').style.display = 'none';
    document.getElementById('studentHeader').style.display = 'block';
    updateStudentNameDisplay(studentName);
    document.body.classList.add('minimal-mode');
    if (document.documentElement.requestFullscreen) {
        document.documentElement.requestFullscreen().catch(err => console.log("Fullscreen error:", err));
    }
    
    renderData(); 
    submitExam(true); // Gọi chấm điểm nhưng truyền cờ isReview = true để không gửi server
}

let cloudSyncTimer = null;
window._pendingCloudSyncQuizId = null;
window._lastCloudSyncSnapshot = '';

function flushPendingCloudSync(useBeacon = false) {
    const targetQuizId = window._pendingCloudSyncQuizId;
    const latestToken = getLatestAuthToken();
    if (authRole !== 'student' || !latestToken || !targetQuizId || (quizProgress && quizProgress.completed)) {
        return;
    }
    let bodyStr = '';
    try {
        bodyStr = JSON.stringify({ student_token: latestToken, quiz_id: targetQuizId, progress_data: quizProgress });
    } catch (e) {
        return;
    }
    if (!bodyStr || bodyStr === window._lastCloudSyncSnapshot) {
        window._pendingCloudSyncQuizId = null;
        return;
    }
    window._lastCloudSyncSnapshot = bodyStr;
    window._pendingCloudSyncQuizId = null;

    const saveUrl = `${API_BASE_URL}/api/student/save_progress`;
    if (useBeacon && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
        try {
            const sent = navigator.sendBeacon(saveUrl, new Blob([bodyStr], { type: 'application/json' }));
            if (sent) return;
        } catch (e) {}
    }

    fetch(saveUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: bodyStr,
        keepalive: Boolean(useBeacon)
    }).catch(e => console.log("Lỗi đồng bộ cloud"));
}

if (!window._cloudSyncLifecycleBound && typeof document !== 'undefined' && typeof window !== 'undefined') {
    window._cloudSyncLifecycleBound = true;
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
            flushPendingCloudSync(true);
        }
    });
    window.addEventListener('pagehide', () => {
        flushPendingCloudSync(true);
    });
}

function debouncedSyncCloud(quizId) {
    if (authRole !== 'student' || !authToken || !quizId) return;
    window._pendingCloudSyncQuizId = quizId;
    if (cloudSyncTimer) clearTimeout(cloudSyncTimer);
    cloudSyncTimer = setTimeout(() => {
        flushPendingCloudSync(false);
    }, 35000); // Debounce 35 giây gom nhiều thao tác chọn đáp án thành 1 lần lưu lên Firestore
}

function syncProgressToCloudNow(quizId) {
    if (authRole !== 'student' || !authToken || !quizId) return;
    if (cloudSyncTimer) clearTimeout(cloudSyncTimer);
    window._pendingCloudSyncQuizId = quizId;
    flushPendingCloudSync(false);
}

async function saveProgressToLocal(syncCloud = true) {
    const quizId = getCurrentQuizId();
    if (quizId) {
        if (!quizProgress.quizUpdatedAt && currentQuizServerUpdatedAt) {
            quizProgress.quizUpdatedAt = currentQuizServerUpdatedAt;
        }
        localStorage.setItem(`quiz_progress_${quizId}`, JSON.stringify(quizProgress));
        
        // Chỉ đồng bộ ngầm lên Cloud Server khi có thay đổi đáp án thực tế (syncCloud = true)
        // Tuyệt đối KHÔNG đồng bộ Cloud theo nhịp đếm giây đồng hồ để tránh đốt Quota Firestore
        if (syncCloud && authRole === 'student' && authToken && !quizProgress.completed) {
            debouncedSyncCloud(quizId);
        }
    }
}

function joinQuizByCode(preferredInputId) {
    let input = preferredInputId ? document.getElementById(preferredInputId) : null;
    if (!input) {
        const dashEl = document.getElementById('studentDashboard');
        const dashInput = document.getElementById('joinQuizCode');
        const heroInput = document.getElementById('heroQuizCodeInput');
        if (dashInput && dashEl && dashEl.style.display !== 'none' && dashInput.value.trim()) {
            input = dashInput;
        } else if (heroInput && heroInput.value.trim()) {
            input = heroInput;
        } else if (dashInput && dashEl && dashEl.style.display !== 'none') {
            input = dashInput;
        } else {
            input = heroInput || dashInput;
        }
    }
    if (!input) return;
    const val = input.value.trim();
    if (!val) {
        input.focus();
        if (typeof showToast === 'function') {
            showToast("Vui lòng nhập mã đề thi hoặc dán đường liên kết phòng thi.", "warning");
        } else {
            alert("Vui lòng nhập mã đề thi hoặc dán đường liên kết phòng thi.");
        }
        return;
    }
    let quizId = val;
    try {
        if (val.startsWith('http://') || val.startsWith('https://')) {
            const parsed = new URL(val);
            quizId = parsed.searchParams.get('quiz_id') || parsed.searchParams.get('id') || parsed.pathname.split('/').filter(Boolean).pop() || val;
        } else if (val.includes('?id=')) {
            quizId = val.split('?id=')[1].split('&')[0].split('#')[0];
        } else if (val.includes('?quiz_id=')) {
            quizId = val.split('?quiz_id=')[1].split('&')[0].split('#')[0];
        } else if (val.includes('/thi/')) {
            quizId = val.split('/thi/').pop().split('/')[0].split('?')[0].split('#')[0];
        } else if (val.includes('/quiz/')) {
            quizId = val.split('/quiz/').pop().split('/')[0].split('?')[0].split('#')[0];
        } else if (val.includes('/')) {
            quizId = val.substring(val.lastIndexOf('/') + 1).split('?')[0].split('#')[0];
        }
    } catch (e) {}
    window.location.href = '/thi/' + encodeURIComponent(quizId.trim());
}

function toggleTrashView() {
    isShowingTrash = !isShowingTrash;
    document.getElementById('btnToggleTrash').innerText = isShowingTrash ? "Quay lại danh sách" : "Xem thùng rác";
    loadTeacherQuizzes();
}

let teacherQuizViewMode = 'grid';
try {
    const savedMode = localStorage.getItem('teacher_quiz_view_mode');
    if (savedMode === 'list' || savedMode === 'grid') teacherQuizViewMode = savedMode;
} catch (e) {}
let activeTeacherMenuQuizId = null;
let activeTeacherMenuTrigger = null;
let teacherQuizMenuListenersBound = false;

function syncTeacherViewModeButtons() {
    const btnGrid = document.getElementById('btnTeacherViewGrid');
    const btnList = document.getElementById('btnTeacherViewList');
    if (btnGrid) {
        const isGrid = teacherQuizViewMode === 'grid';
        btnGrid.classList.toggle('active', isGrid);
        btnGrid.setAttribute('aria-pressed', isGrid ? 'true' : 'false');
    }
    if (btnList) {
        const isList = teacherQuizViewMode === 'list';
        btnList.classList.toggle('active', isList);
        btnList.setAttribute('aria-pressed', isList ? 'true' : 'false');
    }
}

window.setTeacherViewMode = function(mode) {
    teacherQuizViewMode = mode === 'list' ? 'list' : 'grid';
    try { localStorage.setItem('teacher_quiz_view_mode', teacherQuizViewMode); } catch (e) {}
    closeTeacherQuizMenu();
    syncTeacherViewModeButtons();
    renderFilteredQuizzes();
};

function getEffectiveTeacherViewMode() {
    if (window.innerWidth <= 768) return 'grid';
    return teacherQuizViewMode === 'list' ? 'list' : 'grid';
}

function formatTeacherQuizDate(dateVal) {
    if (!dateVal) return '';
    try {
        const d = new Date(dateVal);
        if (isNaN(d.getTime())) return '';
        const pad = (n) => String(n).padStart(2, '0');
        return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    } catch (e) {
        return '';
    }
}

function ensureTeacherQuizMenuElement() {
    let menu = document.getElementById('teacherQuizActionMenu');
    if (!menu) {
        menu = document.createElement('div');
        menu.id = 'teacherQuizActionMenu';
        menu.className = 'td-action-menu';
        menu.setAttribute('role', 'menu');
        menu.style.display = 'none';
        document.body.appendChild(menu);
    }
    if (!teacherQuizMenuListenersBound) {
        teacherQuizMenuListenersBound = true;
        document.addEventListener('click', (ev) => {
            if (!activeTeacherMenuQuizId) return;
            const m = document.getElementById('teacherQuizActionMenu');
            if (m && m.contains(ev.target)) return;
            if (activeTeacherMenuTrigger && activeTeacherMenuTrigger.contains(ev.target)) return;
            closeTeacherQuizMenu();
        });
        document.addEventListener('keydown', (ev) => {
            if (ev.key === 'Escape' && activeTeacherMenuQuizId) {
                closeTeacherQuizMenu();
            }
        });
        window.addEventListener('scroll', () => {
            if (activeTeacherMenuQuizId) closeTeacherQuizMenu();
        }, { passive: true });
        window.addEventListener('resize', () => {
            if (activeTeacherMenuQuizId) closeTeacherQuizMenu();
            const dash = document.getElementById('teacherDashboard');
            if (dash && dash.style.display !== 'none') {
                const gridEl = document.getElementById('teacherQuizGrid');
                const listEl = document.getElementById('teacherQuizList');
                const mode = getEffectiveTeacherViewMode();
                if (gridEl && listEl) {
                    const showingList = listEl.style.display !== 'none';
                    if ((mode === 'list') !== showingList) {
                        renderFilteredQuizzes();
                    }
                }
            }
        });
    }
    return menu;
}

window.closeTeacherQuizMenu = function() {
    const menu = document.getElementById('teacherQuizActionMenu');
    if (menu) {
        menu.style.display = 'none';
        menu.replaceChildren();
    }
    if (activeTeacherMenuTrigger) {
        activeTeacherMenuTrigger.setAttribute('aria-expanded', 'false');
    }
    activeTeacherMenuQuizId = null;
    activeTeacherMenuTrigger = null;
};

window.toggleTeacherQuizMenu = function(event, quizId) {
    if (event) {
        event.stopPropagation();
        event.preventDefault();
    }
    const trigger = event ? event.currentTarget : null;
    if (activeTeacherMenuQuizId === quizId) {
        closeTeacherQuizMenu();
        return;
    }
    const quiz = (rawTeacherQuizzes || []).find(item => item && item.id === quizId);
    if (!quiz) return;

    closeTeacherQuizMenu();
    const menu = ensureTeacherQuizMenuElement();
    const isPublished = quiz.status === 'published';
    const toggleAction = isPublished ? 'unpublished' : 'published';
    const toggleLabel = isPublished ? 'Khóa đề thi' : 'Mở lại đề thi';
    const toggleIcon = isPublished ? 'ri-lock-line' : 'ri-lock-unlock-line';

    menu.innerHTML = `
        <button type="button" class="td-menu-item" role="menuitem" data-action="edit">
            <i class="ri-edit-line"></i><span>Sửa câu hỏi (Studio)</span>
        </button>
        <button type="button" class="td-menu-item" role="menuitem" data-action="publish">
            <i class="ri-settings-4-line"></i><span>Cài đặt xuất bản</span>
        </button>
        <button type="button" class="td-menu-item" role="menuitem" data-action="copy-code">
            <i class="ri-barcode-line"></i><span>Sao chép mã đề</span>
        </button>
        <button type="button" class="td-menu-item" role="menuitem" data-action="word">
            <i class="ri-file-word-2-line"></i><span>Tải file Word (.docx)</span>
        </button>
        <button type="button" class="td-menu-item" role="menuitem" data-action="toggle">
            <i class="${toggleIcon}"></i><span>${toggleLabel}</span>
        </button>
        <div class="td-menu-divider" role="separator"></div>
        <button type="button" class="td-menu-item is-danger" role="menuitem" data-action="trash">
            <i class="ri-delete-bin-line"></i><span>Chuyển vào thùng rác</span>
        </button>
    `;

    menu.querySelectorAll('.td-menu-item').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const action = btn.getAttribute('data-action');
            closeTeacherQuizMenu();
            if (action === 'edit') editQuiz(quiz.id);
            else if (action === 'publish') editPublishSettings(quiz.id);
            else if (action === 'copy-code') copyQuizCode(quiz.id);
            else if (action === 'word') exportQuizDocx(quiz.id, quiz.title || '');
            else if (action === 'toggle') toggleQuizStatus(quiz.id, toggleAction);
            else if (action === 'trash') handleQuizAction(quiz.id, 'trash');
        });
    });

    menu.style.visibility = 'hidden';
    menu.style.display = 'block';

    if (trigger) {
        const rect = trigger.getBoundingClientRect();
        const menuWidth = menu.offsetWidth || 212;
        const menuHeight = menu.offsetHeight || 248;
        let left = rect.right - menuWidth;
        if (left < 12) left = 12;
        if (left + menuWidth > window.innerWidth - 12) {
            left = Math.max(12, window.innerWidth - menuWidth - 12);
        }
        const spaceBelow = window.innerHeight - rect.bottom;
        let top = rect.bottom + 6;
        if (spaceBelow < menuHeight + 16 && rect.top > menuHeight + 16) {
            top = rect.top - menuHeight - 6;
        }
        menu.style.left = `${Math.round(left)}px`;
        menu.style.top = `${Math.round(top)}px`;
        trigger.setAttribute('aria-expanded', 'true');
    }

    menu.style.visibility = 'visible';
    activeTeacherMenuQuizId = quizId;
    activeTeacherMenuTrigger = trigger;
};

const selectedTeacherQuizIds = new Set();
let lastFilteredTeacherQuizIds = [];
let lastSelectedTeacherQuizAnchor = null;

function pruneSelectedTeacherQuizIds() {
    const validIds = new Set((rawTeacherQuizzes || []).map(q => q && q.id).filter(Boolean));
    for (const id of Array.from(selectedTeacherQuizIds)) {
        if (!validIds.has(id)) selectedTeacherQuizIds.delete(id);
    }
    if (lastSelectedTeacherQuizAnchor && !validIds.has(lastSelectedTeacherQuizAnchor)) {
        lastSelectedTeacherQuizAnchor = null;
    }
}

function updateTeacherSelectionUI() {
    pruneSelectedTeacherQuizIds();

    document.querySelectorAll('#teacherQuizGrid .azota-quiz-card').forEach(card => {
        const qid = card.getAttribute('data-quiz-id');
        if (!qid) return;
        const selected = selectedTeacherQuizIds.has(qid);
        card.classList.toggle('is-selected', selected);
        const cb = card.querySelector('.td-quiz-select-cb');
        if (cb) cb.checked = selected;
    });

    document.querySelectorAll('#teacherQuizList tbody tr[data-quiz-id]').forEach(row => {
        const qid = row.getAttribute('data-quiz-id');
        if (!qid) return;
        const selected = selectedTeacherQuizIds.has(qid);
        row.classList.toggle('is-selected', selected);
        const cb = row.querySelector('.td-quiz-select-cb');
        if (cb) cb.checked = selected;
    });

    const visibleIds = lastFilteredTeacherQuizIds || [];
    const visibleSelectedCount = visibleIds.filter(id => selectedTeacherQuizIds.has(id)).length;
    const allVisibleSelected = visibleIds.length > 0 && visibleSelectedCount === visibleIds.length;
    const someVisibleSelected = visibleSelectedCount > 0 && visibleSelectedCount < visibleIds.length;

    ['teacherToolbarSelectAll', 'teacherSelectAllVisible', 'teacherSelectAllTableCheckbox'].forEach(elId => {
        const cb = document.getElementById(elId);
        if (cb) {
            cb.checked = allVisibleSelected;
            cb.indeterminate = someVisibleSelected;
            cb.disabled = visibleIds.length === 0;
        }
    });

    const toolbarSelectAllWrap = document.getElementById('teacherToolbarSelectAllWrap');
    if (toolbarSelectAllWrap) {
        toolbarSelectAllWrap.classList.toggle('is-active', visibleSelectedCount > 0);
        toolbarSelectAllWrap.classList.toggle('is-disabled', visibleIds.length === 0);
    }

    const bar = document.getElementById('teacherBulkActionBar');
    const countEl = document.getElementById('teacherSelectedCount');
    if (countEl) countEl.textContent = String(selectedTeacherQuizIds.size);

    if (bar) {
        if (selectedTeacherQuizIds.size > 0) {
            bar.style.display = 'flex';
        } else {
            bar.style.display = 'none';
        }
    }

    const isTrashTab = activeQuizFilter === 'trashed';
    const btnPublish = document.getElementById('btnBulkPublish');
    const btnUnpublish = document.getElementById('btnBulkUnpublish');
    const btnRestore = document.getElementById('btnBulkRestore');
    const btnTrash = document.getElementById('btnBulkTrash');
    const btnPermanent = document.getElementById('btnBulkPermanent');

    if (btnPublish) btnPublish.style.display = (!isTrashTab && activeQuizFilter !== 'published') ? 'inline-flex' : 'none';
    if (btnUnpublish) btnUnpublish.style.display = (!isTrashTab && activeQuizFilter !== 'unpublished') ? 'inline-flex' : 'none';
    if (btnRestore) btnRestore.style.display = isTrashTab ? 'inline-flex' : 'none';
    if (btnTrash) btnTrash.style.display = !isTrashTab ? 'inline-flex' : 'none';
    if (btnPermanent) btnPermanent.style.display = 'inline-flex';
}

window.toggleTeacherQuizSelection = function(quizId, event) {
    if (event) event.stopPropagation();
    if (!quizId) return;

    const checked = (event && event.target && typeof event.target.checked === 'boolean')
        ? event.target.checked
        : !selectedTeacherQuizIds.has(quizId);

    const isShift = !!(event && event.shiftKey);
    if (isShift && lastSelectedTeacherQuizAnchor && lastFilteredTeacherQuizIds.includes(lastSelectedTeacherQuizAnchor) && lastFilteredTeacherQuizIds.includes(quizId)) {
        const start = lastFilteredTeacherQuizIds.indexOf(lastSelectedTeacherQuizAnchor);
        const end = lastFilteredTeacherQuizIds.indexOf(quizId);
        const [from, to] = start <= end ? [start, end] : [end, start];
        for (let i = from; i <= to; i++) {
            const id = lastFilteredTeacherQuizIds[i];
            if (checked) selectedTeacherQuizIds.add(id);
            else selectedTeacherQuizIds.delete(id);
        }
    } else {
        if (checked) selectedTeacherQuizIds.add(quizId);
        else selectedTeacherQuizIds.delete(quizId);
    }

    lastSelectedTeacherQuizAnchor = quizId;
    updateTeacherSelectionUI();
};

window.toggleSelectAllVisibleQuizzes = function(checked) {
    (lastFilteredTeacherQuizIds || []).forEach(id => {
        if (checked) selectedTeacherQuizIds.add(id);
        else selectedTeacherQuizIds.delete(id);
    });
    lastSelectedTeacherQuizAnchor = null;
    updateTeacherSelectionUI();
};

window.clearTeacherQuizSelection = function() {
    selectedTeacherQuizIds.clear();
    lastSelectedTeacherQuizAnchor = null;
    updateTeacherSelectionUI();
};

window.executeBulkQuizAction = async function(action) {
    const ids = Array.from(selectedTeacherQuizIds);
    if (ids.length === 0) return;

    const count = ids.length;
    let confirmMsg = '';
    let loaderTitle = 'Đang xử lý hàng loạt...';
    let successLabel = 'cập nhật';

    if (action === 'trash') {
        confirmMsg = `Bạn có chắc chắn muốn đưa ${count} đề thi đã chọn vào thùng rác?`;
        loaderTitle = `Đang đưa ${count} đề thi vào thùng rác...`;
        successLabel = 'đưa vào thùng rác';
    } else if (action === 'restore') {
        confirmMsg = `Bạn muốn khôi phục ${count} đề thi đã chọn (sẽ chuyển về trạng thái khóa)?`;
        loaderTitle = `Đang khôi phục ${count} đề thi...`;
        successLabel = 'khôi phục';
    } else if (action === 'permanent') {
        confirmMsg = `Bạn có chắc chắn muốn xóa vĩnh viễn ${count} đề thi đã chọn không? Toàn bộ câu hỏi, hình ảnh và bài nộp học sinh liên quan sẽ bị xóa và không thể khôi phục.`;
        loaderTitle = `Đang xóa vĩnh viễn ${count} đề thi...`;
        successLabel = 'xóa vĩnh viễn';
    } else if (action === 'publish') {
        confirmMsg = `Bạn muốn mở lại ${count} đề thi đã chọn cho học sinh làm bài?`;
        loaderTitle = `Đang mở ${count} đề thi...`;
        successLabel = 'mở';
    } else if (action === 'unpublish') {
        confirmMsg = `Bạn muốn tạm khóa ${count} đề thi đã chọn?`;
        loaderTitle = `Đang khóa ${count} đề thi...`;
        successLabel = 'khóa';
    } else {
        return;
    }

    if (!confirm(confirmMsg)) return;

    closeTeacherQuizMenu();
    showGlobalLoader({
        title: loaderTitle,
        subtitle: 'Hệ thống đang lưu thay đổi vào cơ sở dữ liệu...'
    });

    try {
        await ensureFreshAuthToken();
        const sendBulk = async () => fetch(`${API_BASE_URL}/api/teacher/quiz_bulk_action`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                teacher_token: authToken,
                quiz_ids: ids,
                action: action
            })
        });

        let res = await sendBulk();
        if ((res.status === 401 || res.status === 403) && typeof tryRefreshAuthToken === 'function') {
            const refreshed = await tryRefreshAuthToken();
            if (refreshed && getLatestAuthToken()) {
                res = await sendBulk();
            }
        }

        let processedCount = 0;
        let failedCount = 0;

        if (res.status === 404 || res.status === 405) {
            for (const qid of ids) {
                try {
                    let singleRes;
                    if (action === 'publish' || action === 'unpublish') {
                        const targetStatus = action === 'publish' ? 'published' : 'unpublished';
                        singleRes = await fetch(`${API_BASE_URL}/api/teacher/toggle_publish`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ teacher_token: authToken, quiz_id: qid, status: targetStatus })
                        });
                    } else {
                        singleRes = await fetch(`${API_BASE_URL}/api/teacher/quiz_action`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ teacher_token: authToken, quiz_id: qid, action: action })
                        });
                    }
                    const singleData = (await safeReadJsonResponse(singleRes)) || {};
                    if (singleRes.ok && singleData.status === 'success') processedCount++;
                    else failedCount++;
                } catch (e) {
                    failedCount++;
                }
            }
        } else {
            const data = (await safeReadJsonResponse(res)) || {};
            if (!res.ok || data.status !== 'success') {
                hideGlobalLoader();
                showToast(`Lỗi: ${data.detail || data.message || 'Thao tác hàng loạt không thành công'}`, 'error');
                return;
            }
            processedCount = Number(data.processed_count || 0);
            failedCount = Array.isArray(data.failed) ? data.failed.length : 0;
        }

        hideGlobalLoader();
        selectedTeacherQuizIds.clear();
        lastSelectedTeacherQuizAnchor = null;

        if (failedCount > 0 && processedCount > 0) {
            showToast(`Đã ${successLabel} ${processedCount} đề thi, ${failedCount} đề không thể xử lý`, 'warning');
        } else if (failedCount > 0 && processedCount === 0) {
            showToast(`Không thể ${successLabel} ${failedCount} đề thi đã chọn`, 'error');
        } else {
            showToast(`Đã ${successLabel} ${processedCount} đề thi thành công`, 'success');
        }

        loadTeacherQuizzes();
    } catch (err) {
        hideGlobalLoader();
        showToast(`Lỗi kết nối máy chủ: ${err.message || 'Không thể gửi yêu cầu'}`, 'error');
    }
};

function setQuizFilter(filter) {
    activeQuizFilter = filter;
    closeTeacherQuizMenu();
    selectedTeacherQuizIds.clear();
    lastSelectedTeacherQuizAnchor = null;
    document.querySelectorAll('#teacherDashboard .azota-tab-btn').forEach(btn => {
        if (btn.getAttribute('data-filter') === filter) btn.classList.add('active');
        else btn.classList.remove('active');
    });
    renderFilteredQuizzes();
}

function filterTeacherQuizzes() {
    closeTeacherQuizMenu();
    renderFilteredQuizzes();
}

function renderFilteredQuizzes() {
    const grid = document.getElementById('teacherQuizGrid');
    const listWrap = document.getElementById('teacherQuizList');
    if (!grid) return;

    closeTeacherQuizMenu();
    syncTeacherViewModeButtons();

    const searchVal = (document.getElementById('quizSearchInput')?.value || '').toLowerCase().trim();

    let filtered = rawTeacherQuizzes.filter(q => {
        // Status filter
        if (activeQuizFilter === 'published' && q.status !== 'published') return false;
        if (activeQuizFilter === 'unpublished' && q.status !== 'unpublished') return false;
        if (activeQuizFilter === 'trashed' && q.status !== 'trashed') return false;
        if (activeQuizFilter === 'all' && q.status === 'trashed') return false;

        // Keyword search filter
        if (searchVal) {
            const titleMatch = (q.title || '').toLowerCase().includes(searchVal);
            const idMatch = (q.id || '').toLowerCase().includes(searchVal);
            if (!titleMatch && !idMatch) return false;
        }
        return true;
    });

    lastFilteredTeacherQuizIds = filtered.map(q => q.id).filter(Boolean);

    const effectiveMode = getEffectiveTeacherViewMode();

    if (filtered.length === 0) {
        const emptyHtml = `
            <div class="td-empty-state">
                <i class="ri-inbox-line"></i>
                <div class="td-empty-title">Không tìm thấy đề thi phù hợp</div>
                <p class="td-empty-desc">Hãy thử tìm từ khóa khác hoặc bấm tạo đề mới</p>
            </div>
        `;
        if (effectiveMode === 'list' && listWrap) {
            grid.style.display = 'none';
            listWrap.style.display = 'block';
            listWrap.innerHTML = emptyHtml;
        } else {
            if (listWrap) listWrap.style.display = 'none';
            grid.style.display = 'grid';
            grid.innerHTML = emptyHtml;
        }
        updateTeacherSelectionUI();
        return;
    }

    // Cơ chế sắp xếp: mặc định sắp xếp theo ngày sửa đổi / xuất bản mới nhất lên đầu
    const sortMode = document.getElementById('quizSortSelect')?.value || 'updated_desc';
    filtered.sort((a, b) => {
        if (sortMode === 'title_asc') {
            return (a.title || '').localeCompare(b.title || '', 'vi');
        }
        if (sortMode === 'title_desc') {
            return (b.title || '').localeCompare(a.title || '', 'vi');
        }
        if (sortMode === 'created_desc') {
            const timeA = new Date(a.created_at || a.updated_at || 0).getTime() || 0;
            const timeB = new Date(b.created_at || b.updated_at || 0).getTime() || 0;
            return timeB - timeA;
        }
        if (sortMode === 'subs_desc') {
            const subsA = a.total_submissions || a.submission_count || 0;
            const subsB = b.total_submissions || b.submission_count || 0;
            return subsB - subsA;
        }
        const timeA = new Date(a.updated_at || a.created_at || 0).getTime() || 0;
        const timeB = new Date(b.updated_at || b.created_at || 0).getTime() || 0;
        return timeB - timeA;
    });

    lastFilteredTeacherQuizIds = filtered.map(q => q.id).filter(Boolean);

    if (effectiveMode === 'list' && listWrap) {
        grid.style.display = 'none';
        listWrap.style.display = 'block';

        const rowsHtml = filtered.map(q => {
            const safeId = escapeHtml(q.id || '');
            const safeTitle = escapeHtml(q.title || 'Đề thi chưa có tên');
            const isSelected = selectedTeacherQuizIds.has(q.id);
            const isTrashed = q.status === 'trashed';
            const isPublished = q.status === 'published';
            const statusHtml = isPublished
                ? '<span class="td-status-indicator is-open"><span class="td-dot td-dot-open"></span>Đang mở</span>'
                : (isTrashed
                    ? '<span class="td-status-indicator is-trashed"><span class="td-dot td-dot-danger"></span>Đã xóa</span>'
                    : '<span class="td-status-indicator is-closed"><span class="td-dot td-dot-muted"></span>Đã khóa</span>');
            const modeText = q.mode === 'exam' ? 'Thi thử' : 'Luyện tập';
            const timeText = q.time_limit ? `${q.time_limit} phút` : 'Tự do';
            const subsCount = q.total_submissions ?? q.submission_count ?? 0;
            const dateText = formatTeacherQuizDate(q.updated_at || q.created_at) || '--';

            const actionsHtml = isTrashed
                ? `
                    <div class="td-table-actions">
                        <button type="button" class="td-btn-card-ghost" onclick="handleQuizAction('${q.id}', 'restore')">
                            <i class="ri-refresh-line"></i> Khôi phục
                        </button>
                        <button type="button" class="td-btn-card-ghost td-btn-card-danger" onclick="handleQuizAction('${q.id}', 'permanent')">
                            <i class="ri-delete-bin-7-line"></i> Xóa hẳn
                        </button>
                    </div>
                `
                : `
                    <div class="td-table-actions">
                        <button type="button" class="td-btn-card-ghost" onclick="copyQuizLink('${q.id}', '', this)" title="Sao chép link làm bài">
                            <i class="ri-link"></i> Sao chép link
                        </button>
                        <button type="button" class="td-btn-card-ghost" onclick="openQuizStats('${q.id}')" title="Xem thống kê điểm thi">
                            Thống kê
                        </button>
                        <button type="button" class="td-btn-card-more" aria-haspopup="menu" aria-expanded="false" aria-label="Thêm thao tác" onclick="toggleTeacherQuizMenu(event, '${q.id}')">
                            <i class="ri-more-2-fill"></i>
                        </button>
                    </div>
                `;

            return `
                <tr id="row_${safeId}" data-quiz-id="${safeId}" class="${isSelected ? 'is-selected' : ''}">
                    <td class="td-col-check">
                        <label class="td-card-select-wrap" onclick="event.stopPropagation()">
                            <input type="checkbox" class="td-checkbox td-quiz-select-cb" ${isSelected ? 'checked' : ''} aria-label="Chọn đề thi ${safeTitle}" onclick="toggleTeacherQuizSelection('${q.id}', event)">
                        </label>
                    </td>
                    <td>
                        <div class="td-table-title-cell">
                            <span class="td-table-quiz-title" title="${safeTitle}">${safeTitle}</span>
                            <button type="button" class="td-code-btn" onclick="copyQuizCode('${q.id}')" title="Nhấn để sao chép mã đề">${safeId}</button>
                        </div>
                    </td>
                    <td>${statusHtml}</td>
                    <td class="td-muted-cell">${q.question_count || 0} câu · ${timeText} · ${modeText}</td>
                    <td class="td-col-right"><span class="quiz-meta-count" id="subs_count_list_${safeId}">${subsCount}</span></td>
                    <td class="td-muted-cell">${dateText}</td>
                    <td class="td-col-right">${actionsHtml}</td>
                </tr>
            `;
        }).join('');

        listWrap.innerHTML = `
            <table class="td-quiz-table">
                <thead>
                    <tr>
                        <th class="td-col-check">
                            <input type="checkbox" id="teacherSelectAllTableCheckbox" class="td-checkbox" aria-label="Chọn tất cả đề thi đang hiển thị" onchange="toggleSelectAllVisibleQuizzes(this.checked)">
                        </th>
                        <th>Đề thi</th>
                        <th>Trạng thái</th>
                        <th>Cấu trúc</th>
                        <th class="td-col-right">Lượt làm</th>
                        <th>Cập nhật</th>
                        <th class="td-col-right">Thao tác</th>
                    </tr>
                </thead>
                <tbody>${rowsHtml}</tbody>
            </table>
        `;
        updateTeacherSelectionUI();
        return;
    }

    if (listWrap) listWrap.style.display = 'none';
    grid.style.display = 'grid';

    let cardsHtml = "";
    filtered.forEach(q => {
        const safeId = escapeHtml(q.id || '');
        const safeTitle = escapeHtml(q.title || 'Đề thi chưa có tên');
        const isSelected = selectedTeacherQuizIds.has(q.id);
        const isTrashed = (q.status === 'trashed');
        const isPublished = (q.status === 'published');
        const statusHtml = isPublished
            ? '<span class="td-status-indicator is-open"><span class="td-dot td-dot-open"></span>Đang mở</span>'
            : (isTrashed
                ? '<span class="td-status-indicator is-trashed"><span class="td-dot td-dot-danger"></span>Đã xóa</span>'
                : '<span class="td-status-indicator is-closed"><span class="td-dot td-dot-muted"></span>Đã khóa</span>');

        const modeText = q.mode === 'exam' ? 'Thi thử' : 'Luyện tập';
        const timeText = q.time_limit ? `${q.time_limit} phút` : 'Tự do';
        const subsCount = q.total_submissions ?? q.submission_count ?? 0;
        const dateText = formatTeacherQuizDate(q.updated_at || q.created_at);

        let actionButtons = "";
        if (isTrashed) {
            actionButtons = `
                <div class="td-card-actions">
                    <button type="button" class="td-btn-card-ghost" style="flex: 1;" onclick="handleQuizAction('${q.id}', 'restore')">
                        <i class="ri-refresh-line"></i> Khôi phục
                    </button>
                    <button type="button" class="td-btn-card-ghost td-btn-card-danger" style="flex: 1;" onclick="handleQuizAction('${q.id}', 'permanent')">
                        <i class="ri-delete-bin-7-line"></i> Xóa vĩnh viễn
                    </button>
                </div>
            `;
        } else {
            actionButtons = `
                <div class="td-card-actions">
                    <button type="button" class="td-btn-card-primary" onclick="copyQuizLink('${q.id}', '', this)">
                        <i class="ri-link"></i> <span>Sao chép link</span>
                    </button>
                    <button type="button" class="td-btn-card-ghost" onclick="openQuizStats('${q.id}')" title="Thống kê điểm thi &amp; chi tiết bài làm">
                        Thống kê
                    </button>
                    <button type="button" class="td-btn-card-more" aria-haspopup="menu" aria-expanded="false" aria-label="Thêm thao tác" title="Thêm thao tác" onclick="toggleTeacherQuizMenu(event, '${q.id}')">
                        <i class="ri-more-2-fill"></i>
                    </button>
                </div>
            `;
        }

        cardsHtml += `
            <div class="azota-quiz-card ${isSelected ? 'is-selected' : ''}" id="card_${safeId}" data-quiz-id="${safeId}">
                <div>
                    <div class="quiz-card-head">
                        <div class="td-card-head-left">
                            <label class="td-card-select-wrap" onclick="event.stopPropagation()" title="Chọn đề thi">
                                <input type="checkbox" class="td-checkbox td-quiz-select-cb" ${isSelected ? 'checked' : ''} aria-label="Chọn đề thi ${safeTitle}" onclick="toggleTeacherQuizSelection('${q.id}', event)">
                            </label>
                            <button type="button" class="td-code-btn" onclick="copyQuizCode('${q.id}')" title="Nhấn để sao chép mã đề">${safeId}</button>
                        </div>
                        ${statusHtml}
                    </div>
                    <h3 class="quiz-card-title" title="${safeTitle}">${safeTitle}</h3>
                    <div class="quiz-card-meta">
                        <span class="quiz-meta-item">${modeText}</span>
                        <span class="quiz-meta-item">${q.question_count || 0} câu</span>
                        <span class="quiz-meta-item">${timeText}</span>
                        <span class="quiz-meta-item" title="Tổng số lượt làm bài"><span class="quiz-meta-count" id="subs_count_${safeId}">${subsCount}</span>&nbsp;lượt làm</span>
                        ${dateText ? `<span class="quiz-meta-item" title="Ngày cập nhật">${dateText}</span>` : ''}
                    </div>
                </div>
                ${actionButtons}
            </div>
        `;
    });

    grid.innerHTML = cardsHtml;
    updateTeacherSelectionUI();
}

// ========================================================
// STUDENT LEARNING & EXAM HISTORY MODULE
// ========================================================
let rawStudentHistory = [];
let studentHistoryFilter = 'all';
let studentHistoryHasMore = false;
let studentHistoryTotal = 0;
let isLoadingMoreStudentHistory = false;
let currentHistReviewDetail = null;
let currentHistReviewFilter = 'all';

async function syncLocalCompletedQuizzesToCloud() {
    if (!authToken || authRole !== 'student') return;
    const itemsToSync = [];
    const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
    const nowMs = Date.now();

    try {
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key && key.startsWith('quiz_progress_')) {
                const raw = localStorage.getItem(key);
                if (raw) {
                    const prog = JSON.parse(raw);
                    const qid = key.replace('quiz_progress_', '');
                    if (prog.history && Array.isArray(prog.history) && prog.history.length > 0) {
                        prog.history.forEach(h => {
                            const itemTime = parseStudentHistoryTime({ submitted_at: h.date });
                            // Bỏ qua các bài thi cũ hơn 30 ngày để đồng bộ chuẩn với quy định tự động xóa
                            if (itemTime > 0 && (nowMs - itemTime) > THIRTY_DAYS_MS) {
                                return;
                            }
                            itemsToSync.push({
                                quiz_id: qid,
                                quiz_title: prog.title || `Đề thi #${qid}`,
                                score: parseFloat(h.score || 0),
                                total_questions: parseInt(h.total || 10),
                                time_elapsed: parseInt(h.timeElapsed || 0),
                                submitted_at: h.date || '',
                                answers: prog.answers || {}
                            });
                        });
                    } else if (prog.completed) {
                        const itemTime = parseStudentHistoryTime({ submitted_at: prog.updatedAt });
                        if (itemTime > 0 && (nowMs - itemTime) > THIRTY_DAYS_MS) {
                            continue;
                        }
                        itemsToSync.push({
                            quiz_id: qid,
                            quiz_title: prog.title || `Đề thi #${qid}`,
                            score: parseFloat(prog.score || 0),
                            total_questions: parseInt(prog.totalQuestions || 10),
                            time_elapsed: parseInt(prog.timeElapsed || 0),
                            submitted_at: prog.updatedAt || '',
                            answers: prog.answers || {}
                        });
                    }
                }
            }
        }
    } catch(e) {}

    if (itemsToSync.length > 0) {
        try {
            await fetch(`${API_BASE_URL}/api/student/sync_history`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    student_token: authToken,
                    history_items: itemsToSync
                })
            });
        } catch(err) {
            console.warn("Lỗi đồng bộ lịch sử cũ:", err);
        }
    }
}

let currentStudentTab = 'history';
let pendingExamQuizId = null;

function updateStudentProfileUI() {
    if (!authToken || authRole !== 'student') return;

    const sName = authName || localStorage.getItem('auth_name') || 'Học sinh';
    const sClass = authClass || localStorage.getItem('auth_class') || '';
    const sSchool = localStorage.getItem('auth_school') || '';
    const sPhone = localStorage.getItem('auth_phone') || '';
    const sEmail = localStorage.getItem('auth_email') || '';

    // Header greeting & avatar
    const greetingEl = document.getElementById('studentGreetingName');
    if (greetingEl) greetingEl.innerText = sName;

    const avatarEl = document.getElementById('studentHeroAvatar');
    if (avatarEl) avatarEl.innerText = sName.charAt(0).toUpperCase();

    // Chips
    const schoolEl = document.getElementById('studentDisplaySchool');
    if (schoolEl) schoolEl.innerText = sSchool || 'Chưa cập nhật trường';

    const classEl = document.getElementById('studentDisplayClass');
    if (classEl) classEl.innerText = sClass || 'Chưa cập nhật lớp';

    const phoneEl = document.getElementById('studentDisplayPhone');
    if (phoneEl) phoneEl.innerText = sPhone || 'Chưa cập nhật SĐT';

    const emailEl = document.getElementById('studentDisplayEmail');
    if (emailEl) emailEl.innerText = sEmail || (sName ? `${sName.toLowerCase().replace(/[^a-z0-9]/g, '')}@hocnhanhtn.vn` : 'hocsinh@hocnhanhtn.vn');

    // Account tab details
    const accName = document.getElementById('accValName');
    if (accName) accName.innerText = sName;

    const accClass = document.getElementById('accValClass');
    if (accClass) accClass.innerText = sClass || 'Chưa cập nhật';

    const accSchool = document.getElementById('accValSchool');
    if (accSchool) accSchool.innerText = sSchool || 'Chưa cập nhật';

    const accPhone = document.getElementById('accValPhone');
    if (accPhone) accPhone.innerText = sPhone || 'Chưa cập nhật';

    const accEmail = document.getElementById('accValEmail');
    if (accEmail) accEmail.innerText = sEmail || 'hocsinh@hocnhanhtn.vn';

    // Đồng bộ thông tin từ server nếu chưa từng fetch
    if (!window._hasFetchedStudentProfile && authToken) {
        window._hasFetchedStudentProfile = true;
        fetchStudentProfileFromApi();
    }
}
window.updateStudentProfileUI = updateStudentProfileUI;

async function fetchStudentProfileFromApi() {
    const latestToken = await ensureFreshAuthToken();
    if (!latestToken) return;
    try {
        const callMe = () => fetch(`${API_BASE_URL}/api/auth/me?token=${encodeURIComponent(authToken)}`, {
            headers: { 'Authorization': `Bearer ${authToken}` }
        });
        let res = await callMe();
        if (res.status === 401 && typeof tryRefreshAuthToken === 'function') {
            const refreshed = await tryRefreshAuthToken();
            if (refreshed && getLatestAuthToken()) {
                res = await callMe();
            }
        }
        const data = (await safeReadJsonResponse(res)) || {};
        if (res.ok && data.status === 'success') {
            if (data.full_name) {
                authName = data.full_name;
                localStorage.setItem('auth_name', data.full_name);
            }
            if (data.class_name) {
                authClass = data.class_name;
                localStorage.setItem('auth_class', data.class_name);
            }
            if (data.school) {
                localStorage.setItem('auth_school', data.school);
            }
            if (data.phone) {
                localStorage.setItem('auth_phone', data.phone);
            }
            if (data.email) {
                localStorage.setItem('auth_email', data.email);
            }

            const sName = data.full_name || authName;
            const sClass = data.class_name || authClass;
            const sSchool = data.school || '';
            const sPhone = data.phone || '';
            const sEmail = data.email || '';

            const greetingEl = document.getElementById('studentGreetingName');
            if (greetingEl) greetingEl.innerText = sName;
            const avatarEl = document.getElementById('studentHeroAvatar');
            if (avatarEl) avatarEl.innerText = sName.charAt(0).toUpperCase();

            const schoolEl = document.getElementById('studentDisplaySchool');
            if (schoolEl) schoolEl.innerText = sSchool || 'Chưa cập nhật trường';
            const classEl = document.getElementById('studentDisplayClass');
            if (classEl) classEl.innerText = sClass || 'Chưa cập nhật lớp';
            const phoneEl = document.getElementById('studentDisplayPhone');
            if (phoneEl) phoneEl.innerText = sPhone || 'Chưa cập nhật SĐT';
            const emailEl = document.getElementById('studentDisplayEmail');
            if (emailEl) emailEl.innerText = sEmail || 'hocsinh@hocnhanhtn.vn';

            const accName = document.getElementById('accValName');
            if (accName) accName.innerText = sName;
            const accClass = document.getElementById('accValClass');
            if (accClass) accClass.innerText = sClass || 'Chưa cập nhật';
            const accSchool = document.getElementById('accValSchool');
            if (accSchool) accSchool.innerText = sSchool || 'Chưa cập nhật';
            const accPhone = document.getElementById('accValPhone');
            if (accPhone) accPhone.innerText = sPhone || 'Chưa cập nhật';
            const accEmail = document.getElementById('accValEmail');
            if (accEmail) accEmail.innerText = sEmail || 'hocsinh@hocnhanhtn.vn';
        }
    } catch(err) {
        console.warn("Không thể đồng bộ hồ sơ học sinh:", err);
    }
}

function switchStudentTab(tab) {
    currentStudentTab = tab;
    const tabs = ['history', 'practice', 'account'];
    tabs.forEach(t => {
        const btn = document.getElementById(`tabBtn${t.charAt(0).toUpperCase() + t.slice(1)}`);
        const pane = document.getElementById(`studentTabSection${t.charAt(0).toUpperCase() + t.slice(1)}`);
        if (btn) {
            if (t === tab) btn.classList.add('active');
            else btn.classList.remove('active');
        }
        if (pane) {
            pane.style.display = (t === tab) ? 'block' : 'none';
        }
    });
}
window.switchStudentTab = switchStudentTab;

function openStudentEditProfileModal() {
    const modal = document.getElementById('studentEditProfileModal');
    if (!modal) return;
    const inputName = document.getElementById('editStudentFullName');
    const inputClass = document.getElementById('editStudentClass');
    const inputSchool = document.getElementById('editStudentSchool');
    const inputPhone = document.getElementById('editStudentPhone');

    if (inputName) inputName.value = authName || localStorage.getItem('auth_name') || '';
    if (inputClass) inputClass.value = authClass || localStorage.getItem('auth_class') || '';
    if (inputSchool) inputSchool.value = localStorage.getItem('auth_school') || '';
    if (inputPhone) inputPhone.value = localStorage.getItem('auth_phone') || '';

    modal.style.display = 'flex';
    document.body.style.overflow = 'hidden';
}
window.openStudentEditProfileModal = openStudentEditProfileModal;

function closeStudentEditProfileModal() {
    const modal = document.getElementById('studentEditProfileModal');
    if (modal) modal.style.display = 'none';
    document.body.style.overflow = '';
}
window.closeStudentEditProfileModal = closeStudentEditProfileModal;

async function saveStudentProfile() {
    if (!authToken) {
        showToast("Bạn cần đăng nhập để thực hiện tính năng này.", "warning");
        return;
    }
    const inputName = document.getElementById('editStudentFullName');
    const inputClass = document.getElementById('editStudentClass');
    const inputSchool = document.getElementById('editStudentSchool');
    const inputPhone = document.getElementById('editStudentPhone');
    const saveBtn = document.getElementById('btnSaveStudentProfile');

    const newName = inputName ? inputName.value.trim() : '';
    const newClass = inputClass ? inputClass.value.trim() : '';
    const newSchool = inputSchool ? inputSchool.value.trim() : '';
    const newPhone = inputPhone ? inputPhone.value.trim() : '';

    if (!newName) {
        showToast("Vui lòng nhập họ và tên của bạn.", "warning");
        if (inputName) inputName.focus();
        return;
    }

    if (saveBtn) {
        saveBtn.disabled = true;
        saveBtn.innerHTML = '<i class="ri-loader-4-line ri-spin"></i> Đang lưu...';
    }

    try {
        const res = await fetch(`${API_BASE_URL}/api/auth/update_profile`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                token: authToken,
                full_name: newName,
                class_name: newClass,
                school: newSchool,
                phone: newPhone
            })
        });
        const data = await res.json();
        if (res.ok && data.status === 'success') {
            if (data.token) {
                authToken = data.token;
                localStorage.setItem('auth_token', data.token);
            }
            if (data.refresh_token) {
                localStorage.setItem('auth_refresh_token', data.refresh_token);
            }
            authName = data.full_name || newName;
            authClass = data.class_name || newClass;
            localStorage.setItem('auth_name', authName);
            localStorage.setItem('auth_class', authClass);
            localStorage.setItem('auth_school', newSchool);
            localStorage.setItem('auth_phone', newPhone);

            updateNavbarUser(authName, authRole);
            updateStudentProfileUI();
            closeStudentEditProfileModal();
            showToast("Đã cập nhật thông tin hồ sơ thành công!", "success");
        } else {
            showToast(data.detail || data.message || "Không thể cập nhật hồ sơ", "error");
        }
    } catch(err) {
        console.error("Lỗi cập nhật hồ sơ học sinh:", err);
        showToast("Lỗi kết nối khi cập nhật hồ sơ.", "error");
    } finally {
        if (saveBtn) {
            saveBtn.disabled = false;
            saveBtn.innerHTML = '<i class="ri-save-line"></i> Lưu thay đổi';
        }
    }
}
window.saveStudentProfile = saveStudentProfile;

async function pasteQuickJoinCode() {
    const input = document.getElementById('joinQuizCode');
    if (!input) return;
    try {
        if (navigator.clipboard && navigator.clipboard.readText) {
            const clipText = await navigator.clipboard.readText();
            if (clipText && clipText.trim()) {
                input.value = clipText.trim();
                input.focus();
                showToast("Đã dán mã/link phòng thi!", "info");
                return;
            }
        }
    } catch(e) {
        console.warn("Không thể truy cập clipboard:", e);
    }
    input.focus();
    input.select();
    showToast("Vui lòng dán mã bằng phím Ctrl+V", "info");
}
window.pasteQuickJoinCode = pasteQuickJoinCode;

function checkPendingStudentExam() {
    const notice = document.getElementById('studentResumeNotice');
    const textEl = document.getElementById('studentResumeText');
    if (!notice) return;

    pendingExamQuizId = null;
    try {
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key && key.startsWith('quiz_progress_')) {
                const raw = localStorage.getItem(key);
                if (raw) {
                    const prog = JSON.parse(raw);
                    const qId = key.replace('quiz_progress_', '');
                    if (prog && prog.startedAt && !prog.completed) {
                        const elapsedMins = Math.floor((Date.now() - prog.startedAt) / 60000);
                        if (elapsedMins < 1440) {
                            pendingExamQuizId = qId;
                            if (textEl) {
                                textEl.innerText = `Đề thi mã #${qId} đang làm dở dang (${elapsedMins > 0 ? elapsedMins + ' phút trước' : 'vừa mới bắt đầu'}).`;
                            }
                            notice.style.display = 'flex';
                            return;
                        }
                    }
                }
            }
        }
    } catch(e) {
        console.warn("Lỗi kiểm tra bài làm dở dang:", e);
    }
    notice.style.display = 'none';
}
window.checkPendingStudentExam = checkPendingStudentExam;

function resumePendingStudentExam() {
    if (pendingExamQuizId) {
        window.location.href = `/thi/${encodeURIComponent(pendingExamQuizId)}`;
    }
}
window.resumePendingStudentExam = resumePendingStudentExam;

function startPracticeExam(subject) {
    if (typeof startDemoQuiz === 'function') {
        startDemoQuiz();
    } else {
        window.location.href = '/thi';
    }
}
window.startPracticeExam = startPracticeExam;

function printStudentExamSummary(historyId) {
    const item = rawStudentHistory.find(x => x.id === historyId);
    if (!item) {
        showToast("Không tìm thấy thông tin bài thi để in.", "warning");
        return;
    }
    const qTitle = item.quiz_title || `Đề thi #${item.quiz_id}`;
    const scaledScore = computeScaledScore10(item.score, item, 1).toFixed(1);
    const totalQ = item.total_questions || 1;
    const timeStr = formatTime(item.time_elapsed || 0);
    const dateStr = formatHistoryDateTime(item.submitted_at || item.timestamp);
    const sName = authName || localStorage.getItem('auth_name') || 'Thí sinh';
    const sClass = authClass || localStorage.getItem('auth_class') || '--';
    const sSchool = localStorage.getItem('auth_school') || 'Hệ thống HocNhanhTN';

    let rating = 'Cần cố gắng';
    if (parseFloat(scaledScore) >= 9.0) rating = 'Xuất sắc';
    else if (parseFloat(scaledScore) >= 8.0) rating = 'Giỏi';
    else if (parseFloat(scaledScore) >= 6.5) rating = 'Khá';
    else if (parseFloat(scaledScore) >= 5.0) rating = 'Đạt';

    const printWin = window.open('', '_blank', 'width=800,height=700');
    if (!printWin) {
        showToast("Vui lòng cho phép popup để mở phiếu báo điểm.", "warning");
        return;
    }
    printWin.document.write(`
        <!DOCTYPE html>
        <html lang="vi">
        <head>
            <meta charset="utf-8">
            <title>Phiếu báo kết quả bài thi - ${escapeHtml(sName)}</title>
            <style>
                body { font-family: 'Segoe UI', Tahoma, Arial, sans-serif; margin: 40px; color: #1e293b; line-height: 1.6; }
                .cert-box { border: 2.5px solid #2563eb; border-radius: 16px; padding: 36px; max-width: 680px; margin: 0 auto; box-shadow: 0 4px 16px rgba(0,0,0,0.06); }
                .cert-header { text-align: center; border-bottom: 2px dashed #cbd5e1; padding-bottom: 18px; margin-bottom: 22px; }
                .cert-header h1 { color: #1e40af; margin: 0 0 6px 0; font-size: 1.6rem; }
                .cert-header p { margin: 0; color: #64748b; font-size: 0.95rem; }
                .score-hero { text-align: center; margin: 20px 0; padding: 20px; background: #eff6ff; border-radius: 12px; }
                .score-num { font-size: 3.2rem; font-weight: 900; color: #1d4ed8; line-height: 1; }
                .score-sub { font-size: 1.1rem; color: #1e40af; font-weight: 700; margin-top: 6px; }
                .info-table { width: 100%; border-collapse: collapse; margin-top: 20px; }
                .info-table td { padding: 10px 14px; border-bottom: 1px solid #e2e8f0; font-size: 0.95rem; }
                .info-table td.lbl { color: #64748b; font-weight: 600; width: 40%; }
                .info-table td.val { color: #0f172a; font-weight: 700; }
                .footer { text-align: center; margin-top: 30px; font-size: 0.85rem; color: #94a3b8; }
                @media print { body { margin: 0; } .cert-box { border: none; box-shadow: none; padding: 20px; } }
            </style>
        </head>
        <body>
            <div class="cert-box">
                <div class="cert-header">
                    <h1>PHIẾU BÁO KẾT QUẢ THI TRỰC TUYẾN</h1>
                    <p>Hệ thống học nhanh trắc nghiệm HocNhanhTN</p>
                </div>
                <div class="score-hero">
                    <div class="score-num">${scaledScore}</div>
                    <div class="score-sub">Điểm quy đổi thang 10 &bull; Xếp loại: ${rating}</div>
                </div>
                <table class="info-table">
                    <tr><td class="lbl">Họ và tên thí sinh:</td><td class="val">${escapeHtml(sName)}</td></tr>
                    <tr><td class="lbl">Lớp học:</td><td class="val">${escapeHtml(sClass)}</td></tr>
                    <tr><td class="lbl">Trường học:</td><td class="val">${escapeHtml(sSchool)}</td></tr>
                    <tr><td class="lbl">Tên đề thi:</td><td class="val">${escapeHtml(qTitle)}</td></tr>
                    <tr><td class="lbl">Mã phòng thi:</td><td class="val">${escapeHtml(item.quiz_id)}</td></tr>
                    <tr><td class="lbl">Kết quả số câu đúng:</td><td class="val">${item.score} / ${totalQ} câu</td></tr>
                    <tr><td class="lbl">Thời gian làm bài:</td><td class="val">${timeStr}</td></tr>
                    <tr><td class="lbl">Thời điểm nộp bài:</td><td class="val">${dateStr}</td></tr>
                </table>
                <div class="footer">
                    <p>Xác thực tự động bởi nền tảng kiểm tra trực tuyến HocNhanhTN &bull; ${new Date().toLocaleDateString('vi-VN')}</p>
                </div>
            </div>
            <script>
                window.onload = function() { window.print(); };
            <\/script>
        </body>
        </html>
    `);
    printWin.document.close();
}
window.printStudentExamSummary = printStudentExamSummary;

window.clearLocalStudentData = clearLocalPersonalDataPdpd;
window.openDeleteAccountModal = requestDeleteMyAccountPdpd;

async function loadStudentHistory(forceRefresh = false) {
    if (!authToken || authRole !== 'student') return;
    
    updateStudentProfileUI();
    checkPendingStudentExam();
    
    const greetingEl = document.getElementById('studentGreetingName');
    if (greetingEl) greetingEl.innerText = authName || 'Học sinh';

    const container = document.getElementById('studentHistoryList');
    if (!container) return;

    if (forceRefresh || rawStudentHistory.length === 0) {
        container.innerHTML = renderHntnInlineLoader('Đang tải lịch sử làm bài...', 'Hệ thống đang đồng bộ dữ liệu từ đám mây...', 75);
    }

    if (!window._hasSyncedLocalHistory) {
        window._hasSyncedLocalHistory = true;
        await syncLocalCompletedQuizzesToCloud();
    }

    try {
        await ensureFreshAuthToken();
        const callHistory = () => {
            const queryParams = new URLSearchParams({
                student_token: authToken,
                limit: '5',
                offset: '0'
            });
            if (forceRefresh) {
                queryParams.append('force_refresh', 'true');
            }
            return fetch(`${API_BASE_URL}/api/student/history?${queryParams.toString()}`);
        };

        let res = await callHistory();
        if ((res.status === 401 || res.status === 403) && typeof tryRefreshAuthToken === 'function') {
            const refreshed = await tryRefreshAuthToken();
            if (refreshed && getLatestAuthToken()) {
                res = await callHistory();
            }
        }
        const data = (await safeReadJsonResponse(res)) || {};
        if (res.status === 401 || res.status === 403) {
            console.warn(`Phiên đăng nhập học sinh đã hết hạn hoặc không hợp lệ (${res.status}).`);
            showToast("Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.", "warning");
            setTimeout(() => { logout(); }, 1200);
            return;
        }
        if (res.ok && data.status === 'success') {
            rawStudentHistory = data.data || [];
            studentHistoryTotal = typeof data.total === 'number' ? data.total : rawStudentHistory.length;
            studentHistoryHasMore = Boolean(data.has_more);

            // Sắp xếp các đề đã làm theo thời gian làm bài mới nhất lên đầu
            rawStudentHistory.sort((a, b) => parseStudentHistoryTime(b) - parseStudentHistoryTime(a));
            
            updateStudentHistoryKPIs();
            renderStudentHistoryList();

            if (forceRefresh) {
                showToast("Đã làm mới lịch sử bài thi thành công!", "success");
            }
        } else {
            container.innerHTML = `<div class="student-history-empty"><p style="color: #ef4444;">Không thể tải lịch sử làm bài: ${escapeHtml(data.detail || data.message || 'Lỗi server')}</p></div>`;
        }
    } catch(err) {
        console.error("Lỗi khi tải lịch sử học sinh:", err);
        container.innerHTML = `<div class="student-history-empty"><p style="color: #ef4444;">Lỗi kết nối khi tải lịch sử làm bài. Vui lòng thử lại sau.</p></div>`;
    }
}

async function loadMoreStudentHistory() {
    if (isLoadingMoreStudentHistory || !studentHistoryHasMore) return;
    if (!authToken || authRole !== 'student') return;

    const btn = document.getElementById('btnLoadMoreStudentHistory');
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<i class="ri-loader-4-line ri-spin"></i> Đang tải thêm bài làm...';
    }
    isLoadingMoreStudentHistory = true;

    try {
        const offset = rawStudentHistory.length;
        const queryParams = new URLSearchParams({
            student_token: authToken,
            limit: '5',
            offset: String(offset)
        });

        const res = await fetch(`${API_BASE_URL}/api/student/history?${queryParams.toString()}`);
        const data = await res.json();

        if (res.ok && data.status === 'success') {
            const newItems = data.data || [];
            studentHistoryTotal = typeof data.total === 'number' ? data.total : (rawStudentHistory.length + newItems.length);
            studentHistoryHasMore = Boolean(data.has_more);

            // Gộp danh sách, loại bỏ trùng ID nếu có
            const seenIds = new Set(rawStudentHistory.map(item => item.id));
            newItems.forEach(item => {
                if (!seenIds.has(item.id)) {
                    rawStudentHistory.push(item);
                    seenIds.add(item.id);
                }
            });

            updateStudentHistoryKPIs();
            renderStudentHistoryList();
            showToast(`Đã tải thêm ${newItems.length} bài thi cũ hơn`, "success");
        } else {
            showToast(data.detail || "Không thể tải thêm bài làm", "error");
        }
    } catch (err) {
        console.error("Lỗi khi tải thêm lịch sử:", err);
        showToast("Lỗi kết nối khi tải thêm lịch sử", "error");
    } finally {
        isLoadingMoreStudentHistory = false;
        const btnAfter = document.getElementById('btnLoadMoreStudentHistory');
        if (btnAfter) {
            btnAfter.disabled = false;
        }
    }
}
window.loadMoreStudentHistory = loadMoreStudentHistory;

function updateStudentHistoryKPIs() {
    const totalLoaded = rawStudentHistory.length;
    let sumScaled = 0;
    let maxScaled = 0;
    let passedCount = 0;

    let highCount = 0;
    let passCount = 0;
    let lowCount = 0;
    let totalSeconds = 0;

    rawStudentHistory.forEach(item => {
        const scaled = computeScaledScore10(item.score, item, 1);
        sumScaled += scaled;
        if (scaled > maxScaled) maxScaled = scaled;
        if (scaled >= 5.0) passedCount++;

        if (scaled >= 8.0) highCount++;
        else if (scaled >= 5.0) passCount++;
        else lowCount++;

        totalSeconds += Number(item.time_elapsed) || 0;
    });

    const displayTotal = studentHistoryTotal > totalLoaded ? `${totalLoaded}/${studentHistoryTotal}` : String(totalLoaded);
    const avgScaled = totalLoaded > 0 ? (sumScaled / totalLoaded).toFixed(1) : '--';
    const maxScaledStr = totalLoaded > 0 ? maxScaled.toFixed(1) : '--';
    const passedRate = totalLoaded > 0 ? Math.round((passedCount / totalLoaded) * 100) + '%' : '--%';

    // Cập nhật thẻ KPI
    const elTotal = document.getElementById('statStudentTotalTests');
    const elAvg = document.getElementById('statStudentAvgScore');
    const elMax = document.getElementById('statStudentMaxScore');
    const elRate = document.getElementById('statStudentPassedRate');
    if (elTotal) elTotal.innerText = displayTotal;
    if (elAvg) elAvg.innerText = avgScaled;
    if (elMax) elMax.innerText = maxScaledStr;
    if (elRate) elRate.innerText = passedRate;

    // Cập nhật nhãn phụ chuyên sâu
    const elTotalTime = document.getElementById('statStudentTotalTime');
    if (elTotalTime) {
        if (totalSeconds > 0) {
            const mins = Math.round(totalSeconds / 60);
            if (mins >= 60) {
                const h = Math.floor(mins / 60);
                const m = mins % 60;
                elTotalTime.innerText = `${h} giờ ${m} phút ôn luyện`;
            } else {
                elTotalTime.innerText = `${Math.max(1, mins)} phút ôn luyện`;
            }
        } else {
            elTotalTime.innerText = totalLoaded > 0 ? 'Đã hoàn thành' : '0 phút ôn luyện';
        }
    }

    const elRating = document.getElementById('statStudentAcademicRating');
    if (elRating) {
        if (totalLoaded > 0) {
            const avgNum = sumScaled / totalLoaded;
            if (avgNum >= 9.0) elRating.innerText = 'Xuất sắc 🌟';
            else if (avgNum >= 8.0) elRating.innerText = 'Học lực giỏi 🏆';
            else if (avgNum >= 6.5) elRating.innerText = 'Học lực khá 📈';
            else if (avgNum >= 5.0) elRating.innerText = 'Đạt chuẩn 📚';
            else elRating.innerText = 'Cần cố gắng 💪';
        } else {
            elRating.innerText = '--';
        }
    }

    const elHighCount = document.getElementById('statStudentHighCount');
    if (elHighCount) {
        elHighCount.innerText = `${highCount} lần đạt điểm giỏi`;
    }

    // Huy hiệu thành tích học sinh trên header
    const academicBadge = document.getElementById('studentAcademicBadge');
    if (academicBadge) {
        if (totalLoaded >= 10 && (sumScaled / totalLoaded) >= 8.0) {
            academicBadge.innerHTML = '<i class="ri-medal-fill" style="color:#eab308;"></i> Thủ khoa ôn luyện';
        } else if (totalLoaded >= 5) {
            academicBadge.innerHTML = '<i class="ri-award-fill" style="color:#10b981;"></i> Kiên trì luyện đề';
        } else if (totalLoaded > 0) {
            academicBadge.innerHTML = '<i class="ri-user-star-line"></i> Tích cực học tập';
        } else {
            academicBadge.innerHTML = '<i class="ri-user-smile-line"></i> Thành viên mới';
        }
    }

    // Cập nhật tab số lượng
    const elAll = document.getElementById('filterCountStudentAll');
    const elHigh = document.getElementById('filterCountStudentHigh');
    const elPass = document.getElementById('filterCountStudentPass');
    const elLow = document.getElementById('filterCountStudentLow');
    const elTabCount = document.getElementById('tabBadgeHistoryCount');
    if (elAll) elAll.innerText = displayTotal;
    if (elHigh) elHigh.innerText = highCount;
    if (elPass) elPass.innerText = passCount;
    if (elLow) elLow.innerText = lowCount;
    if (elTabCount) elTabCount.innerText = String(totalLoaded);

    // Cập nhật thanh phân bổ kết quả học tập
    const distBox = document.getElementById('studentDistributionBox');
    if (distBox) {
        if (totalLoaded > 0) {
            distBox.style.display = 'block';
            const pctHigh = Math.round((highCount / totalLoaded) * 100);
            const pctPass = Math.round((passCount / totalLoaded) * 100);
            const pctLow = Math.max(0, 100 - pctHigh - pctPass);

            const bHigh = document.getElementById('distBarHigh');
            const bPass = document.getElementById('distBarPass');
            const bLow = document.getElementById('distBarLow');
            if (bHigh) bHigh.style.width = pctHigh + '%';
            if (bPass) bPass.style.width = pctPass + '%';
            if (bLow) bLow.style.width = pctLow + '%';

            const lHigh = document.getElementById('legHighPct');
            const lPass = document.getElementById('legPassPct');
            const lLow = document.getElementById('legLowPct');
            if (lHigh) lHigh.innerText = pctHigh + '%';
            if (lPass) lPass.innerText = pctPass + '%';
            if (lLow) lLow.innerText = pctLow + '%';
        } else {
            distBox.style.display = 'none';
        }
    }
}

function setStudentHistoryFilter(filter) {
    studentHistoryFilter = filter;
    document.querySelectorAll('.azota-filter-tabs .azota-tab-btn').forEach(btn => {
        if (btn.getAttribute('data-filter') === filter) {
            btn.classList.add('active');
        } else {
            btn.classList.remove('active');
        }
    });
    renderStudentHistoryList();
}

function filterStudentHistory() {
    renderStudentHistoryList();
}

function resolveMaxScoreForItem(item, fallbackTotalQ = 0) {
    const maxSc = Number(item && item.max_score);
    if (Number.isFinite(maxSc) && maxSc > 0) return maxSc;
    const totQ = Number((item && item.total_questions) || fallbackTotalQ);
    return (Number.isFinite(totQ) && totQ > 0) ? totQ : 1;
}

function computeScaledScore10(score, maxScoreOrItem, fallbackTotalQ = 0) {
    const denom = (typeof maxScoreOrItem === 'object' && maxScoreOrItem !== null)
        ? resolveMaxScoreForItem(maxScoreOrItem, fallbackTotalQ)
        : ((Number(maxScoreOrItem) > 0) ? Number(maxScoreOrItem) : (Number(fallbackTotalQ) > 0 ? Number(fallbackTotalQ) : 1));
    const num = Number(score) || 0;
    return denom > 0 ? ((num / denom) * 10) : 0;
}

function extractTfOptionChar(opt, oIndex) {
    const stripped = String(opt || '').replace(/<[^>]*>/g, '').trim();
    const charMatch = stripped.match(/^[\(\[]?\*?([a-d])[\)\.\:\-\]\/]?/i);
    return charMatch ? charMatch[1].toLowerCase() : String.fromCharCode(97 + oIndex);
}

function parseStudentHistoryTime(item) {
    if (!item) return 0;
    const candidates = [item.submitted_at, item.timestamp, item.updatedAt, item.date, item.created_at];
    for (const c of candidates) {
        if (!c) continue;
        if (typeof c === 'number') return c;
        if (typeof c === 'string') {
            const trimmed = c.trim();
            const parsed = Date.parse(trimmed);
            if (!isNaN(parsed)) return parsed;

            // Xử lý định dạng ngày tiếng Việt (DD/MM/YYYY)
            const dmy = trimmed.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
            if (dmy) {
                const timeMatch = trimmed.match(/(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?/);
                const h = timeMatch ? parseInt(timeMatch[1], 10) : 0;
                const m = timeMatch ? parseInt(timeMatch[2], 10) : 0;
                const s = (timeMatch && timeMatch[3]) ? parseInt(timeMatch[3], 10) : 0;
                const d = new Date(parseInt(dmy[3], 10), parseInt(dmy[2], 10) - 1, parseInt(dmy[1], 10), h, m, s);
                if (!isNaN(d.getTime())) return d.getTime();
            }
        }
    }
    return 0;
}

function formatHistoryDateTime(dateVal) {
    if (!dateVal) return '--';
    try {
        let t = 0;
        if (typeof dateVal === 'object' && dateVal !== null) {
            t = parseStudentHistoryTime(dateVal);
        } else {
            t = parseStudentHistoryTime({ submitted_at: dateVal });
        }
        if (!t) return String(dateVal);
        const d = new Date(t);
        const pad = (n) => String(n).padStart(2, '0');
        return `${pad(d.getHours())}:${pad(d.getMinutes())} ${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
    } catch(e) {
        return String(dateVal);
    }
}

function renderStudentHistoryList() {
    const container = document.getElementById('studentHistoryList');
    if (!container) return;

    const searchInput = document.getElementById('studentHistorySearchInput');
    const qSearch = searchInput ? searchInput.value.trim().toLowerCase() : '';

    let list = rawStudentHistory.slice();

    // Cơ chế sắp xếp: Mặc định sắp xếp theo thời gian làm mới nhất lên đầu (date_desc)
    const sortMode = document.getElementById('studentHistorySortSelect')?.value || 'date_desc';
    list.sort((a, b) => {
        if (sortMode === 'date_asc') {
            return parseStudentHistoryTime(a) - parseStudentHistoryTime(b);
        }
        if (sortMode === 'score_desc') {
            const scA = computeScaledScore10(a.score, a, 1);
            const scB = computeScaledScore10(b.score, b, 1);
            return scB - scA;
        }
        if (sortMode === 'score_asc') {
            const scA = computeScaledScore10(a.score, a, 1);
            const scB = computeScaledScore10(b.score, b, 1);
            return scA - scB;
        }
        // date_desc (mặc định: thời gian làm mới nhất lên đầu)
        return parseStudentHistoryTime(b) - parseStudentHistoryTime(a);
    });

    // Lọc theo search
    if (qSearch) {
        list = list.filter(item => {
            const title = (item.quiz_title || '').toLowerCase();
            const qid = (item.quiz_id || '').toLowerCase();
            return title.includes(qSearch) || qid.includes(qSearch);
        });
    }

    // Lọc theo tab
    if (studentHistoryFilter !== 'all') {
        list = list.filter(item => {
            const scaled = computeScaledScore10(item.score, item, 1);
            if (studentHistoryFilter === 'high') return scaled >= 8.0;
            if (studentHistoryFilter === 'pass') return scaled >= 5.0 && scaled < 8.0;
            if (studentHistoryFilter === 'low') return scaled < 5.0;
            return true;
        });
    }

    if (list.length === 0) {
        container.innerHTML = `
            <div class="student-history-empty">
                <div class="student-history-empty-icon">
                    <i class="ri-file-search-line"></i>
                </div>
                <h3 style="margin: 0 0 6px 0; font-size: 1.15rem; color: #1e293b; font-weight: 700;">
                    ${qSearch || studentHistoryFilter !== 'all' ? 'Không tìm thấy bài thi phù hợp' : 'Bạn chưa có bài thi nào được ghi nhận'}
                </h3>
                <p style="margin: 0 0 16px 0; font-size: 0.92rem; color: #64748b; max-width: 440px; margin-left: auto; margin-right: auto;">
                    ${qSearch || studentHistoryFilter !== 'all' ? 'Hãy thử đổi từ khóa tìm kiếm hoặc bấm tab Tất cả.' : 'Hãy nhập mã đề thi ở phía trên hoặc dán link do giáo viên gửi để bắt đầu làm bài. Lịch sử bài làm sẽ được lưu giữ tự động trong 30 ngày gần nhất nhé!'}
                </p>
                ${(qSearch || studentHistoryFilter !== 'all') ? `<button class="btn-outline" style="background: white;" onclick="document.getElementById('studentHistorySearchInput').value=''; setStudentHistoryFilter('all');"><i class="ri-refresh-line"></i> Đặt lại bộ lọc</button>` : ''}
            </div>
        `;
        return;
    }

    let html = '';
    list.forEach(item => {
        const totalQ = item.total_questions || 1;
        const itemMaxScore = resolveMaxScoreForItem(item, totalQ);
        const scaledScore = computeScaledScore10(item.score, itemMaxScore, totalQ).toFixed(1);
        const scaledNum = parseFloat(scaledScore);

        let badgeClass = 'medium';
        let ratingLabel = 'Đạt chuẩn';
        if (scaledNum >= 9.0) {
            badgeClass = 'high';
            ratingLabel = 'Xuất sắc';
        } else if (scaledNum >= 8.0) {
            badgeClass = 'high';
            ratingLabel = 'Giỏi';
        } else if (scaledNum < 5.0) {
            badgeClass = 'low';
            ratingLabel = 'Cần cố gắng';
        }

        const title = escapeHtml(item.quiz_title || `Đề thi #${item.quiz_id}`);
        const dateStr = formatHistoryDateTime(item.submitted_at || item.timestamp);
        const timeStr = formatTime(item.time_elapsed || 0);
        const scoreFraction = (item.max_score && Number(item.max_score) > 0 && Number(item.max_score) !== Number(totalQ))
            ? `${item.score} / ${itemMaxScore} điểm (${totalQ} câu)`
            : `${item.score} / ${totalQ} câu`;

        html += `
            <div class="student-history-card">
                <div class="student-history-left">
                    <div class="student-score-badge ${badgeClass}" title="Điểm quy đổi thang 10">
                        <span class="score-num">${scaledScore}</span>
                        <span class="score-scale">/ 10 điểm</span>
                    </div>
                    <div class="student-history-info">
                        <div class="student-history-title" title="${title}">${title}</div>
                        <div class="student-history-meta">
                            <span style="background: #f1f5f9; padding: 2px 7px; border-radius: 6px; font-weight: 700; color: #475569; font-size: 0.8rem; border: 1px solid #e2e8f0;">
                                <i class="ri-hashtag"></i> ${escapeHtml(item.quiz_id)}
                            </span>
                            <span class="student-badge-level" style="font-size: 0.75rem; padding: 1px 8px; border-radius: 999px;">
                                ${ratingLabel}
                            </span>
                            <span><i class="ri-checkbox-circle-line" style="color: #10b981;"></i> Đạt: <b>${scoreFraction}</b></span>
                            <span><i class="ri-timer-line" style="color: #0284c7;"></i> Làm trong: <b>${timeStr}</b></span>
                            <span><i class="ri-calendar-line"></i> Nộp lúc: ${dateStr}</span>
                        </div>
                    </div>
                </div>
                <div class="student-history-actions">
                    <button class="btn-history-action btn-history-review" onclick="openStudentHistoryReview('${item.id}')" title="Xem lại bài làm và lời giải">
                        <i class="ri-file-list-3-line"></i> <span>Xem bài làm</span>
                    </button>
                    <button class="btn-history-action btn-history-retry" onclick="retakeHistoryQuiz('${escapeHtml(item.quiz_id)}')" title="Làm lại đề thi này">
                        <i class="ri-refresh-line"></i> <span>Làm lại</span>
                    </button>
                    <button class="btn-history-action btn-history-print" onclick="printStudentExamSummary('${item.id}')" title="In phiếu báo kết quả bài thi này">
                        <i class="ri-printer-line"></i> <span>In kết quả</span>
                    </button>
                    <button class="btn-history-action btn-history-delete" onclick="deleteStudentHistoryItem('${item.id}')" title="Xóa bài thi này khỏi lịch sử">
                        <i class="ri-delete-bin-line"></i> <span>Xóa</span>
                    </button>
                </div>
            </div>
        `;
    });

    if (studentHistoryHasMore) {
        html += `
            <div id="studentHistoryLoadMoreContainer" style="text-align: center; margin-top: 20px; margin-bottom: 16px;">
                <button type="button" class="btn-outline" id="btnLoadMoreStudentHistory" onclick="loadMoreStudentHistory()" style="background: #ffffff; padding: 10px 24px; border-radius: 999px; font-weight: 600; color: #4338ca; border: 1.5px solid #c7d2fe; box-shadow: 0 2px 6px rgba(99, 102, 241, 0.08); transition: all 0.2s ease; cursor: pointer;">
                    <i class="ri-arrow-down-line"></i> Xem thêm 5 bài làm cũ hơn (${rawStudentHistory.length}/${studentHistoryTotal})
                </button>
            </div>
        `;
    } else if (rawStudentHistory.length > 5) {
        html += `
            <div style="text-align: center; margin-top: 18px; margin-bottom: 10px; color: #94a3b8; font-size: 0.85rem;">
                <i class="ri-checkbox-circle-line"></i> Đã hiển thị toàn bộ bài thi đã làm trong 30 ngày gần nhất (${rawStudentHistory.length} bài)
            </div>
        `;
    }

    container.innerHTML = html;
}

function retakeHistoryQuiz(quizId) {
    if (!quizId) return;
    window.location.href = `/thi/${encodeURIComponent(quizId)}`;
}

async function openStudentHistoryReview(historyId) {
    const modal = document.getElementById('studentHistoryReviewModal');
    if (!modal) return;
    if (historyId && window.location.pathname !== `/ket-qua/${historyId}`) {
        history.pushState({ page: 'history_review', historyId: historyId }, '', `/ket-qua/${historyId}`);
    }

    modal.style.display = 'flex';
    document.body.style.overflow = 'hidden';

    const titleEl = document.getElementById('histReviewModalTitle');
    const subEl = document.getElementById('histReviewModalSub');
    const kpiEl = document.getElementById('histReviewKpiSummary');
    const filterEl = document.getElementById('histReviewFilterBar');
    const container = document.getElementById('histReviewQuestionsContainer');
    const btnRetake = document.getElementById('btnHistReviewRetake');

    if (titleEl) titleEl.innerText = "Đang tải dữ liệu bài thi...";
    if (subEl) subEl.replaceChildren();
    if (kpiEl) kpiEl.replaceChildren();
    if (filterEl) filterEl.replaceChildren();
    if (container) {
        container.innerHTML = renderHntnInlineLoader('Đang tải chi tiết bài làm...', 'Hệ thống đang nạp câu hỏi và lời giải chi tiết...', 75);
    }

    try {
        let item = rawStudentHistory.find(x => x.id === historyId);
        if (!item || !item.results || item.results.length === 0) {
            const res = await fetch(`${API_BASE_URL}/api/student/history/${historyId}?student_token=${encodeURIComponent(authToken)}`);
            const d = await res.json();
            if (res.ok && d.status === 'success') {
                item = d.data;
            }
        }

        if (!item) {
            if (container) container.innerHTML = `<div style="text-align: center; color: #ef4444; padding: 30px;">Không tìm thấy thông tin bài thi.</div>`;
            return;
        }

        currentHistReviewDetail = item;
        currentHistReviewFilter = 'all';

        const qTitle = item.quiz_title || `Đề thi #${item.quiz_id}`;
        if (titleEl) titleEl.innerText = qTitle;
        if (subEl) {
            subEl.innerHTML = `
                Mã đề: <b>${escapeHtml(item.quiz_id)}</b> • 
                Thời gian nộp: <b>${formatHistoryDateTime(item.submitted_at || item.timestamp)}</b> • 
                Thời gian làm bài: <b>${formatTime(item.time_elapsed || 0)}</b>
            `;
        }

        if (btnRetake) {
            btnRetake.onclick = () => retakeHistoryQuiz(item.quiz_id);
        }

        renderHistReviewContent();
    } catch(err) {
        console.error("Lỗi xem chi tiết bài làm:", err);
        if (container) {
            container.innerHTML = `<div style="text-align: center; color: #ef4444; padding: 30px;">Lỗi khi tải chi tiết bài làm. Vui lòng thử lại.</div>`;
        }
    }
}

function closeStudentHistoryReviewModal() {
    const modal = document.getElementById('studentHistoryReviewModal');
    if (modal) modal.style.display = 'none';
    document.body.style.overflow = '';
    if (window.location.pathname.startsWith('/ket-qua/')) {
        history.pushState({ page: 'history' }, '', '/lich-su');
    }
}

function setHistReviewFilter(filter) {
    currentHistReviewFilter = filter;
    renderHistReviewContent();
}

function renderHistReviewContent() {
    if (!currentHistReviewDetail) return;
    const item = currentHistReviewDetail;
    const results = item.results || [];
    const totalQues = item.total_questions || results.length || 1;
    const score = item.score || 0;
    const scaledScore = computeScaledScore10(score, item, totalQues).toFixed(1);

    let correctCount = 0;
    let wrongCount = 0;
    let skippedCount = 0;

    results.forEach(r => {
        if (r.is_correct) correctCount++;
        else if (r.user_answer === null || r.user_answer === undefined || r.user_answer === '') skippedCount++;
        else wrongCount++;
    });

    // Render KPI
    const kpiEl = document.getElementById('histReviewKpiSummary');
    if (kpiEl) {
        kpiEl.innerHTML = `
            <div style="background: #f8fafc; border: 1px solid var(--border); border-radius: 10px; padding: 12px; text-align: center;">
                <div style="font-size: 0.8rem; color: #64748b; font-weight: 600;">Điểm số (Thang 10)</div>
                <div style="font-size: 1.55rem; font-weight: 900; color: #2563eb; margin-top: 2px;">${scaledScore}</div>
            </div>
            <div style="background: #ecfdf5; border: 1px solid #a7f3d0; border-radius: 10px; padding: 12px; text-align: center;">
                <div style="font-size: 0.8rem; color: #047857; font-weight: 600;">Số câu đúng</div>
                <div style="font-size: 1.55rem; font-weight: 900; color: #10b981; margin-top: 2px;">${correctCount}</div>
            </div>
            <div style="background: #fef2f2; border: 1px solid #fecaca; border-radius: 10px; padding: 12px; text-align: center;">
                <div style="font-size: 0.8rem; color: #b91c1c; font-weight: 600;">Số câu sai</div>
                <div style="font-size: 1.55rem; font-weight: 900; color: #ef4444; margin-top: 2px;">${wrongCount}</div>
            </div>
            <div style="background: #fffbeb; border: 1px solid #fde68a; border-radius: 10px; padding: 12px; text-align: center;">
                <div style="font-size: 0.8rem; color: #b45309; font-weight: 600;">Chưa trả lời</div>
                <div style="font-size: 1.55rem; font-weight: 900; color: #f59e0b; margin-top: 2px;">${skippedCount}</div>
            </div>
        `;
    }

    // Render Filter
    const filterEl = document.getElementById('histReviewFilterBar');
    if (filterEl) {
        filterEl.innerHTML = `
            <span style="font-weight: 700; font-size: 0.88rem; color: #475569; display: flex; align-items: center; gap: 4px;">
                <i class="ri-filter-3-line"></i> Lọc:
            </span>
            <button class="azota-filter-tab ${currentHistReviewFilter === 'all' ? 'active' : ''}" onclick="setHistReviewFilter('all')">
                Tất cả (${results.length})
            </button>
            <button class="azota-filter-tab ${currentHistReviewFilter === 'correct' ? 'active' : ''}" onclick="setHistReviewFilter('correct')">
                <i class="ri-checkbox-circle-fill" style="color: #10b981;"></i> Câu đúng (${correctCount})
            </button>
            <button class="azota-filter-tab ${currentHistReviewFilter === 'wrong' ? 'active' : ''}" onclick="setHistReviewFilter('wrong')">
                <i class="ri-close-circle-fill" style="color: #ef4444;"></i> Câu sai (${wrongCount})
            </button>
            <button class="azota-filter-tab ${currentHistReviewFilter === 'skipped' ? 'active' : ''}" onclick="setHistReviewFilter('skipped')">
                <i class="ri-question-fill" style="color: #f59e0b;"></i> Chưa làm (${skippedCount})
            </button>
        `;
    }

    // Render Questions
    const container = document.getElementById('histReviewQuestionsContainer');
    if (!container) return;

    if (results.length === 0) {
        container.innerHTML = `
            <div style="text-align: center; padding: 30px; color: #64748b; background: #f8fafc; border-radius: 10px; border: 1px dashed #cbd5e1;">
                <p style="margin: 0;">Bài thi này được đồng bộ từ bản ghi trước đây, chi tiết từng câu hỏi không còn được lưu trữ đầy đủ.</p>
                <button class="btn-primary" style="margin-top: 14px;" onclick="retakeHistoryQuiz('${escapeHtml(item.quiz_id)}')">
                    <i class="ri-refresh-line"></i> Làm lại đề thi này ngay
                </button>
            </div>
        `;
        return;
    }

    let qHtml = '';
    results.forEach((r, idx) => {
        let status = 'wrong';
        if (r.is_correct) status = 'correct';
        else if (r.user_answer === null || r.user_answer === undefined || r.user_answer === '') status = 'skipped';

        if (currentHistReviewFilter !== 'all' && currentHistReviewFilter !== status) {
            return;
        }

        const qNum = idx + 1;
        const qText = formatRichContent(r.question || `Câu hỏi ${qNum}`);
        const userAns = r.user_answer;
        const correctAns = r.correct_answer;
        const explain = r.explain;
        const earned = r.earned !== undefined ? r.earned : (r.is_correct ? 1.0 : 0.0);

        let statusBadge = '';
        if (status === 'correct') {
            statusBadge = `<span style="background: #ecfdf5; color: #047857; font-size: 0.8rem; font-weight: 700; padding: 3px 8px; border-radius: 6px; border: 1px solid #a7f3d0;"><i class="ri-checkbox-circle-fill"></i> Chính xác (+${earned}đ)</span>`;
        } else if (status === 'skipped') {
            statusBadge = `<span style="background: #fffbeb; color: #b45309; font-size: 0.8rem; font-weight: 700; padding: 3px 8px; border-radius: 6px; border: 1px solid #fde68a;"><i class="ri-question-fill"></i> Chưa trả lời (0đ)</span>`;
        } else {
            statusBadge = `<span style="background: #fef2f2; color: #b91c1c; font-size: 0.8rem; font-weight: 700; padding: 3px 8px; border-radius: 6px; border: 1px solid #fecaca;"><i class="ri-close-circle-fill"></i> Sai (0đ)</span>`;
        }

        // Render options if available
        let optionsHtml = '';
        if (Array.isArray(r.options) && r.options.length > 0) {
            optionsHtml = '<div style="display: flex; flex-direction: column; gap: 8px; margin: 12px 0;">';
            r.options.forEach((opt, optIdx) => {
                const optLetter = String.fromCharCode(65 + optIdx);
                const optText = formatRichContent(opt);
                
                let isUserChoice = matchOptionToTarget(opt, optIdx, userAns);
                let isCorrectOption = matchOptionToTarget(opt, optIdx, correctAns);
                if (status === 'correct' && isUserChoice) {
                    isCorrectOption = true;
                }

                let optBorder = '1px solid #e2e8f0';
                let optBg = '#ffffff';
                let optIcon = '';

                if (isCorrectOption) {
                    optBorder = '2px solid #10b981';
                    optBg = '#f0fdf4';
                    optIcon = '<i class="ri-checkbox-circle-fill" style="color: #10b981; margin-left: auto;"></i>';
                }
                if (isUserChoice && !isCorrectOption) {
                    optBorder = '2px solid #ef4444';
                    optBg = '#fef2f2';
                    optIcon = '<i class="ri-close-circle-fill" style="color: #ef4444; margin-left: auto;"></i>';
                }

                optionsHtml += `
                    <div style="display: flex; align-items: center; gap: 10px; padding: 10px 14px; border-radius: 8px; border: ${optBorder}; background: ${optBg}; font-size: 0.95rem;">
                        <span style="font-weight: 700; width: 24px; height: 24px; border-radius: 50%; background: #f1f5f9; display: inline-flex; align-items: center; justify-content: center; font-size: 0.85rem; flex-shrink: 0;">${optLetter}</span>
                        <div style="flex: 1;">${optText}</div>
                        ${optIcon}
                    </div>
                `;
            });
            optionsHtml += '</div>';
        } else {
            let formattedUserAns = (typeof userAns === 'object' && userAns !== null) ? JSON.stringify(userAns) : String(userAns || 'Chưa trả lời');
            let formattedCorrectAns = (typeof correctAns === 'object' && correctAns !== null) ? JSON.stringify(correctAns) : String(correctAns || '--');
            optionsHtml = `
                <div style="margin: 10px 0; padding: 10px 12px; background: #f8fafc; border-radius: 8px; font-size: 0.92rem; border: 1px solid #e2e8f0;">
                    <div><b>Bạn đã chọn:</b> <span style="color: ${status === 'correct' ? '#10b981' : '#ef4444'}; font-weight: 600;">${escapeHtml(formattedUserAns)}</span></div>
                    <div style="margin-top: 4px;"><b>Đáp án đúng:</b> <span style="color: #10b981; font-weight: 700;">${escapeHtml(formattedCorrectAns)}</span></div>
                </div>
            `;
        }

        let explainHtml = '';
        if (explain && String(explain).trim()) {
            explainHtml = `
                <div style="background: #fffbeb; border: 1px solid #fde68a; border-radius: 8px; padding: 10px 14px; font-size: 0.9rem; color: #92400e; margin-top: 10px;">
                    <div style="font-weight: 700; display: flex; align-items: center; gap: 4px; margin-bottom: 4px;">
                        <i class="ri-lightbulb-fill" style="color: #f59e0b;"></i> Lời giải thích / Hướng dẫn:
                    </div>
                    <div>${formatRichContent(explain)}</div>
                </div>
            `;
        }

        let imgHtml = '';
        if (r.image) {
            imgHtml = `<div style="margin: 8px 0;"><img src="${escapeHtml(r.image)}" alt="Hình câu hỏi" class="quiz-image" style="max-height: 250px; border-radius: 8px; border: 1px solid #e2e8f0;"></div>`;
        }

        qHtml += `
            <div style="background: #ffffff; border: 1.5px solid ${status === 'correct' ? '#bbf7d0' : (status === 'skipped' ? '#fde68a' : '#fecaca')}; border-radius: 12px; padding: 16px; box-shadow: 0 1px 3px rgba(0,0,0,0.02);">
                <div style="display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-bottom: 8px;">
                    <span style="font-weight: 800; font-size: 1rem; color: #1e293b;">Câu ${qNum}:</span>
                    ${statusBadge}
                </div>
                <div style="font-size: 1rem; color: #0f172a; line-height: 1.5;">${qText}</div>
                ${imgHtml}
                ${optionsHtml}
                ${explainHtml}
            </div>
        `;
    });

    container.innerHTML = qHtml || `<div style="text-align: center; padding: 24px; color: #64748b;">Không có câu hỏi nào theo bộ lọc đã chọn.</div>`;
    
    if (window.renderMath) {
        renderMath(container);
    }
}

async function deleteStudentHistoryItem(historyId) {
    if (!historyId || !authToken) return;
    if (!confirm("Bạn có chắc chắn muốn xóa bài thi này khỏi lịch sử không?")) return;

    try {
        const res = await fetch(`${API_BASE_URL}/api/student/history/${historyId}?student_token=${encodeURIComponent(authToken)}`, {
            method: 'DELETE'
        });
        const data = await res.json();
        if (res.ok && data.status === 'success') {
            showToast("Đã xóa bài thi khỏi lịch sử thành công!", "success");
            rawStudentHistory = rawStudentHistory.filter(x => x.id !== historyId);
            studentHistoryTotal = Math.max(0, studentHistoryTotal - 1);
            updateStudentHistoryKPIs();
            renderStudentHistoryList();
        } else {
            alert("Lỗi khi xóa bài thi: " + (data.detail || data.message || "Lỗi không xác định"));
        }
    } catch(err) {
        console.error("Lỗi khi xóa:", err);
        alert("Lỗi kết nối khi xóa bài thi.");
    }
}

async function loadTeacherQuizzes() {
    const grid = document.getElementById('teacherQuizGrid');
    if (grid && (!rawTeacherQuizzes || rawTeacherQuizzes.length === 0)) {
        grid.innerHTML = renderHntnInlineLoader('Đang tải danh sách đề thi...', 'Hệ thống đang đồng bộ dữ liệu giáo viên...', 80);
    }
    try {
        await ensureFreshAuthToken();
        let res = await fetch(`${API_BASE_URL}/api/teacher/quizzes?teacher_token=${encodeURIComponent(authToken)}`);
        if ((res.status === 401 || res.status === 403) && typeof tryRefreshAuthToken === 'function') {
            const refreshed = await tryRefreshAuthToken();
            if (refreshed && getLatestAuthToken()) {
                res = await fetch(`${API_BASE_URL}/api/teacher/quizzes?teacher_token=${encodeURIComponent(authToken)}`);
            }
        }
        const data = (await safeReadJsonResponse(res)) || {};
        if (res.status === 401 || res.status === 403) {
            console.warn(`Phiên đăng nhập giáo viên đã hết hạn hoặc không hợp lệ (${res.status}).`);
            showToast("Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.", "warning");
            setTimeout(() => { logout(); }, 1200);
            return;
        }
        if (res.ok && data.status === 'success') {
            rawTeacherQuizzes = data.data || [];
            
            // Tính toán số liệu thống kê
            let total = 0;
            let openCount = 0;
            let lockedCount = 0;
            let trashCount = 0;
            let totalQues = 0;

            rawTeacherQuizzes.forEach(q => {
                if (q.status === 'trashed') {
                    trashCount++;
                } else {
                    total++;
                    totalQues += (q.question_count || 0);
                    if (q.status === 'published') openCount++;
                    else lockedCount++;
                }
            });

            // Cập nhật dải thống kê
            const elTotal = document.getElementById('statTotalQuizzes');
            const elOpen = document.getElementById('statOpenQuizzes');
            const elLocked = document.getElementById('statLockedQuizzes');
            const elQues = document.getElementById('statTotalQuestions');
            if (elTotal) elTotal.innerText = total;
            if (elOpen) elOpen.innerText = openCount;
            if (elLocked) elLocked.innerText = lockedCount;
            if (elQues) elQues.innerText = totalQues;

            // Cập nhật số đếm trên các Tab lọc
            const fcAll = document.getElementById('filterCountAll');
            const fcPub = document.getElementById('filterCountPublished');
            const fcLock = document.getElementById('filterCountLocked');
            const fcTrash = document.getElementById('filterCountTrash');
            if (fcAll) fcAll.innerText = total;
            if (fcPub) fcPub.innerText = openCount;
            if (fcLock) fcLock.innerText = lockedCount;
            if (fcTrash) fcTrash.innerText = trashCount;

            renderFilteredQuizzes();
        }
    } catch(e) { 
        console.error("Lỗi tải danh sách đề", e); 
        showToast("Lỗi kết nối máy chủ khi tải danh sách đề thi", "error");
    }
}

function copyQuizCode(quizId) {
    if (!quizId) return;
    navigator.clipboard.writeText(quizId).then(() => {
        showToast(`Đã sao chép mã đề: ${quizId}`, 'success');
    }).catch(() => {
        prompt("Mã đề thi:", quizId);
    });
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

function getQuizExamUrl(quizId, quizTitle = '') {
    if (!quizId) return '';
    const origin = (window.location.origin && window.location.origin !== "null") ? window.location.origin : "";
    let slug = slugifyVietnamese(quizTitle);
    if (!slug && typeof rawTeacherQuizzes !== 'undefined' && Array.isArray(rawTeacherQuizzes)) {
        const found = rawTeacherQuizzes.find(q => q && q.id === quizId);
        if (found && found.title) {
            slug = slugifyVietnamese(found.title);
        }
    }
    if (!slug && typeof allTeacherQuizzes !== 'undefined' && Array.isArray(allTeacherQuizzes)) {
        const found = allTeacherQuizzes.find(q => q && q.id === quizId);
        if (found && found.title) {
            slug = slugifyVietnamese(found.title);
        }
    }
    if (!slug && typeof currentStatsQuizId !== 'undefined' && currentStatsQuizId === quizId && typeof currentStatsQuizTitle !== 'undefined' && currentStatsQuizTitle) {
        slug = slugifyVietnamese(currentStatsQuizTitle);
    }
    const cleanId = encodeURIComponent(quizId);
    return slug ? `${origin}/thi/${cleanId}/${slug}` : `${origin}/thi/${cleanId}`;
}

function copyQuizLink(quizId, quizTitle = '', triggerBtn = null) {
    if (!quizId) return;
    if (!quizTitle && typeof rawTeacherQuizzes !== 'undefined' && Array.isArray(rawTeacherQuizzes)) {
        const found = rawTeacherQuizzes.find(q => q && q.id === quizId);
        if (found && found.title) quizTitle = found.title;
    }
    const fullUrl = getQuizExamUrl(quizId, quizTitle);
    const markCopied = () => {
        showToast("Đã sao chép link làm bài thi cho học sinh", 'success');
        if (triggerBtn && triggerBtn.classList) {
            const origHtml = triggerBtn.dataset.origHtml || triggerBtn.innerHTML;
            triggerBtn.dataset.origHtml = origHtml;
            triggerBtn.classList.add('is-copied');
            triggerBtn.innerHTML = `<i class="ri-check-line"></i> <span>Đã sao chép</span>`;
            clearTimeout(triggerBtn._copyTimer);
            triggerBtn._copyTimer = setTimeout(() => {
                triggerBtn.classList.remove('is-copied');
                triggerBtn.innerHTML = origHtml;
            }, 1500);
        }
    };
    navigator.clipboard.writeText(fullUrl).then(markCopied).catch(() => {
        prompt("Sao chép link làm bài thi:", fullUrl);
    });
}

// ========================================================
// MODAL TÙY CHỌN XUẤT FILE WORD (.DOCX) CHUẨN IN ẤN
// ========================================================
let currentExportQuizId = null;

function exportQuizDocx(quizId, quizTitle = "") {
    if (!quizId) {
        window.location.href = '/export';
        return;
    }
    try {
        const transient = sessionStorage.getItem('export_quiz_data');
        if (transient) {
            const parsed = JSON.parse(transient);
            const trId = parsed.quiz_id || parsed.id;
            if (trId && trId !== quizId) {
                sessionStorage.removeItem('export_quiz_data');
            }
        }
        if (quizTitle) {
            sessionStorage.setItem(`export_quiz_title_${quizId}`, quizTitle);
        }
    } catch (e) {}
    window.location.href = `/export/${encodeURIComponent(quizId)}`;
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
        titleEl.textContent = quizTitle || "Đề thi trắc nghiệm";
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

// ========================================================
// BẢNG THỐNG KÊ ĐIỂM THI & QUẢN LÝ KẾT QUẢ HỌC SINH (KẾT HỢP ĐIỂM & GIÁM SÁT)
// ========================================================
let currentStatsQuizId = null;
let currentStatsQuizTitle = "";
let currentStatsData = null;
let currentStatsActiveSubTab = 'students';
let currentDetailStudent = null;
let currentDetailFilter = 'all';

async function openQuizStats(quizId, quizTitle, forceRefresh = false) {
    if (quizId && window.location.pathname !== `/giao-vien/de/${quizId}`) {
        history.pushState({ page: 'quiz_stats', quizId: quizId }, '', `/giao-vien/de/${quizId}`);
    }
    currentStatsQuizId = quizId;
    currentStatsQuizTitle = (quizTitle && quizTitle !== 'Thống kê đề thi') ? quizTitle : '';
    
    // Ẩn Dashboard giáo viên & các màn hình khác, mở Bảng thống kê điểm thi
    const teacherDash = document.getElementById('teacherDashboard');
    const statsDash = document.getElementById('quizStatsDashboard');
    const welcomeEl = document.getElementById('welcomeScreen');
    const creationHub = document.getElementById('creationHub');
    const studentDash = document.getElementById('studentDashboard');
    const quizContainer = document.getElementById('quiz-container');
    const scoreBoard = document.getElementById('score-board');
    const studentHeader = document.getElementById('studentHeader');

    if (welcomeEl) welcomeEl.style.display = 'none';
    if (creationHub) creationHub.style.display = 'none';
    if (studentDash) studentDash.style.display = 'none';
    if (quizContainer) quizContainer.replaceChildren();
    if (scoreBoard) scoreBoard.style.display = 'none';
    if (studentHeader) studentHeader.style.display = 'none';
    if (teacherDash) teacherDash.style.display = 'none';

    if (!statsDash) return;
    statsDash.style.display = 'block';
    
    // Cập nhật tiêu đề & mã đề
    const titleEl = document.getElementById('quizStatsTitle');
    if (titleEl) {
        titleEl.innerText = currentStatsQuizTitle ? ("Thống kê: " + currentStatsQuizTitle) : "Thống kê điểm thi";
    }
    
    const subTitleEl = document.getElementById('quizStatsSubtitle');
    if (subTitleEl) subTitleEl.innerHTML = `Mã đề <span class="td-code-inline">${escapeHtml(quizId)}</span>`;
    
    // Hiển thị trạng thái đang tải
    const loadingArea = document.getElementById('quizStatsLoading');
    const tabStudents = document.getElementById('statsTabContentStudents');
    const tabAnalytics = document.getElementById('statsTabContentAnalytics');
    
    if (loadingArea) {
        loadingArea.style.display = 'block';
        loadingArea.innerHTML = renderHntnInlineLoader('Đang tải dữ liệu điểm thi...', 'Hệ thống đang tổng hợp bài làm và phổ điểm...', 80);
    }
    if (tabStudents) tabStudents.style.display = 'none';
    if (tabAnalytics) tabAnalytics.style.display = 'none';
    
    try {
        let data = null;
        let lastErr = null;
        
        // 1. Cố gắng kết nối qua API_BASE_URL trước (Localhost hoặc Domain hiện tại)
        const primaryUrl = `${API_BASE_URL}/api/teacher/quiz_analytics/${quizId}?teacher_token=${encodeURIComponent(authToken || '')}${forceRefresh ? '&force_refresh=true' : ''}`;
        try {
            const res = await fetch(primaryUrl);
            if (res.ok) {
                data = await res.json();
            } else {
                let errJson = null;
                try { errJson = await res.json(); } catch(e) {}
                lastErr = new Error(errJson?.detail || `Máy chủ phản hồi mã lỗi ${res.status}`);
            }
        } catch(fetchErr) {
            lastErr = fetchErr;
        }

        // 2. Tự động Fallback sang Máy chủ Production Cloud nếu Localhost / URL hiện tại không phản hồi
        if ((!data || data.status !== 'success') && API_BASE_URL !== PROD_BACKEND_URL) {
            try {
                console.warn("Máy chủ hiện tại không phản hồi, tự động chuyển sang Cloud Backend:", PROD_BACKEND_URL);
                const fallbackUrl = `${PROD_BACKEND_URL}/api/teacher/quiz_analytics/${quizId}?teacher_token=${encodeURIComponent(authToken || '')}${forceRefresh ? '&force_refresh=true' : ''}`;
                const resFallback = await fetch(fallbackUrl);
                if (resFallback.ok) {
                    data = await resFallback.json();
                    lastErr = null;
                }
            } catch(fbErr) {
                // Giữ lỗi cuối cùng để thông báo nếu cả 2 đều thất bại
            }
        }
        
        if (loadingArea) loadingArea.style.display = 'none';
        
        if (!data || data.status !== 'success') {
            if (tabStudents) {
                tabStudents.style.display = 'block';
                const errorDetail = lastErr ? lastErr.message : (data?.detail || 'Không thể kết nối máy chủ.');
                tabStudents.innerHTML = `
                    <div style="text-align:center; padding: 40px 20px; color: var(--danger);">
                        <i class="ri-server-line" style="font-size: 2.8rem; color: #ef4444;"></i>
                        <h4 style="margin: 12px 0 6px 0; font-size: 1.15rem; color: var(--text-dark);">Chưa nhận được phản hồi từ máy chủ Backend</h4>
                        <p style="color: var(--text-muted); max-width: 480px; margin: 0 auto 16px auto; font-size: 0.92rem; line-height: 1.5;">
                            Mạng Internet của bạn vẫn hoạt động bình thường. Tuy nhiên máy chủ Backend chưa được khởi động hoặc đang ở trạng thái ngủ (Cold Start).
                            <br><small style="color: #94a3b8;">(${escapeHtml(errorDetail)})</small>
                        </p>
                        <button class="btn-primary" style="padding: 9px 22px; font-weight: 600;" onclick="openQuizStats('${quizId}', '${(quizTitle || '').replace(/'/g, "\\'")}', true)">
                            <i class="ri-refresh-line"></i> Bấm để thử lại ngay
                        </button>
                    </div>
                `;
            }
            return;
        }
        
        currentStatsData = data;
        if (data.title) {
            currentStatsQuizTitle = data.title;
            const titleEl = document.getElementById('quizStatsTitle');
            if (titleEl) titleEl.innerText = "Thống kê: " + data.title;
            document.title = `Thống kê điểm thi: ${data.title} - HocNhanhTN`;
        }
        
        // Cập nhật thời điểm tải mới nhất
        const timeEl = document.getElementById('quizStatsUpdatedTime');
        const nowStr = new Date().toLocaleTimeString('vi-VN');
        if (timeEl) timeEl.textContent = `Cập nhật lúc ${nowStr}`;
        
        // Cập nhật các thẻ KPI tổng quan
        const kpiSubs = document.getElementById('kpiTotalSubs');
        const kpiAvg = document.getElementById('kpiAvgScore');
        const kpiMax = document.getElementById('kpiMaxScore');
        const kpiMin = document.getElementById('kpiMinScore');
        
        if (kpiSubs) kpiSubs.innerText = data.total_submissions || 0;
        if (kpiAvg) kpiAvg.innerText = data.total_submissions > 0 ? (data.average_score || 0) + 'đ' : '--';
        if (kpiMax) kpiMax.innerText = data.total_submissions > 0 ? (data.max_score || 0) + 'đ' : '--';
        if (kpiMin) kpiMin.innerText = data.total_submissions > 0 ? (data.min_score || 0) + 'đ' : '--';

        // Đồng bộ số lượt làm vào danh sách đề thi giáo viên nếu có
        if (typeof rawTeacherQuizzes !== 'undefined' && Array.isArray(rawTeacherQuizzes)) {
            const targetQuiz = rawTeacherQuizzes.find(q => q.id === quizId);
            if (targetQuiz) {
                targetQuiz.total_submissions = data.total_submissions || 0;
                targetQuiz.submission_count = data.total_submissions || 0;
                const elCount = document.getElementById(`subs_count_${quizId}`);
                if (elCount) elCount.innerText = targetQuiz.total_submissions;
                const elListCount = document.getElementById(`subs_count_list_${quizId}`);
                if (elListCount) elListCount.innerText = targetQuiz.total_submissions;
            }
        }
        
        // Cập nhật số lượng học sinh trên Tab Header
        const tabStudentCountEl = document.getElementById('statsTabStudentCount');
        if (tabStudentCountEl) tabStudentCountEl.innerText = data.total_submissions || 0;
        
        // Cập nhật Banner cấu hình bài thi của giáo viên
        const bannerEl = document.getElementById('statsQuizSettingsBanner');
        const chipsEl = document.getElementById('statsQuizSettingsChips');
        const descRow = document.getElementById('statsQuizDescriptionRow');
        const descText = document.getElementById('statsQuizDescriptionText');
        
        if (bannerEl && chipsEl) {
            const st = data.settings || {};
            const chips = [];
            
            chips.push(`<span class="td-meta-chip">${data.mode === 'practice' ? 'Luyện tập' : 'Phòng thi'}</span>`);
            if (data.time_limit && data.time_limit > 0) {
                chips.push(`<span class="td-meta-chip">${data.time_limit} phút</span>`);
            } else {
                chips.push(`<span class="td-meta-chip">Thời gian tự do</span>`);
            }
            
            let reqs = ['họ tên'];
            if (st.req_class) reqs.push('lớp');
            if (st.req_school) reqs.push('trường');
            if (st.req_sbd) reqs.push('SBD');
            chips.push(`<span class="td-meta-chip">Thu thập: ${reqs.join(', ')}</span>`);
            
            if (st.show_score === 'never') {
                chips.push(`<span class="td-meta-chip td-meta-chip-warn">Bảo mật điểm</span>`);
            } else if (st.show_score === 'after_closed') {
                chips.push(`<span class="td-meta-chip">Điểm mở khi hết giờ</span>`);
            } else {
                chips.push(`<span class="td-meta-chip">Xem điểm ngay</span>`);
            }
            
            if (st.show_answers === 'never') {
                chips.push(`<span class="td-meta-chip td-meta-chip-warn">Khóa đáp án</span>`);
            } else if (st.show_answers === 'after_closed' || st.show_answers === 'after_all') {
                chips.push(`<span class="td-meta-chip">Đáp án mở khi hết giờ</span>`);
            }
            
            if (st.detect_tab) {
                chips.push(`<span class="td-meta-chip td-meta-chip-warn">Giám sát rời tab (tối đa ${st.max_tab_violations || 3} lần)</span>`);
            }
            if (st.leaderboard === false) {
                chips.push(`<span class="td-meta-chip">Tắt BXH</span>`);
            }
            
            chipsEl.innerHTML = chips.join('');
            bannerEl.style.display = 'block';
            
            if (data.description && data.description.trim()) {
                if (descText) descText.textContent = data.description.trim();
                if (descRow) descRow.style.display = 'flex';
            } else if (descRow) {
                descRow.style.display = 'none';
            }
        }
        
        // Khởi tạo danh sách lớp cho bộ lọc
        const classSelect = document.getElementById('statsClassFilterSelect');
        if (classSelect) {
            const classes = Array.from(new Set((data.students || []).map(s => (s.class_name || '').trim()).filter(Boolean))).sort();
            classSelect.innerHTML = `<option value="all">Tất cả các lớp (${(data.students || []).length})</option>` +
                classes.map(c => `<option value="${escapeHtml(c)}">Lớp ${escapeHtml(c)}</option>`).join('');
        }
        
        // Render nội dung cả 2 tab
        renderStatsStudentsTab();
        renderStatsAnalyticsTab();
        
        // Chuyển sang sub-tab đang chọn
        switchStatsSubTab(currentStatsActiveSubTab || 'students');
        
    } catch(err) {
        console.error("openQuizStats error:", err);
        if (loadingArea) loadingArea.style.display = 'none';
        if (tabStudents) {
            tabStudents.style.display = 'block';
            tabStudents.innerHTML = `
                <div style="text-align:center; padding: 40px 20px; color: var(--danger);">
                    <i class="ri-server-line" style="font-size: 2.8rem; color: #f59e0b;"></i>
                    <h4 style="margin: 12px 0 6px 0; font-size: 1.15rem; color: var(--text-dark);">Dịch vụ máy chủ chưa phản hồi</h4>
                    <p style="color: var(--text-muted); max-width: 480px; margin: 0 auto 16px auto; font-size: 0.92rem; line-height: 1.5;">
                        Mạng Internet của bạn vẫn hoạt động bình thường. Máy chủ Backend đang được khởi động lại hoặc chưa sẵn sàng. Vui lòng thử lại sau vài giây.
                        <br><small style="color: #94a3b8;">(${escapeHtml(err.message || 'Lỗi kết nối')})</small>
                    </p>
                    <button class="btn-primary" style="padding: 9px 22px; font-weight: 600;" onclick="openQuizStats('${quizId}', '${(quizTitle || '').replace(/'/g, "\\'")}', true)">
                        <i class="ri-refresh-line"></i> Bấm để thử lại ngay
                    </button>
                </div>
            `;
        }
    }
}

function switchStatsSubTab(tabName) {
    currentStatsActiveSubTab = tabName;
    const tabStudentsBtn = document.getElementById('tabBtnStatsStudents');
    const tabAnalyticsBtn = document.getElementById('tabBtnStatsAnalytics');
    const tabStudentsContent = document.getElementById('statsTabContentStudents');
    const tabAnalyticsContent = document.getElementById('statsTabContentAnalytics');
    
    if (tabName === 'analytics') {
        if (tabStudentsBtn) tabStudentsBtn.classList.remove('active');
        if (tabAnalyticsBtn) tabAnalyticsBtn.classList.add('active');
        if (tabStudentsContent) tabStudentsContent.style.display = 'none';
        if (tabAnalyticsContent) tabAnalyticsContent.style.display = 'block';
    } else {
        if (tabStudentsBtn) tabStudentsBtn.classList.add('active');
        if (tabAnalyticsBtn) tabAnalyticsBtn.classList.remove('active');
        if (tabStudentsContent) tabStudentsContent.style.display = 'block';
        if (tabAnalyticsContent) tabAnalyticsContent.style.display = 'none';
    }
}

function closeQuizStats() {
    const statsDash = document.getElementById('quizStatsDashboard');
    const teacherDash = document.getElementById('teacherDashboard');
    const welcomeEl = document.getElementById('welcomeScreen');
    if (welcomeEl) welcomeEl.style.display = 'none';
    if (statsDash) statsDash.style.display = 'none';
    if (teacherDash) teacherDash.style.display = 'block';
    currentStatsQuizId = null;
    if (window.location.pathname.startsWith('/giao-vien/de/')) {
        history.pushState({ page: 'teacher' }, '', '/giao-vien');
    }
    const grid = document.getElementById('teacherQuizGrid');
    const listWrap = document.getElementById('teacherQuizList');
    const hasRows = (grid && grid.children && grid.children.length > 0) || (listWrap && listWrap.children && listWrap.children.length > 0);
    if (!hasRows) {
        loadTeacherQuizzes();
    } else {
        renderFilteredQuizzes();
    }
}

function refreshQuizStatsNow() {
    if (!currentStatsQuizId) return;
    const btn = document.getElementById('btnRefreshStats');
    if (btn) {
        btn.innerHTML = `<i class="ri-loader-4-line ri-spin"></i> <span>Đang làm mới...</span>`;
        btn.disabled = true;
    }
    openQuizStats(currentStatsQuizId, currentStatsQuizTitle, true).finally(() => {
        if (btn) {
            btn.innerHTML = `<i class="ri-refresh-line"></i> <span>Làm mới</span>`;
            btn.disabled = false;
        }
    });
}

function renderStatsStudentsTab() {
    const tbody = document.getElementById('statsStudentsTableBody');
    if (!tbody || !currentStatsData) return;
    
    const students = currentStatsData.students || [];
    if (students.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="9" style="text-align: center; padding: 40px 20px; color: var(--text-muted);">
                    <div style="font-size: 2.2rem; color: #cbd5e1; margin-bottom: 8px;"><i class="ri-user-unfollow-line"></i></div>
                    <div style="font-weight: 700; font-size: 1.05rem; color: var(--text-dark);">Chưa có học sinh nào nộp bài</div>
                    <div style="font-size: 0.88rem; margin-top: 4px;">Chia sẻ link đề thi hoặc mã đề cho học sinh để bắt đầu nhận bài làm.</div>
                </td>
            </tr>
        `;
        return;
    }
    
    filterStatsStudentsTable();
}

function filterStatsStudentsTable() {
    const tbody = document.getElementById('statsStudentsTableBody');
    if (!tbody || !currentStatsData) return;
    
    const students = currentStatsData.students || [];
    const searchVal = (document.getElementById('statsStudentSearchInput')?.value || '').toLowerCase().trim();
    const selectedClass = (document.getElementById('statsClassFilterSelect')?.value || 'all').trim();
    
    let filtered = students.filter(s => {
        // Lọc theo lớp học được chọn
        if (selectedClass !== 'all' && (s.class_name || '').trim() !== selectedClass) {
            return false;
        }
        // Lọc theo từ khóa tìm kiếm (Tên, Lớp, Trường, Số báo danh)
        if (!searchVal) return true;
        const nameMatch = (s.student_name || '').toLowerCase().includes(searchVal);
        const classMatch = (s.class_name || '').toLowerCase().includes(searchVal);
        const schoolMatch = (s.school_name || '').toLowerCase().includes(searchVal);
        const sbdMatch = (s.sbd || '').toLowerCase().includes(searchVal);
        return nameMatch || classMatch || schoolMatch || sbdMatch;
    });
    
    if (filtered.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="9" style="text-align: center; padding: 28px 16px; color: var(--text-muted);">
                    <div style="font-size: 1.8rem; color: #cbd5e1; margin-bottom: 6px;"><i class="ri-search-2-line"></i></div>
                    Không tìm thấy học sinh nào khớp với điều kiện tìm kiếm.
                </td>
            </tr>
        `;
        return;
    }
    
    tbody.innerHTML = filtered.map((s, index) => {
        const origIndex = students.indexOf(s);
        const timeStr = (s.time_elapsed && s.time_elapsed > 0) ? formatTime(s.time_elapsed) : '--';
        const scoreVal = `<span class="td-score-val">${s.scaled_score}đ</span>`;
        const sMaxScore = (s.max_score && Number(s.max_score) > 0) ? Number(s.max_score) : s.total_questions;
        const correctStr = (sMaxScore && Number(sMaxScore) !== Number(s.total_questions))
            ? `<span style="font-weight: 500;">${s.raw_score}/${sMaxScore}đ</span> <span class="td-muted-cell">(${s.total_questions} câu)</span>`
            : `<span>${s.raw_score}/${s.total_questions}</span>`;
        const dateStr = s.submitted_at || '--';
        const sbdVal = s.sbd ? `<span class="td-code-inline">${escapeHtml(s.sbd)}</span>` : '<span class="td-muted-cell">--</span>';
        const classVal = s.class_name ? `<span>${escapeHtml(s.class_name)}</span>` : '<span class="td-muted-cell">--</span>';
        const schoolVal = s.school_name ? `<span class="td-muted-cell" title="${escapeHtml(s.school_name)}">${escapeHtml(s.school_name)}</span>` : '<span class="td-muted-cell">--</span>';
        const guestTag = s.is_guest
            ? `<span class="td-inline-tag td-inline-tag-warn" title="Thí sinh tự do (tự động xóa sau 24h)">Tự do (24h)</span>`
            : '';
        const tabTag = ((s.tab_switch_count && s.tab_switch_count > 0) || (s.cheat_flags && s.cheat_flags.length > 0))
            ? `<span class="td-inline-tag td-inline-tag-danger" title="Ghi nhận rời màn hình thi ${s.tab_switch_count || 1} lần">Rời tab ${s.tab_switch_count || 1} lần</span>`
            : '';
        
        return `
            <tr class="td-clickable-row" onclick="showStudentStatsDetail(${origIndex})">
                <td class="td-col-center td-muted-cell">${index + 1}</td>
                <td class="td-col-center">${sbdVal}</td>
                <td>
                    <div class="td-student-cell">
                        <div class="td-avatar-sm">${escapeHtml((s.student_name || 'H').charAt(0).toUpperCase())}</div>
                        <div>
                            <div class="td-student-name-row">
                                <span class="td-student-name">${escapeHtml(s.student_name)}</span>
                                ${guestTag}
                                ${tabTag}
                            </div>
                            <div class="td-student-date">${escapeHtml(dateStr)}</div>
                        </div>
                    </div>
                </td>
                <td class="td-col-center">${classVal}</td>
                <td>${schoolVal}</td>
                <td class="td-col-right">${scoreVal}</td>
                <td class="td-col-center td-muted-cell">${correctStr}</td>
                <td class="td-col-right td-col-time td-muted-cell">${timeStr}</td>
                <td class="td-col-center" onclick="event.stopPropagation()">
                    <button type="button" class="td-btn-card-ghost" style="height: 32px; padding: 0 12px;" onclick="showStudentStatsDetail(${origIndex})">
                        Chi tiết
                    </button>
                </td>
            </tr>
        `;
    }).join('');
}

window.exportStatsScoreTableToExcel = function() {
    if (!currentStatsData || !currentStatsData.students || currentStatsData.students.length === 0) {
        return alert("Chưa có dữ liệu bài nộp để xuất bảng điểm!");
    }
    const students = currentStatsData.students;
    const title = currentStatsQuizTitle || currentStatsData.title || "Bang_Diem";
    
    // Tạo nội dung CSV chuẩn UTF-8 có BOM (tương thích mở trực tiếp trong Excel không lỗi font tiếng Việt)
    let csv = "\uFEFF";
    csv += `"STT","Số báo danh","Họ và tên","Lớp","Trường","Điểm hệ 10","Số câu đúng","Tổng số câu","Thời gian làm bài (giây)","Thời gian làm","Số lần rời tab","Thời gian nộp bài","Phân loại thí sinh"\n`;
    
    students.forEach((s, idx) => {
        const stt = idx + 1;
        const sbd = `"${(s.sbd || '').replace(/"/g, '""')}"`;
        const name = `"${(s.student_name || 'Ẩn danh').replace(/"/g, '""')}"`;
        const className = `"${(s.class_name || '').replace(/"/g, '""')}"`;
        const schoolName = `"${(s.school_name || '').replace(/"/g, '""')}"`;
        const score = s.scaled_score !== undefined ? s.scaled_score : '';
        const rawScore = s.raw_score !== undefined ? s.raw_score : '';
        const totalQ = s.total_questions || '';
        const timeSec = s.time_elapsed || 0;
        const timeFmt = `"${formatTime(s.time_elapsed || 0)}"`;
        const tabSwitch = s.tab_switch_count || 0;
        const submittedAt = `"${(s.submitted_at || '').replace(/"/g, '""')}"`;
        const role = s.is_guest ? '"Tự do (24h)"' : '"Chính thức"';
        
        csv += `${stt},${sbd},${name},${className},${schoolName},${score},${rawScore},${totalQ},${timeSec},${timeFmt},${tabSwitch},${submittedAt},${role}\n`;
    });
    
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    const safeTitle = title.replace(/[^a-zA-Z0-9_\u00C0-\u024F\u1EA0-\u1EF9]/g, '_');
    link.href = URL.createObjectURL(blob);
    link.download = `BangDiem_${safeTitle}_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    if (typeof showToast === 'function') {
        showToast("✓ Đã tải xuống file bảng điểm Excel / CSV!");
    }
};

function renderStatsAnalyticsTab() {
    const container = document.getElementById('statsAnalyticsContainer');
    if (!container || !currentStatsData) return;
    
    const data = currentStatsData;
    if (data.total_submissions === 0) {
        container.innerHTML = `
            <div class="td-empty-state">
                <i class="ri-bar-chart-2-line"></i>
                <div class="td-empty-title">Chưa có dữ liệu phổ điểm</div>
                <p class="td-empty-desc">Cần ít nhất 1 bài nộp để tổng hợp biểu đồ phổ điểm và phân tích câu hỏi khó</p>
            </div>
        `;
        return;
    }
    
    // 1. Biểu đồ phổ điểm cột đứng
    const bands = data.score_bands || {};
    const bandEntries = Object.entries(bands);
    const maxBandVal = Math.max(...bandEntries.map(([, c]) => Number(c) || 0), 1);

    const colsHtml = bandEntries.map(([band, rawCount]) => {
        const count = Number(rawCount) || 0;
        const pct = Math.round((count / data.total_submissions) * 100);
        const heightPct = count > 0 ? Math.max(Math.round((count / maxBandVal) * 100), 4) : 0;
        const isPeak = count > 0 && count === maxBandVal;
        const title = `Thang ${band}: ${count} học sinh (${pct}%)`;
        return `
            <div class="td-dist-col" title="${escapeHtml(title)}">
                <span class="td-dist-val">${count}</span>
                <div class="td-dist-bar ${isPeak ? 'is-peak' : ''}" style="height: ${heightPct}%;"></div>
            </div>
        `;
    }).join('');

    const labelsHtml = bandEntries.map(([band]) => `<span class="td-dist-label">${escapeHtml(band)}</span>`).join('');
    
    // 2. Top câu hỏi học sinh hay làm sai nhất
    let hardestInnerHtml = '';
    if (data.hardest_questions && data.hardest_questions.length > 0) {
        hardestInnerHtml = `<div class="td-hardest-list">` + data.hardest_questions.map(hq => {
            const rate = Math.max(0, Math.min(100, Number(hq.accuracy_rate) || 0));
            return `
                <div class="td-hardest-item">
                    <div class="td-hardest-head">
                        <span class="td-hardest-qnum">Câu ${hq.question_index}</span>
                        <span class="td-hardest-rate">Đúng ${rate}% (${hq.correct_count}/${data.total_submissions})</span>
                    </div>
                    <div class="td-progress-track">
                        <div class="td-progress-fill" style="width: ${rate}%;"></div>
                    </div>
                    <div class="td-hardest-preview">${escapeHtml(hq.question_preview || '')}</div>
                </div>
            `;
        }).join('') + `</div>`;
    } else {
        hardestInnerHtml = `<p class="td-empty-desc">Chưa ghi nhận câu hỏi nào có tỷ lệ sai nổi bật</p>`;
    }
    
    // 3. Tỷ lệ đúng toàn bộ đề thi
    let allQStatsHtml = '';
    if (data.question_stats && data.question_stats.length > 0) {
        const cells = data.question_stats.map(qs => {
            const rate = Number(qs.accuracy_rate) || 0;
            const dotClass = rate >= 70 ? 'td-dot-open' : (rate >= 40 ? 'td-dot-warn' : 'td-dot-danger');
            return `
                <div class="td-qmap-cell">
                    <div class="td-qmap-top">
                        <span>Câu ${qs.question_index}</span>
                        <span class="td-dot ${dotClass}"></span>
                    </div>
                    <div class="td-qmap-val">${rate}%</div>
                </div>
            `;
        }).join('');
        allQStatsHtml = `
            <div class="td-analytics-card td-analytics-full">
                <h4 class="td-card-heading">
                    <span>Tỷ lệ đúng theo từng câu</span>
                    <span class="td-card-heading-meta">${data.question_stats.length} câu</span>
                </h4>
                <div class="td-qmap-grid">${cells}</div>
            </div>
        `;
    }
    
    container.innerHTML = `
        <div class="td-analytics-grid">
            <div class="td-analytics-card">
                <h4 class="td-card-heading">
                    <span>Phổ điểm thang 10</span>
                    <span class="td-card-heading-meta">${data.total_submissions} bài nộp</span>
                </h4>
                <div class="td-dist-chart-scroll">
                    <div class="td-dist-chart">${colsHtml}</div>
                    <div class="td-dist-labels">${labelsHtml}</div>
                </div>
            </div>
            <div class="td-analytics-card">
                <h4 class="td-card-heading">Top câu dễ sai nhất</h4>
                ${hardestInnerHtml}
            </div>
        </div>
        ${allQStatsHtml}
    `;
    
    if (typeof renderMath === 'function') renderMath();
}

function showStudentStatsDetail(index) {
    if (!currentStatsData || !currentStatsData.students || !currentStatsData.students[index]) return;
    
    currentDetailStudent = currentStatsData.students[index];
    currentDetailFilter = 'all';
    
    const s = currentDetailStudent;
    const modal = document.getElementById('studentDetailsModal');
    const headerName = document.getElementById('studentDetailsHeaderName');
    const headerSub = document.getElementById('studentDetailsHeaderSub');
    if (!modal) return;
    
    if (headerName) headerName.innerText = s.student_name || 'Học sinh';
    
    const candidateBadges = [];
    if (s.sbd) candidateBadges.push(`SBD: <b style="color: #0f172a; font-family: monospace;">${escapeHtml(s.sbd)}</b>`);
    if (s.class_name) candidateBadges.push(`Lớp: <b style="color: #1d4ed8;">${escapeHtml(s.class_name)}</b>`);
    if (s.school_name) candidateBadges.push(`Trường: <b style="color: #334155;">${escapeHtml(s.school_name)}</b>`);
    candidateBadges.push(`Nộp bài: <b>${s.submitted_at || '--'}</b>`);
    candidateBadges.push(`Thời gian: <b>${formatTime(s.time_elapsed)}</b>`);

    const guestBadge = s.is_guest 
        ? `<span style="background: #fef3c7; color: #b45309; font-weight: 700; font-size: 0.75rem; padding: 2px 7px; border-radius: 4px; border: 1px solid #fde68a;"><i class="ri-time-line"></i> Tự do</span>` 
        : `<span style="background: #ecfdf5; color: #047857; font-weight: 700; font-size: 0.75rem; padding: 2px 7px; border-radius: 4px; border: 1px solid #a7f3d0;"><i class="ri-shield-user-line"></i> Chính thức</span>`;
    const cheatBadge = ((s.tab_switch_count && s.tab_switch_count > 0) || (s.cheat_flags && s.cheat_flags.length > 0))
        ? `<span style="background: #fee2e2; color: #b91c1c; font-weight: 700; font-size: 0.75rem; padding: 2px 7px; border-radius: 4px; border: 1px solid #fca5a5;"><i class="ri-alarm-warning-fill"></i> Rời tab ${s.tab_switch_count || 1} lần</span>`
        : '';
        
    if (headerSub) {
        headerSub.innerHTML = `
            <div style="display: flex; flex-wrap: wrap; gap: 8px 12px; margin-top: 5px; align-items: center;">
                ${candidateBadges.map(item => `<span>${item}</span>`).join(' • ')}
                ${guestBadge}
                ${cheatBadge}
            </div>
        `;
    }
    
    modal.style.display = 'flex';
    renderStudentDetailBody();
}

function closeStudentDetailsModal() {
    const modal = document.getElementById('studentDetailsModal');
    if (modal) modal.style.display = 'none';
}

function setStudentDetailFilter(filter) {
    currentDetailFilter = filter;
    renderStudentDetailBody();
}

function renderStudentDetailBody() {
    const body = document.getElementById('studentDetailsBody');
    if (!body || !currentDetailStudent || !currentStatsData) return;
    
    const s = currentDetailStudent;
    const questions = currentStatsData.questions_brief || [];
    const userAnswers = s.answers || {};
    const resultsList = s.results || [];
    
    // Map backend results if available
    const resultsMap = {};
    if (Array.isArray(resultsList)) {
        resultsList.forEach(item => {
            if (item && item.question_index !== undefined) {
                resultsMap[item.question_index] = item;
            }
        });
    }
    
    let correctCount = 0;
    let wrongCount = 0;
    let skippedCount = 0;
    
    // Đánh giá từng câu hỏi
    const evaluatedQuestions = questions.map((q, qIndex) => {
        const qType = getRealQuestionType(q);
        const serverItem = resultsMap[qIndex] || resultsMap[String(qIndex)];
        let userAnswer = userAnswers[qIndex] !== undefined ? userAnswers[qIndex] : userAnswers[String(qIndex)];
        let correctAnswer = (serverItem && serverItem.correct_answer !== undefined && serverItem.correct_answer !== null && serverItem.correct_answer !== '')
            ? serverItem.correct_answer 
            : q.correct_answer;
        let explain = (serverItem && serverItem.explain) ? serverItem.explain : (q.explain || '');
        
        let status = 'wrong';
        let earnedScore = 0;
        
        if (serverItem) {
            earnedScore = serverItem.earned !== undefined ? serverItem.earned : (serverItem.is_correct ? 1.0 : 0.0);
            if (serverItem.is_correct) {
                status = 'correct';
            } else if (qType === 'essay') {
                if (userAnswer === null || userAnswer === undefined || userAnswer === '') {
                    status = 'skipped';
                } else {
                    status = 'essay_pending';
                }
            } else if (userAnswer === null || userAnswer === undefined || userAnswer === '' || (typeof userAnswer === 'object' && Object.keys(userAnswer).length === 0)) {
                status = 'skipped';
            } else {
                status = 'wrong';
            }
        } else {
            // Client evaluation fallback
            if (qType === 'true_false') {
                const correctMap = (typeof correctAnswer === 'object' && correctAnswer) ? correctAnswer : {};
                const userMap = (typeof userAnswer === 'object' && userAnswer) ? userAnswer : {};
                const keys = Object.keys(correctMap).length > 0 ? Object.keys(correctMap) : ['a', 'b', 'c', 'd'];
                const totalOpts = keys.length || 4;
                let matchCount = 0;
                let userAnswersGiven = 0;
                keys.forEach(char => {
                    const uBool = toBoolTF(userMap[char]);
                    const cBool = toBoolTF(correctMap[char]);
                    if (uBool !== null) {
                        userAnswersGiven++;
                        if (cBool !== null && uBool === cBool) matchCount++;
                    }
                });
                const scale = [0.0, 0.1, 0.25, 0.5, 1.0];
                earnedScore = (totalOpts === 4)
                    ? (scale[matchCount] !== undefined ? scale[matchCount] : 0.0)
                    : (totalOpts > 0 ? Math.round((matchCount / totalOpts) * 100) / 100 : 0.0);
                if (userAnswersGiven === 0) status = 'skipped';
                else if (matchCount === totalOpts) status = 'correct';
                else status = 'wrong';
            } else if (qType === 'short_answer') {
                let uStr = String(userAnswer || '').trim();
                let cStr = String(correctAnswer || '').trim();
                if (!uStr) {
                    status = 'skipped';
                } else if (evaluateShortAnswerJS(uStr, cStr)) {
                    status = 'correct';
                    earnedScore = 1.0;
                } else {
                    status = 'wrong';
                }
            } else if (qType === 'essay') {
                let uStr = String(userAnswer || '').trim();
                if (!uStr) {
                    status = 'skipped';
                } else {
                    status = 'essay_pending';
                    earnedScore = 0.0;
                }
            } else {
                // MCQ
                if (userAnswer === null || userAnswer === undefined || userAnswer === '') {
                    status = 'skipped';
                } else {
                    let oIndex = 0;
                    if (q.options && q.options.length > 0) {
                        oIndex = q.options.indexOf(userAnswer);
                        if (oIndex === -1) oIndex = 0;
                    }
                    if (typeof matchOptionToTarget === 'function' && matchOptionToTarget(userAnswer, oIndex, correctAnswer)) {
                        status = 'correct';
                        earnedScore = 1.0;
                    } else {
                        status = 'wrong';
                    }
                }
            }
        }
        
        if (status === 'correct') correctCount++;
        else if (status === 'skipped') skippedCount++;
        else if (status === 'essay_pending') {
            // Câu tự luận chờ chấm không tính vào câu sai
        }
        else wrongCount++;
        
        return {
            q,
            qIndex,
            qType,
            userAnswer,
            correctAnswer,
            explain,
            status,
            earnedScore,
            serverItem
        };
    });
    
    // Lọc theo bộ lọc câu hỏi
    const filteredQuestions = evaluatedQuestions.filter(item => {
        if (currentDetailFilter === 'correct') return item.status === 'correct';
        if (currentDetailFilter === 'wrong') return item.status === 'wrong';
        if (currentDetailFilter === 'skipped') return item.status === 'skipped';
        return true;
    });
    
    let html = `
        <div style="background: linear-gradient(135deg, #f0fdf4 0%, #e0f2fe 100%); border: 1.5px solid #bae6fd; border-radius: 14px; padding: 18px; margin-bottom: 20px;">
            <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px;">
                <div>
                    <div style="font-size: 0.82rem; color: #64748b; font-weight: 600;">Kết quả bài thi</div>
                    <div style="display: flex; align-items: baseline; gap: 8px; margin-top: 2px;">
                        <span style="font-size: 2rem; font-weight: 800; color: #16a34a;">${s.scaled_score}đ</span>
                        <span style="font-size: 1.05rem; font-weight: 700; color: #475569;">/ 10 điểm</span>
                        <span style="font-size: 0.95rem; color: #64748b;">(Đúng ${(s.max_score && Number(s.max_score) > 0 && Number(s.max_score) !== Number(s.total_questions)) ? `${s.raw_score}/${s.max_score} điểm · ${s.total_questions} câu` : `${s.raw_score}/${s.total_questions} câu`})</span>
                    </div>
                </div>
                <div style="display: flex; gap: 8px; flex-wrap: wrap;">
                    <div style="background: #ffffff; padding: 8px 14px; border-radius: 8px; border: 1px solid #cbd5e1; text-align: center;">
                        <div style="font-size: 0.75rem; color: #64748b;">Thời gian làm</div>
                        <div style="font-weight: 700; color: #0284c7; font-size: 1.05rem;">${s.time_elapsed > 0 ? formatTime(s.time_elapsed) : '--'}</div>
                    </div>
                    <div style="background: #ffffff; padding: 8px 14px; border-radius: 8px; border: 1px solid #cbd5e1; text-align: center;">
                        <div style="font-size: 0.75rem; color: #64748b;">Tỷ lệ làm đúng</div>
                        <div style="font-weight: 700; color: #15803d; font-size: 1.05rem;">${Math.round((s.scaled_score / 10) * 100)}%</div>
                    </div>
                </div>
            </div>
            
            <div style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-top: 14px;">
                <div style="background: #dcfce7; border: 1px solid #bbf7d0; padding: 8px; border-radius: 8px; text-align: center;">
                    <span style="font-size: 0.8rem; color: #166534; font-weight: 600;"><i class="ri-checkbox-circle-fill"></i> Đúng:</span>
                    <strong style="color: #15803d; margin-left: 4px;">${correctCount} câu</strong>
                </div>
                <div style="background: #fee2e2; border: 1px solid #fecaca; padding: 8px; border-radius: 8px; text-align: center;">
                    <span style="font-size: 0.8rem; color: #991b1b; font-weight: 600;"><i class="ri-close-circle-fill"></i> Sai:</span>
                    <strong style="color: #dc2626; margin-left: 4px;">${wrongCount} câu</strong>
                </div>
                <div style="background: #f1f5f9; border: 1px solid #e2e8f0; padding: 8px; border-radius: 8px; text-align: center;">
                    <span style="font-size: 0.8rem; color: #475569; font-weight: 600;"><i class="ri-question-fill"></i> Chưa làm:</span>
                    <strong style="color: #64748b; margin-left: 4px;">${skippedCount} câu</strong>
                </div>
            </div>
        </div>
        
        <!-- Filter Bar -->
        <div style="display: flex; gap: 8px; margin-bottom: 16px; flex-wrap: wrap;">
            <button class="azota-filter-tab ${currentDetailFilter === 'all' ? 'active' : ''}" onclick="setStudentDetailFilter('all')" style="padding: 6px 14px; font-size: 0.85rem; border-radius: 20px; font-weight: 600; cursor: pointer;">
                Tất cả (${questions.length})
            </button>
            <button class="azota-filter-tab tab-wrong ${currentDetailFilter === 'wrong' ? 'active' : ''}" onclick="setStudentDetailFilter('wrong')" style="padding: 6px 14px; font-size: 0.85rem; border-radius: 20px; font-weight: 600; cursor: pointer;">
                <i class="ri-close-circle-fill" style="color: #ef4444;"></i> Câu sai (${wrongCount})
            </button>
            <button class="azota-filter-tab tab-correct ${currentDetailFilter === 'correct' ? 'active' : ''}" onclick="setStudentDetailFilter('correct')" style="padding: 6px 14px; font-size: 0.85rem; border-radius: 20px; font-weight: 600; cursor: pointer;">
                <i class="ri-checkbox-circle-fill" style="color: #10b981;"></i> Câu đúng (${correctCount})
            </button>
        </div>
        
        <!-- Question List -->
        <div style="display: flex; flex-direction: column; gap: 14px;">
    `;
    
    if (filteredQuestions.length === 0) {
        html += `
            <div style="text-align: center; padding: 30px; color: var(--text-muted); background: #f8fafc; border-radius: 12px; border: 1px dashed var(--border);">
                Không có câu hỏi nào trong mục lọc này.
            </div>
        `;
    } else {
        filteredQuestions.forEach(item => {
            const { q, qIndex, qType, userAnswer, correctAnswer, explain, status, earnedScore, serverItem } = item;
            
            let statusBadge = '';
            let cardBorder = '#e2e8f0';
            if (status === 'correct') {
                statusBadge = `<span style="background: #dcfce7; color: #15803d; font-weight: 700; font-size: 0.78rem; padding: 3px 8px; border-radius: 6px; border: 1px solid #bbf7d0;"><i class="ri-checkbox-circle-fill"></i> Đúng (+${earnedScore}đ)</span>`;
                cardBorder = '#bbf7d0';
            } else if (status === 'essay_pending') {
                statusBadge = `<span style="background: #f3e8ff; color: #7e22ce; font-weight: 700; font-size: 0.78rem; padding: 3px 8px; border-radius: 6px; border: 1px solid #d8b4fe;"><i class="ri-file-text-line"></i> Tự luận (chờ chấm)</span>`;
                cardBorder = '#d8b4fe';
            } else if (status === 'skipped') {
                statusBadge = `<span style="background: #fef3c7; color: #b45309; font-weight: 700; font-size: 0.78rem; padding: 3px 8px; border-radius: 6px; border: 1px solid #fde68a;"><i class="ri-question-fill"></i> Chưa làm (0đ)</span>`;
                cardBorder = '#fde68a';
            } else {
                statusBadge = `<span style="background: #fee2e2; color: #b91c1c; font-weight: 700; font-size: 0.78rem; padding: 3px 8px; border-radius: 6px; border: 1px solid #fecaca;"><i class="ri-close-circle-fill"></i> Sai (0đ)</span>`;
                cardBorder = '#fecaca';
            }
            
            let typeBadge = '';
            if (qType === 'true_false') typeBadge = '<span style="background: #e0f2fe; color: #0369a1; padding: 2px 7px; border-radius: 5px; font-size: 0.75rem; font-weight: 600;">Đúng / sai</span>';
            else if (qType === 'short_answer') typeBadge = '<span style="background: #fef3c7; color: #92400e; padding: 2px 7px; border-radius: 5px; font-size: 0.75rem; font-weight: 600;">Trả lời ngắn</span>';
            else if (qType === 'essay') typeBadge = '<span style="background: #f3e8ff; color: #7e22ce; padding: 2px 7px; border-radius: 5px; font-size: 0.75rem; font-weight: 600;">Tự luận</span>';
            else typeBadge = '<span style="background: #f1f5f9; color: #475569; padding: 2px 7px; border-radius: 5px; font-size: 0.75rem; font-weight: 600;">Trắc nghiệm</span>';
            
            let groupTitleHtml = q.group_title ? `<div style="background: #fef9c3; padding: 6px 10px; border-radius: 6px; margin-bottom: 8px; font-size: 0.85rem; font-weight: 600; color: #854d0e;">${formatRichContent(q.group_title)}</div>` : '';
            
            // Làm sạch tiền tố "Câu X:" nếu câu hỏi đã có sẵn
            let cleanQ = (q.question || '').replace(/^(?:(?:\[|\()?\s*(?:Câu|Bài|Question|Q)\s*\d+[\.\:\-\/\)]?\s*(?:\]|\))?|\d+[\.\:\)\/])\s*/i, '');
            let imageHtml = '';
            if (q.image && String(q.image).trim()) {
                let imgUrl = String(q.image).trim();
                // Chỉ hiển thị ảnh riêng nếu trong nội dung câu hỏi chưa chứa đường dẫn ảnh này
                if (!cleanQ.includes(imgUrl)) {
                    imageHtml = `<div style="margin: 10px 0; text-align: center;"><img src="${escapeHtml(imgUrl)}" style="max-width: 100%; max-height: 320px; border-radius: 8px; border: 1px solid #e2e8f0; display: inline-block;"></div>`;
                }
            }
            
            let answerBodyHtml = '';
            
            if (qType === 'mcq') {
                const options = q.options || [];
                
                // 1. Xác định đáp án đúng trong danh sách options
                let correctIndex = -1;
                options.forEach((opt, oIdx) => {
                    if (matchOptionToTarget(opt, oIdx, correctAnswer)) {
                        correctIndex = oIdx;
                    }
                });

                // 2. Xác định duy nhất 1 phương án học sinh đã chọn (chống lỗi hiển thị trùng lặp khi xáo trộn đề)
                let userPickIndex = -1;
                if (userAnswer !== null && userAnswer !== undefined && userAnswer !== '') {
                    options.forEach((opt, oIdx) => {
                        if (matchOptionToTarget(opt, oIdx, userAnswer)) {
                            userPickIndex = oIdx;
                        }
                    });
                }

                // Chốt chặn an toàn: nếu status là 'correct'
                if (status === 'correct') {
                    if (correctIndex === -1 && userPickIndex !== -1) correctIndex = userPickIndex;
                    if (userPickIndex === -1 && correctIndex !== -1) userPickIndex = correctIndex;
                }

                answerBodyHtml = `<div style="display: flex; flex-direction: column; gap: 6px; margin-top: 10px;">`;
                options.forEach((opt, oIdx) => {
                    const char = String.fromCharCode(65 + oIdx);
                    let isThisCorrect = (oIdx === correctIndex);
                    const isThisUserPick = (oIdx === userPickIndex);
                    if (status === 'correct' && isThisUserPick) {
                        isThisCorrect = true;
                    }
                    
                    let optBg = '#ffffff';
                    let optBorder = '#e2e8f0';
                    let optColor = '#334155';
                    let badgeHtml = '';
                    
                    if (isThisCorrect && isThisUserPick) {
                        optBg = '#f0fdf4';
                        optBorder = '#16a34a';
                        optColor = '#14532d';
                        badgeHtml = `<span style="margin-left: auto; background: #dcfce7; color: #15803d; padding: 2px 8px; border-radius: 6px; font-size: 0.75rem; font-weight: 700;"><i class="ri-check-double-line"></i> Học sinh chọn đúng</span>`;
                    } else if (isThisCorrect) {
                        optBg = '#f0fdf4';
                        optBorder = '#16a34a';
                        optColor = '#14532d';
                        badgeHtml = `<span style="margin-left: auto; background: #dcfce7; color: #15803d; padding: 2px 8px; border-radius: 6px; font-size: 0.75rem; font-weight: 700;"><i class="ri-check-line"></i> Đáp án đúng</span>`;
                    } else if (isThisUserPick) {
                        optBg = '#fef2f2';
                        optBorder = '#ef4444';
                        optColor = '#7f1d1d';
                        badgeHtml = `<span style="margin-left: auto; background: #fee2e2; color: #b91c1c; padding: 2px 8px; border-radius: 6px; font-size: 0.75rem; font-weight: 700;"><i class="ri-close-line"></i> Học sinh đã chọn</span>`;
                    }
                    
                    const optText = String(opt || '').replace(/^[A-F][\.\:\)]\s*/i, '');
                    answerBodyHtml += `
                        <div style="display: flex; align-items: center; gap: 10px; padding: 9px 12px; border-radius: 8px; border: 1.5px solid ${optBorder}; background: ${optBg}; color: ${optColor}; font-size: 0.9rem;">
                            <div style="width: 24px; height: 24px; border-radius: 6px; background: ${isThisCorrect ? '#16a34a' : (isThisUserPick ? '#ef4444' : '#e2e8f0')}; color: ${isThisCorrect || isThisUserPick ? '#ffffff' : '#475569'}; display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: 0.8rem; flex-shrink: 0;">
                                ${char}
                            </div>
                            <div style="flex: 1; line-height: 1.4;">${formatRichContent(optText)}</div>
                            ${badgeHtml}
                        </div>
                    `;
                });
                answerBodyHtml += `</div>`;
            } else if (qType === 'true_false') {
                const userMap = (typeof userAnswer === 'object' && userAnswer) ? userAnswer : {};
                const correctMap = (typeof correctAnswer === 'object' && correctAnswer) ? correctAnswer : {};
                const options = q.options || ['a) Ý 1', 'b) Ý 2', 'c) Ý 3', 'd) Ý 4'];
                
                answerBodyHtml = `
                    <div style="margin-top: 10px; border: 1px solid #e2e8f0; border-radius: 8px; overflow: hidden;">
                        <table style="width: 100%; border-collapse: collapse; font-size: 0.88rem;">
                            <thead>
                                <tr style="background: #f8fafc; border-bottom: 1px solid #e2e8f0; color: #475569;">
                                    <th style="padding: 8px 10px; text-align: left;">Ý kiến / mệnh đề</th>
                                    <th style="padding: 8px 10px; text-align: center; width: 100px;">Học sinh chọn</th>
                                    <th style="padding: 8px 10px; text-align: center; width: 90px;">Đáp án đúng</th>
                                    <th style="padding: 8px 10px; text-align: center; width: 60px;">Kết quả</th>
                                </tr>
                            </thead>
                            <tbody>
                `;
                ['a', 'b', 'c', 'd'].forEach((char, cIdx) => {
                    const optText = options[cIdx] ? String(options[cIdx]).replace(/^[a-d][\)\.\:\s]+/i, '') : `Ý ${char.toUpperCase()}`;
                    const uVal = userMap[char];
                    const cVal = correctMap[char];
                    const uText = uVal === true || String(uVal).toLowerCase() === 'true' || String(uVal) === 'Đúng' ? 'Đúng' : (uVal === false || String(uVal).toLowerCase() === 'false' || String(uVal) === 'Sai' ? 'Sai' : '--');
                    const cText = cVal === true || String(cVal).toLowerCase() === 'true' || String(cVal) === 'Đúng' ? 'Đúng' : 'Sai';
                    const isMatch = uVal !== undefined && (Boolean(uVal) === Boolean(cVal));
                    
                    answerBodyHtml += `
                        <tr style="border-bottom: 1px solid #f1f5f9;">
                            <td style="padding: 8px 10px;"><b>${char})</b> ${formatRichContent(optText)}</td>
                            <td style="padding: 8px 10px; text-align: center; font-weight: 600; color: ${uText === 'Đúng' ? '#0369a1' : (uText === 'Sai' ? '#b45309' : '#94a3b8')};">${uText}</td>
                            <td style="padding: 8px 10px; text-align: center; font-weight: 700; color: #15803d;">${cText}</td>
                            <td style="padding: 8px 10px; text-align: center;">${isMatch ? '<i class="ri-check-line" style="color:#16a34a; font-weight:bold;"></i>' : '<i class="ri-close-line" style="color:#ef4444; font-weight:bold;"></i>'}</td>
                        </tr>
                    `;
                });
                answerBodyHtml += `</tbody></table></div>`;
            } else if (qType === 'essay') {
                const uStr = String(userAnswer || '').trim();
                const cStr = String(correctAnswer || '').trim();
                answerBodyHtml = `
                    <div style="display: flex; flex-direction: column; gap: 10px; margin-top: 10px;">
                        <div style="background: #fdf4ff; border: 1.5px solid #f0abfc; padding: 12px 14px; border-radius: 8px;">
                            <div style="font-size: 0.78rem; color: #86198f; font-weight: 700; margin-bottom: 6px; display: flex; align-items: center; gap: 5px;">
                                <i class="ri-edit-2-line"></i> Bài làm tự luận của học sinh:
                            </div>
                            <div style="font-size: 0.95rem; color: #334155; line-height: 1.5; white-space: pre-wrap;">${uStr ? formatRichContent(uStr) : '<i style="color: #94a3b8;">(Học sinh chưa nhập bài làm)</i>'}</div>
                        </div>
                        ${cStr ? `
                        <div style="background: #f8fafc; border: 1.5px solid #cbd5e1; padding: 12px 14px; border-radius: 8px;">
                            <div style="font-size: 0.78rem; color: #475569; font-weight: 700; margin-bottom: 6px; display: flex; align-items: center; gap: 5px;">
                                <i class="ri-book-open-line"></i> Hướng dẫn chấm / đáp án gợi ý:
                            </div>
                            <div style="font-size: 0.92rem; color: #334155; line-height: 1.5; white-space: pre-wrap;">${formatRichContent(cStr)}</div>
                        </div>` : ''}
                    </div>
                `;
            } else {
                // Short answer
                const uStr = String(userAnswer || '').trim();
                const cStr = String(correctAnswer || '').trim();
                answerBodyHtml = `
                    <div style="display: flex; gap: 12px; margin-top: 10px; flex-wrap: wrap;">
                        <div style="flex: 1; min-width: 180px; background: ${status === 'correct' ? '#f0fdf4' : '#fef2f2'}; border: 1.5px solid ${status === 'correct' ? '#bbf7d0' : '#fecaca'}; padding: 10px 14px; border-radius: 8px;">
                            <div style="font-size: 0.78rem; color: #64748b; font-weight: 600;">Học sinh điền:</div>
                            <div style="font-size: 1.05rem; font-weight: 700; color: ${status === 'correct' ? '#15803d' : '#b91c1c'}; margin-top: 2px;">
                                ${formatRichContent(uStr || '(Chưa nhập câu trả lời)')}
                            </div>
                        </div>
                        <div style="flex: 1; min-width: 180px; background: #f0fdf4; border: 1.5px solid #bbf7d0; padding: 10px 14px; border-radius: 8px;">
                            <div style="font-size: 0.78rem; color: #64748b; font-weight: 600;">Đáp án đúng của đề:</div>
                            <div style="font-size: 1.05rem; font-weight: 700; color: #15803d; margin-top: 2px;">
                                ${formatRichContent(cStr)}
                            </div>
                        </div>
                    </div>
                `;
            }
            
            let explainHtml = '';
            if (explain && String(explain).trim()) {
                explainHtml = `
                    <div style="margin-top: 10px; background: #f8fafc; border-left: 3px solid #0284c7; padding: 10px 14px; border-radius: 6px; font-size: 0.88rem; color: #334155;">
                        <strong style="color: #0284c7; display: flex; align-items: center; gap: 4px; margin-bottom: 4px;">
                            <i class="ri-lightbulb-line"></i> Lời giải chi tiết:
                        </strong>
                        <div style="line-height: 1.5;">${formatRichContent(explain)}</div>
                    </div>
                `;
            }
            
            html += `
                <div style="background: #ffffff; border: 1.5px solid ${cardBorder}; border-radius: 12px; padding: 16px; box-shadow: 0 1px 4px rgba(0,0,0,0.03);">
                    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; flex-wrap: wrap; gap: 6px;">
                        <div style="display: flex; align-items: center; gap: 8px;">
                            <span style="font-weight: 800; font-size: 0.95rem; color: #1e293b;">Câu ${qIndex + 1}</span>
                            ${typeBadge}
                        </div>
                        <div>${statusBadge}</div>
                    </div>
                    ${groupTitleHtml}
                    <div style="color: #1e293b; font-size: 0.95rem; line-height: 1.5; font-weight: 500;">
                        ${formatRichContent(cleanQ)}
                    </div>
                    ${imageHtml}
                    ${answerBodyHtml}
                    ${explainHtml}
                </div>
            `;
        });
    }
    
    html += `</div>`;
    body.innerHTML = html;
    
    if (typeof renderMath === 'function') {
        renderMath(body);
        setTimeout(() => renderMath(body), 100);
    }
}

// Hàm tương thích ngược
function showQuizAnalytics(quizId, quizTitle) {
    openQuizStats(quizId, quizTitle);
}

function closeAnalyticsModal() {
    closeQuizStats();
}

async function handleQuizAction(quizId, action) {
    let msg = "";
    if (action === 'trash') msg = "Bạn có chắc chắn muốn đưa đề thi này vào thùng rác?";
    if (action === 'permanent') msg = "Bạn có chắc chắn muốn XÓA VĨNH VIỄN đề thi này không? Hành động này không thể khôi phục!";
    if (action === 'restore') msg = "Bạn muốn khôi phục đề thi này (sẽ ở trạng thái khóa)?";
    
    if (msg && !confirm(msg)) return;
    
    showGlobalLoader({
        title: "Đang cập nhật đề thi...",
        subtitle: "Hệ thống đang lưu thay đổi vào cơ sở dữ liệu..."
    });

    try {
        const res = await fetch(`${API_BASE_URL}/api/teacher/quiz_action`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({ teacher_token: authToken, quiz_id: quizId, action: action })
        });
        let data = {};
        try {
            data = await res.json();
        } catch(jsonErr) {
            data = { detail: res.statusText || "Máy chủ phản hồi không đúng định dạng" };
        }
        hideGlobalLoader();
        if (res.ok && data.status === 'success') {
            if (action === 'trash') alert("Đã đưa vào thùng rác!");
            if (action === 'permanent') alert("Đã xóa vĩnh viễn!");
            if (action === 'restore') alert("Đã khôi phục thành công!");
            loadTeacherQuizzes();
        } else {
            alert("Lỗi: " + (data.detail || data.message || "Thao tác không thành công"));
        }
    } catch(e) {
        hideGlobalLoader();
        alert("Lỗi kết nối máy chủ: " + (e.message || "Không thể gửi yêu cầu"));
    }
}

function editQuiz(quizId) {
    if (!quizId) return;
    window.location.href = `/editor?id=${encodeURIComponent(quizId)}`;
}

function editPublishSettings(quizId) {
    if (!quizId) return;
    window.location.href = `/publish/${encodeURIComponent(quizId)}`;
}
window.editPublishSettings = editPublishSettings;

function openStudioNewQuiz() {
    sessionStorage.removeItem('editor_quiz_id');
    sessionStorage.removeItem('editor_quiz_data');
    sessionStorage.removeItem('editor_quiz_title');
    sessionStorage.removeItem('editor_quiz_settings');
    window.location.href = 'editor.html';
}

async function toggleQuizStatus(quizId, newStatus) {
    showGlobalLoader({
        title: "Đang đổi trạng thái đề thi...",
        subtitle: "Hệ thống đang lưu cài đặt..."
    });
    try {
        const res = await fetch(`${API_BASE_URL}/api/teacher/toggle_publish`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({ teacher_token: authToken, quiz_id: quizId, status: newStatus })
        });
        let data = {};
        try { data = await res.json(); } catch(e){}
        hideGlobalLoader();
        if (res.ok && data.status === 'success') {
            loadTeacherQuizzes();
        } else {
            alert("Lỗi: " + (data.detail || "Không thể thay đổi trạng thái đề thi"));
        }
    } catch(e) {
        hideGlobalLoader();
        alert("Lỗi kết nối máy chủ khi đổi trạng thái đề thi");
    }
}

// Các hàm tương thích ngược với Giám sát cũ (đã được hợp nhất vào openQuizStats)
function startMonitoring(quizId, title) {
    openQuizStats(quizId, title);
}

function stopMonitoring() {
    closeQuizStats();
}

window.showStudentDetails = function(b64data) {
    try {
        const bytes = Uint8Array.from(atob(b64data), (c) => c.charCodeAt(0));
        const s = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
        currentDetailStudent = s;
        const modal = document.getElementById('studentDetailsModal');
        if (modal) {
            renderStudentDetailBody();
            modal.style.display = 'flex';
        }
    } catch(e) {
        console.error(e);
    }
};

async function loadAdminSettings() {
    try {
        const res = await fetch(`${API_BASE_URL}/api/admin/get_api_key?admin_token=${authToken}`);
        const data = await res.json();
        if(res.ok && data.status === 'success') {
            adminApiKeys = data.api_keys || [];
            renderApiKeyList();
        }
    } catch(e) {}

    // Tải cấu hình Google Client ID
    try {
        const resG = await fetch(`${API_BASE_URL}/api/admin/get_google_client_id?admin_token=${authToken}`);
        const dataG = await resG.json();
        if (resG.ok && dataG.status === 'success') {
            const inputG = document.getElementById('adminGoogleClientId');
            if (inputG) {
                inputG.value = dataG.client_id || '';
            }
        }
    } catch(e) {}

    // Tải theo dõi chi phí và quota Gemini
    loadAdminGeminiStats();

    // Tải cấu hình & thống kê Cloudflare AI
    loadAdminCloudflareAI();
}

async function saveAdminGoogleClientId() {
    const inputG = document.getElementById('adminGoogleClientId');
    if (!inputG) return;
    const cid = inputG.value.trim();
    try {
        const res = await fetch(`${API_BASE_URL}/api/admin/set_google_client_id`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({ admin_token: authToken, client_id: cid })
        });
        const data = await res.json();
        if (res.ok && data.status === 'success') {
            googleClientId = cid;
            setupGoogleSignInServices();
            alert("Đã lưu Google Client ID thành công!");
        } else {
            alert("Lỗi: " + (data.detail || "Không thể lưu Client ID"));
        }
    } catch(e) {
        alert("Lỗi kết nối máy chủ khi lưu Google Client ID");
    }
}


function renderApiKeyList() {
    const list = document.getElementById('apiKeyList');
    list.replaceChildren();
    if (adminApiKeys.length === 0) {
        list.innerHTML = '<span style="color: var(--danger); font-size: 0.9rem;">Chưa có API Key nào được lưu.</span>';
        return;
    }
    adminApiKeys.forEach((key, index) => {
        const maskedKey = key.length > 15 ? key.substring(0, 8) + '...' + key.substring(key.length - 4) : key;
        list.innerHTML += `
            <div style="display: flex; justify-content: space-between; align-items: center; background: #f9fafb; padding: 10px 15px; border-radius: 8px; border: 1px solid var(--border);">
                <span style="font-family: monospace; font-size: 0.95rem;">${maskedKey}</span>
                <button class="btn-outline" style="padding: 4px 10px; font-size: 0.85rem; color: var(--danger); border-color: var(--danger);" onclick="removeApiKey(${index})">Xóa</button>
            </div>
        `;
    });
}

async function addApiKey() {
    const input = document.getElementById('newApiKeyInput');
    const newKey = input.value.trim();
    if (!newKey) return alert("Vui lòng nhập API Key hợp lệ!");
    if (adminApiKeys.includes(newKey)) return alert("Key này đã tồn tại trong danh sách!");
    
    adminApiKeys.push(newKey);
    input.value = '';
    await saveAdminApiKeys("Đã thêm API Key thành công!");
}

async function removeApiKey(index) {
    if (!confirm("Bạn có chắc chắn muốn xóa Key này không?")) return;
    adminApiKeys.splice(index, 1);
    await saveAdminApiKeys("Đã xóa API Key thành công!");
}

async function saveAdminApiKeys(successMsg) {
    try {
        const res = await fetch(`${API_BASE_URL}/api/admin/set_api_key`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({admin_token: authToken, api_keys: adminApiKeys})
        });
        if(res.ok) {
            renderApiKeyList();
            loadAdminGeminiStats();
            if (successMsg) alert(successMsg);
        }
    } catch(e) { alert("Lỗi lưu Key"); }
}

// THEO DÕI QUOTA & CHI PHÍ GEMINI TRONG TRANG ADMIN
async function loadAdminGeminiStats() {
    try {
        const res = await fetch(`${API_BASE_URL}/api/admin/gemini_stats?admin_token=${authToken}`);
        const data = await res.json();
        const m = (data && (data.metrics || data.data)) || null;
        if (res.ok && data.status === 'success' && m) {
            const today = m.today || {};
            const allTime = m.all_time || {};

            // Update KPI cards
            const statCallsToday = document.getElementById('statCallsToday');
            if (statCallsToday) statCallsToday.innerText = today.total_calls || 0;
            const statAllTimeCalls = document.getElementById('statAllTimeCalls');
            if (statAllTimeCalls) statAllTimeCalls.innerText = `Tổng lịch sử: ${allTime.total_calls || 0} lượt`;

            const statSuccessRate = document.getElementById('statSuccessRate');
            if (statSuccessRate) statSuccessRate.innerText = `${today.success_rate || 100}%`;
            const statSuccessCount = document.getElementById('statSuccessCount');
            if (statSuccessCount) statSuccessCount.innerText = `${today.success_calls || 0} lượt thành công`;

            const statErrors429 = document.getElementById('statErrors429');
            if (statErrors429) statErrors429.innerText = today.error_429 || 0;
            
            const keyStatuses = m.key_statuses || [];
            const warningCount = keyStatuses.filter(k => k.status === 'warning_429' || k.status === 'exhausted').length;
            const statWarningKeys = document.getElementById('statWarningKeys');
            if (statWarningKeys) statWarningKeys.innerText = `${warningCount} key quá tải`;

            const statCostToday = document.getElementById('statCostToday');
            if (statCostToday) statCostToday.innerText = `$${(today.estimated_cost_usd || 0).toFixed(4)}`;
            const statCostVnd = document.getElementById('statCostVnd');
            if (statCostVnd) statCostVnd.innerText = `${(today.estimated_cost_vnd || 0).toLocaleString()} VNĐ`;

            // Keys table
            const keysTbody = document.getElementById('geminiKeysTableBody');
            if (keysTbody) {
                keysTbody.replaceChildren();
                if (keyStatuses.length === 0) {
                    keysTbody.innerHTML = '<tr><td colspan="7" style="padding: 15px; text-align: center; color: #94a3b8;">Chưa có API key nào được lưu trong hệ thống.</td></tr>';
                } else {
                    keyStatuses.forEach((k, idx) => {
                        let statusBadge = '<span style="background: #dcfce7; color: #15803d; padding: 2px 8px; border-radius: 4px; font-weight: 700; font-size: 0.8rem;">Ổn định (Healthy)</span>';
                        if (k.status === 'exhausted') {
                            statusBadge = '<span style="background: #fee2e2; color: #b91c1c; padding: 2px 8px; border-radius: 4px; font-weight: 700; font-size: 0.8rem;">⚠️ Hết quota (exhausted)</span>';
                        } else if (k.status === 'warning_429') {
                            statusBadge = '<span style="background: #fef3c7; color: #b45309; padding: 2px 8px; border-radius: 4px; font-weight: 700; font-size: 0.8rem;">⚡ Sắp đầy / có lỗi 429</span>';
                        }
                        const tr = document.createElement('tr');
                        tr.style.borderBottom = '1px solid #f1f5f9';
                        tr.innerHTML = `
                            <td style="padding: 8px 12px; font-weight: 600; color: #64748b;">${idx + 1}</td>
                            <td style="padding: 8px 12px; font-family: monospace; font-weight: 700; color: #334155;">${escapeHtml(k.masked_key)}</td>
                            <td style="padding: 8px 12px;">${statusBadge}</td>
                            <td style="padding: 8px 12px; font-weight: 600; color: #2563eb;">${k.calls_today || 0}</td>
                            <td style="padding: 8px 12px; font-weight: 600; color: ${k.errors_429_today > 0 ? '#dc2626' : '#64748b'};">${k.errors_429_today || 0}</td>
                            <td style="padding: 8px 12px; color: #64748b; font-size: 0.82rem;">${k.last_used ? new Date(k.last_used).toLocaleTimeString() : 'Chưa dùng'}</td>
                            <td style="padding: 8px 12px; text-align: center;">
                                <button type="button" class="btn-outline" style="padding: 3px 8px; font-size: 0.78rem; border-radius: 4px;" onclick="pingGeminiKey('${escapeHtml(k.key || (typeof adminApiKeys !== 'undefined' ? adminApiKeys[idx] : '') || '')}', this)">Ping</button>
                            </td>
                        `;
                        keysTbody.appendChild(tr);
                    });
                }
            }

            // Daily history table
            const dailyTbody = document.getElementById('geminiDailyTableBody');
            if (dailyTbody) {
                dailyTbody.replaceChildren();
                const dailyHistory = m.daily_history || [];
                if (dailyHistory.length === 0) {
                    dailyTbody.innerHTML = '<tr><td colspan="6" style="padding: 15px; text-align: center; color: #94a3b8;">Chưa có dữ liệu gọi API theo ngày.</td></tr>';
                } else {
                    dailyHistory.forEach(d => {
                        const tr = document.createElement('tr');
                        tr.style.borderBottom = '1px solid #f1f5f9';
                        let errRateColor = d.error_rate > 20 ? '#dc2626' : (d.error_rate > 5 ? '#f59e0b' : '#15803d');
                        tr.innerHTML = `
                            <td style="padding: 8px 12px; font-weight: 600; color: #334155;">${d.date}</td>
                            <td style="padding: 8px 12px; font-weight: 700; color: #2563eb;">${d.total_calls}</td>
                            <td style="padding: 8px 12px; color: #15803d; font-weight: 600;">${d.success_calls}</td>
                            <td style="padding: 8px 12px; color: ${d.error_429 > 0 ? '#dc2626' : '#64748b'}; font-weight: 600;">${d.error_429}</td>
                            <td style="padding: 8px 12px; color: #64748b;">${d.other_errors}</td>
                            <td style="padding: 8px 12px; font-weight: 700; color: ${errRateColor};">${d.error_rate}%</td>
                        `;
                        dailyTbody.appendChild(tr);
                    });
                }
            }
        }
    } catch(e) {
        console.error("loadAdminGeminiStats error:", e);
    }
}

async function pingGeminiKey(apiKey, btnElement) {
    if (!apiKey) return;
    const oldText = btnElement ? btnElement.innerHTML : '';
    if (btnElement) {
        btnElement.disabled = true;
        btnElement.innerHTML = '<i class="ri-loader-4-line ri-spin"></i>';
    }
    try {
        const res = await fetch(`${API_BASE_URL}/api/admin/ping_gemini_key`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
                admin_token: authToken,
                api_key: apiKey
            })
        });
        const data = await res.json();
        if (res.ok && data.status === 'success') {
            alert(`✅ Kết quả kiểm tra key:\n- Trạng thái: ${data.result}\n- Phản hồi: ${data.message}\n- Độ trễ: ${data.latency_ms || 0}ms`);
            loadAdminGeminiStats();
        } else {
            alert(`⚠️ Kết quả kiểm tra key:\n- Trạng thái: ${data.result || 'Lỗi'}\n- Chi tiết: ${data.detail || data.message || 'Không thể kết nối'}`);
        }
    } catch(e) {
        alert("Lỗi kết nối khi ping Gemini API Key: " + e.message);
    } finally {
        if (btnElement) {
            btnElement.disabled = false;
            btnElement.innerHTML = oldText || 'Ping';
        }
    }
}

async function loadAdminCloudflareAI() {
    try {
        const [cfgRes, statsRes] = await Promise.all([
            fetch(`${API_BASE_URL}/api/admin/cloudflare_ai_config?admin_token=${authToken}`),
            fetch(`${API_BASE_URL}/api/admin/cloudflare_ai_stats?admin_token=${authToken}`)
        ]);
        const cfgData = await cfgRes.json();
        if (cfgRes.ok && cfgData.status === 'success') {
            const modeSelect = document.getElementById('cfCrossCheckModeSelect');
            const enabledCb = document.getElementById('cfEnabledCheckbox');
            if (modeSelect) modeSelect.value = cfgData.cross_check_mode || 'independent';
            if (enabledCb) enabledCb.checked = cfgData.enabled !== false;
        }
        const statsData = await statsRes.json();
        if (statsRes.ok && statsData.status === 'success') {
            renderAdminCloudflareAIStats(statsData);
        }
    } catch (e) {
        console.error('loadAdminCloudflareAI error:', e);
    }
}

async function loadAdminCloudflareAIStats() {
    try {
        const res = await fetch(`${API_BASE_URL}/api/admin/cloudflare_ai_stats?admin_token=${authToken}`);
        const data = await res.json();
        if (res.ok && data.status === 'success') {
            renderAdminCloudflareAIStats(data);
        }
    } catch (e) {
        console.error('loadAdminCloudflareAIStats error:', e);
    }
}

function renderAdminCloudflareAIStats(payload) {
    const cf = (payload && payload.cloudflare) || {};
    const gw = (payload && payload.gemini_gateway) || {};
    const orch = (payload && payload.orchestrator) || {};
    const todayUtc = cf.today_utc || {};
    const byProvider = orch.by_provider || {};

    const statusEl = document.getElementById('cfStatStatus');
    const subEl = document.getElementById('cfStatSub');
    if (statusEl) {
        if (!cf.enabled) {
            statusEl.textContent = 'Đang tắt';
            statusEl.style.color = '#64748b';
        } else if (!cf.configured) {
            statusEl.textContent = 'Chưa cấu hình';
            statusEl.style.color = '#64748b';
        } else if (cf.blocked) {
            statusEl.textContent = 'Tạm nghỉ hạn mức';
            statusEl.style.color = '#dc2626';
        } else {
            statusEl.textContent = 'Sẵn sàng';
            statusEl.style.color = '#16a34a';
        }
    }
    if (subEl) {
        subEl.textContent = cf.block_reason || (cf.last_model ? `Model gần nhất: ${cf.last_model}` : 'Hạn mức miễn phí 10.000 Neurons/ngày');
    }

    const callsEl = document.getElementById('cfStatCallsToday');
    if (callsEl) callsEl.textContent = todayUtc.total_calls || 0;
    const tokensEl = document.getElementById('cfStatTokensToday');
    if (tokensEl) {
        const totalTok = (todayUtc.estimated_prompt_tokens || 0) + (todayUtc.estimated_completion_tokens || 0);
        tokensEl.textContent = `${totalTok.toLocaleString()} token ước tính (${todayUtc.success_calls || 0} thành công)`;
    }

    const gwStatusEl = document.getElementById('cfStatGatewayStatus');
    const gwIdEl = document.getElementById('cfStatGatewayId');
    if (gwStatusEl) {
        gwStatusEl.textContent = gw.enabled ? 'Đang bật' : 'Chưa bật';
        gwStatusEl.style.color = gw.enabled ? '#16a34a' : '#64748b';
    }
    if (gwIdEl) {
        gwIdEl.textContent = gw.enabled ? `Gateway: ${gw.gateway_id}` : 'Kết nối trực tiếp Gemini';
    }

    const orchTotalEl = document.getElementById('cfStatOrchestratorTotal');
    if (orchTotalEl) orchTotalEl.textContent = orch.total_calls || 0;
    const orchSplitEl = document.getElementById('cfStatOrchestratorSplit');
    if (orchSplitEl) {
        orchSplitEl.textContent = `Cloudflare: ${byProvider.cloudflare || 0} | Gemini: ${byProvider.gemini || 0} | Dự phòng: ${orch.fallback_count || 0}`;
    }
}

async function saveAdminCloudflareAI() {
    const crossCheckMode = document.getElementById('cfCrossCheckModeSelect')?.value || 'independent';
    const enabled = !!document.getElementById('cfEnabledCheckbox')?.checked;

    try {
        const res = await fetch(`${API_BASE_URL}/api/admin/set_cloudflare_ai`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
                admin_token: authToken,
                enabled: enabled,
                cross_check_mode: crossCheckMode
            })
        });
        const data = await res.json();
        if (res.ok && data.status === 'success') {
            await loadAdminCloudflareAI();
            alert('Đã lưu cài đặt Cloudflare AI thành công!');
        } else {
            alert('Lỗi lưu cài đặt Cloudflare AI: ' + (data.detail || data.message || 'Không xác định'));
        }
    } catch (e) {
        alert('Lỗi kết nối khi lưu cài đặt Cloudflare AI: ' + e.message);
    }
}

async function pingAdminCloudflareAI(btnElement) {
    const oldText = btnElement ? btnElement.innerHTML : '';
    if (btnElement) {
        btnElement.disabled = true;
        btnElement.innerHTML = '<i class="ri-loader-4-line ri-spin"></i> Đang kiểm tra...';
    }

    try {
        const res = await fetch(`${API_BASE_URL}/api/admin/ping_cloudflare_ai`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
                admin_token: authToken
            })
        });
        const data = await res.json();
        if (res.ok && data.status === 'success') {
            alert(`Kết nối Cloudflare Workers AI thành công!\n- Model: ${data.model}\n- AI Gateway: ${data.via_gateway ? 'Có' : 'Trực tiếp'}\n- Độ trễ: ${data.duration_ms || 0}ms`);
            loadAdminCloudflareAIStats();
        } else {
            const cause = data.diagnostic?.cause || data.message || data.detail || 'Không thể kết nối';
            alert(`Kiểm tra kết nối Cloudflare AI thất bại:\n- Mã lỗi: ${data.error_code || 'ERROR'}\n- Chi tiết: ${cause}`);
        }
    } catch (e) {
        alert('Lỗi kết nối khi kiểm tra Cloudflare AI: ' + e.message);
    } finally {
        if (btnElement) {
            btnElement.disabled = false;
            btnElement.innerHTML = oldText || '<i class="ri-pulse-line"></i> Kiểm tra kết nối';
        }
    }
}

async function loadAdminUsers() {
    const listEl = document.getElementById('adminUserList');
    if (listEl) {
        listEl.innerHTML = renderHntnInlineLoader('Đang tải danh sách tài khoản...', 'Hệ thống đang truy vấn cơ sở dữ liệu...', 80);
    }
    try {
        await ensureFreshAuthToken();
        let res = await fetch(`${API_BASE_URL}/api/admin/users?admin_token=${encodeURIComponent(authToken)}`);
        if ((res.status === 401 || res.status === 403) && typeof tryRefreshAuthToken === 'function') {
            const refreshed = await tryRefreshAuthToken();
            if (refreshed && getLatestAuthToken()) {
                res = await fetch(`${API_BASE_URL}/api/admin/users?admin_token=${encodeURIComponent(authToken)}`);
            }
        }
        const data = (await safeReadJsonResponse(res)) || {};
        if (res.status === 401 || res.status === 403) {
            console.warn(`Phiên đăng nhập quản trị viên đã hết hạn hoặc không hợp lệ (${res.status}).`);
            showToast("Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.", "warning");
            setTimeout(() => { logout(); }, 1200);
            return;
        }
        if(res.ok && data.status === 'success') {
            let html = `<table style="width:100%; border-collapse: collapse; text-align:left; font-size: 0.9rem;">
                <tr style="border-bottom: 2px solid var(--border); color: var(--text-muted); background: #f8fafc;">
                    <th style="padding: 12px 10px;">Tài khoản / Email</th>
                    <th style="padding: 12px 10px;">Họ tên</th>
                    <th style="padding: 12px 10px;">Vai trò</th>
                    <th style="padding: 12px 10px;">Lớp / môn</th>
                    <th style="padding: 12px 10px;">SĐT & trường</th>
                    <th style="padding: 12px 10px;">Trạng thái</th>
                    <th style="padding: 12px 10px; text-align: right;">Thao tác</th>
                </tr>`;
            data.data.forEach(u => {
                let roleStr = u.role === 'teacher' ? '<span style="color:#4f46e5; font-weight:700;">👨‍🏫 Giáo viên</span>' : (u.role === 'student' ? '<span style="color:#059669; font-weight:600;">👨‍🎓 Học sinh</span>' : '<span style="color:#dc2626; font-weight:700;">🛡️ Admin</span>');
                let statStr = u.status === 'approved' 
                    ? '<span style="display:inline-block; padding:3px 8px; border-radius:12px; background:#dcfce7; color:#15803d; font-weight:700; font-size:0.8rem;">Đã duyệt</span>' 
                    : '<span style="display:inline-block; padding:3px 8px; border-radius:12px; background:#fef3c7; color:#b45309; font-weight:700; font-size:0.8rem;">⏳ Chờ duyệt</span>';
                
                let extraInfo = [];
                if (u.phone) extraInfo.push(`📞 ${escapeHtml(u.phone)}`);
                if (u.school) extraInfo.push(`🏫 ${escapeHtml(u.school)}`);
                let extraHtml = extraInfo.length > 0 ? extraInfo.join('<br>') : '<span style="color:#94a3b8;">-</span>';
                let classHtml = u.class_name ? `<span style="font-weight:600; color:#334155;">${escapeHtml(u.class_name)}</span>` : '<span style="color:#94a3b8;">-</span>';

                let btn = u.status === 'pending' ? `<button class="btn-success" style="width:auto; margin:0; padding: 6px 12px; font-size:0.85rem; font-weight:700; background:#10b981; color:white; border:none; border-radius:8px; cursor:pointer;" onclick="approveUser('${u.id}')"><i class="ri-check-line"></i> Duyệt</button>` : '';
                let resetBtn = u.role !== 'admin' ? `<button class="btn-outline" style="width:auto; margin:0 0 0 6px; padding: 5px 10px; font-size:0.82rem; color: var(--primary); border-color: var(--primary); border-radius:8px;" onclick="resetUserPassword('${u.id}', '${u.username}')">Đổi MK</button>` : '';
                let delBtn = u.role !== 'admin' ? `<button class="btn-outline" style="width:auto; margin:0 0 0 6px; padding: 5px 10px; font-size:0.82rem; color: var(--danger); border-color: var(--danger); border-radius:8px;" onclick="deleteUser('${u.id}')">Xóa</button>` : '';
                html += `<tr style="border-bottom: 1px solid var(--border);">
                    <td style="padding: 12px 10px; font-weight: 600; word-break: break-all;">${escapeHtml(u.email || u.username || '')}</td>
                    <td style="padding: 12px 10px; font-weight: 600;">${escapeHtml(u.full_name || '')}</td>
                    <td style="padding: 12px 10px;">${roleStr}</td>
                    <td style="padding: 12px 10px;">${classHtml}</td>
                    <td style="padding: 12px 10px; font-size:0.85rem; color:#475569;">${extraHtml}</td>
                    <td style="padding: 12px 10px;">${statStr}</td>
                    <td style="padding: 12px 10px; text-align: right; white-space: nowrap;">${btn} ${resetBtn} ${delBtn}</td>
                </tr>`;
            });
            html += `</table>`;
            if (listEl) listEl.innerHTML = html;
        }
    } catch(e) { 
        alert("Lỗi tải danh sách người dùng"); 
    }
}

async function approveUser(uid) {
    showGlobalLoader({
        title: "Đang phê duyệt tài khoản...",
        subtitle: "Hệ thống đang mở khóa quyền giáo viên..."
    });
    try {
        const res = await fetch(`${API_BASE_URL}/api/admin/approve`, { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({admin_token: authToken, user_id: uid}) });
        hideGlobalLoader();
        if(res.ok) {
            alert("✅ Đã phê duyệt tài khoản thành công!");
            loadAdminUsers();
        } else {
            alert("Lỗi khi duyệt tài khoản");
        }
    } catch(e) {
        hideGlobalLoader();
        alert("Lỗi kết nối máy chủ");
    }
}

async function deleteUser(uid) {
    if(!confirm("Bạn có chắc chắn muốn xóa tài khoản này?")) return;
    showGlobalLoader({
        title: "Đang xóa tài khoản...",
        subtitle: "Đang gỡ bỏ hồ sơ khỏi hệ thống..."
    });
    try {
        const res = await fetch(`${API_BASE_URL}/api/admin/delete`, { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({admin_token: authToken, user_id: uid}) });
        hideGlobalLoader();
        if(res.ok) loadAdminUsers();
    } catch(e) {
        hideGlobalLoader();
    }
}

async function resetUserPassword(uid, username) {
    const newPwd = prompt(`Nhập mật khẩu mới cho tài khoản "${username}":`);
    if (newPwd === null) return; // Nhấn Hủy
    
    showGlobalLoader({
        title: "Đang cập nhật mật khẩu...",
        subtitle: "Hệ thống đang mã hóa và lưu mật khẩu mới..."
    });
    try {
        const res = await fetch(`${API_BASE_URL}/api/admin/reset_password`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({ admin_token: authToken, user_id: uid, new_password: newPwd.trim() })
        });
        const data = await res.json();
        hideGlobalLoader();
        if (res.ok && data.status === 'success') {
            alert(`Đã đổi mật khẩu cho tài khoản "${username}" thành công!`);
        } else {
            alert("Lỗi: " + data.detail);
        }
    } catch(e) {
        hideGlobalLoader();
        alert("Lỗi kết nối máy chủ");
    }
}

async function changeAdminPassword() {
    const oldPwd = document.getElementById('adminOldPwd').value.trim();
    const newPwd = document.getElementById('adminNewPwd').value.trim();
    if (!oldPwd || !newPwd) return alert("Vui lòng nhập đủ mật khẩu cũ và mới!");
    
    try {
        const res = await fetch(`${API_BASE_URL}/api/admin/change_password`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({ admin_token: authToken, old_password: oldPwd, new_password: newPwd })
        });
        const data = await res.json();
        if (res.ok && data.status === 'success') {
            alert("Đổi mật khẩu thành công! Vui lòng đăng nhập lại với mật khẩu mới.");
            logout();
        } else {
            alert("Lỗi: " + data.detail);
        }
    } catch(e) {
        alert("Lỗi kết nối máy chủ");
    }
}

function formatFileSizeCompact(bytes) {
    if (!bytes || bytes < 1024) return `${bytes || 0} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function handleUploadFileSelection(file, fromDrop) {
    const fileInput = document.getElementById('fileInput');
    const dropzone = document.getElementById('uploadDropzone');
    const emptyState = document.getElementById('dropzoneEmptyState');
    const fileState = document.getElementById('dropzoneFileState');
    const nameLabel = document.getElementById('fileInputNameLabel');
    const sizeLabel = document.getElementById('fileInputSizeLabel');
    const fileIcon = document.getElementById('dropzoneFileIcon');

    if (!file) {
        if (dropzone) dropzone.classList.remove('has-file');
        if (emptyState) emptyState.style.display = 'flex';
        if (fileState) fileState.style.display = 'none';
        return;
    }

    if (fromDrop && fileInput && typeof DataTransfer !== 'undefined') {
        try {
            const dt = new DataTransfer();
            dt.items.add(file);
            fileInput.files = dt.files;
        } catch (e) {}
    }

    const ext = (file.name || '').split('.').pop().toLowerCase();
    let iconClass = 'ri-file-text-line';
    let iconColor = '#1d4ed8';
    if (ext === 'docx' || ext === 'doc') {
        iconClass = 'ri-file-word-2-line';
        iconColor = '#1d4ed8';
    } else if (ext === 'pdf') {
        iconClass = 'ri-file-pdf-2-line';
        iconColor = '#dc2626';
    } else if (['png', 'jpg', 'jpeg', 'webp'].includes(ext)) {
        iconClass = 'ri-image-line';
        iconColor = '#475569';
    }

    if (fileIcon) {
        fileIcon.innerHTML = `<i class="${iconClass}"></i>`;
        fileIcon.style.color = iconColor;
    }
    if (nameLabel) nameLabel.textContent = file.name || 'Tệp đã chọn';
    if (sizeLabel) sizeLabel.textContent = `${formatFileSizeCompact(file.size)} • Sẵn sàng bóc tách`;
    if (dropzone) dropzone.classList.add('has-file');
    if (emptyState) emptyState.style.display = 'none';
    if (fileState) fileState.style.display = 'flex';
}

function clearUploadFileSelection(event) {
    if (event) {
        event.preventDefault();
        event.stopPropagation();
    }
    const fileInput = document.getElementById('fileInput');
    if (fileInput) fileInput.value = '';
    handleUploadFileSelection(null, false);
}

async function uploadFile() {
    const fileInput = document.getElementById('fileInput');
    if (!fileInput.files[0]) { alert("Vui lòng chọn tệp Word, PDF hoặc ảnh trước khi bóc tách."); return; }
    
    const file = fileInput.files[0];
    const selectedFileName = file.name || "";
    let detectedTitle = selectedFileName.replace(/\.[^/.]+$/, "").replace(/[_-]/g, " ").trim();
    if (!detectedTitle) detectedTitle = "Đề thi mới";
    
    const formData = new FormData();
    formData.append("file", file);
    
    const useAI = document.getElementById('useAIToggle') ? document.getElementById('useAIToggle').checked : false;
    formData.append("use_ai", useAI);
    
    // Hiển thị trạng thái khởi tạo nhanh
    const loadingOverlay = document.getElementById('loadingOverlay');
    const progressBar = document.getElementById('progressBar');
    const progressText = document.getElementById('progressText');
    const statusText = document.getElementById('loadingStatusText');
    
    if (loadingOverlay) {
        resetHntnLoader(loadingOverlay);
        loadingOverlay.style.display = 'flex';
        progressBar.style.width = '35%';
        progressText.innerText = '35%';
        statusText.innerText = 'Đang gửi tệp lên máy chủ và mở Studio...';
    }

    try {
        const response = await fetch(`${API_BASE_URL}/api/upload`, { method: 'POST', body: formData });
        const result = await response.json();
        
        if (result.status === "processing") {
            // Chuyển hướng NGAY LẬP TỨC sang trang Studio riêng để phân tích!
            sessionStorage.removeItem('editor_quiz_id');
            sessionStorage.removeItem('editor_quiz_data');
            sessionStorage.setItem('editor_quiz_title', detectedTitle);
            sessionStorage.setItem('editor_pending_task_id', result.task_id);
            sessionStorage.setItem('editor_pending_mode', useAI ? 'ai' : 'python');
            sessionStorage.setItem('editor_use_ai', useAI ? 'true' : 'false');

            window.location.href = `editor.html?task_id=${encodeURIComponent(result.task_id)}&title=${encodeURIComponent(detectedTitle)}&use_ai=${useAI}`;
        } else if (result.status === "success") {
            const normalizedData = normalizeImageUrls(result.data || []);
            if (!useAI && Array.isArray(normalizedData)) {
                normalizedData.forEach(q => {
                    q.is_ai_suggested = false;
                    delete q.ai_suggestion_note;
                });
            }
            sessionStorage.removeItem('editor_quiz_id');
            sessionStorage.removeItem('editor_pending_task_id');
            sessionStorage.setItem('editor_use_ai', useAI ? 'true' : 'false');
            sessionStorage.setItem('editor_pending_mode', useAI ? 'ai' : 'python');
            sessionStorage.setItem('editor_quiz_data', JSON.stringify(normalizedData));
            sessionStorage.setItem('editor_quiz_title', detectedTitle);
            sessionStorage.setItem('editor_quiz_settings', JSON.stringify({
                title: detectedTitle,
                mode: 'practice',
                timeLimit: 0,
                isShuffle: false
            }));
            window.location.href = 'editor.html';
        } else { 
            if (loadingOverlay) loadingOverlay.style.display = 'none';
            alert("Lỗi: " + (result.detail || "Không thể tải file lên")); 
        }
    } catch (e) { 
        if (loadingOverlay) loadingOverlay.style.display = 'none';
        alert("Lỗi kết nối máy chủ! Có thể Server đang khởi động lại (Cold Start), hãy thử lại trong ít giây."); 
    }
}

function applyUploadData(dataArray, fileName = "") {
    const normalizedData = normalizeImageUrls(dataArray || []);
    
    let detectedTitle = "Đề thi mới";
    if (fileName) {
        detectedTitle = fileName.replace(/\.[^/.]+$/, "").replace(/[_-]/g, " ").trim();
    } else if (normalizedData.length > 0 && normalizedData[0].group_title) {
        detectedTitle = normalizedData[0].group_title.replace(/<br>/gi, ' ').trim();
    }
    
    // Lưu dữ liệu vào Session Storage để trang Studio riêng tải lên
    sessionStorage.setItem('editor_quiz_data', JSON.stringify(normalizedData));
    sessionStorage.setItem('editor_quiz_title', detectedTitle);
    sessionStorage.setItem('editor_quiz_settings', JSON.stringify({
        title: detectedTitle,
        mode: 'practice',
        timeLimit: 0,
        isShuffle: false
    }));
    sessionStorage.removeItem('editor_quiz_id');

    // Chuyển hướng sang trang riêng (Studio Biên tập & Soát lỗi Đề thi)
    window.location.href = 'editor.html';
}

async function generateQuizWithAI() {
    const promptStr = document.getElementById('aiGenPrompt').value.trim();
    const count = parseInt(document.getElementById('aiGenCount').value) || 5;
    const diff = document.getElementById('aiGenDiff').value;

    if (!promptStr) return alert("Vui lòng nhập chủ đề hoặc nội dung để AI tạo đề!");
    if (count < 1 || count > 50) return alert("Số lượng câu hỏi nên từ 1 đến 50!");

    const loadingOverlay = document.getElementById('loadingOverlay');
    const progressBar = document.getElementById('progressBar');
    const progressText = document.getElementById('progressText');
    const statusText = document.getElementById('loadingStatusText');
    
    let detectedTitle = promptStr.length > 50 ? promptStr.substring(0, 50) + "..." : promptStr;

    if (loadingOverlay) {
        resetHntnLoader(loadingOverlay);
        loadingOverlay.style.display = 'flex';
        progressBar.style.width = '35%';
        progressText.innerText = '35%';
        statusText.innerText = '🤖 Đang khởi tạo và chuyển sang Studio...';
    }

    try {
        const response = await fetch(`${API_BASE_URL}/api/generate_quiz_ai`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({ prompt: promptStr, num_questions: count, difficulty: diff })
        });
        const result = await response.json();
        
        if (response.ok && (result.status === "processing" || result.status === "success")) {
            if (result.status === "processing") {
                // Chuyển hướng NGAY LẬP TỨC sang Studio riêng để AI xử lý ngầm!
                sessionStorage.removeItem('editor_quiz_id');
                sessionStorage.removeItem('editor_quiz_data');
                sessionStorage.setItem('editor_quiz_title', detectedTitle);
                sessionStorage.setItem('editor_pending_task_id', result.task_id);
                sessionStorage.setItem('editor_pending_mode', 'ai_generate');

                window.location.href = `editor.html?task_id=${encodeURIComponent(result.task_id)}&title=${encodeURIComponent(detectedTitle)}&mode=ai_generate`;
            } else {
                const normalizedData = normalizeImageUrls(result.data || []);
                sessionStorage.removeItem('editor_quiz_id');
                sessionStorage.removeItem('editor_pending_task_id');
                sessionStorage.setItem('editor_quiz_data', JSON.stringify(normalizedData));
                sessionStorage.setItem('editor_quiz_title', detectedTitle);
                sessionStorage.setItem('editor_quiz_settings', JSON.stringify({
                    title: detectedTitle,
                    mode: 'practice',
                    timeLimit: 0,
                    isShuffle: false
                }));
                window.location.href = 'editor.html';
            }
        } else {
            if (loadingOverlay) loadingOverlay.style.display = 'none';
            alert("Lỗi AI: " + (result.detail || "Không thể tạo đề"));
        }
    } catch(e) {
        if (loadingOverlay) loadingOverlay.style.display = 'none';
        alert("Lỗi kết nối máy chủ! " + e.message);
    }
}

function backToDashboard() {
    currentData = [];
    editingQuizId = null;
    window.tempQuizSettings = null;
    document.body.classList.remove('editor-fullscreen');
    document.getElementById('quiz-container').replaceChildren();
    document.getElementById('modeSwitch').style.display = 'none';
    document.getElementById('saveBtn').style.display = 'none';
    document.getElementById('aiCustomPrompt').style.display = 'none';
    document.getElementById('aiCustomPrompt').value = '';
    const qpIndex = document.getElementById('aiQuickPromptsIndex');
    if (qpIndex) qpIndex.style.display = 'none';
    window.activeAIFeedbacks = {};
    document.getElementById('btnAICheck').style.display = 'none';
    document.getElementById('aiFeedbackBox').style.display = 'none';
    document.getElementById('backDashboardBtn').style.display = 'none';
    document.getElementById('creationHub').style.display = 'none';
    document.getElementById('teacherDashboard').style.display = 'block';
    document.getElementById('navTabDashboard')?.classList.add('active');
    document.getElementById('navTabCreate')?.classList.remove('active');
    loadTeacherQuizzes();
}

let publishAuditFilter = 'all';
let currentAuditViewingIndex = 0;

// --- HÀM KHÔI PHỤC VÀ HOÀN TÁC ĐẢO ĐỀ (BẢO TOÀN ĐÁP ÁN GỐC TRƯỚC KHI XUẤT BẢN) ---
function getCleanUnshuffledQuizData(dataList) {
    if (!Array.isArray(dataList) || dataList.length === 0) return [];
    
    let cloned = structuredClone(dataList);
    
    // Khôi phục thứ tự câu hỏi ban đầu nếu từng bị shuffleQuiz đảo vị trí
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
        }
        if (q._originalCorrectAnswer !== undefined && q._originalCorrectAnswer !== null) {
            q.correct_answer = q._originalCorrectAnswer;
        }
        delete q._originalIndex;
        delete q._originalOptions;
        delete q._originalCorrectAnswer;
    });
    
    return cloned;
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

function openPublishModal() {
    const pubHeader = document.getElementById('publicHeader');
    if (pubHeader) pubHeader.style.display = 'none';
    const landingHero = document.getElementById('landingHero');
    if (landingHero) landingHero.style.display = 'none';
    const landingStats = document.getElementById('landingStats');
    if (landingStats) landingStats.style.display = 'none';
    const landingExtra = document.getElementById('publicLandingExtras');
    if (landingExtra) landingExtra.style.display = 'none';

    // Ẩn dock nếu đang mở
    const dock = document.getElementById('publishDockBar');
    if (dock) dock.style.display = 'none';

    const modal = document.getElementById('publishModal');
    if (!modal) return;

    // 1. Phân tích loại câu hỏi (luôn lấy câu hỏi mới nhất đã chỉnh sửa và chưa bị trộn)
    const questions = getLatestUnshuffledQuizDataForPublish();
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

    // 2. Cập nhật số liệu thống kê
    const totalEl = document.getElementById('statTotalCount');
    if (totalEl) totalEl.textContent = questions.length;
    const mcqEl = document.getElementById('statMcqCount');
    if (mcqEl) mcqEl.textContent = mcqList.length;
    const mcqSubEl = document.getElementById('statMcqSub');
    if (mcqSubEl) {
        mcqSubEl.textContent = mcqOtherList.length > 0
            ? `${mcq4List.length} chuẩn • ${mcqOtherList.length} khác`
            : '(A, B, C, D)';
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
    if (titleInput) {
        if (editingQuizId && window.tempQuizSettings && window.tempQuizSettings.title) {
            titleInput.value = window.tempQuizSettings.title;
        } else if (!titleInput.value) {
            titleInput.value = (window.tempQuizSettings && window.tempQuizSettings.title) || "Đề thi trắc nghiệm";
        }
    }
    if (editingQuizId && window.tempQuizSettings) {
        const modeEl = document.getElementById('modalQuizMode');
        if (modeEl && window.tempQuizSettings.mode) modeEl.value = window.tempQuizSettings.mode;
        const timeEl = document.getElementById('modalQuizTime');
        if (timeEl && window.tempQuizSettings.timeLimit) timeEl.value = window.tempQuizSettings.timeLimit;
        const shuffleEl = document.getElementById('modalQuizShuffle');
        if (shuffleEl && window.tempQuizSettings.isShuffle !== undefined) shuffleEl.checked = window.tempQuizSettings.isShuffle;
    }

    // 4. Lưu danh sách phân loại & render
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

    const existingScoring = window.tempQuizSettings && window.tempQuizSettings.scoring;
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

function assignExactPointsToIndexQuestions(questions, mode, partPoints) {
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
window.assignExactPointsToIndexQuestions = assignExactPointsToIndexQuestions;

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
    
    // Tìm thẻ câu hỏi trên trang (preview_q_${qIndex})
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
    
    if (typeof scrollToQuestionInEditor === 'function') {
        scrollToQuestionInEditor(qIndex);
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
    const titleInput = document.getElementById('modalQuizTitle');
    const title = (titleInput && titleInput.value.trim()) ? titleInput.value.trim() : (window.editingQuizTitle || "Đề thi trắc nghiệm");
    const mode = (document.getElementById('modalQuizMode') && document.getElementById('modalQuizMode').value) || "exam";
    const timeLimit = parseInt(document.getElementById('modalQuizTime') && document.getElementById('modalQuizTime').value) || 0;
    const isShuffle = document.getElementById('modalQuizShuffle') ? document.getElementById('modalQuizShuffle').checked : true;

    const questions = getLatestUnshuffledQuizDataForPublish();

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
    assignExactPointsToIndexQuestions(questions, scoringMode, { pt1, pt2, pt3, pt4 });
    
    const payload = {
        title: title,
        data: questions,
        questions: questions,
        mode: mode,
        time_limit: timeLimit,
        is_shuffle: isShuffle,
        creator_id: (typeof authToken !== 'undefined') ? authToken : '',
        status: "published",
        settings: {
            scoring: scoringSettings
        }
    };

    const targetId = (typeof editingQuizId !== 'undefined' && editingQuizId) ? editingQuizId : null;
    if (targetId) payload.quiz_id = targetId;

    if (targetId && typeof authToken !== 'undefined' && authToken) {
        showGlobalLoader({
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
                status: "published",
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
                hideGlobalLoader();
                alert("Không thể lưu thay đổi đề thi: " + (saveJson.detail || saveJson.message || "Vui lòng thử lại!"));
                return;
            }
            window.hasUnsavedIndexQuiz = false;
            try {
                localStorage.removeItem(`quiz_progress_${targetId}`);
                sessionStorage.removeItem(`quiz_progress_${targetId}`);
            } catch (e) {}
            payload.savedToServer = true;
            payload.savedAt = Date.now();
        } catch (saveErr) {
            hideGlobalLoader();
            alert("Lỗi kết nối máy chủ khi lưu thay đổi đề thi! Vui lòng thử lại.");
            return;
        }
        hideGlobalLoader();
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
            console.warn("Could not save pending_publish_quiz to sessionStorage:", err2);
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

    window.allowIndexExitWithoutPrompt = true;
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

async function confirmPublish() {
    const title = document.getElementById('modalQuizTitle').value.trim();
    if (!title) return alert("Vui lòng nhập tên bài kiểm tra!");
    
    const legalCommitEl = document.getElementById('modalQuizLegalCommit');
    if (legalCommitEl && !legalCommitEl.checked) {
        alert("Vui lòng đánh dấu xác nhận cam kết bản quyền học liệu (Luật Sở hữu trí tuệ 2022) và không vi phạm danh mục đề thi bí mật nhà nước trước khi xuất bản.");
        legalCommitEl.focus();
        return;
    }

    const mode = document.getElementById('modalQuizMode').value;
    const timeLimit = parseInt(document.getElementById('modalQuizTime').value) || 0;
    const isShuffle = document.getElementById('modalQuizShuffle').checked;
    
    const btn = document.getElementById('btnConfirmPublish');
    btn.innerText = "⏳ Đang xử lý...";
    btn.disabled = true;
    
    showGlobalLoader({
        title: "Đang lưu & xuất bản đề thi...",
        subtitle: "Đang đồng bộ dữ liệu đề thi lên cơ sở dữ liệu..."
    });

    try {
        const cleanQuestions = getLatestUnshuffledQuizDataForPublish();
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
                btn.innerText = "🚀 Lưu & xuất bản ngay";
                btn.disabled = false;
                hideGlobalLoader();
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
                `Bạn có muốn hệ thống tự động cân bằng điểm các câu để tổng đạt đúng 10.0 điểm rồi tiếp tục xuất bản không?`
            );
            if (confirmBal) {
                autoBalanceModalScoringTo10();
                pt1 = parseFloat(document.getElementById('modalPtPart1') && document.getElementById('modalPtPart1').value) || 0;
                pt2 = parseFloat(document.getElementById('modalPtPart2') && document.getElementById('modalPtPart2').value) || 0;
                pt3 = parseFloat(document.getElementById('modalPtPart3') && document.getElementById('modalPtPart3').value) || 0;
                pt4 = parseFloat(document.getElementById('modalPtPart4') && document.getElementById('modalPtPart4').value) || 0;
                totalScore = 10.0;
            } else {
                btn.innerText = "🚀 Lưu & xuất bản ngay";
                btn.disabled = false;
                hideGlobalLoader();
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

        if (Array.isArray(cleanQuestions)) {
            assignExactPointsToIndexQuestions(cleanQuestions, scoringMode, { pt1, pt2, pt3, pt4 });
        }

        const payload = { 
            title: title, data: cleanQuestions, mode: mode, time_limit: timeLimit, 
            is_shuffle: isShuffle, creator_id: authToken, status: "published",
            settings: {
                scoring: scoringSettings
            }
        };
        if (editingQuizId) payload.quiz_id = editingQuizId;

        const payloadString = JSON.stringify(payload);
        const payloadSizeKB = new Blob([payloadString]).size / 1024;
        
        if (payloadSizeKB > 900) {
            alert(`⚠️ CẢNH BÁO: Đề thi của bạn có kích thước khá lớn (${Math.round(payloadSizeKB)} KB), chủ yếu do chứa nhiều hình ảnh. Việc lưu có thể bị lỗi nếu vượt quá giới hạn 1MB của cơ sở dữ liệu.\n\nKhuyên bạn nên nén/thu nhỏ kích thước ảnh trong file Word trước khi tải lên.`);
        }

        const response = await fetch(`${API_BASE_URL}/api/save_quiz`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: payloadString
        });
        const result = await response.json();
        hideGlobalLoader();
        if (result.status === 'success') {
            window.hasUnsavedIndexQuiz = false;
            window.allowIndexExitWithoutPrompt = false;
            closePublishModal();
            const shareLink = window.location.origin + window.location.pathname + "?id=" + result.quiz_id;
            prompt(`Lưu thành công!\nMã đề: ${result.quiz_id}\n\nCopy đường link gọn gàng bên dưới để gửi học sinh:`, shareLink);
            editingQuizId = result.quiz_id;
            window.tempQuizSettings = { title, mode, timeLimit, isShuffle };
            
            if (confirm("Đã xuất bản thành công! Bạn có muốn quay về màn hình quản lý không?")) {
                backToDashboard();
            }
        } else {
            alert("Lỗi lưu đề thi: " + (result.detail || result.message || "Không thể lưu đề"));
        }
    } catch (e) { 
        hideGlobalLoader();
        alert("Lỗi khi kết nối với máy chủ cơ sở dữ liệu!"); 
    }
    btn.innerText = "🚀 Lưu & xuất bản";
    btn.disabled = false;
}

function normalizeImageUrls(data) {
    if (!data) return data;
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

async function checkQuizWithAI() {
    // Fail-fast client check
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
            technical_detail: 'currentData is empty or not an array'
        });
        return;
    }

    const btn = document.getElementById('btnAICheck');
    const customPrompt = document.getElementById('aiCustomPrompt').value.trim();
    if (btn) {
        btn.innerText = "⏳ Đang rà soát đề thi...";
        btn.disabled = true;
    }

    let globalProgress = 15;
    showGlobalLoader({
        title: "🤖 AI đang rà soát & chuẩn hóa đề thi...",
        subtitle: `Đang chuẩn bị dữ liệu ${currentData.length} câu hỏi...`,
        showProgress: true,
        progress: globalProgress
    });

    const globalProgTimer = setInterval(() => {
        if (globalProgress < 40) {
            globalProgress += 8;
            updateGlobalLoader({ progress: globalProgress, subtitle: "Đang kết nối mô hình Google Gemini..." });
        } else if (globalProgress < 75) {
            globalProgress += 5;
            updateGlobalLoader({ progress: globalProgress, subtitle: "Đang kiểm tra chéo đáp án, công thức LaTeX và lời giải..." });
        } else if (globalProgress < 92) {
            globalProgress += 2;
            updateGlobalLoader({ progress: globalProgress, subtitle: "Đang tổng hợp khuyến nghị và tối ưu đề thi..." });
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
                    catChipsHtml += `<span class="ai-cat-chip ai-cat-delete">🗑️ Yêu cầu xóa: <b>${stats.category_counts.delete}</b></span>`;
                }
                if (stats.category_counts?.restructure > 0) {
                    catChipsHtml += `<span class="ai-cat-chip ai-cat-restructure">🔄 Đổi kết cấu: <b>${stats.category_counts.restructure}</b></span>`;
                }
                if (stats.category_counts?.explanation > 0) {
                    catChipsHtml += `<span class="ai-cat-chip ai-cat-explain">💡 Bổ sung lời giải: <b>${stats.category_counts.explanation}</b></span>`;
                }
                if (stats.category_counts?.latex > 0) {
                    catChipsHtml += `<span class="ai-cat-chip ai-cat-latex">📐 Công thức LaTeX: <b>${stats.category_counts.latex}</b></span>`;
                }
                catChipsHtml += `
                    <span class="ai-cat-chip ai-cat-knowledge">🧠 Kiến thức: <b>${stats.category_counts?.knowledge || 0}</b></span>
                    <span class="ai-cat-chip ai-cat-answer">🎯 Đáp án: <b>${stats.category_counts?.answer || 0}</b></span>
                    <span class="ai-cat-chip ai-cat-grammar">✍️ Chính tả / diễn đạt: <b>${stats.category_counts?.grammar_typo || 0}</b></span>
                    <span class="ai-cat-chip ai-cat-format">📐 Định dạng: <b>${stats.category_counts?.format || 0}</b></span>
                </div>`;

                // Render Bảng Thống kê
                let statsHtml = `
                    ${summaryHtml}
                    <div class="ai-stat-grid">
                        <div class="ai-stat-card">
                            <span class="ai-stat-label">Tổng số câu ban đầu</span>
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

                // Render lại khung Xem trước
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
                        <div style="font-size: 3rem; margin-bottom: 10px;">🎉</div>
                        <h3 style="margin: 0; color: #059669;">Tuyệt vời! Đề thi đạt chuẩn 100% không phát hiện lỗi!</h3>
                        <p style="margin: 6px 0 0 0; color: #64748b;">Toàn bộ câu hỏi, đáp án và định dạng đều hoàn hảo và sẵn sàng xuất bản.</p>
                    </div>
                `;
                document.getElementById('aiFeedbackContent').replaceChildren();
                if (btnApplyAll) btnApplyAll.style.display = 'none';
                renderPreviewAll();
            } else {
                statsContainer.replaceChildren();
                document.getElementById('aiFeedbackContent').innerHTML = (typeof data.feedback === 'string') ? data.feedback.replace(/\n/g, '<br>') : 'Phản hồi không hợp lệ.';
                if (btnApplyAll) btnApplyAll.style.display = 'none';
            }

            document.getElementById('aiFeedbackBox').scrollIntoView({behavior: 'smooth', block: 'start'});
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
        if (typeof globalProgTimer !== 'undefined') clearInterval(globalProgTimer);
        hideGlobalLoader();
        if (btn) {
            btn.innerText = "🤖 AI kiểm tra lỗi & phân tích đề thi";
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
            📍 Danh sách các câu cần xử lý (${remainingKeys.length} câu):
        </h4>
        <div class="ai-error-list-container">
    `;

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
            actionBtnHtml = `<button class="btn-ai-delete" onclick="applyAIDelete(${qIdx})"><i class="ri-delete-bin-line"></i> Xóa câu</button>`;
        } else if (isRestructure) {
            actionBtnHtml = `<button class="btn-ai-restructure" onclick="applyAISuggestion(${qIdx})"><i class="ri-swap-line"></i> Đổi kết cấu</button>`;
        } else if (isExplain) {
            actionBtnHtml = `<button class="btn-ai-explain" onclick="applyAISuggestion(${qIdx})"><i class="ri-lightbulb-line"></i> Bổ sung lời giải</button>`;
        } else {
            actionBtnHtml = `<button class="btn-primary" style="padding: 6px 12px; font-size: 0.85rem; background: #9333ea;" onclick="applyAISuggestion(${qIdx})">✨ Sửa câu này</button>`;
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
                    <button class="btn-outline" style="padding: 6px 12px; font-size: 0.85rem; border-color: #9333ea; color: #9333ea;" onclick="jumpToQuestionCard(${qIdx})">🎯 Tới Câu ${qIdx + 1}</button>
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
        void targetCard.offsetWidth; // Kích hoạt reflow
        targetCard.classList.add('ai-target-highlight');
        setTimeout(() => {
            targetCard.classList.remove('ai-target-highlight');
        }, 3600);
    }
    // Đồng bộ cuộn Editor
    scrollToQuestionInEditor(qIndex);
}

function applyAllAISuggestions() {
    if (!window.activeAIFeedbacks || Object.keys(window.activeAIFeedbacks).length === 0) {
        alert("Không có đề xuất sửa đổi nào cần áp dụng.");
        return;
    }

    const count = Object.keys(window.activeAIFeedbacks).length;
    if (!confirm(`Bạn có chắc muốn tự động áp dụng TẤT CẢ ${count} thay đổi từ AI (xóa câu, đổi kết cấu, sửa nội dung)?`)) {
        return;
    }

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

    const codeEditor = document.getElementById('codeEditor');
    if (codeEditor) {
        codeEditor.value = dataToEditorText(currentData);
        updateSyntaxHighlight();
    }

    renderPreviewAll();
    syncEditedCurrentDataToServerData();
    renderAIFeedbackList();

    const btnApplyAll = document.getElementById('btnApplyAllAI');
    if (btnApplyAll) btnApplyAll.style.display = 'none';

    document.getElementById('aiFeedbackStats').innerHTML = `
        <div style="text-align: center; padding: 20px 10px;">
            <div style="font-size: 2.5rem; margin-bottom: 8px;">✨</div>
            <h3 style="margin: 0; color: #9333ea;">Đã áp dụng thành công tất cả thay đổi!</h3>
            <p style="margin: 4px 0 0 0; color: #64748b;">Dữ liệu đề thi và trình soạn thảo Code đã được cập nhật hoàn tất.</p>
        </div>
    `;
    alert(`Đã áp dụng toàn bộ thay đổi thành công!`);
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
    window.activeAINewQuizData = null;

    const codeEditor = document.getElementById('codeEditor');
    if (codeEditor) {
        codeEditor.value = dataToEditorText(currentData);
        updateSyntaxHighlight();
    }

    renderPreviewAll();
    syncEditedCurrentDataToServerData();
    renderAIFeedbackList();
}

function applyAISuggestion(question_index) {
    const aiData = window.activeAIFeedbacks[question_index];
    if (!aiData) return;

    if (aiData.action === 'delete' || aiData.category === 'delete') {
        return applyAIDelete(question_index);
    }
    
    const corrected_data = aiData.corrected_data;
    if (currentData[question_index] && corrected_data) {
        currentData[question_index] = mergeAIQuestionPreservingMeta(corrected_data, currentData[question_index]);

        delete window.activeAIFeedbacks[question_index];
        window.activeAINewQuizData = null;

        const codeEditor = document.getElementById('codeEditor');
        if (codeEditor) {
            codeEditor.value = dataToEditorText(currentData);
            updateSyntaxHighlight();
        }

        renderPreviewAll();
        syncEditedCurrentDataToServerData();
        renderAIFeedbackList();

        const previewQuestion = document.getElementById(`preview_q_${question_index}`);
        if (previewQuestion) {
            previewQuestion.scrollIntoView({ behavior: 'smooth', block: 'center' });
            previewQuestion.style.transition = 'background-color 1s ease';
            previewQuestion.style.backgroundColor = '#d1fae5'; // Nháy màu xanh lá cây
            setTimeout(() => {
                previewQuestion.style.backgroundColor = '';
            }, 2000);
        }
    } else {
        alert(`Lỗi: Không tìm thấy câu hỏi với chỉ số ${question_index}.`);
    }
}

function dismissAISuggestion(question_index) {
    delete window.activeAIFeedbacks[question_index];
    window.activeAINewQuizData = null;
    renderPreviewAll();
    renderAIFeedbackList();
}

function renderData() {
    const container = document.getElementById('quiz-container');
    container.replaceChildren();
    if (currentData.length === 0) { container.innerHTML = "<div class='card'>Không tìm thấy câu hỏi nào. Vui lòng kiểm tra lại định dạng file Word.</div>"; return; }
    
    resetSubmissionReviewUI();
    
    // Mở rộng Container khi ở chế độ chỉnh sửa
    const mainAppContainer = document.getElementById('mainAppContainer');
    if (currentMode === 'edit') {
        mainAppContainer.classList.add('wide-container');
    } else {
        mainAppContainer.classList.remove('wide-container');
    }

    if (currentMode === 'edit') {
        container.innerHTML = `
            <!-- TAB CHUYỂN ĐỔI CHẾ ĐỘ XEM TRÊN ĐIỆN THOẠI (INDEX) -->
            <div class="index-mobile-editor-tabs" id="indexMobileEditorTabs">
                <button type="button" class="index-m-tab-btn active" id="idxTabCode" onclick="switchIndexMobileEditorTab('code')">
                    <i class="ri-code-s-slash-line"></i> Soạn thảo code
                </button>
                <button type="button" class="index-m-tab-btn" id="idxTabPreview" onclick="switchIndexMobileEditorTab('preview')">
                    <i class="ri-eye-line"></i> Xem trước học sinh
                </button>
            </div>
            <div class="split-layout idx-tab-code" id="indexSplitLayout">
                <div class="preview-pane" id="preview-pane" style="padding: 0;">
                    <div style="background: #f8fafc; padding: 15px 20px; font-weight: 700; color: #0f172a; border-bottom: 1px solid #e2e8f0; position: sticky; top: 0; z-index: 10; display: flex; justify-content: space-between; align-items: center;">
                        <div style="display: flex; align-items: center; gap: 8px;">
                            <span style="font-size: 1.3rem;">👁️</span> XEM TRƯỚC (GIAO DIỆN HỌC SINH)
                        </div>
                    </div>
                    <div id="preview-content" style="padding: 20px;"></div>
                </div>
                <div class="editor-pane" id="editor-pane" style="display: flex; flex-direction: column; padding: 0; background: #ffffff; overflow: hidden; border: 1px solid #e2e8f0;">
                    <div style="background: #f8fafc; padding: 12px 20px; display: flex; justify-content: space-between; align-items: center; position: sticky; top: 0; z-index: 10; border-bottom: 1px solid #e2e8f0;">
                        <div style="font-weight: 700; color: #0f172a; display: flex; align-items: center; gap: 8px;">
                            <span style="font-size: 1.3rem;">💻</span> HOCNHANHTN CODE EDITOR
                        </div>
                        <div style="display: flex; gap: 10px;">
                            <button style="padding: 6px 14px; font-size: 0.85rem; font-weight: 600; background: #0e639c; border: none; color: white; border-radius: 4px; cursor: pointer; transition: background 0.2s;" onmouseover="this.style.background='#1177bb'" onmouseout="this.style.background='#0e639c'" onclick="insertTextToEditor('\\n\\nCâu mới: \\nA. \\nB. \\nC. \\nD. ')">➕ Thêm câu hỏi</button>
                        </div>
                    </div>
                    <div style="background: #f1f5f9; padding: 10px 20px; font-size: 0.9rem; color: #334155; border-bottom: 1px solid #e2e8f0; display: flex; align-items: center; gap: 8px;">
                        <span>💡 <b>Mẹo:</b> Gõ <code>Câu</code> và nhấn <b>Tab</b> để tạo nhanh khung câu hỏi. Click câu hỏi bên trái để tự động cuộn đến đoạn code tương ứng.</span>
                    </div>
                    <div style="flex-grow: 1; position: relative; background: #ffffff;">
                        <style>
                            .editor-font {
                                font-family: 'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, Courier, monospace;
                                font-size: 15px;
                                line-height: 1.8;
                                padding: 20px 20px 60px 20px;
                                box-sizing: border-box;
                                white-space: pre-wrap;
                                word-wrap: break-word;
                                margin: 0;
                                border: none;
                            }
                            #codeHighlight {
                                position: absolute;
                                top: 0; left: 0; right: 0; bottom: 0;
                                color: #333333;
                                overflow: hidden;
                                pointer-events: none;
                            }
                            #codeEditor {
                                position: absolute;
                                top: 0; left: 0; right: 0; bottom: 0;
                                background: transparent;
                                color: transparent;
                                caret-color: #000000;
                                resize: none;
                                outline: none;
                                overflow-y: auto;
                            }
                        #codeEditor::selection { background: rgba(0, 120, 215, 0.25); color: transparent; }
                            #codeEditor::-webkit-scrollbar { width: 14px; }
                            #codeEditor::-webkit-scrollbar-track { background: #f8fafc; }
                            #codeEditor::-webkit-scrollbar-thumb { background: #cbd5e1; border: 4px solid #f8fafc; border-radius: 8px; }
                            #codeEditor::-webkit-scrollbar-thumb:hover { background: #94a3b8; }
                            
                            /* Syntax Colors (Chuẩn VS Code Light Theme) */
                            .hl-question { color: #0000ff; font-weight: bold; }
                            .hl-option { color: #af00db; font-weight: bold; }
                            .hl-correct { color: #059669; font-weight: bold; }
                            .hl-image { color: #a31515; }
                            .hl-math { color: #267f99; }
                            .hl-group { color: #795e26; font-weight: bold; }
                            .hl-html { color: #808080; }
                        </style>
                        <div id="codeHighlight" class="editor-font"></div>
                        <textarea id="codeEditor" class="editor-font" spellcheck="false"></textarea>
                    </div>
                </div>
            </div>
        `;
        const previewContent = document.getElementById('preview-content');
        const codeEditor = document.getElementById('codeEditor');

        codeEditor.value = dataToEditorText(currentData);
        updateSyntaxHighlight();
        renderPreviewAll();

        codeEditor.addEventListener('input', function() {
            window.hasPendingInlineCodeParse = true;
            window.hasUnsavedIndexQuiz = true;
            clearTimeout(inlineCodeEditTimeout);
            inlineCodeEditTimeout = setTimeout(() => {
                inlineCodeEditTimeout = null;
                window.hasPendingInlineCodeParse = false;
                updateSyntaxHighlight(); // Đưa vào timeout để chống lag khi gõ nhanh (Debounce)
                currentData = parseEditorText(this.value, currentData);
                syncEditedCurrentDataToServerData();
                renderPreviewAll();
            }, 300);
        });
        
        codeEditor.addEventListener('scroll', function() {
            const codeHighlight = document.getElementById('codeHighlight');
            if (codeHighlight) {
                codeHighlight.scrollTop = this.scrollTop;
                codeHighlight.scrollLeft = this.scrollLeft;
            }
        });
        
        // TÍNH NĂNG AUTO-COMPLETE BẰNG PHÍM TAB
        codeEditor.addEventListener('keydown', function(e) {
            if (e.key === 'Tab') {
                e.preventDefault(); // Chặn hành vi chuyển tab mặc định của trình duyệt
                const start = this.selectionStart;
                const end = this.selectionEnd;
                
                if (start === end) {
                    const textBefore = this.value.substring(0, start);
                    // Bắt từ khóa "cau" hoặc "câu" ở cuối đoạn text (trước con trỏ)
                    const match = textBefore.match(/(?:^|\n)\s*(cau|câu)$/i);
                    
                    if (match) {
                        // Tự động tính số thứ tự câu tiếp theo
                        const qCount = (this.value.match(/^(?:Câu|Bài|Question|Q)\s*\d+/gim) || []).length + 1;
                        const snippet = `Câu ${qCount}: \nA. \nB. \nC. \nD. `;
                        const replaceStart = start - match[1].length;
                        
                        this.value = this.value.substring(0, replaceStart) + snippet + this.value.substring(end);
                        
                        // Đặt con trỏ chuột ngay sau chữ "Câu X: "
                        const newCursorPos = replaceStart + `Câu ${qCount}: `.length;
                        this.selectionStart = this.selectionEnd = newCursorPos;
                        
                        updateSyntaxHighlight();
                        currentData = parseEditorText(this.value, currentData);
                        syncEditedCurrentDataToServerData();
                        renderPreviewAll();
                        return; // Kết thúc sớm nếu đã Auto-complete
                    }
                }
                
                // Nếu không gõ "Câu", thực hiện thụt lề (indent) 4 khoảng trắng như VS Code
                this.value = this.value.substring(0, start) + "    " + this.value.substring(end);
                this.selectionStart = this.selectionEnd = start + 4;
                updateSyntaxHighlight();
            }
        });
    } else if (currentMode === 'practice') {
        // CHẾ ĐỘ LUYỆN TẬP: HIỂN THỊ TỪNG CÂU MỘT (HẾT CÂU NÀY ĐẾN CÂU KHÁC)
        const examLayout = document.getElementById('azotaExamLayout');
        if (examLayout) examLayout.style.display = '';
        const sideCol = document.getElementById('azotaSideExamCol');
        if (sideCol) sideCol.style.display = '';

        const examLegends = document.querySelectorAll('.azota-nav-legend-exam');
        examLegends.forEach(el => el.style.setProperty('display', 'none', 'important'));
        const practiceStats = document.querySelectorAll('.azota-practice-stats');
        practiceStats.forEach(el => el.style.setProperty('display', 'grid', 'important'));
        const restartBtns = document.querySelectorAll('.btn-azota-restart-practice');
        restartBtns.forEach(btn => btn.style.setProperty('display', 'flex', 'important'));
        document.querySelectorAll('.shortcut-flag-part').forEach(el => el.style.display = 'none');
        const submitNavBtns = document.querySelectorAll('.btn-azota-submit-big');
        submitNavBtns.forEach(btn => {
            btn.innerHTML = `<i class="ri-check-double-line"></i> NỘP BÀI & XEM TỔNG KẾT`;
        });

        renderPracticeQuestion();
        updatePracticeLivesUI();

    } else {
        // CHẾ ĐỘ THI THỬ (EXAM): HIỂN THỊ TOÀN BỘ CÂU HỎI CUỘN DỌC TỪ TRÊN XUỐNG DƯỚI
        const examLayout = document.getElementById('azotaExamLayout');
        if (examLayout) examLayout.style.display = '';
        const sideCol = document.getElementById('azotaSideExamCol');
        if (sideCol) sideCol.style.display = '';
        document.querySelectorAll('.shortcut-flag-part').forEach(el => el.style.display = 'inline');

        let htmlBuilder = "";
        let navGridHtml = "";
        let answeredCount = 0;

        currentData.forEach((q, qIndex) => {
            let groupTitleHtml = q.group_title ? `<div style="background: #fef9c3; padding: 8px 12px; border-radius: 8px; margin-bottom: 10px; font-size: 0.9rem; font-weight: 600; color: #854d0e;">${formatRichContent(q.group_title)}</div>` : '';
            
            let qType = getRealQuestionType(q);
            let typeBadge = '';
            if (qType === 'true_false') {
                typeBadge = '<span style="background: #e0f2fe; color: #0369a1; padding: 2px 8px; border-radius: 6px; font-size: 0.78rem; font-weight: 700; margin-left: 8px; border: 1px solid #bae6fd;">Đúng / sai</span>';
            } else if (qType === 'short_answer') {
                typeBadge = '<span style="background: #fef3c7; color: #92400e; padding: 2px 8px; border-radius: 6px; font-size: 0.78rem; font-weight: 700; margin-left: 8px; border: 1px solid #fde68a;">Trả lời ngắn</span>';
            } else if (qType === 'essay') {
                typeBadge = '<span style="background: #f3e8ff; color: #7e22ce; padding: 2px 8px; border-radius: 6px; font-size: 0.78rem; font-weight: 700; margin-left: 8px; border: 1px solid #d8b4fe;">Tự luận</span>';
            }

            let cleanQText = (q.question || '').replace(/^(?:(?:\[|\()?\s*(?:Câu|Bài|Question|Q)\s*\d+[\.\:\-\/\)]?\s*(?:\]|\))?|\d+[\.\:\)\/])\s*/i, '');
            let isFlagged = !!flaggedQuestions[qIndex];
            let pointsBadge = '';
            if (q.points !== undefined && q.points !== null && Number(q.points) > 0) {
                pointsBadge = `<span class="azota-q-points-badge" style="background: #f1f5f9; color: #334155; font-size: 0.78rem; font-weight: 700; padding: 2px 7px; border-radius: 6px; border: 1px solid #cbd5e1; margin-left: 6px;">${Number(q.points)} điểm</span>`;
            }

            let boxHtml = `
                <div class="card question-box azota-question-card" id="question_box_${qIndex}">
                    ${groupTitleHtml}
                    <div class="azota-q-header">
                        <span class="azota-q-num">Câu ${qIndex + 1} ${typeBadge} ${pointsBadge}</span>
                        <button type="button" class="btn-flag-q ${isFlagged ? 'flagged' : ''}" id="flag_btn_${qIndex}" onclick="toggleFlagQuestion(${qIndex})">
                            <i class="ri-flag-${isFlagged ? 'fill' : 'line'}"></i> ${isFlagged ? 'Đang phân vân' : 'Đánh dấu xem lại'}
                        </button>
                    </div>
                    <div class="question-title azota-q-text">${formatRichContent(cleanQText)}</div>
            `;

            let ansVal = quizProgress && quizProgress.answers ? quizProgress.answers[qIndex] : undefined;
            let isAnswered = isExamQuestionAnswered(qIndex);
            let isPartialTF = false;
            if (qType === 'true_false' && ansVal && typeof ansVal === 'object') {
                const pickedCount = Object.keys(ansVal).filter(k => ansVal[k] === true || ansVal[k] === false).length;
                const expectedCount = (q.options && q.options.length > 0) ? q.options.length : 4;
                if (pickedCount > 0 && pickedCount < expectedCount) isPartialTF = true;
            }
            if (isAnswered) answeredCount++;

            navGridHtml += `
                <button type="button" class="azota-nav-num nav-num-btn nav-num-${qIndex} ${isAnswered ? 'answered' : (isPartialTF ? 'partial-answered' : '')} ${isFlagged ? 'flagged' : ''}" id="nav_num_${qIndex}" data-qindex="${qIndex}" onclick="scrollToQuestion(${qIndex})" title="Chuyển đến Câu ${qIndex + 1}">
                    ${qIndex + 1}
                </button>
            `;

            if (qType === 'true_false') {
                boxHtml += `<div class="azota-tf-container">`;
                let userAnsObj = (quizProgress && quizProgress.answers && typeof quizProgress.answers[qIndex] === 'object') ? quizProgress.answers[qIndex] : {};
                (q.options || []).forEach((opt, oIndex) => {
                    let char = extractTfOptionChar(opt, oIndex);
                    let optClean = opt.replace(/^[a-d][\.\:\)]\s*/, '');
                    optClean = optClean.replace(/(?:[\s\t\xa0]+|(?<=[;\.\:\?!]))(?:\[(?:ĐÚNG|DUNG|SAI|Đ|S|TRUE|FALSE|T|F)\]|\((?:Đúng|Dung|Sai|Đ|S|True|False|T|F)\)|Đúng|Sai|True|False)\s*$/i, '').trim();
                    optClean = optClean.replace(/(?:[\t\xa0]+|[\:\-–—]\s*)([ĐS])\s*$/, '').trim();
                    let val = toBoolTF(userAnsObj[char]);
                    boxHtml += `
                        <div class="azota-tf-row" id="exam_tf_${qIndex}_${char}">
                            <div class="azota-tf-statement">
                                <span class="azota-tf-badge">${char}</span>
                                <span>${formatRichContent(optClean)}</span>
                            </div>
                            <div class="azota-tf-actions">
                                <button type="button" class="azota-tf-btn ${val === true ? 'selected-true' : ''}" onclick="selectExamTF(${qIndex}, '${char}', true)">Đúng</button>
                                <button type="button" class="azota-tf-btn ${val === false ? 'selected-false' : ''}" onclick="selectExamTF(${qIndex}, '${char}', false)">Sai</button>
                            </div>
                        </div>`;
                });
                boxHtml += `</div></div>`;
            } else if (qType === 'short_answer') {
                let userSA = (quizProgress && quizProgress.answers && typeof quizProgress.answers[qIndex] === 'string') ? quizProgress.answers[qIndex] : '';
                boxHtml += `
                    <div class="azota-sa-box" role="region" aria-label="Khu vực trả lời câu hỏi ngắn">
                        <div class="azota-sa-header" style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 4px; margin-bottom: 6px;">
                            <span style="font-weight: 600; font-size: 0.9rem; color: var(--azota-text-muted);">✍️ Nhập câu trả lời ngắn:</span>
                            <span style="font-size: 0.78rem; color: #10b981; font-weight: 600;"><i class="ri-shield-check-line"></i> Bàn phím số an toàn</span>
                        </div>
                        <input type="text" class="azota-sa-input" id="exam_sa_${qIndex}" value="${escapeHtml(userSA)}" 
                               placeholder="Nhập đáp số (VD: 2.5, -10, 3/4)..." 
                               inputmode="decimal" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"
                               onkeydown="handleSaKeydown(event, this, 'exam_sa_${qIndex}_guard_warn')"
                               oninput="handleSaInput(event, this, ${qIndex}, 'sa_preview_${qIndex}')" 
                               aria-label="Câu trả lời ngắn cho câu ${qIndex + 1}">
                        <div class="azota-sa-guard-warn" id="exam_sa_${qIndex}_guard_warn">
                            <i class="ri-error-warning-fill"></i> Đã chặn ký tự lạ. Chế độ an toàn chỉ nhận số và phép tính toán học.
                        </div>
                        <div class="azota-math-preview ${userSA ? 'active' : ''}" id="sa_preview_${qIndex}">
                            <span class="preview-label">Xem trước:</span>
                            <span class="preview-render" id="sa_render_${qIndex}">${userSA ? '$' + escapeHtml(userSA) + '$' : ''}</span>
                        </div>
                        ${renderCustomKeypadHtml(`exam_sa_${qIndex}`, `sa_preview_${qIndex}`, qIndex)}
                    </div></div>`;
            } else if (qType === 'essay') {
                let userEssay = (quizProgress && quizProgress.answers && typeof quizProgress.answers[qIndex] === 'string') ? quizProgress.answers[qIndex] : '';
                boxHtml += `
                    <div class="azota-essay-box" role="region" aria-label="Khu vực trả lời câu hỏi tự luận">
                        <div class="azota-essay-header" style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 4px; margin-bottom: 8px;">
                            <span style="font-weight: 600; font-size: 0.9rem; color: var(--azota-text-muted);"><i class="ri-edit-2-line"></i> Bài làm tự luận:</span>
                            <span style="font-size: 0.78rem; color: #7e22ce; font-weight: 600;"><i class="ri-file-text-line"></i> Nhập câu trả lời hoặc các bước giải</span>
                        </div>
                        <textarea class="azota-essay-input" id="exam_essay_${qIndex}" rows="6" 
                                  style="width: 100%; padding: 12px 14px; border: 1.5px solid #cbd5e1; border-radius: 8px; font-family: inherit; font-size: 0.95rem; resize: vertical; box-sizing: border-box; outline: none;"
                                  placeholder="Nhập nội dung bài làm tự luận của bạn tại đây..."
                                  onpaste="handleEssayPaste(event, 'exam_essay_${qIndex}', ${qIndex})"
                                  oninput="handleExamEssayInput(event, this, ${qIndex})"
                                  aria-label="Bài làm tự luận cho câu ${qIndex + 1}">${escapeHtml(userEssay)}</textarea>
                        ${renderEssayInputHelperHtml(`exam_essay_${qIndex}`, `essay_preview_${qIndex}`, qIndex, false)}
                    </div></div>`;
            } else {
                boxHtml += `<div class="azota-opt-list">`;
                (q.options || []).forEach((opt, oIndex) => {
                    let char = opt.match(/^[A-F]/i) ? opt.match(/^[A-F]/i)[0].toUpperCase() : String.fromCharCode(65 + oIndex);
                    let savedOpt = quizProgress && quizProgress.answers ? quizProgress.answers[qIndex] : null;
                    let isChecked = Boolean(savedOpt && (savedOpt === opt || matchOptionToTarget(opt, oIndex, savedOpt)));
                    boxHtml += `
                        <label class="option-practice azota-opt-item ${isChecked ? 'selected' : ''}" id="exam_opt_${qIndex}_${oIndex}">
                            <input type="radio" name="exam_${qIndex}" value="${escapeHtml(opt)}" onchange="selectExamOption(${qIndex}, ${oIndex})" ${isChecked ? 'checked' : ''} style="display:none;">
                            <span class="opt-badge azota-opt-badge">${char}</span>
                            <span class="opt-text">${formatRichContent(opt.replace(/^[A-F][\.\:\)]\s*/i, ''))}</span>
                        </label>`;
                });
                boxHtml += `</div></div>`;
            }
            htmlBuilder += boxHtml;
        });

        container.innerHTML = htmlBuilder;
        renderMath(container);

        // Khôi phục thumbnail ảnh bài làm tự luận nếu đã đính kèm trước đó
        currentData.forEach((q, qIndex) => {
            const qType = getRealQuestionType(q);
            if (qType === 'essay') {
                const userEssay = (quizProgress && quizProgress.answers && typeof quizProgress.answers[qIndex] === 'string') ? quizProgress.answers[qIndex] : '';
                const m = userEssay.match(/!\[Ảnh bài làm\]\((data:image\/[^\)]+)\)/);
                if (m && m[1]) {
                    renderEssayImagePreview(`exam_essay_${qIndex}`, qIndex, m[1]);
                }
            }
        });

        const navGrid = document.getElementById('azotaNavGrid');
        if (navGrid) navGrid.innerHTML = navGridHtml;
        const mobileNavGrid = document.getElementById('azotaMobileNavGrid');
        if (mobileNavGrid) mobileNavGrid.innerHTML = navGridHtml;
        updateNavProgressBadge();

        const examLegends = document.querySelectorAll('.azota-nav-legend-exam');
        examLegends.forEach(el => el.style.setProperty('display', 'flex', 'important'));
        const practiceStats = document.querySelectorAll('.azota-practice-stats');
        practiceStats.forEach(el => el.style.setProperty('display', 'none', 'important'));
        const restartBtns = document.querySelectorAll('.btn-azota-restart-practice');
        restartBtns.forEach(btn => btn.style.setProperty('display', 'none', 'important'));
        const livesBars = document.querySelectorAll('.practice-lives-bar');
        livesBars.forEach(bar => { bar.style.display = 'none'; });
        const submitNavBtns = document.querySelectorAll('.btn-azota-submit-big');
        submitNavBtns.forEach(btn => {
            btn.disabled = false;
            btn.innerHTML = `<i class="ri-check-double-line"></i> NỘP BÀI THI`;
        });
        const mobileNextBtn = document.getElementById('mobileNextBtn');
        if (mobileNextBtn) {
            mobileNextBtn.style.display = 'inline-flex';
            mobileNextBtn.style.background = '';
            mobileNextBtn.style.borderColor = '';
            mobileNextBtn.innerHTML = 'Câu tiếp <i class="ri-arrow-down-line"></i>';
            mobileNextBtn.onclick = mobileNextQuestionAction;
        }
    }
    document.getElementById('aiCustomPrompt').style.display = currentMode === 'edit' ? 'block' : 'none';
    const qpIndexToggle = document.getElementById('aiQuickPromptsIndex');
    if (qpIndexToggle) qpIndexToggle.style.display = currentMode === 'edit' ? 'flex' : 'none';
    document.getElementById('btnAICheck').style.display = currentMode === 'edit' ? 'block' : 'none';
    if (currentMode !== 'edit') document.getElementById('aiFeedbackBox').style.display = 'none';
    const mobileBar = document.getElementById('azotaMobileExamBar');
    if (currentMode === 'edit') {
        const sideCol = document.getElementById('azotaSideExamCol');
        if (sideCol) sideCol.style.setProperty('display', 'none', 'important');
        if (mobileBar) mobileBar.style.display = 'none';
    } else {
        const sideCol = document.getElementById('azotaSideExamCol');
        if (sideCol) sideCol.style.display = '';
        if (mobileBar && currentMode !== 'edit') {
            if (window.innerWidth <= 960) {
                mobileBar.style.display = 'flex';
            } else {
                mobileBar.style.display = 'none';
            }
        }
    }
    const mainSubmit = document.getElementById('submitBtn');
    if (mainSubmit) mainSubmit.style.display = 'none';
}

// ========================================================
// HÀM XỬ LÝ CHẾ ĐỘ LUYỆN TẬP (TỪNG CÂU MỘT - HẾT CÂU NÀY ĐẾN CÂU KHÁC)
// ========================================================
function getPracticeMaxLives(settingsObj = null, modeOverride = null) {
    const mode = modeOverride || (typeof currentMode !== 'undefined' && currentMode) || (typeof currentDataMode !== 'undefined' && currentDataMode) || '';
    if (mode !== 'practice') return 0;
    const st = settingsObj || window.currentQuizSettings || {};
    const raw = parseInt(st.practice_max_lives, 10);
    if (Number.isFinite(raw) && raw > 0) return raw;
    if (st.practice_reset_on_wrong === true) return 1;
    return 0;
}
window.getPracticeMaxLives = getPracticeMaxLives;

function getPracticeWrongCount() {
    let wrongCount = 0;
    (currentData || []).forEach((q, idx) => {
        if (!q) return;
        if (getRealQuestionType(q) === 'essay') return; // Câu tự luận không bị trừ mạng
        const status = q._practiceStatus || (quizProgress && quizProgress.practiceResults && quizProgress.practiceResults[idx]);
        if (status === 'wrong') wrongCount++;
    });
    return wrongCount;
}

function getPracticeLivesState() {
    const maxLives = getPracticeMaxLives();
    const enabled = maxLives > 0;
    if (!enabled) {
        return { enabled: false, maxLives: 0, wrongCount: 0, remainingLives: Infinity, isDepleted: false };
    }
    const wrongCount = getPracticeWrongCount();
    const forcedDepleted = Boolean(quizProgress && quizProgress.practiceOutOfLives);
    const isDepleted = (wrongCount >= maxLives) || forcedDepleted;
    const remainingLives = isDepleted ? 0 : Math.max(0, maxLives - wrongCount);
    return { enabled: true, maxLives, wrongCount, remainingLives, isDepleted };
}
window.getPracticeLivesState = getPracticeLivesState;

function renderPracticeHeartsHtml(remaining, maxLives) {
    const safeMax = Math.max(0, parseInt(maxLives, 10) || 0);
    const safeRem = Math.max(0, Math.min(safeMax, parseInt(remaining, 10) || 0));
    let html = '<span class="practice-lives-hearts" aria-hidden="true">';
    for (let i = 0; i < safeMax; i++) {
        if (i < safeRem) {
            html += '<i class="ri-heart-fill practice-heart-alive"></i>';
        } else {
            html += '<i class="ri-heart-line practice-heart-lost"></i>';
        }
    }
    html += '</span>';
    return html;
}

function updatePracticeLivesUI() {
    const state = getPracticeLivesState();
    const bars = [
        document.getElementById('practiceLivesBarDesktop'),
        document.getElementById('practiceLivesBarMobile')
    ];

    const isPracticeView = (typeof currentMode !== 'undefined' && currentMode === 'practice');
    bars.forEach(bar => {
        if (!bar) return;
        if (!isPracticeView || !state.enabled) {
            bar.style.display = 'none';
            bar.classList.remove('low-lives', 'depleted');
            return;
        }
        bar.style.display = 'flex';
        bar.classList.toggle('low-lives', !state.isDepleted && state.remainingLives === 1);
        bar.classList.toggle('depleted', state.isDepleted);
        const label = state.isDepleted
            ? 'Đã hết mạng'
            : `Còn ${state.remainingLives}/${state.maxLives} mạng`;
        bar.innerHTML = `${renderPracticeHeartsHtml(state.remainingLives, state.maxLives)}<span>${label}</span>`;
    });

    const inlinePill = document.getElementById('practiceLivesInlinePill');
    if (inlinePill && state.enabled) {
        inlinePill.classList.toggle('low-lives', !state.isDepleted && state.remainingLives === 1);
        inlinePill.classList.toggle('depleted', state.isDepleted);
        inlinePill.innerHTML = `${renderPracticeHeartsHtml(state.remainingLives, state.maxLives)} <span>${state.isDepleted ? 'Hết mạng' : `${state.remainingLives}/${state.maxLives}`}</span>`;
    }

    const submitNavBtns = document.querySelectorAll('.btn-azota-submit-big');
    submitNavBtns.forEach(btn => {
        if (isPracticeView && state.isDepleted) {
            btn.disabled = true;
            btn.title = 'Bạn đã hết số mạng cho phép. Hãy bắt đầu lại từ câu 1.';
        } else {
            btn.disabled = false;
            btn.title = '';
        }
    });
}
window.updatePracticeLivesUI = updatePracticeLivesUI;

function restartPracticeAfterLivesDepleted() {
    const maxLives = getPracticeMaxLives();
    practiceScore = 0;
    currentQuestionIndex = 0;
    practiceAnswered = false;
    flaggedQuestions = {};
    window.currentPracticeTF = {};

    if (Array.isArray(serverData) && serverData.length > 0) {
        currentData = structuredClone(serverData);
    } else {
        (currentData || []).forEach(q => {
            if (!q) return;
            delete q.user_answer_practice;
            delete q._practiceStatus;
        });
    }

    if (isShuffleEnabled && typeof shuffleQuiz === 'function') {
        shuffleQuiz(true);
    }

    if (!quizProgress) quizProgress = {};
    quizProgress.answers = {};
    quizProgress.flagged = {};
    quizProgress.practiceResults = {};
    quizProgress.practiceScore = 0;
    quizProgress.practiceIndex = 0;
    quizProgress.practiceOutOfLives = false;
    quizProgress.completed = false;
    quizProgress.practiceRetryCount = (quizProgress.practiceRetryCount || 0) + 1;
    quizProgress.shuffledData = currentData;
    if (!currentTimeLimit || currentTimeLimit <= 0) {
        quizProgress.startedAt = Date.now();
    }
    if (isStudentMode) saveProgressToLocal();

    toggleMobileNavSheet(false);
    renderPracticeQuestion();
    updatePracticeNavStatus();
    if (typeof showToast === 'function') {
        showToast(
            maxLives > 0
                ? `Đã bắt đầu lại từ câu 1! Bạn có lại đủ ${maxLives} mạng.`
                : 'Đã bắt đầu lại từ câu 1!',
            'info'
        );
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
}
window.restartPracticeAfterLivesDepleted = restartPracticeAfterLivesDepleted;

function renderPracticeQuestion() {
    const container = document.getElementById('quiz-container');
    if (!container) return;
    container.replaceChildren();

    if (currentQuestionIndex >= currentData.length) {
        submitExam();
        return;
    }

    const q = currentData[currentQuestionIndex];
    if (!q) return;

    const qType = getRealQuestionType(q);
    const savedStatus = q._practiceStatus || (quizProgress && quizProgress.practiceResults && quizProgress.practiceResults[currentQuestionIndex]);
    const hasAnswered = Boolean(savedStatus);
    const userAns = q.user_answer_practice || (quizProgress && quizProgress.answers && quizProgress.answers[currentQuestionIndex]);
    practiceAnswered = hasAnswered;
    window.currentPracticeTF = (typeof userAns === 'object' && userAns) ? { ...userAns } : {};
    const livesState = getPracticeLivesState();

    const box = document.createElement('div');
    box.className = 'card question-box azota-question-card';
    box.id = `practice_box_${currentQuestionIndex}`;

    let groupTitleHtml = q.group_title ? `<div style="background: #fef9c3; padding: 8px 12px; border-radius: 8px; margin-bottom: 10px; font-size: 0.9rem; font-weight: 600; color: #854d0e;">${formatRichContent(q.group_title)}</div>` : '';
    let typeBadge = '';
    if (qType === 'true_false') {
        typeBadge = '<span style="background: #e0f2fe; color: #0369a1; padding: 2px 8px; border-radius: 6px; font-size: 0.78rem; font-weight: 700; margin-left: 8px; border: 1px solid #bae6fd;">Đúng / sai</span>';
    } else if (qType === 'short_answer') {
        typeBadge = '<span style="background: #fef3c7; color: #92400e; padding: 2px 8px; border-radius: 6px; font-size: 0.78rem; font-weight: 700; margin-left: 8px; border: 1px solid #fde68a;">Trả lời ngắn</span>';
    } else if (qType === 'essay') {
        typeBadge = '<span style="background: #f3e8ff; color: #7e22ce; padding: 2px 8px; border-radius: 6px; font-size: 0.78rem; font-weight: 700; margin-left: 8px; border: 1px solid #d8b4fe;">Tự luận</span>';
    }

    let cleanQText = (q.question || '').replace(/^(?:(?:\[|\()?\s*(?:Câu|Bài|Question|Q)\s*\d+[\.\:\-\/\)]?\s*(?:\]|\))?|\d+[\.\:\)\/])\s*/i, '');
    let pointsBadge = '';
    if (q.points !== undefined && q.points !== null && Number(q.points) > 0) {
        pointsBadge = `<span class="azota-q-points-badge" style="background: #f1f5f9; color: #334155; font-size: 0.78rem; font-weight: 700; padding: 2px 7px; border-radius: 6px; border: 1px solid #cbd5e1; margin-left: 6px;">${Number(q.points)} điểm</span>`;
    }
    const inlineLivesBadge = livesState.enabled
        ? `<span id="practiceLivesInlinePill" class="practice-lives-inline-pill ${livesState.isDepleted ? 'depleted' : (livesState.remainingLives === 1 ? 'low-lives' : '')}">${renderPracticeHeartsHtml(livesState.remainingLives, livesState.maxLives)} <span>${livesState.isDepleted ? 'Hết mạng' : `${livesState.remainingLives}/${livesState.maxLives}`}</span></span>`
        : '';

    let innerHtml = `
        ${groupTitleHtml}
        <div class="azota-q-header" style="flex-wrap: wrap; gap: 8px;">
            <span class="azota-q-num">Câu ${currentQuestionIndex + 1} / ${currentData.length} ${typeBadge} ${pointsBadge}</span>
            ${inlineLivesBadge}
        </div>
        <div class="question-title azota-q-text">${formatRichContent(cleanQText)}</div>
    `;

    if (qType === 'true_false') {
        innerHtml += `<div class="azota-tf-container" style="margin-top: 15px;">`;
        const correctMap = (typeof q.correct_answer === 'object' && q.correct_answer) ? q.correct_answer : {};
        (q.options || []).forEach((opt, oIndex) => {
            let char = extractTfOptionChar(opt, oIndex);
            let optClean = String(opt || '').replace(/^[a-d][\.\:\)]\s*/i, '');
            optClean = optClean.replace(/(?:[\s\t\xa0]+|(?<=[;\.\:\?!]))(?:\[(?:ĐÚNG|DUNG|SAI|Đ|S|TRUE|FALSE|T|F)\]|\((?:Đúng|Dung|Sai|Đ|S|True|False|T|F)\)|Đúng|Sai|True|False)\s*$/i, '').trim();
            optClean = optClean.replace(/(?:[\t\xa0]+|[\:\-–—]\s*)([ĐS])\s*$/, '').trim();
            let isUserTrue = (toBoolTF(window.currentPracticeTF[char]) === true);
            let isUserFalse = (toBoolTF(window.currentPracticeTF[char]) === false);
            let correctVal = toBoolTF(correctMap[char]);

            let btnTClass = 'azota-tf-btn';
            let btnFClass = 'azota-tf-btn';
            if (hasAnswered) {
                if (correctVal === true) btnTClass += ' correct-state';
                else if (correctVal === false) btnFClass += ' correct-state';
                if (isUserTrue && correctVal !== true) btnTClass += ' wrong-state selected-true';
                else if (isUserTrue) btnTClass += ' selected-true';
                if (isUserFalse && correctVal !== false) btnFClass += ' wrong-state selected-false';
                else if (isUserFalse) btnFClass += ' selected-false';
            } else {
                if (isUserTrue) btnTClass += ' selected-true';
                if (isUserFalse) btnFClass += ' selected-false';
            }

            innerHtml += `
                <div class="azota-tf-row" id="pract_tf_${char}">
                    <div class="azota-tf-statement">
                        <span class="azota-tf-badge">${char}</span>
                        <span>${formatRichContent(optClean)}</span>
                    </div>
                    <div class="azota-tf-actions">
                        <button type="button" class="${btnTClass}" id="pract_tf_btn_${char}_t" ${hasAnswered ? 'disabled' : `onclick="selectPracticeTF('${char}', true)"`}>Đúng</button>
                        <button type="button" class="${btnFClass}" id="pract_tf_btn_${char}_f" ${hasAnswered ? 'disabled' : `onclick="selectPracticeTF('${char}', false)"`}>Sai</button>
                    </div>
                </div>`;
        });
        innerHtml += `</div>
        <div style="text-align: right; margin-top: 14px;">
            <button id="pract_tf_check_btn" class="btn-primary" style="${hasAnswered ? 'display:none;' : ''} padding: 10px 24px; font-size: 0.95rem; margin: 0;" onclick="checkPracticeTF()">Kiểm tra đáp án</button>
        </div>`;
    } else if (qType === 'short_answer') {
        const isCorrectSA = evaluateShortAnswerJS(userAns, q.correct_answer);

        innerHtml += `
            <div class="azota-sa-box" style="margin-top: 15px;">
                <div class="azota-sa-header" style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 4px; margin-bottom: 8px;">
                    <span style="font-weight: 600; font-size: 0.9rem; color: var(--azota-text-muted);">✍️ Nhập câu trả lời ngắn:</span>
                    <span style="font-size: 0.78rem; color: #10b981; font-weight: 600;"><i class="ri-shield-check-line"></i> Bàn phím số an toàn</span>
                </div>
                <div class="azota-sa-input-row" style="display: flex; gap: 8px; margin-bottom: 8px; align-items: stretch;">
                    <input type="text" class="azota-sa-input ${hasAnswered ? (isCorrectSA ? 'correct' : 'incorrect') : ''}" 
                           id="pract_sa_input" 
                           value="${escapeHtml(String(userAns || ''))}" 
                           placeholder="Nhập đáp số (VD: 2.5, -10, 3/4)..." 
                           ${hasAnswered ? 'disabled' : ''} 
                           inputmode="decimal" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"
                           onkeydown="handleSaKeydown(event, this, 'pract_sa_guard_warn'); if(event.key==='Enter') checkPracticeShortAnswer();"
                           oninput="handleSaInput(event, this, currentQuestionIndex, 'pract_sa_preview')">
                    <button id="pract_sa_check_btn" class="btn-primary" style="${hasAnswered ? 'display:none;' : ''} margin: 0; padding: 10px 18px; flex-shrink: 0; white-space: nowrap;" onclick="checkPracticeShortAnswer()">Kiểm tra</button>
                </div>
                <div class="azota-sa-guard-warn" id="pract_sa_guard_warn">
                    <i class="ri-error-warning-fill"></i> Đã chặn ký tự lạ. Chế độ an toàn chỉ nhận số và phép tính toán học.
                </div>
                <div class="azota-math-preview ${userAns ? 'active' : ''}" id="pract_sa_preview" style="${userAns ? 'display:flex;' : 'display:none;'}">
                    <span class="preview-label">Xem trước:</span>
                    <span class="preview-render" id="pract_sa_render">${userAns ? '$' + escapeHtml(String(userAns)) + '$' : ''}</span>
                </div>
                ${hasAnswered ? '' : renderCustomKeypadHtml('pract_sa_input', 'pract_sa_preview', currentQuestionIndex)}
            </div>`;
    } else if (qType === 'essay') {
        innerHtml += `
            <div class="azota-essay-box" style="margin-top: 15px;">
                <div class="azota-essay-header" style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 4px; margin-bottom: 8px;">
                    <span style="font-weight: 600; font-size: 0.9rem; color: var(--azota-text-muted);"><i class="ri-edit-2-line"></i> Bài làm tự luận:</span>
                    <span style="font-size: 0.78rem; color: #7e22ce; font-weight: 600;"><i class="ri-file-text-line"></i> Nhập câu trả lời hoặc các bước giải</span>
                </div>
                <div class="azota-essay-input-row" style="margin-bottom: 8px;">
                    <textarea class="azota-essay-input" id="pract_essay_input" rows="6" 
                              style="width: 100%; padding: 12px 14px; border: 1.5px solid #cbd5e1; border-radius: 8px; font-family: inherit; font-size: 0.95rem; resize: vertical; box-sizing: border-box; outline: none;" 
                              placeholder="Nhập nội dung bài làm tự luận của bạn tại đây..." 
                              ${hasAnswered ? 'disabled' : ''} 
                              onpaste="handleEssayPaste(event, 'pract_essay_input', currentQuestionIndex)"
                              oninput="savePracticeEssay(this.value)">${escapeHtml(String(userAns || ''))}</textarea>
                </div>
                ${hasAnswered ? '' : renderEssayInputHelperHtml('pract_essay_input', 'pract_essay_preview', currentQuestionIndex, true)}
                <div style="text-align: right; margin-top: 10px;">
                    <button id="pract_essay_check_btn" class="btn-primary" 
                            style="${hasAnswered ? 'display:none;' : ''} background: #7e22ce; border-color: #7e22ce; margin: 0; padding: 10px 18px; flex-shrink: 0; white-space: nowrap;" 
                            onclick="checkPracticeEssay()">
                        <i class="ri-checkbox-circle-line"></i> Hoàn thành & xem đáp án
                    </button>
                </div>
            </div>`;
    } else {
        // MCQ Options xếp từng dòng từ trên xuống dưới
        innerHtml += `<div class="azota-opt-list" style="margin-top: 15px;">`;
        (q.options || []).forEach((opt, oIndex) => {
            let char = opt.match(/^[A-F]/i) ? opt.match(/^[A-F]/i)[0].toUpperCase() : String.fromCharCode(65 + oIndex);
            let isUserChosen = hasAnswered && (userAns === opt || matchOptionToTarget(opt, oIndex, userAns));
            let isCorrectOpt = matchOptionToTarget(opt, oIndex, q.correct_answer);

            let optClass = 'option-practice azota-opt-item';
            if (hasAnswered) {
                if (isUserChosen) optClass += ' selected';
                if (isCorrectOpt) optClass += ' correct';
                else if (isUserChosen && !isCorrectOpt) optClass += ' incorrect';
            }

            innerHtml += `
                <label class="${optClass}" id="pract_opt_${oIndex}" 
                       ${hasAnswered ? '' : `onclick="checkPracticeAnswer(${oIndex})"`} 
                       style="${hasAnswered ? 'cursor: default;' : 'cursor: pointer;'}">
                    <input type="radio" name="pract_radio" value="${escapeHtml(opt)}" ${hasAnswered ? 'disabled' : ''} ${isUserChosen ? 'checked' : ''} style="display:none;">
                    <span class="opt-badge azota-opt-badge">${char}</span>
                    <span class="opt-text">${formatRichContent(opt.replace(/^[A-F][\.\:\)]\s*/i, ''))}</span>
                </label>`;
        });
        innerHtml += `</div>`;
    }

    // Feedback area
    let feedbackContent = '';
    if (hasAnswered) {
        feedbackContent = renderPracticeFeedbackHtml(q, currentQuestionIndex);
    }
    innerHtml += `<div id="pract_feedback" class="pract-q-feedback">${feedbackContent}</div>`;

    box.innerHTML = innerHtml;
    container.appendChild(box);

    // Khôi phục thumbnail ảnh bài làm tự luận nếu có
    if (qType === 'essay') {
        const m = String(userAns || '').match(/!\[Ảnh bài làm\]\((data:image\/[^\)]+)\)/);
        if (m && m[1]) {
            renderEssayImagePreview('pract_essay_input', currentQuestionIndex, m[1]);
        }
    }

    // Desktop Next Question Button bar
    const isLast = (currentQuestionIndex === currentData.length - 1);
    const btnWrapper = document.createElement('div');
    btnWrapper.style.display = 'flex';
    btnWrapper.style.justifyContent = 'flex-end';
    btnWrapper.style.marginTop = '14px';
    btnWrapper.style.paddingBottom = '30px';
    if (livesState.isDepleted) {
        btnWrapper.innerHTML = `
            <button id="nextBtn" class="btn-primary desktop-only-submit" 
                    style="display:inline-flex; align-items:center; gap:8px; padding: 12px 28px; border-radius: 12px; font-weight: 700; font-size: 1rem; background: #dc2626; border-color: #dc2626; box-shadow: 0 4px 14px rgba(220,38,38,0.28);" 
                    onclick="restartPracticeAfterLivesDepleted()">
                Bắt đầu lại từ câu 1 <i class="ri-restart-line"></i>
            </button>
        `;
    } else {
        btnWrapper.innerHTML = `
            <button id="nextBtn" class="btn-primary desktop-only-submit" 
                    style="${hasAnswered ? 'display:inline-flex;' : 'display:none;'} align-items:center; gap:8px; padding: 12px 28px; border-radius: 12px; font-weight: 700; font-size: 1rem; box-shadow: 0 4px 14px rgba(37,99,235,0.25);" 
                    onclick="nextPracticeQuestion()">
                ${isLast ? 'Xem kết quả tổng kết <i class="ri-check-double-line"></i>' : 'Câu tiếp theo <i class="ri-arrow-right-line"></i>'}
            </button>
        `;
    }
    container.appendChild(btnWrapper);

    renderMath(container);
    updatePracticeNavStatus();
    updatePracticeLivesUI();

    // Mobile next btn
    const mobileNextBtn = document.getElementById('mobileNextBtn');
    if (mobileNextBtn) {
        mobileNextBtn.style.display = 'inline-flex';
        if (livesState.isDepleted) {
            mobileNextBtn.style.background = 'linear-gradient(135deg, #ef4444 0%, #dc2626 100%)';
            mobileNextBtn.style.borderColor = '#dc2626';
            mobileNextBtn.innerHTML = 'Làm lại câu 1 <i class="ri-restart-line"></i>';
            mobileNextBtn.onclick = restartPracticeAfterLivesDepleted;
        } else {
            mobileNextBtn.style.background = '';
            mobileNextBtn.style.borderColor = '';
            mobileNextBtn.innerHTML = isLast ? 'Kết quả <i class="ri-check-double-line"></i>' : 'Câu tiếp <i class="ri-arrow-right-line"></i>';
            mobileNextBtn.onclick = mobileNextQuestionAction;
        }
    }
}

function checkPracticeAnswer(oIndex) {
    if (practiceAnswered) return;
    practiceAnswered = true;

    const q = currentData[currentQuestionIndex];
    if (!q) return;
    const userAns = q.options[oIndex];
    q.user_answer_practice = userAns;
    const isCorrect = matchOptionToTarget(userAns, oIndex, q.correct_answer);
    q._practiceStatus = isCorrect ? 'correct' : 'wrong';

    if (isCorrect) practiceScore++;

    if (!quizProgress.practiceResults) quizProgress.practiceResults = {};
    quizProgress.practiceResults[currentQuestionIndex] = q._practiceStatus;
    if (!quizProgress.answers) quizProgress.answers = {};
    quizProgress.answers[currentQuestionIndex] = userAns;
    quizProgress.practiceIndex = currentQuestionIndex;
    quizProgress.practiceScore = practiceScore;
    const livesStateMcq = getPracticeLivesState();
    if (livesStateMcq.enabled && q._practiceStatus === 'wrong' && livesStateMcq.wrongCount >= livesStateMcq.maxLives) {
        quizProgress.practiceOutOfLives = true;
    }
    if (isStudentMode) saveProgressToLocal();

    // Cập nhật giao diện các options
    q.options.forEach((opt, idx) => {
        const lbl = document.getElementById(`pract_opt_${idx}`);
        if (lbl) {
            lbl.onclick = null;
            lbl.style.cursor = 'default';
            const input = lbl.querySelector('input');
            if (input) input.disabled = true;
            if (idx === oIndex) lbl.classList.add('selected');
            if (matchOptionToTarget(opt, idx, q.correct_answer)) lbl.classList.add('correct');
            else if (idx === oIndex && !isCorrect) lbl.classList.add('incorrect');
        }
    });

    const feedback = document.getElementById('pract_feedback');
    if (feedback) {
        feedback.innerHTML = renderPracticeFeedbackHtml(q, currentQuestionIndex);
        renderMath(feedback);
        attachWebLLMTutorToFeedback(feedback, q, userAns, !isCorrect);
    }

    updatePracticeNavStatus();
    updatePracticeLivesUI();
    showNextQuestionButton();
}

function selectPracticeTF(char, isTrue) {
    if (!window.currentPracticeTF) window.currentPracticeTF = {};
    window.currentPracticeTF[char] = isTrue;

    const btnT = document.getElementById(`pract_tf_btn_${char}_t`);
    const btnF = document.getElementById(`pract_tf_btn_${char}_f`);
    if (btnT && btnF) {
        btnT.classList.toggle('selected-true', isTrue === true);
        btnF.classList.toggle('selected-false', isTrue === false);
    }
}

function checkPracticeTF() {
    if (practiceAnswered) return;
    practiceAnswered = true;

    const q = currentData[currentQuestionIndex];
    if (!q) return;
    const userAnswers = window.currentPracticeTF || {};
    q.user_answer_practice = userAnswers;
    const correctMap = (typeof q.correct_answer === 'object' && q.correct_answer) ? q.correct_answer : {};

    let matchCount = 0;
    const totalOpts = (q.options || []).length || 4;
    (q.options || []).forEach((opt, oIndex) => {
        let char = extractTfOptionChar(opt, oIndex);
        const btnT = document.getElementById(`pract_tf_btn_${char}_t`);
        const btnF = document.getElementById(`pract_tf_btn_${char}_f`);
        const isCorrectVal = toBoolTF(correctMap[char]);
        const userVal = toBoolTF(userAnswers[char]);
        const isMatched = (userVal !== null && isCorrectVal !== null && userVal === isCorrectVal);
        if (isMatched) matchCount++;

        if (btnT && btnF) {
            btnT.disabled = true;
            btnF.disabled = true;
            if (isCorrectVal === true) btnT.classList.add('correct-state');
            else if (isCorrectVal === false) btnF.classList.add('correct-state');
            if (userVal === true && !isMatched) btnT.classList.add('wrong-state');
            else if (userVal === false && !isMatched) btnF.classList.add('wrong-state');
        }
    });

    const checkBtn = document.getElementById('pract_tf_check_btn');
    if (checkBtn) checkBtn.disabled = true;

    // Barem GDPT 2018 (nếu đủ 4 ý dùng mốc chuẩn 0.1 / 0.25 / 0.5 / 1.0; khác 4 ý tính tỷ lệ)
    let earned = 0.0;
    if (totalOpts > 0 && totalOpts !== 4) {
        earned = (matchCount === totalOpts) ? 1.0 : Math.round((matchCount / totalOpts) * 100) / 100;
    } else {
        const tfScale = [0.0, 0.1, 0.25, 0.5, 1.0];
        earned = tfScale[matchCount] !== undefined ? tfScale[matchCount] : 0.0;
    }
    practiceScore += earned;
    practiceScore = Math.round(practiceScore * 100) / 100;

    const isFullCorrect = (matchCount === totalOpts);
    q._practiceStatus = isFullCorrect ? 'correct' : 'wrong';

    if (!quizProgress.practiceResults) quizProgress.practiceResults = {};
    quizProgress.practiceResults[currentQuestionIndex] = q._practiceStatus;
    if (!quizProgress.answers) quizProgress.answers = {};
    quizProgress.answers[currentQuestionIndex] = userAnswers;
    quizProgress.practiceIndex = currentQuestionIndex;
    quizProgress.practiceScore = practiceScore;
    const livesStateTf = getPracticeLivesState();
    if (livesStateTf.enabled && q._practiceStatus === 'wrong' && livesStateTf.wrongCount >= livesStateTf.maxLives) {
        quizProgress.practiceOutOfLives = true;
    }
    if (isStudentMode) saveProgressToLocal();

    const feedback = document.getElementById('pract_feedback');
    if (feedback) {
        feedback.innerHTML = renderPracticeFeedbackHtml(q, currentQuestionIndex, matchCount, earned);
        renderMath(feedback);
        attachWebLLMTutorToFeedback(feedback, q, userAnswers, !isFullCorrect);
    }

    updatePracticeNavStatus();
    updatePracticeLivesUI();
    showNextQuestionButton();
}

function checkPracticeShortAnswer() {
    if (practiceAnswered) return;
    practiceAnswered = true;

    const q = currentData[currentQuestionIndex];
    if (!q) return;
    const inputEl = document.getElementById('pract_sa_input');
    const userVal = inputEl ? inputEl.value.trim() : '';
    q.user_answer_practice = userVal;

    const isCorrect = evaluateShortAnswerJS(userVal, q.correct_answer);

    if (isCorrect) practiceScore += 1;
    if (inputEl) {
        inputEl.disabled = true;
        if (isCorrect) inputEl.classList.add('correct');
        else inputEl.classList.add('incorrect');
    }
    const checkBtn = document.getElementById('pract_sa_check_btn');
    if (checkBtn) checkBtn.disabled = true;

    q._practiceStatus = isCorrect ? 'correct' : 'wrong';

    if (!quizProgress.practiceResults) quizProgress.practiceResults = {};
    quizProgress.practiceResults[currentQuestionIndex] = q._practiceStatus;
    if (!quizProgress.answers) quizProgress.answers = {};
    quizProgress.answers[currentQuestionIndex] = userVal;
    quizProgress.practiceIndex = currentQuestionIndex;
    quizProgress.practiceScore = practiceScore;
    const livesStateSa = getPracticeLivesState();
    if (livesStateSa.enabled && q._practiceStatus === 'wrong' && livesStateSa.wrongCount >= livesStateSa.maxLives) {
        quizProgress.practiceOutOfLives = true;
    }
    if (isStudentMode) saveProgressToLocal();

    const feedback = document.getElementById('pract_feedback');
    if (feedback) {
        feedback.innerHTML = renderPracticeFeedbackHtml(q, currentQuestionIndex, null, isCorrect ? 1 : 0);
        renderMath(feedback);
        attachWebLLMTutorToFeedback(feedback, q, userVal, !isCorrect);
    }

    updatePracticeNavStatus();
    updatePracticeLivesUI();
    showNextQuestionButton();
}

function savePracticeEssay(val) {
    if (!currentData || !currentData[currentQuestionIndex]) return;
    const q = currentData[currentQuestionIndex];
    q.user_answer_practice = val;
    if (!quizProgress) quizProgress = {};
    if (!quizProgress.answers) quizProgress.answers = {};
    quizProgress.answers[currentQuestionIndex] = val;
    quizProgress.practiceIndex = currentQuestionIndex;
    if (isStudentMode) saveProgressToLocal();
}
window.savePracticeEssay = savePracticeEssay;

function checkPracticeEssay() {
    if (practiceAnswered) return;
    practiceAnswered = true;

    const q = currentData[currentQuestionIndex];
    if (!q) return;
    const inputEl = document.getElementById('pract_essay_input');
    const userVal = inputEl ? inputEl.value.trim() : '';
    q.user_answer_practice = userVal;

    if (inputEl) inputEl.disabled = true;
    const checkBtn = document.getElementById('pract_essay_check_btn');
    if (checkBtn) checkBtn.disabled = true;

    q._practiceStatus = userVal ? 'correct' : 'wrong';

    if (!quizProgress.practiceResults) quizProgress.practiceResults = {};
    quizProgress.practiceResults[currentQuestionIndex] = q._practiceStatus;
    if (!quizProgress.answers) quizProgress.answers = {};
    quizProgress.answers[currentQuestionIndex] = userVal;
    quizProgress.practiceIndex = currentQuestionIndex;
    if (isStudentMode) saveProgressToLocal();

    const feedback = document.getElementById('pract_feedback');
    if (feedback) {
        feedback.innerHTML = renderPracticeFeedbackHtml(q, currentQuestionIndex);
        renderMath(feedback);
    }

    updatePracticeNavStatus();
    showNextQuestionButton();
}
window.checkPracticeEssay = checkPracticeEssay;

function nextPracticeQuestion() {
    if (currentMode === 'practice' && getPracticeLivesState().isDepleted) {
        if (typeof showToast === 'function') {
            showToast('Bạn đã hết số mạng cho phép. Hãy xem lời giải và bấm "Bắt đầu lại từ câu 1"!', 'warning');
        }
        return;
    }
    if (currentQuestionIndex >= currentData.length - 1) {
        submitExam();
        return;
    }
    currentQuestionIndex++;
    if (isStudentMode && quizProgress) {
        quizProgress.practiceIndex = currentQuestionIndex;
        saveProgressToLocal();
    }
    renderPracticeQuestion();
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

function prevPracticeQuestion() {
    if (currentMode === 'practice' && getPracticeLivesState().isDepleted) {
        if (typeof showToast === 'function') {
            showToast('Bạn đã hết số mạng cho phép. Hãy xem lời giải và bấm "Bắt đầu lại từ câu 1"!', 'warning');
        }
        return;
    }
    if (currentQuestionIndex <= 0) {
        if (typeof showToast === 'function') showToast("Bạn đang ở câu hỏi đầu tiên.", "info");
        return;
    }
    currentQuestionIndex--;
    if (isStudentMode && quizProgress) {
        quizProgress.practiceIndex = currentQuestionIndex;
        saveProgressToLocal();
    }
    renderPracticeQuestion();
    window.scrollTo({ top: 0, behavior: 'smooth' });
}
window.prevPracticeQuestion = prevPracticeQuestion;

function jumpToPracticeQuestion(qIndex) {
    if (currentMode === 'practice' && getPracticeLivesState().isDepleted) {
        toggleMobileNavSheet(false);
        if (typeof showToast === 'function') {
            showToast('Bạn đã hết số mạng cho phép. Hãy xem lời giải và bấm "Bắt đầu lại từ câu 1"!', 'warning');
        }
        return;
    }
    if (qIndex < 0 || qIndex >= currentData.length) return;
    currentQuestionIndex = qIndex;
    if (isStudentMode && quizProgress) {
        quizProgress.practiceIndex = currentQuestionIndex;
        saveProgressToLocal();
    }
    toggleMobileNavSheet(false);
    renderPracticeQuestion();
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

function renderPracticeFeedbackHtml(q, qIndex, matchCount, earned) {
    const qType = getRealQuestionType(q);
    const status = q._practiceStatus || (quizProgress && quizProgress.practiceResults && quizProgress.practiceResults[qIndex]);
    let msgHtml = '';
    
    if (qType === 'true_false') {
        const totalOpts = (q.options || []).length || 4;
        const mc = (matchCount !== undefined) ? matchCount : 0;
        const defaultPts = (totalOpts !== 4)
            ? (totalOpts > 0 ? (mc === totalOpts ? 1.0 : Math.round((mc / totalOpts) * 100) / 100) : 0)
            : (mc === 4 ? 1.0 : (mc === 3 ? 0.5 : (mc === 2 ? 0.25 : (mc === 1 ? 0.1 : 0))));
        const pts = (earned !== undefined) ? earned : defaultPts;
        const isFull = (mc === totalOpts);
        msgHtml = `<div class="pract-feedback-msg ${isFull ? 'correct' : 'wrong'}">
            <i class="${isFull ? 'ri-checkbox-circle-fill' : 'ri-error-warning-fill'}"></i>
            <span>${isFull ? `🎉 Đúng toàn bộ ${totalOpts} ý (+${pts} điểm)!` : `📝 Bạn đúng ${mc}/${totalOpts} ý (+${pts} điểm)`}</span>
        </div>`;
    } else if (qType === 'short_answer') {
        const isCorr = (status === 'correct');
        msgHtml = `<div class="pract-feedback-msg ${isCorr ? 'correct' : 'wrong'}">
            <i class="${isCorr ? 'ri-checkbox-circle-fill' : 'ri-close-circle-fill'}"></i>
            <span>${isCorr ? '✅ Trả lời chính xác (+1.0 điểm)!' : `❌ Chưa chính xác! Đáp án đúng là: <u>${escapeHtml(String(q.correct_answer || ''))}</u>`}</span>
        </div>`;
    } else if (qType === 'essay') {
        msgHtml = `<div class="pract-feedback-msg correct" style="border-left-color: #a855f7; background: #faf5ff;">
            <i class="ri-file-text-line" style="color: #7e22ce; font-size: 1.2rem;"></i>
            <span style="color: #6b21a8; font-weight: 600;">Đã ghi nhận bài làm tự luận! Hãy đối chiếu với hướng dẫn chấm bên dưới.</span>
        </div>`;
        if (q.correct_answer) {
            msgHtml += `<div class="pract-explain-box" style="margin-top: 10px; background: #fdf4ff; border-left: 3px solid #c084fc;">
                <b>Hướng dẫn chấm / Đáp án gợi ý:</b><br>${formatRichContent(q.correct_answer)}
            </div>`;
        }
    } else {
        const isCorr = (status === 'correct');
        let correctAnswerDisplay = q.correct_answer ? q.correct_answer.replace(/^[A-F][\.\:\)]\s*/i, '') : "Chưa xác định";
        msgHtml = `<div class="pract-feedback-msg ${isCorr ? 'correct' : 'wrong'}">
            <i class="${isCorr ? 'ri-checkbox-circle-fill' : 'ri-close-circle-fill'}"></i>
            <span>${isCorr ? '✅ Trả lời chính xác!' : `❌ Sai rồi! Đáp án đúng là: <b>${formatRichContent(correctAnswerDisplay)}</b>`}</span>
        </div>`;
    }

    if (q.explain) {
        msgHtml += `<div class="pract-explain-box">💡 <b>Lời giải chi tiết:</b><br>${formatRichContent(q.explain)}</div>`;
    }

    if (qType !== 'essay' && status === 'wrong') {
        const livesState = getPracticeLivesState();
        if (livesState.enabled) {
            if (livesState.isDepleted) {
                msgHtml += `
                    <div class="pract-lives-alert depleted">
                        <div class="pract-lives-alert-row">
                            <i class="ri-heart-off-line"></i>
                            <span>Đã hết số mạng cho phép (${livesState.maxLives}/${livesState.maxLives} lỗi)! Hãy xem kỹ đáp án đúng và lời giải ở trên, sau đó bắt đầu lại từ câu 1.</span>
                        </div>
                        <button type="button" class="btn-practice-retry-lives" onclick="restartPracticeAfterLivesDepleted()">
                            <i class="ri-restart-line"></i> Bắt đầu lại từ câu 1
                        </button>
                    </div>`;
            } else {
                msgHtml += `
                    <div class="pract-lives-alert warning">
                        <div class="pract-lives-alert-row">
                            <i class="ri-heart-pulse-line"></i>
                            <span>Bạn vừa mất 1 mạng — còn lại <b>${livesState.remainingLives}/${livesState.maxLives}</b> mạng. Hãy đọc kỹ lời giải trước khi tiếp tục!</span>
                        </div>
                    </div>`;
            }
        }
    }
    return msgHtml;
}

function updatePracticeNavStatus() {
    let correctCount = 0;
    let wrongCount = 0;
    const totalCount = currentData ? currentData.length : 0;

    let navGridHtml = '';
    (currentData || []).forEach((q, idx) => {
        const status = q._practiceStatus || (quizProgress && quizProgress.practiceResults && quizProgress.practiceResults[idx]);
        let statusClass = 'unanswered';
        if (status === 'correct') {
            correctCount++;
            statusClass = 'practice-correct';
        } else if (status === 'wrong') {
            wrongCount++;
            statusClass = 'practice-wrong';
        }
        if (idx === currentQuestionIndex) {
            statusClass += ' practice-current';
        }

        navGridHtml += `
            <button type="button" class="azota-nav-num nav-num-btn nav-num-${idx} ${statusClass}" 
                    id="nav_num_${idx}" data-qindex="${idx}" 
                    onclick="jumpToPracticeQuestion(${idx})" 
                    title="Câu ${idx + 1}: ${status === 'correct' ? 'Đúng' : (status === 'wrong' ? 'Sai' : 'Chưa làm')}">
                ${idx + 1}
            </button>
        `;
    });

    const remainingCount = Math.max(0, totalCount - (correctCount + wrongCount));

    // Cập nhật DOM
    const navGrid = document.getElementById('azotaNavGrid');
    if (navGrid) navGrid.innerHTML = navGridHtml;
    const mobileNavGrid = document.getElementById('azotaMobileNavGrid');
    if (mobileNavGrid) mobileNavGrid.innerHTML = navGridHtml;

    // Cập nhật badge tiêu đề
    const navProgressBadge = document.getElementById('navProgressBadge');
    if (navProgressBadge) {
        navProgressBadge.innerText = `${correctCount + wrongCount}/${totalCount}`;
    }

    // Cập nhật các giá trị thống kê
    document.querySelectorAll('.p-stat-correct-val').forEach(el => el.innerText = correctCount);
    document.querySelectorAll('.p-stat-wrong-val').forEach(el => el.innerText = wrongCount);
    document.querySelectorAll('.p-stat-remaining-val').forEach(el => el.innerText = remainingCount);

    // Cập nhật mobile bar & sheet badge
    const livesState = getPracticeLivesState();
    const mobileNavBadge = document.getElementById('mobileNavBadge');
    if (mobileNavBadge) {
        const livesPart = livesState.enabled
            ? ` &bull; <span style="color:#e11d48; font-weight:700;">❤️ ${livesState.remainingLives}/${livesState.maxLives}</span>`
            : '';
        mobileNavBadge.innerHTML = `<span style="color:#10b981; font-weight:700;">${correctCount} Đúng</span> &bull; <span style="color:#ef4444; font-weight:700;">${wrongCount} Sai</span>${livesPart}`;
    }
    const mobileSheetBadge = document.getElementById('mobileSheetProgressBadge');
    if (mobileSheetBadge) {
        mobileSheetBadge.innerText = `${correctCount + wrongCount}/${totalCount}`;
    }

    const mobileNextBtn = document.getElementById('mobileNextBtn');
    if (mobileNextBtn) {
        if (livesState.isDepleted) {
            mobileNextBtn.style.background = 'linear-gradient(135deg, #ef4444 0%, #dc2626 100%)';
            mobileNextBtn.style.borderColor = '#dc2626';
            mobileNextBtn.innerHTML = 'Làm lại câu 1 <i class="ri-restart-line"></i>';
            mobileNextBtn.onclick = restartPracticeAfterLivesDepleted;
        } else {
            const isLast = (currentQuestionIndex === currentData.length - 1);
            mobileNextBtn.style.background = '';
            mobileNextBtn.style.borderColor = '';
            mobileNextBtn.innerHTML = isLast ? 'Kết quả <i class="ri-check-double-line"></i>' : 'Câu tiếp <i class="ri-arrow-right-line"></i>';
            mobileNextBtn.onclick = mobileNextQuestionAction;
        }
    }
    updatePracticeLivesUI();
}

function confirmRestartPractice() {
    const maxAttemptsLimit = getMaxAttemptsLimit();
    if (maxAttemptsLimit > 0 && !hasRemainingAttempts()) {
        alert(`⚠️ Bạn đã hết số lượt làm bài cho phép (tối đa ${maxAttemptsLimit} lần).`);
        return;
    }
    const isDoing = (currentData || []).some(q => q._practiceStatus);
    const msg = isDoing 
        ? "Bạn có chắc chắn muốn làm lại bài luyện tập từ đầu không?\nToàn bộ kết quả câu đúng/sai hiện tại sẽ được làm mới."
        : "Làm lại bài luyện tập từ đầu?";
    if (!confirm(msg)) return;

    practiceScore = 0;
    currentQuestionIndex = 0;
    practiceAnswered = false;
    flaggedQuestions = {};
    window.currentPracticeTF = {};
    if (isShuffleEnabled && Array.isArray(serverData) && serverData.length > 0) {
        currentData = structuredClone(serverData);
        if (typeof shuffleQuiz === 'function') shuffleQuiz(true);
    } else {
        (currentData || []).forEach(q => {
            delete q.user_answer_practice;
            delete q._practiceStatus;
        });
    }

    if (quizProgress) {
        quizProgress.answers = {};
        quizProgress.flagged = {};
        quizProgress.practiceResults = {};
        quizProgress.practiceScore = 0;
        quizProgress.practiceIndex = 0;
        quizProgress.practiceOutOfLives = false;
        quizProgress.completed = false;
        quizProgress.startedAt = Date.now();
        quizProgress.shuffledData = currentData;
        if (isStudentMode) saveProgressToLocal();
    }

    toggleMobileNavSheet(false);
    renderPracticeQuestion();
    showToast("Đã làm mới bài luyện tập từ đầu!", "success");
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

function showPracticeReview() {
    submitExam(true);
}

// ========================================================
// HÀM XỬ LÝ LÀM BÀI TRONG CHẾ ĐỘ THI THỬ (EXAM) & ĐIỀU HƯỚNG
// ========================================================
function isExamQuestionAnswered(qIndex) {
    if (!currentData || !currentData[qIndex] || !quizProgress || !quizProgress.answers) return false;
    const q = currentData[qIndex];
    const ansVal = quizProgress.answers[qIndex];
    if (ansVal === undefined || ansVal === null || ansVal === '') return false;
    const qType = getRealQuestionType(q);
    if (qType === 'true_false') {
        if (typeof ansVal !== 'object') return false;
        const expectedCount = (q.options && q.options.length > 0) ? q.options.length : 4;
        const pickedCount = Object.keys(ansVal).filter(k => ansVal[k] === true || ansVal[k] === false).length;
        return pickedCount >= expectedCount;
    }
    return String(ansVal).trim().length > 0;
}

function selectExamTF(qIndex, char, isTrue) {
    if (!quizProgress.answers) quizProgress.answers = {};
    if (typeof quizProgress.answers[qIndex] !== 'object' || quizProgress.answers[qIndex] === null) {
        quizProgress.answers[qIndex] = {};
    }
    quizProgress.answers[qIndex][char] = isTrue;
    
    const row = document.getElementById(`exam_tf_${qIndex}_${char}`);
    if (row) {
        const btns = row.querySelectorAll('.azota-tf-btn');
        if (btns.length >= 2) {
            btns[0].classList.toggle('selected-true', isTrue === true);
            btns[1].classList.toggle('selected-false', isTrue === false);
        }
    }
    if (isStudentMode) saveProgressToLocal();
    const isFull = isExamQuestionAnswered(qIndex);
    const ansObj = quizProgress.answers[qIndex] || {};
    const pickedCount = Object.keys(ansObj).filter(k => ansObj[k] === true || ansObj[k] === false).length;
    document.querySelectorAll(`.nav-num-${qIndex}`).forEach(btn => {
        btn.classList.toggle('answered', isFull);
        btn.classList.toggle('partial-answered', !isFull && pickedCount > 0);
    });
    updateNavProgressBadge();
}
window.selectExamTF = selectExamTF;

function selectExamShortAnswer(qIndex, val) {
    if (!quizProgress.answers) quizProgress.answers = {};
    const trimmed = val ? String(val).trim() : '';
    if (trimmed) {
        quizProgress.answers[qIndex] = val;
    } else {
        delete quizProgress.answers[qIndex];
    }
    if (isStudentMode) saveProgressToLocal();
    const isAnswered = Boolean(trimmed);
    document.querySelectorAll(`.nav-num-${qIndex}`).forEach(btn => {
        if (isAnswered) btn.classList.add('answered');
        else btn.classList.remove('answered');
    });
    updateNavProgressBadge();
}
window.selectExamShortAnswer = selectExamShortAnswer;

function handleExamEssayInput(event, el, qIndex) {
    if (!quizProgress) quizProgress = {};
    if (!quizProgress.answers) quizProgress.answers = {};
    const val = el ? el.value : '';
    const trimmed = val ? String(val).trim() : '';
    if (trimmed) {
        quizProgress.answers[qIndex] = val;
    } else {
        delete quizProgress.answers[qIndex];
    }
    if (isStudentMode) saveProgressToLocal();
    const isAnswered = Boolean(trimmed);
    document.querySelectorAll(`.nav-num-${qIndex}`).forEach(btn => {
        if (isAnswered) btn.classList.add('answered');
        else btn.classList.remove('answered');
    });
    updateNavProgressBadge();
}
window.handleExamEssayInput = handleExamEssayInput;

function renderEssayInputHelperHtml(textareaId, previewId, qIndex, isPractice) {
    return `
        <div class="azota-essay-toolbar" style="margin-top: 8px;">
            <div style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; margin-bottom: 8px;">
                <!-- Nhóm nút chèn công thức / ký hiệu toán -->
                <div style="display: flex; align-items: center; flex-wrap: wrap; gap: 4px;">
                    <span style="font-size: 0.76rem; font-weight: 700; color: #64748b; margin-right: 2px;">
                        <i class="ri-function-line" style="color: #2563eb;"></i> Ký hiệu:
                    </span>
                    <button type="button" class="btn-sym" onclick="insertSymbolToEssay('${textareaId}', '√', '${previewId}', ${qIndex})" title="Căn bậc hai">√</button>
                    <button type="button" class="btn-sym" onclick="insertSymbolToEssay('${textareaId}', '²', '${previewId}', ${qIndex})" title="Mũ 2">x²</button>
                    <button type="button" class="btn-sym" onclick="insertSymbolToEssay('${textareaId}', '₁', '${previewId}', ${qIndex})" title="Chỉ số dưới">x₁</button>
                    <button type="button" class="btn-sym" onclick="insertSymbolToEssay('${textareaId}', '½', '${previewId}', ${qIndex})" title="Một phần hai">½</button>
                    <button type="button" class="btn-sym" onclick="insertSymbolToEssay('${textareaId}', 'π', '${previewId}', ${qIndex})" title="Số Pi">π</button>
                    <button type="button" class="btn-sym" onclick="insertSymbolToEssay('${textareaId}', 'α', '${previewId}', ${qIndex})" title="Góc Alpha">α</button>
                    <button type="button" class="btn-sym" onclick="insertSymbolToEssay('${textareaId}', 'β', '${previewId}', ${qIndex})" title="Góc Beta">β</button>
                    <button type="button" class="btn-sym" onclick="insertSymbolToEssay('${textareaId}', 'Δ', '${previewId}', ${qIndex})" title="Delta">Δ</button>
                    <button type="button" class="btn-sym" onclick="insertSymbolToEssay('${textareaId}', '≤', '${previewId}', ${qIndex})" title="Nhỏ hơn hoặc bằng">≤</button>
                    <button type="button" class="btn-sym" onclick="insertSymbolToEssay('${textareaId}', '≥', '${previewId}', ${qIndex})" title="Lớn hơn hoặc bằng">≥</button>
                    <button type="button" class="btn-sym" onclick="insertSymbolToEssay('${textareaId}', '≠', '${previewId}', ${qIndex})" title="Khác">≠</button>
                    <button type="button" class="btn-sym" onclick="insertSymbolToEssay('${textareaId}', '±', '${previewId}', ${qIndex})" title="Cộng trừ">±</button>
                    <button type="button" class="btn-sym" onclick="insertSymbolToEssay('${textareaId}', '°', '${previewId}', ${qIndex})" title="Độ">°</button>
                    <button type="button" class="btn-sym" onclick="insertSymbolToEssay('${textareaId}', '→', '${previewId}', ${qIndex})" title="Mũi tên suy ra">→</button>
                    <button type="button" class="btn-sym" onclick="insertSymbolToEssay('${textareaId}', '$\\\\frac{a}{b}$', '${previewId}', ${qIndex})" title="Phân số LaTeX" style="font-size:0.75rem;">a/b</button>
                </div>

                <!-- Nhóm nút đính kèm ảnh và xem trước -->
                <div style="display: flex; align-items: center; gap: 6px;">
                    <button type="button" class="btn-essay-action" onclick="triggerEssayImageUpload('${textareaId}', ${qIndex})" title="Chụp ảnh bài giải viết tay hoặc tải ảnh lên">
                        <i class="ri-camera-fill" style="color: #0284c7;"></i> Đính kèm ảnh bài làm
                    </button>
                    <button type="button" class="btn-essay-action" onclick="toggleEssayPreview('${textareaId}', '${previewId}')" title="Bật / tắt chế độ xem trước công thức toán và định dạng">
                        <i class="ri-eye-line" style="color: #7e22ce;"></i> Xem trước
                    </button>
                    <input type="file" id="${textareaId}_file" accept="image/*" capture="environment" style="display:none;" onchange="handleEssayImageFile(event, '${textareaId}', ${qIndex})">
                </div>
            </div>

            <!-- Vùng hiển thị thumbnail ảnh đã đính kèm -->
            <div id="${textareaId}_img_preview" class="essay-img-preview-box" style="display: none;"></div>

            <!-- Khung xem trước MathJax / LaTeX -->
            <div id="${previewId}" class="azota-math-preview" style="display: none; margin-top: 8px;">
                <span class="preview-label">Xem trước bài làm:</span>
                <div class="preview-render" id="${previewId}_render" style="padding: 6px 0;"></div>
            </div>
        </div>
    `;
}

function triggerEssayImageUpload(textareaId, qIndex) {
    const fileInput = document.getElementById(`${textareaId}_file`);
    if (fileInput) fileInput.click();
}

function handleEssayImageFile(event, textareaId, qIndex) {
    const file = event.target.files && event.target.files[0];
    if (file) {
        compressAndAttachEssayImage(file, textareaId, qIndex);
    }
    event.target.value = '';
}

function handleEssayPaste(event, textareaId, qIndex) {
    const items = event.clipboardData && event.clipboardData.items;
    if (!items) return;
    for (let i = 0; i < items.length; i++) {
        if (items[i].type && items[i].type.indexOf('image') !== -1) {
            const blob = items[i].getAsFile();
            if (blob) {
                event.preventDefault();
                compressAndAttachEssayImage(blob, textareaId, qIndex);
                break;
            }
        }
    }
}

function compressAndAttachEssayImage(file, textareaId, qIndex) {
    if (!file || !file.type.startsWith('image/')) return;
    const reader = new FileReader();
    reader.onload = function(e) {
        const img = new Image();
        img.onload = function() {
            let width = img.width;
            let height = img.height;
            const maxDim = 1200;
            if (width > maxDim || height > maxDim) {
                if (width > height) {
                    height = Math.round((height * maxDim) / width);
                    width = maxDim;
                } else {
                    width = Math.round((width * maxDim) / height);
                    height = maxDim;
                }
            }
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0, width, height);
            const dataUrl = canvas.toDataURL('image/jpeg', 0.82);

            const textarea = document.getElementById(textareaId);
            if (!textarea) return;
            const imgMarkdown = `\n\n![Ảnh bài làm](${dataUrl})\n`;
            if (textarea.value.includes('![Ảnh bài làm](')) {
                textarea.value = textarea.value.replace(/!\[Ảnh bài làm\]\(data:image\/[^\)]+\)/g, `![Ảnh bài làm](${dataUrl})`);
            } else {
                textarea.value = (textarea.value.trim() ? textarea.value.trim() + imgMarkdown : `![Ảnh bài làm](${dataUrl})`);
            }

            textarea.dispatchEvent(new Event('input', { bubbles: true }));
            renderEssayImagePreview(textareaId, qIndex, dataUrl);
            showToast("Đã đính kèm ảnh bài làm thành công!", "success");
        };
        img.src = e.target.result;
    };
    reader.readAsDataURL(file);
}

function renderEssayImagePreview(textareaId, qIndex, dataUrl) {
    const previewBox = document.getElementById(`${textareaId}_img_preview`);
    if (!previewBox) return;
    if (!dataUrl) {
        previewBox.style.display = 'none';
        previewBox.replaceChildren();
        return;
    }
    previewBox.style.display = 'block';
    previewBox.innerHTML = `
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px; background: #f8fafc; border: 1.5px solid #cbd5e1; border-radius: 8px; padding: 8px 12px; margin-top: 6px;">
            <div style="display: flex; align-items: center; gap: 10px; min-width: 0;">
                <img src="${dataUrl}" style="width: 52px; height: 52px; object-fit: cover; border-radius: 6px; border: 1px solid #e2e8f0; cursor: pointer;" onclick="window.open('${dataUrl}', '_blank')" title="Bấm để xem ảnh kích thước gốc">
                <div style="min-width: 0;">
                    <div style="font-size: 0.82rem; font-weight: 700; color: #1e293b;"><i class="ri-image-line" style="color: #0284c7;"></i> Ảnh bài làm (viết tay)</div>
                    <div style="font-size: 0.74rem; color: #64748b;">Đã lưu kèm bài làm tự luận</div>
                </div>
            </div>
            <button type="button" onclick="removeEssayImage('${textareaId}', ${qIndex})" style="background: #fee2e2; border: 1px solid #fca5a5; color: #b91c1c; padding: 4px 8px; border-radius: 6px; font-size: 0.78rem; font-weight: 600; cursor: pointer; white-space: nowrap;">
                <i class="ri-delete-bin-line"></i> Xóa ảnh
            </button>
        </div>
    `;
}

function removeEssayImage(textareaId, qIndex) {
    const textarea = document.getElementById(textareaId);
    if (textarea) {
        textarea.value = textarea.value.replace(/!\[Ảnh bài làm\]\(data:image\/[^\)]+\)/g, '').trim();
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const previewBox = document.getElementById(`${textareaId}_img_preview`);
    if (previewBox) {
        previewBox.style.display = 'none';
        previewBox.replaceChildren();
    }
    showToast("Đã xóa ảnh bài làm.", "info");
}

function insertSymbolToEssay(textareaId, symbol, previewId, qIndex) {
    const el = document.getElementById(textareaId);
    if (!el) return;
    const start = el.selectionStart || 0;
    const end = el.selectionEnd || 0;
    const text = el.value;
    const before = text.substring(0, start);
    const after = text.substring(end, text.length);
    el.value = before + symbol + after;
    el.selectionStart = el.selectionEnd = start + symbol.length;
    el.focus();
    el.dispatchEvent(new Event('input', { bubbles: true }));
    updateEssayPreview(textareaId, previewId);
}

function toggleEssayPreview(textareaId, previewId) {
    const previewEl = document.getElementById(previewId);
    if (!previewEl) return;
    if (previewEl.style.display === 'none' || !previewEl.style.display) {
        previewEl.style.display = 'block';
        updateEssayPreview(textareaId, previewId);
    } else {
        previewEl.style.display = 'none';
    }
}

function updateEssayPreview(textareaId, previewId) {
    const textarea = document.getElementById(textareaId);
    const previewEl = document.getElementById(previewId);
    const renderEl = document.getElementById(`${previewId}_render`);
    if (!textarea || !previewEl || !renderEl) return;
    const cleanText = textarea.value.replace(/!\[Ảnh bài làm\]\(data:image\/[^\)]+\)/g, '').trim();
    if (!cleanText) {
        renderEl.innerHTML = '<span style="color: #94a3b8; font-style: italic;">Chưa có nội dung chữ hoặc công thức...</span>';
        return;
    }
    renderEl.innerHTML = formatRichContent(cleanText);
    if (typeof renderMath === 'function') renderMath(renderEl);
}

window.renderEssayInputHelperHtml = renderEssayInputHelperHtml;
window.triggerEssayImageUpload = triggerEssayImageUpload;
window.handleEssayImageFile = handleEssayImageFile;
window.handleEssayPaste = handleEssayPaste;
window.insertSymbolToEssay = insertSymbolToEssay;
window.toggleEssayPreview = toggleEssayPreview;
window.updateEssayPreview = updateEssayPreview;
window.removeEssayImage = removeEssayImage;

function selectExamOption(qIndex, oIndex) {
    currentData[qIndex].options.forEach((_, idx) => {
        const lbl = document.getElementById(`exam_opt_${qIndex}_${idx}`);
        if (lbl) lbl.classList.remove('selected');
    });
    const selectedLbl = document.getElementById(`exam_opt_${qIndex}_${oIndex}`);
    if (selectedLbl) selectedLbl.classList.add('selected');
    
    if (!quizProgress.answers) quizProgress.answers = {};
    quizProgress.answers[qIndex] = currentData[qIndex].options[oIndex];
    if (isStudentMode) saveProgressToLocal();

    // Đánh dấu số câu tương ứng trên cả 2 Bảng câu hỏi (Desktop & Mobile)
    document.querySelectorAll(`.nav-num-${qIndex}`).forEach(btn => btn.classList.add('answered'));

    updateNavProgressBadge();
}
window.selectExamOption = selectExamOption;

function updateNavProgressBadge() {
    const totalCount = currentData ? currentData.length : 0;
    let answeredCount = 0;
    for (let i = 0; i < totalCount; i++) {
        if (isExamQuestionAnswered(i)) answeredCount++;
    }
    const badge = document.getElementById('navProgressBadge');
    if (badge) badge.innerText = `${answeredCount}/${totalCount}`;
    
    const mobileBadge = document.getElementById('mobileNavBadge');
    if (mobileBadge) mobileBadge.innerText = `${answeredCount}/${totalCount} đã làm`;
    
    const mobileSheetBadge = document.getElementById('mobileSheetProgressBadge');
    if (mobileSheetBadge) mobileSheetBadge.innerText = `${answeredCount}/${totalCount}`;
}
window.updateNavProgressBadge = updateNavProgressBadge;

function toggleFlagQuestion(qIndex) {
    flaggedQuestions[qIndex] = !flaggedQuestions[qIndex];
    const isFlagged = flaggedQuestions[qIndex];
    const flagBtn = document.getElementById(`flag_btn_${qIndex}`);
    if (flagBtn) {
        if (isFlagged) {
            flagBtn.classList.add('flagged');
            flagBtn.innerHTML = `<i class="ri-flag-fill"></i> Đang phân vân`;
        } else {
            flagBtn.classList.remove('flagged');
            flagBtn.innerHTML = `<i class="ri-flag-line"></i> Đánh dấu xem lại`;
        }
    }
    document.querySelectorAll(`.nav-num-${qIndex}`).forEach(btn => {
        if (isFlagged) btn.classList.add('flagged');
        else btn.classList.remove('flagged');
    });

    // Lưu bền vững trạng thái phân vân vào LocalStorage để không bao giờ bị mất
    if (!quizProgress.flagged) quizProgress.flagged = {};
    quizProgress.flagged[qIndex] = isFlagged;
    if (typeof saveProgressToLocal === 'function') {
        saveProgressToLocal(false);
    }
}
window.toggleFlagQuestion = toggleFlagQuestion;

function scrollToQuestion(qIndex) {
    toggleMobileNavSheet(false);
    const qBox = document.getElementById(`question_box_${qIndex}`);
    if (qBox) {
        const header = document.getElementById('studentHeader');
        const headerHeight = (header && header.style.display !== 'none') ? header.offsetHeight : 60;
        const targetTop = qBox.getBoundingClientRect().top + window.pageYOffset - headerHeight - 12;
        window.scrollTo({
            top: targetTop,
            behavior: 'smooth'
        });
    }
}
window.scrollToQuestion = scrollToQuestion;

function toggleMobileNavSheet(isOpen) {
    const sheet = document.getElementById('azotaMobileNavSheet');
    const overlay = document.getElementById('azotaMobileNavOverlay');
    if (!sheet || !overlay) return;
    
    const shouldOpen = (isOpen !== undefined) ? isOpen : !sheet.classList.contains('open');
    if (shouldOpen) {
        sheet.classList.add('open');
        overlay.classList.add('open');
        document.body.style.overflow = 'hidden';
    } else {
        sheet.classList.remove('open');
        overlay.classList.remove('open');
        document.body.style.overflow = '';
    }
}
window.toggleMobileNavSheet = toggleMobileNavSheet;

function attachWebLLMTutorToFeedback(containerEl, q, userAnswer, isMistake) {
    if (!window.ENABLE_WEBLLM || !window.WebLLMTutor || !containerEl) return;
    
    const aiBox = document.createElement('div');
    aiBox.className = 'webllm-feedback-container';
    containerEl.appendChild(aiBox);
    
    const explainBtn = window.WebLLMTutor.createExplainButton(() => {
        window.WebLLMTutor.renderExplainCard(aiBox, q, userAnswer, isMistake);
        explainBtn.style.display = 'none';
    }, isMistake);
    
    containerEl.appendChild(explainBtn);
    
    // Tự động giải thích khi học sinh làm sai nếu bật cấu hình
    if (isMistake && window.WebLLMTutor.autoExplainOnMistake) {
        window.WebLLMTutor.renderExplainCard(aiBox, q, userAnswer, true);
        explainBtn.style.display = 'none';
    }
}
window.attachWebLLMTutorToFeedback = attachWebLLMTutorToFeedback;

function shuffleQuiz(noRender = false) {
    // QUAN TRỌNG: Ghi nhớ chỉ số gốc TRƯỚC khi trộn để submitExam gửi đúng index cho server
    // Chỉ gán lần đầu (nếu chưa có), tránh ghi đè khi người dùng trộn lại nhiều lần
    currentData.forEach((q, idx) => {
        if (q._originalIndex === undefined) q._originalIndex = idx;
        if (!q._originalOptions && Array.isArray(q.options)) q._originalOptions = [...q.options];
        if (q._originalCorrectAnswer === undefined) q._originalCorrectAnswer = q.correct_answer;
    });

    for (let i = currentData.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [currentData[i], currentData[j]] = [currentData[j], currentData[i]];
    }
    currentData.forEach(q => {
        // 1. Chuẩn hóa lại số thứ tự câu hỏi (Xóa "Câu X:" cũ nếu có)
        q.question = q.question.replace(/^(?:(?:Câu|Bài|Question|Q)\s*\d+\s*[\.\:\-\)]|\d+\s*[\.\:\)])\s*/i, '');
        
        // 2. Chỉ trộn ngẫu nhiên các đáp án cho dạng câu hỏi MCQ có options
        const isMcq = (getRealQuestionType(q) === 'mcq') && Array.isArray(q.options) && q.options.length > 0;
        const hasDep = isMcq && q.options.some(opt => /(cả\s+[a-d]\s+và\s+[a-d]|tất\s+cả\s+(các\s+)?đáp\s+án|tất\s+cả\s+(các\s+)?phương\s+án|không\s+có\s+đáp\s+án\s+nào|cả\s+[a-d]\s*,\s*[a-d]|all\s+of\s+the\s+above|none\s+of\s+the\s+above)/i.test(String(opt)));
        if (isMcq && !hasDep) {
            // Xác định chính xác đáp án đúng TRƯỚC khi trộn
            let originalCorrectIndex = -1;
            q.options.forEach((opt, idx) => {
                 if (matchOptionToTarget(opt, idx, q.correct_answer)) originalCorrectIndex = idx;
            });
            if (originalCorrectIndex === -1 && /^[A-F]$/i.test(q.correct_answer)) {
                originalCorrectIndex = q.correct_answer.toUpperCase().charCodeAt(0) - 65;
            }
            if (originalCorrectIndex === -1 && /^\d+$/.test(q.correct_answer)) {
                let parsedIdx = parseInt(q.correct_answer, 10);
                if (parsedIdx >= 0 && parsedIdx < q.options.length) {
                    originalCorrectIndex = parsedIdx;
                }
            }
            let correctTextContent = originalCorrectIndex >= 0 && originalCorrectIndex < q.options.length ? q.options[originalCorrectIndex] : null;

            for (let i = q.options.length - 1; i > 0; i--) {
                const j = Math.floor(Math.random() * (i + 1));
                [q.options[i], q.options[j]] = [q.options[j], q.options[i]];
            }
            
            // 3. Đánh lại nhãn A, B, C, D và cập nhật đáp án đúng theo vị trí mới
            let newCorrect = null;
            q.options = q.options.map((opt, oIndex) => {
                let isThisCorrect = (correctTextContent !== null && opt === correctTextContent);
                let cleanOpt = opt.replace(/^[A-F][\.\:\)]\s*/i, '');
                let newOpt = String.fromCharCode(65 + oIndex) + ". " + cleanOpt;
                if (isThisCorrect) newCorrect = newOpt;
                return newOpt;
            });
            if (newCorrect) q.correct_answer = newCorrect;
        }
    });
    currentQuestionIndex = 0;
    practiceScore = 0;
    if (!noRender) renderData();
}


function switchMode(mode, isResuming = false) {
    currentMode = mode;
    document.getElementById('btnEdit').className = mode === 'edit' ? 'btn-outline active' : 'btn-outline';
    document.getElementById('btnPractice').className = mode === 'practice' ? 'btn-outline active' : 'btn-outline';
    document.getElementById('btnExam').className = mode === 'exam' ? 'btn-outline active' : 'btn-outline';
    document.getElementById('btnShuffle').style.display = mode === 'edit' ? 'none' : 'inline-block';
    const exitMinimalBtn = document.getElementById('exitMinimalBtn');
    if (exitMinimalBtn) {
        const isLockedExam = mode === 'exam' && !document.body.classList.contains('quiz-completed');
        exitMinimalBtn.setAttribute('title', isLockedExam ? 'Nộp bài để thoát phòng thi' : 'Thoát phòng thi');
    }
    
    // Dọn dẹp các thành phần sau nộp bài và timer khi chuyển chế độ hoặc làm lại bài
    resetSubmissionReviewUI();
    clearInterval(timerInterval);

    if (shouldActivateExamSecurity(mode)) {
        if (document.body.classList.contains('minimal-mode') && !document.body.classList.contains('quiz-completed')) {
            initExamAntiCheat();
            const qId = getCurrentQuizId();
            if (qId) initExamSessionUnique(qId);
        }
    } else {
        // Chế độ Luyện tập hoặc Sửa (khi không bật bảo mật): Tắt toàn bộ chống gian lận
        destroyExamAntiCheat();
        destroyExamSessionUnique();
    }
    const timerDisplay = document.getElementById('timerDisplay');
    if (timerDisplay) timerDisplay.style.display = 'none';
    if (isStudentMode) {
        if (!isResuming || !quizProgress.startedAt) {
            startTime = Date.now();
            quizProgress.startedAt = startTime;
        } else {
            startTime = quizProgress.startedAt;
        }
        quizProgress.completed = false;
    }
    if (!isResuming) {
        currentQuestionIndex = 0;
        practiceScore = 0;
    } else {
        currentQuestionIndex = quizProgress.practiceIndex || 0;
        practiceScore = quizProgress.practiceScore || 0;
    }
    if (window.ENABLE_WEBLLM && mode === 'practice' && window.WebLLMTutor) {
        window.WebLLMTutor.preload();
    }
    const idxFloatBtn = document.getElementById('indexMobileFloatToggle');
    if (idxFloatBtn) {
        idxFloatBtn.style.display = (mode === 'edit' && window.innerWidth <= 860) ? 'inline-flex' : 'none';
    }
    renderData();
}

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

function dataToEditorText(data) {
    let text = "";
    data.forEach((q, i) => {
        if (q.group_title && (i === 0 || q.group_title !== data[i-1].group_title)) {
            text += `${q.group_title.replace(/<br>/gi, '\n')}\n`;
        }
        let qClean = (q.question || '').replace(/^(?:(?:\[|\()?\s*(?:Câu|Bài|Question|Q)\s*\d+[\.\:\-\/\)]?\s*(?:\]|\))?|\d+[\.\:\)\/])\s*/i, '').replace(/<br>/gi, '\n');
        text += `Câu ${i + 1}: ${qClean}\n`;
        
        let qType = getRealQuestionType(q);
        if (qType === 'true_false') {
            let tfMap = (typeof q.correct_answer === 'object' && q.correct_answer !== null) ? q.correct_answer : {};
            (q.options || []).forEach((opt, oIdx) => {
                let optText = opt.replace(/<br>/gi, '\n');
                let charMatch = optText.match(/^[a-d]/);
                let char = charMatch ? charMatch[0].toLowerCase() : String.fromCharCode(97 + oIdx);
                let isTrue = (char && tfMap[char] === true) || /^\*[a-d]/.test(optText) || /\[ĐÚNG\]|\(Đúng\)/i.test(optText);
                let cleanOpt = optText.replace(/^\*?[a-d][\)\.\:\-]\s*/, '');
                cleanOpt = cleanOpt.replace(/\[(ĐÚNG|SAI|Đ|S)\]|\((Đúng|Sai|Đ|S)\)/gi, '').trim();
                cleanOpt = cleanOpt.replace(/(?:[\s\t\xa0]+|(?<=[;\.\:\?!]))(?:\[(?:ĐÚNG|DUNG|SAI|Đ|S|TRUE|FALSE|T|F)\]|\((?:Đúng|Dung|Sai|Đ|S|True|False|T|F)\)|Đúng|Sai|True|False)\s*$/i, '').trim();
                cleanOpt = cleanOpt.replace(/(?:[\t\xa0]+|[\:\-–—]\s*)([ĐS])\s*$/, '').trim();
                let prefix = isTrue ? `*${char}) ` : `${char}) `;
                text += `${prefix}${cleanOpt}\n`;
            });
        } else if (qType === 'essay') {
            let ca = (q.correct_answer !== undefined && q.correct_answer !== null) ? String(q.correct_answer).trim() : '';
            if (ca) {
                text += `Hướng dẫn chấm: ${ca}\n`;
            }
        } else if (qType === 'short_answer') {
            let ca = (q.correct_answer !== undefined && q.correct_answer !== null) ? String(q.correct_answer).trim() : '';
            if (ca) {
                text += `Đáp án: ${ca}\n`;
            }
        } else {
            // MCQ (4 lựa chọn)
            (q.options || []).forEach((opt) => {
                let isCorrect = matchOptionToTarget(opt, 0, q.correct_answer);
                if (!isCorrect && typeof q.correct_answer === 'string' && q.correct_answer.trim()) {
                    let caLetter = (q.correct_answer.trim().match(/\b([A-F])\b/i) || [])[1];
                    let optLetter = (opt.trim().match(/^[A-F]/) || [])[0];
                    if (caLetter && optLetter && caLetter.toUpperCase() === optLetter.toUpperCase()) {
                        isCorrect = true;
                    }
                }
                let optText = opt.replace(/<br>/gi, '\n');
                if (isCorrect) {
                    optText = optText.replace(/^([A-F])([\.\:\)])/, '*$1$2'); // Đánh dấu sao cho đáp án đúng
                }
                text += `${optText}\n`;
            });
        }
        if (q.explain && q.explain.trim()) {
            text += `Lời giải: ${q.explain.replace(/<br>/gi, '\n')}\n`;
        }
        text += "\n";
    });
    
    text = text.trim();
    
    // Xóa bộ nhớ cũ mỗi lần generate lại code cho editor
    globalEditorImageStorage = {};
    globalEditorImageCounter = 0;
    
    // Tìm toàn bộ thẻ <img> (Base64 hoặc URL /api/images/...) và thay bằng [HÌNH_ẢNH_X]
    const imgRegex = /<img[^>]+src=['"][^'"]+['"][^>]*\/?>/gi;
    text = text.replace(imgRegex, (match) => {
        let existingKey = Object.keys(globalEditorImageStorage).find(key => globalEditorImageStorage[key] === match);
        if (existingKey) return existingKey;
        
        globalEditorImageCounter++;
        let placeholder = `[HÌNH_ẢNH_${globalEditorImageCounter}]`;
        globalEditorImageStorage[placeholder] = match;
        return placeholder;
    });
    
    return text;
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

function parseEditorText(text, existingData = null) {
    // Trả lại mã Base64 thật cho các thẻ [HÌNH_ẢNH_X] trước khi bóc tách
    let restoredText = text;
    for (let key in globalEditorImageStorage) {
        restoredText = restoredText.split(key).join(globalEditorImageStorage[key]);
    }
    // Escape các thẻ HTML lạ và thẻ bảng mồ côi (ngoài khối <table>...</table> hoàn chỉnh) để đề Tin học trên trình soạn thảo phụ không bị mất thẻ hoặc vỡ DOM
    const _safeInlineTags = new Set([
        'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'del',
        'sub', 'sup', 'mark', 'code', 'pre', 'span', 'font',
        'br', 'img'
    ]);
    if (restoredText && restoredText.includes('<')) {
        const _protectedBlocks = [];
        restoredText = restoredText.replace(/<table\b[^>]*>[\s\S]*?<\/table>/gi, (m) => {
            if (/<tr\b/i.test(m) && /<(?:td|th)\b/i.test(m)) {
                _protectedBlocks.push(m);
                return `\uFFF0PEX${_protectedBlocks.length - 1}\uFFF1`;
            }
            return m;
        });
        restoredText = restoredText.replace(/<(\/?)(!--[\s\S]*?--!?>|!DOCTYPE(?:\s[^<>]*)?|[a-zA-Z][a-zA-Z0-9:-]*((?:\s[^<>]*)?\/?)?)>/gi, (match, slash, body) => {
            if (!body) return match;
            if (body.startsWith('!--') || /^!DOCTYPE\b/i.test(body)) {
                return match.replace(/</g, '&lt;').replace(/>/g, '&gt;');
            }
            const tagMatch = body.match(/^([a-zA-Z][a-zA-Z0-9:-]*)/);
            const tagName = tagMatch ? tagMatch[1].toLowerCase() : '';
            if (_safeInlineTags.has(tagName)) return match;
            return match.replace(/</g, '&lt;').replace(/>/g, '&gt;');
        });
        for (let _bi = _protectedBlocks.length - 1; _bi >= 0; _bi--) {
            restoredText = restoredText.split(`\uFFF0PEX${_bi}\uFFF1`).join(_protectedBlocks[_bi]);
        }
    }

    // Nhận diện dòng Câu hỏi (Câu 1:, Câu 1., Bài 1:, Q1:, vv.) miễn nhiễm hoàn toàn với các thẻ HTML bao ngoài
    const qRegex = /^\s*(?:<[a-zA-Z][^>]*>\s*)*(?:\[|\()?	*\s*(?:Câu\s*hỏi|Câu|Bài|Question|Q)\s*\d+[\.\:\-\/\)]?(?:\s*<\/[a-zA-Z][^>]*>)*(?:\s*[\.\:\-\/\)])?\s*/i;

    // Phương án Trắc nghiệm nhiều lựa chọn (MCQ): BẮT BUỘC là CHỮ IN HOA A-F (A., B., C., D. hoặc A), B), C), D))
    const mcqOptRegex = /^\s*(?:<[a-zA-Z][^>]*>\s*)*(?:\[\s*\d*\s*\,?\s*(?:NB|TH|VD|VDC)\s*\]\s*)?(?:<[a-zA-Z][^>]*>\s*)*(?:\*\s*)?\(?\[?(\*?[A-F])(?:\s*<\/[a-zA-Z][^>]*>)*[\.\:\)](?:\s*<\/[a-zA-Z][^>]*>)*\s*/;

    // Phương án Trắc nghiệm Đúng / Sai (TF): BẮT BUỘC là CHỮ THƯỜNG a-d (a), b), c), d) hoặc a., b., c., d.)
    const tfOptRegex = /^\s*(?:<[a-zA-Z][^>]*>\s*)*(?:\[\s*\d*\s*\,?\s*(?:NB|TH|VD|VDC)\s*\]\s*)?(?:<[a-zA-Z][^>]*>\s*)*(?:\*\s*)?\(?\[?(\*?[a-d])(?:\s*<\/[a-zA-Z][^>]*>)*(?:[\)\.\:\-\]\/]|\s+(?=\S))(?:\s*<\/[a-zA-Z][^>]*>)*\s*/;

    // Nhận diện Đáp án ngắn: Đáp án: 4, Đáp số: 10, ĐS: 2.5, Ans: 1, vv.
    const shortAnsRegex = /^\s*(?:<[a-zA-Z][^>]*>\s*)*(?:Đáp án|Đáp số|ĐS|Kết quả|Ans|Answer)(?:\s*<\/[a-zA-Z][^>]*>)*\s*[\:\-\=]\s*(?:<\/[a-zA-Z][^>]*>)*\s*(.*)$/i;

    // Nhận diện Hướng dẫn chấm / Thang điểm tự luận
    const essayAnsRegex = /^\s*(?:<[a-zA-Z][^>]*>\s*)*(?:Hướng dẫn chấm|Thang điểm|Biểu điểm|Đáp án gợi ý|HD Chấm|HD chấm)(?:\s*<\/[a-zA-Z][^>]*>)*\s*[\:\-\=]\s*(?:<\/[a-zA-Z][^>]*>)*\s*(.*)$/i;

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
            if (typeof isLineInsideMath === 'function' && isLineInsideMath(activeField)) return false;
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
            } else if (grpUpper.includes('TRẢ LỜI NGẮN') || grpUpper.includes('TRA LOI NGAN') || grpUpper.includes('PHẦN III') || grpUpper.includes('PHAN III') || grpUpper.includes('PART III')) {
                defaultType = 'short_answer';
            } else if (grpUpper.includes('ĐÚNG SAI') || grpUpper.includes('DUNG SAI') || grpUpper.includes('PHẦN II') || grpUpper.includes('PHAN II') || grpUpper.includes('PART II')) {
                defaultType = 'true_false';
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
            }
            currentQ.type = 'mcq';
            const match = line.match(mcqOptRegex);
            const charRaw = match[1].trim().toUpperCase();
            const char = charRaw.replace('*', '').trim();
            
            // Nhận diện đáp án đúng MCQ: dấu *, thẻ <u>, thẻ <MARK>, tick, nhãn [ĐÚNG]
            const _phonUReSingle = /(?:(?<=[A-Za-zÀ-ỹ])<u>[A-Za-zÀ-ỹ]{1,4}<\/u>|<u>[A-Za-zÀ-ỹ]{1,4}<\/u>(?=[A-Za-zÀ-ỹ]))/gi;
            const _lineForUCheck = line.replace(_phonUReSingle, '');
            const isCorrect = charRaw.includes('*')
                || /^\s*(?:<[^>]+>\s*)*\*/.test(line)
                || /<\/?MARK>/i.test(line)
                || /^\s*(?:<[^>]+>\s*)*<u>\s*\*?[A-D][\.\:\)]/i.test(_lineForUCheck)
                || /^\s*\*?[A-D][\.\:\)]\s*<u>/i.test(_lineForUCheck)
                || /[✓✔☑]/i.test(line)
                || /\[(ĐÚNG|DUNG|Đ|TRUE|T)\]|(?<![A-Za-zÀ-ỹ])\((Đúng|Dung|Đ|True|T)\)/i.test(line);

            let optContent = line.replace(mcqOptRegex, '').trim();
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
            if (isCorrect) currentQ.correct_answer = fullOpt;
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
            
            // Nhận diện đánh dấu Đúng/Sai theo chuẩn HocNhanhTN Cách 3 (gạch chân, *, thẻ <MARK>, tick)
            const isLeadingStar = charRaw.includes('*') || /^\s*(?:<[^>]+>\s*)*[\(\[]?\s*\*\s*[a-d]/.test(line);
            const isUnderlined = /<\/?u>/i.test(line);
            const isMarked = /<\/?MARK>/i.test(line);
            const hasCorrectTag = /\[(ĐÚNG|DUNG|Đ|TRUE|T)\]|\((Đúng|Dung|Đ|True|T)\)|[✓✔☑]/i.test(line);
            const hasFalseTag = /\[(SAI|S|FALSE|F)\]|\((Sai|S|False|F)\)|[✗✘]/i.test(line);
            
            let isTrue = isLeadingStar || isUnderlined || isMarked || hasCorrectTag;
            if (hasFalseTag) isTrue = false;

            // Nhận diện nhãn Đúng/Sai ở cuối dòng chuẩn xác (tuyệt đối không nhận nhầm đơn vị giây 's' hay ký hiệu 'd', 'D', 'S')
            const trailingTf = matchTrailingTf(line);
            if (trailingTf && !isLeadingStar) {
                isTrue = trailingTf.isTrue;
            }
            const hasExplicitTfMark = isLeadingStar || isUnderlined || isMarked || hasCorrectTag || hasFalseTag || Boolean(trailingTf);

            // Làm sạch nội dung phương án và giữ lại nhãn ma trận HocNhanhTN nếu có
            let optContent = line.replace(/\[(ĐÚNG|DUNG|SAI|Đ|S|TRUE|FALSE|T|F)\]|\((Đúng|Dung|Sai|Đ|S|True|False|T|F)\)|[✓✔☑✗✘]/gi, '').trim();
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
            optContent = optContent.replace(/<\/?(?:MARK|u)>/gi, '').replace(/^\*+\s*/g, '').trim();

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
                const ansContent = (ansMatch[1] || "").trim();

                const mcqOptsCount = (currentQ.options || []).filter(opt => /^\s*(?:(?:<MARK>\s*|<u>\s*)*\[\s*\d*\s*\,?\s*(?:NB|TH|VD|VDC)\s*\]\s*(?:<\/MARK>\s*|<\/u>\s*)*)?(?:<MARK>\s*|<u>\s*)*(?:\*\s*)?\(?\[?(\*?[A-F])(?:\s*<\/u>)*(?:\s*<\/MARK>)*[\.\:\)]/.test(opt)).length;
                const tfOptsCount = (currentQ.options || []).filter(opt => /^\s*(?:(?:<MARK>\s*|<u>\s*)*\[\s*\d*\s*\,?\s*(?:NB|TH|VD|VDC)\s*\]\s*(?:<\/MARK>\s*|<\/u>\s*)*)?(?:<MARK>\s*|<u>\s*)*(?:\*\s*)?\(?\[?(\*?[a-d])(?:\s*<\/u>)*(?:\s*<\/MARK>)*[\)\.\:\-\]\/]/.test(opt)).length;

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
                    currentQ.options = [];
                    currentQ.correct_answer = ansContent;
                } else {
                    currentQ.type = 'short_answer';
                    currentQ.options = [];
                    currentQ.correct_answer = ansContent;
                }
            }
        } else if (!inExplain && essayAnsRegex.test(line)) {
            if (currentQ) {
                currentQ.type = 'essay';
                currentQ.options = [];
                const eMatch = line.match(essayAnsRegex);
                currentQ.correct_answer = cleanEditorClosingTags(eMatch[1].trim());
            }
        } else if (explainRegex.test(line)) {
            inExplain = true;
            if (currentQ) {
                const expMatch = line.match(explainRegex);
                currentQ.explain = (currentQ.explain ? currentQ.explain + "<br>" : "") + expMatch[1].trim();
            }
        } else if (isGroupHeaderLine(line, i)) {
            inExplain = false;
            const grpContent = cleanEditorClosingTags(line.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
            currentSectionHeader = grpContent;
            sharedContext = grpContent;
        } else {
            if (currentQ && currentQ.explain) {
                currentQ.explain += "<br>" + line;
            } else if (currentQ && currentQ.options.length > 0) {
                currentQ.options[currentQ.options.length - 1] += "<br>" + line;
            } else if (currentQ) {
                currentQ.question += (currentQ.question ? "<br>" : "") + line;
            } else {
                const grpContent = cleanEditorClosingTags(line.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
                sharedContext += (sharedContext ? "<br>" : "") + grpContent;
            }
        }
    }
    if (currentQ) data.push(currentQ);
    
    // Chuẩn hóa loại câu hỏi và đáp án mặc định
    data.forEach((q, qIndex) => {
        const realType = getRealQuestionType(q);
        q.type = realType;
        if (realType === 'mcq') {
            if (!q.correct_answer || typeof q.correct_answer === 'object') {
                q.correct_answer = "";
            }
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
                // Giữ nguyên đáp án có sẵn
            } else if (
                existingData
                && existingData[qIndex]
                && existingData[qIndex].type === 'true_false'
                && typeof existingData[qIndex].correct_answer === 'object'
                && existingData[qIndex].correct_answer !== null
                && Object.keys(existingData[qIndex].correct_answer).length > 0
                && Object.values(existingData[qIndex].correct_answer).every(v => v === false)
            ) {
                // Bảo toàn đáp án khi giáo viên chọn toàn bộ là Sai
                q.correct_answer = { ...existingData[qIndex].correct_answer };
            } else {
                q.correct_answer = {};
            }
            delete q._tfExplicitMarks;
        } else if (realType === 'short_answer') {
            q.options = [];
            if (!q.correct_answer) q.correct_answer = "";
        } else if (realType === 'essay') {
            q.options = [];
            if (!q.correct_answer) q.correct_answer = "";
        }
    });
    return data;
}

function renderPreviewAll() {
    const previewContent = document.getElementById('preview-content');
    if (!previewContent) return;
    previewContent.replaceChildren();
    
    currentData.forEach((q, qIndex) => {
        const audit = (typeof analyzeQuestionAudit === 'function') ? analyzeQuestionAudit(q) : { hasMissingAnswer: false, missingAnswerHint: '' };
        const prevBox = document.createElement('div');
        prevBox.className = 'question-box' + (audit.hasMissingAnswer ? ' question-box-missing-answer' : '');
        prevBox.id = `preview_q_${qIndex}`;
        prevBox.style.marginBottom = '24px';
        prevBox.style.cursor = 'pointer';
        prevBox.title = 'Nhấn để nhảy tới mã Code của câu này';
        prevBox.onclick = () => scrollToQuestionInEditor(qIndex);
        if (audit.hasMissingAnswer) {
            prevBox.style.borderColor = 'rgba(15, 23, 42, 0.1)';
            prevBox.style.borderLeft = '2px solid #dc2626';
            prevBox.style.background = '#ffffff';
        }
        
        let hasError = window.activeAIFeedbacks && window.activeAIFeedbacks[qIndex];
        if (hasError) {
            prevBox.style.borderColor = '#c084fc';
            prevBox.style.boxShadow = '0 4px 12px rgba(147, 51, 234, 0.08)';
        }

        let html = "";
        let groupTitleHtml = q.group_title ? `<div style="background: #fef9c3; padding: 8px 12px; border-radius: 8px; margin-bottom: 10px; font-size: 0.9rem; font-weight: 600; color: #854d0e;">${formatRichContent(q.group_title)}</div>` : '';
        let qClean = (q.question || '').replace(/^(?:(?:Câu|Bài|Question|Q)\s*\d+\s*[\.\:\-\)]|\d+\s*[\.\:\)])\s*/i, '');
        
        let qType = getRealQuestionType(q);
        let typeBadge = '';
        if (qType === 'true_false') {
            typeBadge = '<span style="background: #e0f2fe; color: #0369a1; padding: 2px 8px; border-radius: 6px; font-size: 0.78rem; font-weight: 700; margin-left: 8px; border: 1px solid #bae6fd;">Đúng / sai</span>';
        } else if (qType === 'short_answer') {
            typeBadge = '<span style="background: #fef3c7; color: #92400e; padding: 2px 8px; border-radius: 6px; font-size: 0.78rem; font-weight: 700; margin-left: 8px; border: 1px solid #fde68a;">Trả lời ngắn</span>';
        } else if (qType === 'essay') {
            typeBadge = '<span style="background: #f3e8ff; color: #7e22ce; padding: 2px 8px; border-radius: 6px; font-size: 0.78rem; font-weight: 700; margin-left: 8px; border: 1px solid #d8b4fe;">Tự luận</span>';
        }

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

        html += `${groupTitleHtml}<div class="question-title" style="font-size: 1.05rem; font-weight: 700; margin-bottom: 12px; line-height: 1.6;">Câu ${qIndex + 1}: ${formatRichContent(qClean)} ${typeBadge} ${aiSuggestedBadge}</div>`;

        if (audit.hasMissingAnswer) {
            html += `
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin: 0 0 12px; padding: 8px 12px; background: #fafafa; border: 1px solid rgba(220, 38, 38, 0.18); border-radius: 8px;" onclick="event.stopPropagation();">
                    <div style="display: inline-flex; align-items: center; gap: 8px; color: #b91c1c; font-size: 13px; font-weight: 500;">
                        <span style="display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: #dc2626; flex-shrink: 0;"></span>
                        <span>Câu này chưa có đáp án, cần thêm ngay</span>
                    </div>
                    ${audit.missingAnswerHint ? `<div style="color: #64748b; font-size: 12px; line-height: 16px;">${escapeHtml(audit.missingAnswerHint)}</div>` : ''}
                </div>
            `;
        }

        if (qType === 'true_false') {
            let tfMap = (typeof q.correct_answer === 'object' && q.correct_answer !== null) ? q.correct_answer : {};
            html += `<div style="display: flex; flex-direction: column; gap: 8px; margin-bottom: 10px;">`;
            (q.options || []).forEach((opt, oIndex) => {
                let charMatch = opt.match(/^[a-d]/);
                let char = charMatch ? charMatch[0].toLowerCase() : String.fromCharCode(97 + oIndex);
                let isTrue = tfMap[char] === true;
                let isFalse = tfMap[char] === false;
                let optClean = opt.replace(/^[a-d][\.\:\)]\s*/, '');
                html += `
                    <div style="display: flex; align-items: center; justify-content: space-between; padding: 8px 12px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px;">
                        <div style="display: flex; align-items: flex-start; gap: 8px; flex: 1;">
                            <span style="display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; background: #e2e8f0; color: #334155; font-weight: 700; border-radius: 6px; font-size: 0.85rem; flex-shrink: 0;">${char}</span>
                            <span style="font-size: 0.95rem; color: #1e293b;">${optClean}</span>
                        </div>
                        <div style="display: flex; gap: 6px; margin-left: 10px; flex-shrink: 0;">
                            <span style="padding: 2px 8px; border-radius: 6px; font-size: 0.8rem; font-weight: 700; border: 1px solid ${isTrue ? '#86efac' : '#cbd5e1'}; background: ${isTrue ? '#dcfce7' : '#ffffff'}; color: ${isTrue ? '#15803d' : '#94a3b8'};">Đúng</span>
                            <span style="padding: 2px 8px; border-radius: 6px; font-size: 0.8rem; font-weight: 700; border: 1px solid ${isFalse ? '#fca5a5' : '#cbd5e1'}; background: ${isFalse ? '#fee2e2' : '#ffffff'}; color: ${isFalse ? '#b91c1c' : '#94a3b8'};">Sai</span>
                        </div>
                    </div>`;
            });
            html += `</div>`;
        } else if (qType === 'short_answer') {
            let rawCa = (q.correct_answer !== undefined && q.correct_answer !== null) ? String(q.correct_answer).trim() : '';
            let caVal = rawCa || 'Chưa nhập đáp án';
            let badgeBg = rawCa ? '#ffffff' : '#fef2f2';
            let badgeColor = rawCa ? '#0f172a' : '#b91c1c';
            let badgeBorder = rawCa ? 'rgba(15, 23, 42, 0.12)' : 'rgba(220, 38, 38, 0.28)';
            html += `
                <div style="display: flex; align-items: center; gap: 12px; padding: 8px 12px; background: #f8fafc; border: 1px solid rgba(15, 23, 42, 0.08); border-radius: 8px; margin-bottom: 12px;">
                    <span style="font-weight: 500; color: #475569; font-size: 13px; display: inline-flex; align-items: center; gap: 8px;"><i class="ri-edit-line"></i> Đáp án ngắn</span>
                    <span style="font-weight: 500; font-size: 14px; font-variant-numeric: tabular-nums; background: ${badgeBg}; color: ${badgeColor}; padding: 4px 12px; border-radius: 8px; border: 1px solid ${badgeBorder};">${escapeHtml(caVal)}</span>
                </div>`;
        } else if (qType === 'essay') {
            let caVal = (q.correct_answer !== undefined && q.correct_answer !== null) ? String(q.correct_answer) : 'Chưa có hướng dẫn chấm';
            html += `
                <div style="display: flex; flex-direction: column; gap: 6px; padding: 12px 14px; background: #faf5ff; border: 1.5px dashed #d8b4fe; border-radius: 8px; margin-bottom: 10px;">
                    <div style="font-weight: 700; color: #7e22ce; font-size: 0.9rem; display: flex; align-items: center; gap: 6px;">
                        <i class="ri-file-text-line"></i> Hướng dẫn chấm / Thang điểm:
                    </div>
                    <div style="font-size: 0.92rem; color: #334155; line-height: 1.5; white-space: pre-wrap;">${formatRichContent(caVal)}</div>
                </div>`;
        } else {
            (q.options || []).forEach((opt, oIndex) => {
                let isCorrect = matchOptionToTarget(opt, oIndex, q.correct_answer);
                html += `<label class="option-practice ${isCorrect ? 'correct selected' : ''}" style="cursor: default;">
                            <input type="radio" disabled ${isCorrect ? 'checked' : ''}>
                            <span class="opt-badge">${opt.match(/^[A-F]/i) ? opt.match(/^[A-F]/i)[0].toUpperCase() : String.fromCharCode(65 + oIndex)}</span>
                            <span class="opt-text">${opt.replace(/^[A-F][\.\:\)]\s*/i, '')}</span>
                        </label>`;
            });
        }

        if (q.explain && q.explain.trim()) {
            html += `<div style="margin-top: 8px; padding: 8px 12px; background: #f1f5f9; border-left: 3px solid #64748b; border-radius: 6px; font-size: 0.9rem; color: #334155;">
                <b>💡 Lời giải:</b> ${formatRichContent(q.explain)}
            </div>`;
        }

        // KIỂM TRA CHÉO ĐÁP ÁN: CẢNH BÁO NẾU AI GIẢI KHÁC ĐÁP ÁN GỐC
        if (q.has_cross_check_warning && q.cross_check_info) {
            let info = q.cross_check_info;
            let tAnsHtml = formatCrossCheckAnswerHtml(info.teacher_answer);
            let aiAnsHtml = formatCrossCheckAnswerHtml(info.ai_answer);
            let aiExp = info.ai_explain || '';
            
            html += `
                <div class="cross-check-warning-box" style="margin-top: 12px; margin-bottom: 8px; padding: 12px 14px; background: #fff7ed; border: 1.5px solid #fdba74; border-radius: 8px;" onclick="event.stopPropagation();">
                    <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px;">
                        <span style="font-weight: 700; color: #c2410c; display: flex; align-items: center; gap: 6px; font-size: 0.92rem;">
                            <i class="ri-alert-fill" style="color: #ea580c; font-size: 1.15rem;"></i>
                            Cảnh báo kiểm tra chéo: AI giải khác đáp án của giáo viên!
                        </span>
                        <span style="font-size: 0.78rem; background: #ffedd5; color: #9a3412; padding: 2px 8px; border-radius: 4px; font-weight: 700;">Cần rà soát</span>
                    </div>
                    <div style="font-size: 0.88rem; color: #7c2d12; margin-bottom: 10px; line-height: 1.5;">
                        <div><b>Đáp án hiện tại (giáo viên / gốc):</b> <span style="background: #fed7aa; color: #7c2d12; padding: 2px 8px; border-radius: 4px; font-weight: 700;">${tAnsHtml}</span></div>
                        <div style="margin-top: 5px;"><b>Đáp án do AI độc lập giải:</b> <span style="background: #bbf7d0; color: #166534; padding: 2px 8px; border-radius: 4px; font-weight: 700;">${aiAnsHtml}</span></div>
                        ${aiExp ? `<div style="margin-top: 8px; font-size: 0.85rem; color: #431407; background: #ffffff; padding: 8px 10px; border-radius: 6px; border: 1px dashed #fdba74;"><b>💡 Lời giải độc lập của AI:</b> ${formatRichContent(aiExp)}</div>` : ''}
                    </div>
                    <div style="display: flex; gap: 8px; flex-wrap: wrap;">
                        <button type="button" class="btn-primary" style="padding: 5px 12px; font-size: 0.82rem; background: #ea580c; border: none; border-radius: 6px; cursor: pointer;" onclick="acceptAICrossCheckAnswer(${qIndex}); event.stopPropagation();">
                            <i class="ri-check-line"></i> Dùng đáp án AI giải
                        </button>
                        <button type="button" class="btn-outline" style="padding: 5px 12px; font-size: 0.82rem; border-radius: 6px; background: #fff; cursor: pointer;" onclick="dismissAICrossCheck(${qIndex}); event.stopPropagation();">
                            <i class="ri-close-line"></i> Giữ đáp án giáo viên & bỏ qua
                        </button>
                    </div>
                </div>
            `;
        }

        // TOOLBAR MỖI CÂU HỎI (SINH CÂU TƯƠNG TỰ)
        html += `
            <div class="q-card-footer" style="display: flex; justify-content: flex-end; align-items: center; gap: 8px; margin-top: 10px; padding-top: 8px; border-top: 1px dashed #e2e8f0;" onclick="event.stopPropagation();">
                <button type="button" class="btn-outline" style="padding: 4px 10px; font-size: 0.82rem; border-radius: 6px; display: inline-flex; align-items: center; gap: 4px; color: #6366f1; border-color: #c7d2fe; background: #eef2ff;" onclick="openSimilarModal(${qIndex}); event.stopPropagation();" title="Sinh các câu hỏi tương tự từ câu này để luyện tập">
                    <i class="ri-file-copy-2-line"></i> Sinh câu tương tự
                </button>
            </div>
        `;

        prevBox.innerHTML = html;
        
        // KIỂM TRA VÀ CHÈN UI GỢI Ý CỦA AI VÀO NGAY DƯỚI CÂU HỎI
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
                aiDiv.style.cssText = 'margin-top: 15px; padding: 14px; background: #fef2f2; border: 1.5px solid #fca5a5; border-radius: 10px; cursor: default;';
                aiDiv.innerHTML = `
                    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
                        <div style="display: flex; align-items: center; gap: 8px;">
                            <span style="font-size: 1.2rem;">🗑️</span>
                            <strong style="color: #dc2626;">Yêu cầu xóa câu hỏi:</strong>
                            <span class="ai-cat-chip ${catClass}" style="padding: 2px 8px; font-size: 0.75rem;">${aiData.category_name || 'Yêu cầu xóa câu'}</span>
                        </div>
                    </div>
                    <div style="color: #991b1b; font-size: 0.92rem; font-weight: 500; margin-bottom: 10px;">
                        ${escapeHtml(aiData.reason || 'Người làm đề yêu cầu loại bỏ câu hỏi này.')}
                    </div>
                    <div style="margin-top: 10px; display: flex; gap: 8px; flex-wrap: wrap;">
                        <button class="btn-ai-delete" onclick="applyAIDelete(${qIndex})"><i class="ri-delete-bin-line"></i> Xác nhận xóa câu này</button>
                        <button class="btn-outline" style="padding: 6px 12px; font-size: 0.85rem; border-color: #cbd5e1; color: #475569; border-radius: 6px;" onclick="dismissAISuggestion(${qIndex})">Bỏ qua</button>
                    </div>
                `;
            } else if (isRestructure) {
                aiDiv.style.cssText = 'margin-top: 15px; padding: 14px; background: #faf5ff; border: 1.5px solid #d8b4fe; border-radius: 10px; cursor: default;';
                let corrected = aiData.corrected_data || {};
                let targetType = corrected.type || 'true_false';
                let targetTypeName = targetType === 'true_false' ? 'Đúng / sai' : (targetType === 'short_answer' ? 'Trả lời ngắn' : 'Trắc nghiệm 4 lựa chọn');

                let previewRestructure = '';
                if (targetType === 'true_false' && Array.isArray(corrected.options)) {
                    let tfMap = typeof corrected.correct_answer === 'object' && corrected.correct_answer ? corrected.correct_answer : {};
                    previewRestructure = `<div style="font-size: 0.88rem; background: #ffffff; padding: 10px; border-radius: 8px; border: 1px solid #e9d5ff; margin-bottom: 8px;">
                        <div style="font-weight: 700; color: #7e22ce; margin-bottom: 6px;">🔄 Kết cấu đúng/sai mới:</div>`;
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
                            <span style="font-size: 1.2rem;">🔄</span>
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
                        <button class="btn-ai-restructure" onclick="applyAISuggestion(${qIndex})"><i class="ri-check-line"></i> Áp dụng đổi kết cấu</button>
                        <button class="btn-outline" style="padding: 6px 12px; font-size: 0.85rem; border-color: #cbd5e1; color: #475569; border-radius: 6px;" onclick="dismissAISuggestion(${qIndex})">Bỏ qua</button>
                    </div>
                `;
            } else if (isExplain) {
                aiDiv.style.cssText = 'margin-top: 15px; padding: 14px; background: #f0fdf4; border: 1.5px solid #86efac; border-radius: 10px; cursor: default;';
                let corrected = aiData.corrected_data || {};
                let explainText = (corrected.explain || aiData.reason || '').trim();
                const hasExistingExplain = Boolean((q.explain || '').trim());
                const explainHeading = hasExistingExplain ? 'Đề xuất cập nhật lời giải chi tiết:' : 'Đề xuất bổ sung lời giải chi tiết:';
                const explainChip = aiData.category_name || (hasExistingExplain ? 'Cập nhật lời giải' : 'Bổ sung lời giải');
                const explainBtnText = hasExistingExplain ? 'Xác nhận cập nhật lời giải' : 'Xác nhận thêm lời giải này';

                aiDiv.innerHTML = `
                    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
                        <div style="display: flex; align-items: center; gap: 8px;">
                            <span style="font-size: 1.25rem;">💡</span>
                            <strong style="color: #15803d;">${explainHeading}</strong>
                            <span class="ai-cat-chip ai-cat-explain" style="padding: 2px 8px; font-size: 0.75rem;">${escapeHtml(explainChip)}</span>
                        </div>
                    </div>
                    <div style="color: #166534; font-size: 0.92rem; font-weight: 500; margin-bottom: 8px;">
                        ${escapeHtml(aiData.reason)}
                    </div>
                    ${explainText ? `
                        <div style="margin-top: 8px; padding: 10px 14px; background: #ffffff; border-radius: 8px; font-size: 0.9rem; color: #1e293b; line-height: 1.6; border: 1px solid #dcfce7; border-left: 4px solid #10b981;">
                            <b style="color: #15803d;">💡 Nội dung lời giải:</b><br>
                            ${explainText.replace(/(?:\r\n|\r|\n|\\n)/g, '<br>')}
                        </div>
                    ` : ''}
                    <div style="margin-top: 10px; display: flex; gap: 8px; flex-wrap: wrap;">
                        <button class="btn-ai-explain" onclick="applyAISuggestion(${qIndex})"><i class="ri-lightbulb-line"></i> ${explainBtnText}</button>
                        <button class="btn-outline" style="padding: 6px 12px; font-size: 0.85rem; border-color: #cbd5e1; color: #475569; border-radius: 6px;" onclick="dismissAISuggestion(${qIndex})">Bỏ qua</button>
                    </div>
                `;
            } else {
                aiDiv.style.cssText = 'margin-top: 15px; padding: 14px; background: #faf5ff; border: 1.5px solid #d8b4fe; border-radius: 10px; cursor: default;';
                let corrected = aiData.corrected_data || {};
                let correctedAnswerText = typeof corrected.correct_answer === 'object' ? JSON.stringify(corrected.correct_answer) : (corrected.correct_answer || '');
                let explainText = corrected.explain ? `<div style="margin-top: 6px; font-size: 0.88rem; color: #475569;"><b>💡 Giải thích:</b> ${escapeHtml(corrected.explain)}</div>` : '';

                aiDiv.innerHTML = `
                    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
                        <div style="display: flex; align-items: center; gap: 8px;">
                            <span style="font-size: 1.2rem;">🤖</span>
                            <strong style="color: #9333ea;">AI phát hiện vấn đề:</strong>
                            <span class="ai-cat-chip ${catClass}" style="padding: 2px 8px; font-size: 0.75rem;">${aiData.category_name || 'Cần sửa'}</span>
                        </div>
                    </div>
                    <div style="color: #dc2626; font-size: 0.92rem; font-weight: 600; margin-bottom: 8px;">
                        ${escapeHtml(aiData.reason)}
                    </div>
                    ${correctedAnswerText ? `<div style="font-size: 0.88rem; background: #f0fdf4; padding: 6px 10px; border-radius: 6px; border: 1px solid #bbf7d0; color: #166534; margin-bottom: 8px;">
                        <b>✨ Đề xuất đáp án đúng:</b> ${escapeHtml(correctedAnswerText)}
                    </div>` : ''}
                    ${explainText}
                    <div style="margin-top: 10px; display: flex; gap: 8px; flex-wrap: wrap;">
                        <button class="btn-primary" style="padding: 6px 14px; font-size: 0.85rem; background: #9333ea; border: none; border-radius: 6px;" onclick="applyAISuggestion(${qIndex})">✨ Tự động sửa câu này</button>
                        <button class="btn-outline" style="padding: 6px 12px; font-size: 0.85rem; border-color: #cbd5e1; color: #475569; border-radius: 6px;" onclick="dismissAISuggestion(${qIndex})">❌ Bỏ qua</button>
                    </div>
                `;
            }
            prevBox.appendChild(aiDiv);
        }
        
        previewContent.appendChild(prevBox);
    });

    if (window.MathJax && typeof window.MathJax.typesetPromise === 'function') {
        MathJax.typesetPromise([previewContent]).catch((err) => console.log('MathJax error:', err));
    }
}

// ----------------------------------------------------
// MOBILE SEGMENTED TABS CHO TRÌNH SOẠN THẢO TRÊN TRANG CHÍNH
// ----------------------------------------------------
function switchIndexMobileEditorTab(tab) {
    const tabCode = document.getElementById('idxTabCode');
    const tabPreview = document.getElementById('idxTabPreview');
    const splitLayout = document.getElementById('indexSplitLayout');
    const floatBtn = document.getElementById('indexMobileFloatToggle');
    if (!splitLayout) return;

    if (tab === 'preview') {
        splitLayout.classList.remove('idx-tab-code');
        splitLayout.classList.add('idx-tab-preview');
        if (tabCode) tabCode.classList.remove('active');
        if (tabPreview) tabPreview.classList.add('active');
        if (floatBtn) floatBtn.innerHTML = '<i class="ri-code-s-slash-line"></i> <span>Soạn thảo</span>';
        renderPreviewAll();
    } else {
        splitLayout.classList.remove('idx-tab-preview');
        splitLayout.classList.add('idx-tab-code');
        if (tabCode) tabCode.classList.add('active');
        if (tabPreview) tabPreview.classList.remove('active');
        if (floatBtn) floatBtn.innerHTML = '<i class="ri-eye-line"></i> <span>Xem trước</span>';
    }
}

function toggleIndexMobileEditorTab() {
    const splitLayout = document.getElementById('indexSplitLayout');
    if (!splitLayout) return;
    if (splitLayout.classList.contains('idx-tab-preview')) {
        switchIndexMobileEditorTab('code');
    } else {
        switchIndexMobileEditorTab('preview');
    }
}

function scrollToQuestionInEditor(qIndex) {
    if (window.innerWidth <= 860) {
        switchIndexMobileEditorTab('code');
    }
    const editor = document.getElementById('codeEditor');
    if (!editor) return;
    
    const text = editor.value;
    const lines = text.split('\n');
    const qRegex = /^\s*(Câu|Bài|Question|Q)\s*\d+[\.\:\-\)]/i;
    
    let currentQCount = -1;
    let charOffset = 0;
    
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.trim() !== '') {
            if (qRegex.test(line)) {
                currentQCount++;
                if (currentQCount === qIndex) {
                    editor.focus();
                    editor.setSelectionRange(charOffset, charOffset + line.length);
                    
                    // Thuật toán cuộn mượt: Tính tọa độ Y tuyệt đối dựa trên tỷ lệ ký tự
                    // Cách này miễn nhiễm với lỗi Word-wrap và cực kỳ ổn định trên mọi trình duyệt
                    const scrollRatio = charOffset / text.length;
                    const targetScroll = editor.scrollHeight * scrollRatio;
                    
                    // Đẩy thanh cuộn đến đúng mục tiêu, trừ lùi 56px (~1.5cm) để tạo khoảng thở ở mép trên
                    editor.scrollTop = targetScroll - 56;
                    return;
                }
            }
        }
        charOffset += line.length + 1; // +1 là đếm khoảng trắng của ký tự xuống dòng (\n)
    }
}

function startTimer(minutes) {
    clearInterval(timerInterval);
    const limitMinutes = parseInt(minutes, 10) || 0;
    
    const timerDisplay = document.getElementById('timerDisplay');
    const stickyTimer = document.getElementById('examStickyTimer');
    const examTimerVal = document.getElementById('examTimerVal');
    
    if (isStudentMode) {
        if (timerDisplay) timerDisplay.style.display = 'none';
        if (stickyTimer) {
            stickyTimer.style.setProperty('display', 'inline-flex', 'important');
            stickyTimer.style.animation = 'none';
        }
    } else {
        if (timerDisplay) timerDisplay.style.display = 'block';
        if (stickyTimer) {
            stickyTimer.style.setProperty('display', 'inline-flex', 'important');
            stickyTimer.style.animation = 'none';
        }
    }
    
    if (isStudentMode && quizProgress && quizProgress.startedAt) {
        startTime = quizProgress.startedAt;
    } else if (!startTime) {
        startTime = Date.now();
        if (isStudentMode && quizProgress) quizProgress.startedAt = startTime;
    }
    
    if (limitMinutes > 0) {
        // --- CHẾ ĐỘ 1: ĐẾM NGƯỢC (COUNTDOWN KHI CÓ GIỚI HẠN THỜI GIAN) ---
        // QUY TẮC: Thời gian tính theo thời gian thực (wall-clock) kể cả khi thoát ra
        const totalSeconds = limitMinutes * 60;
        let timeRemaining = totalSeconds;
        
        if (isStudentMode && quizProgress && quizProgress.startedAt && !quizProgress.completed) {
            const elapsed = Math.floor((Date.now() - quizProgress.startedAt) / 1000);
            timeRemaining = Math.max(0, totalSeconds - elapsed);
        } else if (isStudentMode && quizProgress && typeof quizProgress.timeRemaining === 'number' && quizProgress.timeRemaining > 0 && !quizProgress.completed) {
            timeRemaining = Math.min(quizProgress.timeRemaining, totalSeconds);
        }
        
        function updateDisplayCountdown() {
            const h = Math.floor(timeRemaining / 3600);
            const m = Math.floor((timeRemaining % 3600) / 60).toString().padStart(2, '0');
            const s = (timeRemaining % 60).toString().padStart(2, '0');
            const displayStr = h > 0 ? `${h}:${m}:${s}` : `${m}:${s}`;
            
            if (timerDisplay) timerDisplay.innerText = `⏳ ${displayStr}`;
            if (examTimerVal) examTimerVal.innerText = displayStr;
            
            if (timeRemaining <= 60 && timeRemaining > 0) {
                if (timerDisplay) timerDisplay.style.animation = "pulse-red 1s infinite";
                if (stickyTimer) stickyTimer.style.animation = "pulse-red 1s infinite";
            } else {
                if (stickyTimer) stickyTimer.style.animation = "none";
                if (timerDisplay) timerDisplay.style.animation = "none";
            }
        }
        
        updateDisplayCountdown();
        
        if (timeRemaining <= 0) {
            showToast("⏳ Đã hết thời gian làm bài! Hệ thống tự động nộp bài.", "warning");
            submitExam(false, true);
            return;
        }
        
        timerInterval = setInterval(() => {
            if (isStudentMode && quizProgress && quizProgress.startedAt) {
                const elapsed = Math.floor((Date.now() - quizProgress.startedAt) / 1000);
                timeRemaining = Math.max(0, totalSeconds - elapsed);
            } else {
                timeRemaining--;
            }
            if (isStudentMode) {
                quizProgress.timeRemaining = timeRemaining;
                quizProgress.timeElapsed = Math.max(0, totalSeconds - Math.max(0, timeRemaining));
                if (timeRemaining % 5 === 0) saveProgressToLocal(false); // Lưu LocalStorage ngầm, không gọi Cloud
            }
            if (timeRemaining <= 0) {
                clearInterval(timerInterval);
                timeRemaining = 0;
                updateDisplayCountdown();
                if (!window._autoSubmitScheduled) {
                    window._autoSubmitScheduled = true;
                    showToast("⏳ Đã hết thời gian làm bài! Hệ thống đang tự động nộp bài...", "warning");
                    const jitterMs = Math.floor(Math.random() * 2500);
                    setTimeout(() => {
                        window._autoSubmitScheduled = false;
                        submitExam(false, true);
                    }, jitterMs);
                }
                return;
            }
            updateDisplayCountdown();
        }, 1000);
    } else {
        // --- CHẾ ĐỘ 2: BẤM GIỜ ĐẾM TIẾN (STOPWATCH KHI KHÔNG GIỚI HẠN THỜI GIAN) ---
        // QUY TẮC: Chỉ reset sau 3 tiếng kể từ khi nhấn vào làm đề nếu đề không để thời gian (3 tiếng = 10800s)
        const THREE_HOURS_SEC = 3 * 3600;
        let timeElapsed = 0;
        if (isStudentMode && quizProgress && quizProgress.startedAt && !quizProgress.completed) {
            timeElapsed = Math.floor((Date.now() - quizProgress.startedAt) / 1000);
        } else if (startTime > 0) {
            timeElapsed = Math.floor((Date.now() - startTime) / 1000);
        }
        
        function updateDisplayCountUp() {
            const h = Math.floor(timeElapsed / 3600);
            const m = Math.floor((timeElapsed % 3600) / 60).toString().padStart(2, '0');
            const s = (timeElapsed % 60).toString().padStart(2, '0');
            const displayStr = h > 0 ? `${h}:${m}:${s}` : `${m}:${s}`;
            
            if (timerDisplay) timerDisplay.innerText = `⏱️ ${displayStr}`;
            if (examTimerVal) examTimerVal.innerText = displayStr;
        }
        
        updateDisplayCountUp();
        
        if (timeElapsed >= THREE_HOURS_SEC) {
            showToast("⏳ Đã quá 3 tiếng kể từ khi bắt đầu làm đề! Hệ thống tự động nộp bài.", "warning");
            submitExam(false, true);
            return;
        }
        
        timerInterval = setInterval(() => {
            if (isStudentMode && quizProgress && quizProgress.startedAt) {
                timeElapsed = Math.floor((Date.now() - quizProgress.startedAt) / 1000);
            } else {
                timeElapsed++;
            }
            if (isStudentMode) {
                quizProgress.timeElapsed = timeElapsed;
                if (timeElapsed % 5 === 0) saveProgressToLocal(false);
            }
            if (timeElapsed >= THREE_HOURS_SEC) {
                clearInterval(timerInterval);
                timeElapsed = THREE_HOURS_SEC;
                updateDisplayCountUp();
                showToast("⏳ Đã quá 3 tiếng kể từ khi bắt đầu làm đề! Hệ thống tự động nộp bài.", "warning");
                submitExam(false, true);
                return;
            }
            updateDisplayCountUp();
        }, 1000);
    }
}

function formatTime(seconds) {
    const total = Math.max(0, parseInt(seconds, 10) || 0);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (h > 0) return `${h} giờ ${m} phút ${s} giây`;
    if (m > 0) return `${m} phút ${s} giây`;
    return `${s} giây`;
}

function formatTimeCompact(seconds) {
    const total = Math.max(0, parseInt(seconds, 10) || 0);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (h > 0) return `${h}h ${m}p ${s.toString().padStart(2, '0')}s`;
    if (m > 0) return `${m}p ${s.toString().padStart(2, '0')}s`;
    return `${s}s`;
}



// --- BỘ LỌC CÂU HỎI SAU KHI NỘP BÀI (TẤT CẢ / CÂU SAI / CÂU ĐÚNG / CHƯA LÀM) ---
function filterReviewQuestions(filterType) {
    document.querySelectorAll('.azota-filter-tab').forEach(tab => {
        tab.classList.toggle('active', tab.dataset.filter === filterType);
    });
    const cards = document.querySelectorAll('.review-question-card');
    cards.forEach(card => {
        const status = card.dataset.resultStatus;
        if (filterType === 'all') {
            card.style.display = 'block';
        } else if (filterType === 'wrong') {
            card.style.display = (status === 'wrong') ? 'block' : 'none';
        } else if (filterType === 'correct') {
            card.style.display = (status === 'correct') ? 'block' : 'none';
        } else if (filterType === 'skipped') {
            card.style.display = (status === 'skipped') ? 'block' : 'none';
        }
    });
}

// Hàm chuẩn hóa boolean cho câu hỏi Đúng/Sai (trả về null nếu chưa chọn/rỗng)
function toBoolTF(val) {
    if (val === undefined || val === null || val === '') return null;
    if (val === true || val === false) return val;
    if (typeof val === 'number') return val !== 0;
    if (typeof val === 'string') {
        const s = val.trim().toLowerCase();
        if (['true', 't', 'đúng', 'dung', 'đ', 'd', '1', 'yes', 'y'].includes(s)) return true;
        if (['false', 'f', 'sai', 's', '0', 'no', 'n'].includes(s)) return false;
        return null;
    }
    return null;
}
window.toBoolTF = toBoolTF;

// Hàm chuẩn hóa text phương án để so khớp chính xác: loại bỏ HTML, ký hiệu LaTeX và khoảng trắng thừa, bảo toàn ảnh
function normalizeOptionCompareText(s) {
    if (!s) return '';
    let t = String(s);
    t = t.replace(/<img\b[^>]*src=["']?([^"'>\s]+)["']?[^>]*>/gi, (m, src) => {
        const val = /^data:/i.test(src) ? src : (src.split('/').pop() || 'image');
        return ` [img:${val}] `;
    });
    t = t.replace(/\{\{HNTN_IMG_\d+\}\}|\[IMG_\d+\]/gi, m => ` [${m.toLowerCase()}] `);
    const decodeEnt = (str) => String(str || '')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#0?39;/gi, "'")
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&');
    const rawBeforeStrip = t;
    t = t.replace(/<[^>]+>/g, '');
    if (!t.trim() && rawBeforeStrip.trim()) {
        t = rawBeforeStrip;
    }
    t = decodeEnt(t);
    t = t.replace(/\\\(|\\\)|[\$]/g, '');
    t = t.replace(/[−–—]/g, '-');
    t = t.replace(/[\u00a0\u200b\s]+/g, ' ');
    return t.trim().toLowerCase();
}

// --- HÀM SO KHỚP CHÍNH XÁC ĐÁP ÁN (HỖ TRỢ CẢ KÝ TỰ A,B,C,D VÀ NỘI DUNG OPTION) ---
function matchOptionToTarget(opt, oIndex, target) {
    if (target === null || target === undefined || target === '') return false;
    const optStr = String(opt || '').trim();
    const tgtStr = String(target).trim();
    if (!optStr || !tgtStr) return false;

    // 1. So khớp chuỗi trực tiếp
    if (optStr.toLowerCase() === tgtStr.toLowerCase()) return true;

    // Regex phát hiện trường hợp CHỈ có chữ cái đại diện (A, B, C, D, E, F hoặc A., B., *A,...)
    const reOnlyLetter = /^\*?\s*(?:<[^>]+>\s*)*([A-Fa-f])[\.\:\)]?\s*$/;
    // Regex phát hiện tiền tố chữ cái có nội dung theo sau
    const rePrefix = /^\*?\s*(?:<[^>]+>\s*)*([A-Fa-f])(?:[\.\:\)]\s*|\s+)/;

    // 2. Tách chữ cái và clean text của Option
    let optChar = null;
    let cleanOpt = '';
    const optMatchOnly = optStr.match(reOnlyLetter);
    if (optMatchOnly) {
        optChar = optMatchOnly[1].toUpperCase();
        cleanOpt = '';
    } else {
        const optMatch = optStr.match(rePrefix);
        if (optMatch) {
            optChar = optMatch[1].toUpperCase();
            cleanOpt = normalizeOptionCompareText(optStr.substring(optMatch[0].length));
        } else {
            optChar = String.fromCharCode(65 + oIndex);
            cleanOpt = normalizeOptionCompareText(optStr);
        }
    }

    // 3. Tách chữ cái và clean text của Target
    let tgtChar = null;
    let cleanTgt = '';
    const tgtMatchOnly = tgtStr.match(reOnlyLetter);
    if (tgtMatchOnly) {
        tgtChar = tgtMatchOnly[1].toUpperCase();
        cleanTgt = '';
    } else {
        const tgtMatch = tgtStr.match(rePrefix);
        if (tgtMatch) {
            tgtChar = tgtMatch[1].toUpperCase();
            cleanTgt = normalizeOptionCompareText(tgtStr.substring(tgtMatch[0].length));
        } else {
            tgtChar = null;
            cleanTgt = normalizeOptionCompareText(tgtStr);
            if (/^\d+$/.test(tgtStr) && parseInt(tgtStr, 10) === oIndex) {
                return true;
            }
        }
    }

    // 4. Ưu tiên so khớp nội dung văn bản nếu cả 2 đều có nội dung text rõ ràng
    if (cleanOpt && cleanTgt) {
        if (cleanOpt === cleanTgt) return true;
        return false;
    }

    // 5. Nếu 1 trong 2 chỉ là chữ cái đơn (ví dụ target là 'C', 'C.' hoặc opt là 'C')
    if (tgtChar && optChar && tgtChar === optChar) {
        return true;
    }

    return false;
}

// Biến lưu trạng thái tab kết quả hiện tại ('review' hoặc 'leaderboard')

// --- HÀM XÁC ĐỊNH CHÍNH XÁC VỊ TRÍ ĐÁP ÁN ĐÚNG & LỰA CHỌN CỦA HỌC SINH (HỖ TRỢ ĐẢO PHƯƠNG ÁN) ---
function resolveMcqIndices(q, userAnswer, correctAnswer, serverItem, status) {
    let revUserPickIdx = -1;
    let revCorrectIdx = -1;
    const opts = q.options || [];

    // 1. Xác định lựa chọn của học sinh trong opts hiện tại
    opts.forEach((opt, oIdx) => {
        if (matchOptionToTarget(opt, oIdx, userAnswer)) revUserPickIdx = oIdx;
    });

    // 2. Xác định nội dung đáp án đúng chuẩn (text content)
    let correctContent = '';
    const origOpts = (serverItem && Array.isArray(serverItem.options) && serverItem.options.length > 0)
        ? serverItem.options
        : (q._originalOptions || opts);
    const sAns = (serverItem && serverItem.correct_answer !== undefined && serverItem.correct_answer !== null && serverItem.correct_answer !== '')
        ? serverItem.correct_answer
        : (q._originalCorrectAnswer || q.correct_answer || correctAnswer);

    if (origOpts && origOpts.length > 0) {
        let origCorrectIdx = -1;
        origOpts.forEach((opt, oIdx) => {
            if (matchOptionToTarget(opt, oIdx, sAns)) origCorrectIdx = oIdx;
        });
        if (origCorrectIdx === -1 && typeof sAns === 'string') {
            const mLetter = sAns.match(/^\*?\s*(?:<[^>]+>\s*)*([A-Fa-f])[\.\:\)]?\s*$/);
            if (mLetter) {
                const idx = mLetter[1].toUpperCase().charCodeAt(0) - 65;
                if (idx >= 0 && idx < origOpts.length) origCorrectIdx = idx;
            }
        }
        if (origCorrectIdx === -1 && typeof sAns === 'number' && sAns >= 0 && sAns < origOpts.length) {
            origCorrectIdx = sAns;
        }
        if (origCorrectIdx >= 0 && origCorrectIdx < origOpts.length) {
            correctContent = normalizeOptionCompareText(origOpts[origCorrectIdx].replace(/^\*?\s*(?:<[^>]+>\s*)*[A-Fa-f][\.\:\)]\s*/, ''));
        }
    }

    if (!correctContent && typeof sAns === 'string') {
        correctContent = normalizeOptionCompareText(sAns.replace(/^\*?\s*(?:<[^>]+>\s*)*[A-Fa-f][\.\:\)]\s*/, ''));
    }

    // 3. Tìm vị trí của phương án đúng trong opts đang hiển thị (bất kể đã đảo hay chưa)
    if (correctContent) {
        opts.forEach((opt, oIdx) => {
            const cleanOpt = normalizeOptionCompareText(opt.replace(/^\*?\s*(?:<[^>]+>\s*)*[A-Fa-f][\.\:\)]\s*/, ''));
            if (cleanOpt === correctContent) revCorrectIdx = oIdx;
        });
        // 3.1. Tìm kiếm tương đối / chứa chuỗi nếu khớp tuyệt đối thất bại
        if (revCorrectIdx === -1) {
            opts.forEach((opt, oIdx) => {
                const cleanOpt = normalizeOptionCompareText(opt.replace(/^\*?\s*(?:<[^>]+>\s*)*[A-Fa-f][\.\:\)]\s*/, ''));
                if (cleanOpt && correctContent && (cleanOpt.includes(correctContent) || correctContent.includes(cleanOpt))) {
                    revCorrectIdx = oIdx;
                }
            });
        }
    }

    if (revCorrectIdx === -1) {
        opts.forEach((opt, oIdx) => {
            if (matchOptionToTarget(opt, oIdx, q.correct_answer || correctAnswer || sAns)) revCorrectIdx = oIdx;
        });
    }

    // 4. Đồng bộ tuyệt đối: Nếu bài thi chấm ĐÚNG -> vị trí đúng bắt buộc trùng với lựa chọn của học sinh
    if (status === 'correct') {
        if (revUserPickIdx !== -1) {
            revCorrectIdx = revUserPickIdx;
        } else if (revCorrectIdx !== -1) {
            revUserPickIdx = revCorrectIdx;
        }
    }

    // 5. Tính ký tự chữ cái hiển thị (A, B, C, D...)
    let userCharDisplay = '';
    let correctCharDisplay = '';
    if (revUserPickIdx >= 0 && revUserPickIdx < opts.length) {
        const m = opts[revUserPickIdx].match(/^[A-F]/i);
        userCharDisplay = m ? m[0].toUpperCase() : String.fromCharCode(65 + revUserPickIdx);
    }
    if (revCorrectIdx >= 0 && revCorrectIdx < opts.length) {
        const m = opts[revCorrectIdx].match(/^[A-F]/i);
        correctCharDisplay = m ? m[0].toUpperCase() : String.fromCharCode(65 + revCorrectIdx);
    } else if (sAns) {
        // Fallback kiên cố: Nếu không tìm thấy vị trí trong opts, lấy chữ cái hoặc nội dung từ sAns
        if (typeof sAns === 'string') {
            const mLetter = sAns.match(/^\*?\s*(?:<[^>]+>\s*)*([A-Fa-f])[\.\:\)]?/);
            if (mLetter) {
                correctCharDisplay = mLetter[1].toUpperCase();
            } else {
                correctCharDisplay = sAns.replace(/<[^>]+>/g, '').trim();
            }
        } else if (typeof sAns === 'number' && sAns >= 0 && sAns < 26) {
            correctCharDisplay = String.fromCharCode(65 + sAns);
        }
        // Nếu có chữ cái, gán lại revCorrectIdx theo chữ cái đó trong opts nếu có
        if (revCorrectIdx === -1 && correctCharDisplay && /^[A-F]$/i.test(correctCharDisplay)) {
            const targetChar = correctCharDisplay.toUpperCase();
            opts.forEach((opt, oIdx) => {
                const m = opt.match(/^[A-F]/i);
                if (m && m[0].toUpperCase() === targetChar) revCorrectIdx = oIdx;
            });
        }
    }
    if (status === 'correct') {
        if (!correctCharDisplay && userCharDisplay) correctCharDisplay = userCharDisplay;
        if (!userCharDisplay && correctCharDisplay) userCharDisplay = correctCharDisplay;
    }

    return { revUserPickIdx, revCorrectIdx, userCharDisplay, correctCharDisplay };
}

window.currentResultView = 'review';

// --- HÀM CHUYỂN ĐỔI TAB SAU KHI NỘP BÀI: XEM LỜI GIẢI <-> BẢNG XẾP HẠNG ---
function switchResultView(viewType, autoScroll = true) {
    window.currentResultView = viewType;
    const tabNav = document.getElementById('resultNavTabs');
    const tabReview = document.getElementById('tabBtnReview');
    const tabLb = document.getElementById('tabBtnLeaderboard');
    const lb = document.getElementById('leaderboard');
    const filterContainer = document.getElementById('reviewFilterBarContainer');
    const examLayout = document.getElementById('azotaExamLayout');
    const quizContainer = document.getElementById('quiz-container');

    if (tabNav) tabNav.style.display = 'flex';

    if (viewType === 'leaderboard') {
        if (tabReview) tabReview.classList.remove('active');
        if (tabLb) tabLb.classList.add('active');
        if (filterContainer) filterContainer.style.display = 'none';
        if (quizContainer) quizContainer.style.display = 'none';
        if (examLayout) examLayout.style.display = 'none';
        if (lb) {
            lb.style.display = 'block';
            if (autoScroll) {
                setTimeout(() => {
                    const headerOffset = 90;
                    const elementPosition = lb.getBoundingClientRect().top;
                    const offsetPosition = elementPosition + window.pageYOffset - headerOffset;
                    window.scrollTo({ top: offsetPosition, behavior: 'smooth' });
                }, 60);
            }
        }
        const urlParams = new URLSearchParams(window.location.search);
        const quizId = (typeof getCurrentQuizId === 'function') ? getCurrentQuizId() : (urlParams.get('quiz_id') || urlParams.get('id'));
        fetchLeaderboard(quizId);
    } else {
        // 'review' view
        if (tabReview) tabReview.classList.add('active');
        if (tabLb) tabLb.classList.remove('active');
        if (lb) lb.style.display = 'none';
        if (filterContainer) filterContainer.style.display = 'block';
        if (examLayout) examLayout.style.display = 'block';
        if (quizContainer) quizContainer.style.display = 'block';
        if (autoScroll) {
            setTimeout(() => {
                if (filterContainer) {
                    const headerOffset = 90;
                    const elementPosition = filterContainer.getBoundingClientRect().top;
                    const offsetPosition = elementPosition + window.pageYOffset - headerOffset;
                    window.scrollTo({ top: offsetPosition, behavior: 'smooth' });
                }
            }, 60);
        }
    }
}

function showLeaderboardOnly() {
    document.getElementById('welcomeScreen').style.display = 'none';
    
    const azotaNav = document.getElementById('azotaNavbar');
    if (azotaNav) azotaNav.style.display = 'none';
    const azotaFooter = document.getElementById('azotaFooter');
    if (azotaFooter) azotaFooter.style.display = 'none';

    const lb = document.getElementById('leaderboard');
    if (lb) {
        lb.style.display = 'block';
        lb.style.marginTop = '20px';
    }

    const lbBackBtn = document.getElementById('lbBackBtn');
    if (lbBackBtn) lbBackBtn.style.display = 'inline-flex';

    const quizId = getCurrentQuizId();
    if (quizId && window.location.pathname !== `/xep-hang/${quizId}`) {
        history.pushState({ page: 'leaderboard', quizId: quizId }, '', `/xep-hang/${quizId}`);
    }
    fetchLeaderboard(quizId);
}

function hideLeaderboardOnly() {
    const lb = document.getElementById('leaderboard');
    if (lb) lb.style.display = 'none';
    
    const lbBackBtn = document.getElementById('lbBackBtn');
    if (lbBackBtn) lbBackBtn.style.display = 'none';

    const azotaNav = document.getElementById('azotaNavbar');
    if (azotaNav && (authToken || !window.isCurrentQuizPublished)) azotaNav.style.display = 'block';

    const azotaFooter = document.getElementById('azotaFooter');
    if (azotaFooter) azotaFooter.style.display = 'block';

    const quizId = (typeof getCurrentQuizId === 'function') ? getCurrentQuizId() : null;
    if (quizId && window.location.pathname.startsWith('/xep-hang/')) {
        if (!Array.isArray(currentData) || currentData.length === 0) {
            window.location.href = `/thi/${encodeURIComponent(quizId)}`;
            return;
        }
        history.pushState({ page: 'exam', quizId: quizId }, '', `/thi/${quizId}`);
    }
    document.getElementById('welcomeScreen').style.display = 'block';
    updateAdPassUI();
}

// --- HÀM TẢI LẠI BẢNG XẾP HẠNG KHI BẤM NÚT REFRESH ---
async function refreshLeaderboardBtn() {
    const btn = document.getElementById('lbRefreshBtn');
    if (btn) btn.classList.add('rotating');
    const quizId = (typeof getCurrentQuizId === 'function') ? getCurrentQuizId() : null;
    await fetchLeaderboard(quizId);
    setTimeout(() => {
        if (btn) btn.classList.remove('rotating');
    }, 600);
}

// --- HÀM TẢI VÀ RENDER BẢNG XẾP HẠNG THÀNH TÍCH PHÒNG THI ---
async function fetchLeaderboard(quizId) {
    if (!quizId && typeof getCurrentQuizId === 'function') {
        quizId = getCurrentQuizId();
    }
    const lb = document.getElementById('leaderboard');
    const lbList = document.getElementById('leaderboardList');
    const podiumEl = document.getElementById('leaderboardPodium');
    const badgeEl = document.getElementById('lbTotalParticipants');
    const tabLbBadge = document.getElementById('tabLbCount');
    if (!lb || !lbList) return;

    try {
        let listData = [];
        if (quizId) {
            try {
                let response = await fetchWithRetry(
                    `${API_BASE_URL}/api/leaderboard/${encodeURIComponent(quizId)}`,
                    { method: 'GET', cache: 'no-cache' },
                    { retries: 1, timeoutMs: 10000 }
                );
                if (!response.ok && response.status === 404) {
                    response = await fetchWithRetry(
                        `${API_BASE_URL}/api/student/leaderboard/${encodeURIComponent(quizId)}`,
                        { method: 'GET', cache: 'no-cache' },
                        { retries: 1, timeoutMs: 10000 }
                    );
                }
                if (response.ok) {
                    const result = await response.json();
                    if (result.status === 'success' && Array.isArray(result.data)) {
                        listData = result.data;
                    }
                }
            } catch(e) {
                console.warn("Không kết nối được server leaderboard, dùng dữ liệu cục bộ:", e);
            }
        }

        // Tên học sinh hiện tại và kết quả
        const currentStudent = (studentName && studentName.trim()) || 'Học sinh';
        const myScore = (quizProgress && quizProgress.score !== undefined) ? quizProgress.score : (practiceScore || 0);
        const myTime = (quizProgress && quizProgress.timeElapsed) ? quizProgress.timeElapsed : (startTime > 0 ? Math.floor((Date.now() - startTime) / 1000) : 45);
        const myTotalQ = (quizProgress && quizProgress.totalQuestions) || (Array.isArray(currentData) ? currentData.length : 0);

        // Hàm lọc mỗi thí sinh chỉ xuất hiện đúng 1 lần với điểm số cao nhất
        function deduplicateLeaderboardItems(items) {
            if (!Array.isArray(items)) return [];
            const sorted = items.toSorted((a, b) => {
                const sDiff = (Number(b.score) || 0) - (Number(a.score) || 0);
                if (sDiff !== 0) return sDiff;
                return (Number(a.time_elapsed) || 0) - (Number(b.time_elapsed) || 0);
            });
            const distinct = [];
            const seen = new Set();
            for (const item of sorted) {
                const idKey = (item.student_id && String(item.student_id).trim()) || '';
                const nameKey = (item.student_name && String(item.student_name).trim().toLowerCase()) || 'ẩn danh';
                const sbdKey = (item.sbd && String(item.sbd).trim().toLowerCase()) || '';
                const clsKey = (item.class_name && String(item.class_name).trim().toLowerCase()) || '';
                let key = '';
                if (idKey) {
                    key = `id:${idKey}`;
                } else if (sbdKey) {
                    key = `sbd:${sbdKey}::${nameKey}`;
                } else if (clsKey && nameKey !== 'ẩn danh') {
                    key = `class:${clsKey}::${nameKey}`;
                } else if (nameKey !== 'ẩn danh' && nameKey !== 'thí sinh' && nameKey !== 'học sinh') {
                    key = `name:${nameKey}`;
                } else {
                    key = `anon:${item.id || item.session_id || Math.random()}`;
                }
                if (!seen.has(key)) {
                    seen.add(key);
                    distinct.push(item);
                }
            }
            return distinct;
        }

        const hasCompleted = (quizProgress && quizProgress.completed) || (myScore > 0 && startTime > 0);
        if (hasCompleted) {
            listData.push({
                student_name: currentStudent,
                student_id: (typeof currentUser !== 'undefined' && currentUser && currentUser.id) ? currentUser.id : '',
                class_name: (quizProgress && quizProgress.studentClass) || '',
                school_name: (quizProgress && quizProgress.studentSchool) || '',
                sbd: (quizProgress && quizProgress.studentSbd) || '',
                score: myScore,
                max_score: (quizProgress && quizProgress.maxScore) || null,
                total_questions: myTotalQ,
                time_elapsed: myTime
            });
        }

        // Lọc đảm bảo mỗi thí sinh chỉ xuất hiện đúng 1 lần điểm cao nhất và lấy Top 5
        listData = deduplicateLeaderboardItems(listData).slice(0, 5);

        // Cập nhật số lượng thí sinh
        if (badgeEl) {
            badgeEl.innerText = listData.length > 0 ? `Top ${listData.length} xuất sắc nhất` : 'Chưa có lượt thi';
        }
        if (tabLbBadge) {
            tabLbBadge.innerText = listData.length > 0 ? `Top ${listData.length}` : 'Top 5';
        }

        // Xử lý khi chưa có dữ liệu thí sinh nào (Empty State)
        if (listData.length === 0) {
            if (podiumEl) podiumEl.style.display = 'none';
            lbList.innerHTML = `
                <div style="text-align: center; padding: 40px 16px; color: #64748b; background: #f8fafc; border: 1px dashed #cbd5e1; border-radius: 12px; margin-top: 10px;">
                    <div style="font-size: 2.6rem; margin-bottom: 8px;">🏆</div>
                    <div style="font-size: 1.05rem; font-weight: 700; color: #334155; margin-bottom: 6px;">Chưa có lượt thi nào trên bảng xếp hạng</div>
                    <p style="font-size: 0.9rem; color: #64748b; margin: 0;">Hãy là người đầu tiên làm bài và ghi tên tại vị trí quán quân!</p>
                </div>
            `;
            return;
        }

        // Render Podium Top 1-3
        if (podiumEl) {
            if (listData.length >= 2) {
                podiumEl.style.display = 'flex';
                const rank1 = listData[0];
                const rank2 = listData[1];
                const rank3 = listData.length >= 3 ? listData[2] : null;

                const getLBScore = (item) => {
                    return computeScaledScore10(item.score, item, currentData.length).toFixed(1) + 'đ';
                };

                let podiumHtml = `
                    <div class="azota-podium-slot rank-2">
                        <div class="azota-podium-avatar">🥈</div>
                        <div class="azota-podium-name" title="${escapeHtml(rank2.student_name)}">${escapeHtml(rank2.student_name)}</div>
                        <div class="azota-podium-score">${getLBScore(rank2)}</div>
                        <div class="azota-podium-time">${formatTime(rank2.time_elapsed)}</div>
                        <div class="azota-podium-bar">2</div>
                    </div>
                    <div class="azota-podium-slot rank-1">
                        <div class="azota-podium-avatar"><span class="azota-podium-crown">👑</span>🥇</div>
                        <div class="azota-podium-name" title="${escapeHtml(rank1.student_name)}">${escapeHtml(rank1.student_name)}</div>
                        <div class="azota-podium-score">${getLBScore(rank1)}</div>
                        <div class="azota-podium-time">${formatTime(rank1.time_elapsed)}</div>
                        <div class="azota-podium-bar">1</div>
                    </div>
                `;
                if (rank3) {
                    podiumHtml += `
                        <div class="azota-podium-slot rank-3">
                            <div class="azota-podium-avatar">🥉</div>
                            <div class="azota-podium-name" title="${escapeHtml(rank3.student_name)}">${escapeHtml(rank3.student_name)}</div>
                            <div class="azota-podium-score">${getLBScore(rank3)}</div>
                            <div class="azota-podium-time">${formatTime(rank3.time_elapsed)}</div>
                            <div class="azota-podium-bar">3</div>
                        </div>
                    `;
                }
                podiumEl.innerHTML = podiumHtml;
            } else if (listData.length === 1) {
                podiumEl.style.display = 'flex';
                const rank1 = listData[0];
                const getLBScore = (item) => {
                    return computeScaledScore10(item.score, item, currentData.length).toFixed(1) + 'đ';
                };
                podiumEl.innerHTML = `
                    <div class="azota-podium-slot rank-1" style="margin: 0 auto; min-width: 180px;">
                        <div class="azota-podium-avatar"><span class="azota-podium-crown">👑</span>🥇</div>
                        <div class="azota-podium-name" title="${escapeHtml(rank1.student_name)}">${escapeHtml(rank1.student_name)}</div>
                        <div class="azota-podium-score">${getLBScore(rank1)}</div>
                        <div class="azota-podium-time" title="${formatTime(rank1.time_elapsed)}">${formatTimeCompact(rank1.time_elapsed)}</div>
                        <div class="azota-podium-bar">Quán quân</div>
                    </div>
                `;
            } else {
                podiumEl.style.display = 'none';
            }
        }

        // Render Bảng danh sách thí sinh
        let tableHtml = `
            <div class="azota-lb-table-wrap">
                <table class="azota-lb-table">
                    <thead>
                        <tr>
                            <th class="col-rank" style="text-align: center;">Hạng</th>
                            <th class="col-name">Thí sinh</th>
                            <th class="col-score" style="text-align: center;">Điểm số</th>
                            <th class="col-time" style="text-align: right;">Thời gian</th>
                        </tr>
                    </thead>
                    <tbody>
        `;

        listData.forEach((item, index) => {
            let rank = index + 1;
            let medal = rank === 1 ? '🥇' : rank === 2 ? '🥈' : rank === 3 ? '🥉' : rank;
            let isMe = Boolean(currentStudent && item.student_name.trim().toLowerCase() === currentStudent.trim().toLowerCase());
            
            let itemMaxScore = resolveMaxScoreForItem(item, currentData.length);
            let scaledScoreItem = computeScaledScore10(item.score, itemMaxScore, currentData.length).toFixed(1);
            
            tableHtml += `
                <tr class="${isMe ? 'is-current-user' : ''}">
                    <td class="col-rank" style="text-align: center;">
                        <span class="azota-lb-rank-badge ${rank <= 3 ? 'top' : ''}">${medal}</span>
                    </td>
                    <td class="col-name">
                        <span class="lb-student-name">${escapeHtml(item.student_name)}</span>
                        ${item.sbd ? `<span style="font-family: monospace; font-size: 0.72rem; font-weight: 700; background: #f1f5f9; color: #0f172a; padding: 1px 6px; border-radius: 4px; border: 1px solid #cbd5e1; margin-left: 4px;">SBD: ${escapeHtml(item.sbd)}</span>` : ''}
                        ${item.class_name ? `<span style="font-size: 0.72rem; font-weight: 700; background: #eff6ff; color: #1d4ed8; padding: 1px 6px; border-radius: 4px; margin-left: 4px;">Lớp: ${escapeHtml(item.class_name)}</span>` : ''}
                        ${item.school_name ? `<span style="font-size: 0.72rem; color: #64748b; margin-left: 4px;" title="${escapeHtml(item.school_name)}">(${escapeHtml(item.school_name)})</span>` : ''}
                        ${isMe ? '<span class="azota-lb-you-tag">Bạn</span>' : ''}
                    </td>
                    <td class="col-score" style="text-align: center;">
                        <span class="lb-score-main">${item.score}</span>
                        <span class="lb-score-sub">/${itemMaxScore} (${scaledScoreItem}đ)</span>
                    </td>
                    <td class="col-time" style="text-align: right;">
                        <span class="lb-time-text" title="${formatTime(item.time_elapsed)}">
                            <i class="ri-time-line"></i> ${formatTimeCompact(item.time_elapsed)}
                        </span>
                    </td>
                </tr>
            `;
        });

        tableHtml += `</tbody></table></div>`;
        lbList.innerHTML = tableHtml;
    } catch(err) {
        console.warn("Lỗi tải bảng xếp hạng:", err);
    }
}

// --- HÀM RENDER TOÀN BỘ KẾT QUẢ, ĐÁP ÁN, LỜI GIẢI VÀ GIA SƯ AI SAU KHI NỘP BÀI ---
function renderSubmissionReview(score, totalQues, totalTimeElapsed, userAnswers, resultsList, verifiedMaxScore = null) {
    // 1. Tạo Map kết quả từ Backend nếu có
    const resultsMap = {};
    if (Array.isArray(resultsList)) {
        resultsList.forEach(item => {
            resultsMap[item.question_index] = item;
        });
    }

    let correctCount = 0;
    let wrongCount = 0;
    let skippedCount = 0;

    // Đánh giá chi tiết từng câu hỏi trong đề
    const evaluatedQuestions = currentData.map((q, qIndex) => {
        const qType = getRealQuestionType(q);
        const origIdx = (q._originalIndex !== undefined) ? q._originalIndex : qIndex;
        const serverItem = resultsMap[origIdx];
        let userAnswer = userAnswers[qIndex];
        let correctAnswer = (serverItem && serverItem.correct_answer !== undefined && serverItem.correct_answer !== null && serverItem.correct_answer !== '') 
            ? serverItem.correct_answer 
            : q.correct_answer;
        let explain = (serverItem && serverItem.explain) ? serverItem.explain : (q.explain || '');

        // Đồng bộ ngược lại vào q trong currentData để các hàm khác (MathJax, re-render, review) đều có đủ data
        if (serverItem) {
            if (serverItem.correct_answer !== undefined && !q.correct_answer) {
                q.correct_answer = serverItem.correct_answer;
            }
            if (serverItem.explain && !q.explain) {
                q.explain = serverItem.explain;
            }
        }
        
        let status = 'wrong'; // 'correct', 'wrong', 'skipped', 'essay_pending'
        let earnedScore = 0;
        let maxPoints = 1.0;

        if (serverItem) {
            earnedScore = serverItem.earned !== undefined ? Number(serverItem.earned) : (serverItem.is_correct ? 1.0 : 0.0);
            if (serverItem.max_points !== undefined && serverItem.max_points !== null) {
                maxPoints = Number(serverItem.max_points);
            } else if (q.points !== undefined && q.points !== null && !isNaN(Number(q.points))) {
                maxPoints = Number(q.points);
            }
            
            if (qType === 'true_false') {
                if (userAnswer === null || userAnswer === undefined || userAnswer === '' || (typeof userAnswer === 'object' && Object.keys(userAnswer).length === 0)) {
                    status = 'skipped';
                } else if (serverItem.is_correct || (earnedScore >= maxPoints && maxPoints > 0)) {
                    status = 'correct';
                } else {
                    status = 'wrong';
                }
            } else {
                if (serverItem.is_correct) {
                    status = 'correct';
                } else if (qType === 'essay') {
                    if (userAnswer === null || userAnswer === undefined || userAnswer === '') {
                        status = 'skipped';
                    } else {
                        status = 'essay_pending';
                    }
                } else if (userAnswer === null || userAnswer === undefined || userAnswer === '' || (typeof userAnswer === 'object' && Object.keys(userAnswer).length === 0)) {
                    status = 'skipped';
                } else {
                    status = 'wrong';
                }
            }
        } else {
            // Tự chấm điểm phía client fallback
            const qPt = (q.points !== undefined && q.points !== null && !isNaN(Number(q.points))) ? Number(q.points) : 1.0;
            maxPoints = qPt;

            if (qType === 'true_false') {
                const correctMap = (typeof correctAnswer === 'object' && correctAnswer) ? correctAnswer : {};
                const userMap = (typeof userAnswer === 'object' && userAnswer) ? userAnswer : {};
                const keys = Object.keys(correctMap).length > 0 ? Object.keys(correctMap) : ['a', 'b', 'c', 'd'];
                const totalOpts = keys.length || 4;
                let matchCount = 0;
                let userAnswersGiven = 0;
                keys.forEach(char => {
                    const uBool = toBoolTF(userMap[char]);
                    const cBool = toBoolTF(correctMap[char]);
                    if (uBool !== null) {
                        userAnswersGiven++;
                        if (cBool !== null && uBool === cBool) matchCount++;
                    }
                });
                const scale = [0.0, 0.1, 0.25, 0.5, 1.0];
                const rawRatio = (totalOpts === 4)
                    ? (scale[matchCount] !== undefined ? scale[matchCount] : 0.0)
                    : (totalOpts > 0 ? matchCount / totalOpts : 0.0);
                earnedScore = Math.round(rawRatio * qPt * 1000) / 1000;
                if (userAnswersGiven === 0) status = 'skipped';
                else if (matchCount === totalOpts) status = 'correct';
                else status = 'wrong';
            } else if (qType === 'short_answer') {
                let uStr = String(userAnswer || '').trim();
                let cStr = String(correctAnswer || '').trim();
                if (!uStr) {
                    status = 'skipped';
                } else if (evaluateShortAnswerJS(uStr, cStr)) {
                    status = 'correct';
                    earnedScore = qPt;
                } else {
                    status = 'wrong';
                }
            } else if (qType === 'essay') {
                let uStr = String(userAnswer || '').trim();
                if (!uStr) {
                    status = 'skipped';
                } else {
                    status = 'essay_pending';
                    earnedScore = 0.0;
                }
            } else {
                // MCQ 4 lựa chọn: Chuẩn hóa so khớp đáp án
                if (userAnswer === null || userAnswer === undefined || userAnswer === '') {
                    status = 'skipped';
                } else {
                    let oIndex = 0;
                    if (q.options && q.options.length > 0) {
                        oIndex = q.options.indexOf(userAnswer);
                        if (oIndex === -1) oIndex = 0;
                    }
                    if (matchOptionToTarget(userAnswer, oIndex, correctAnswer)) {
                        status = 'correct';
                        earnedScore = qPt;
                    } else {
                        status = 'wrong';
                    }
                }
            }
        }

        if (status === 'correct') correctCount++;
        else if (status === 'skipped') skippedCount++;
        else if (status === 'essay_pending') {
            // Tự luận chờ chấm
        }
        else wrongCount++;

        return {
            q,
            qIndex,
            qType,
            userAnswer,
            correctAnswer,
            explain,
            status,
            earnedScore,
            maxPoints,
            serverItem
        };
    });

    let totalMaxScore = 0;
    if (verifiedMaxScore !== null && verifiedMaxScore !== undefined && Number(verifiedMaxScore) > 0) {
        totalMaxScore = Number(verifiedMaxScore);
    } else {
        evaluatedQuestions.forEach(item => {
            totalMaxScore += item.maxPoints;
        });
        totalMaxScore = Math.round(totalMaxScore * 100) / 100;
        if (Math.abs(totalMaxScore - 10.0) <= 0.08) totalMaxScore = 10.0;
    }
    if (totalMaxScore <= 0) totalMaxScore = totalQues;

    let scaledScore = "0.0";
    if (totalMaxScore > 0) {
        scaledScore = ((score / totalMaxScore) * 10).toFixed(1);
        if (Number(scaledScore) > 10) scaledScore = "10.0";
    }

    // Phân tích kết quả theo từng phần cấu trúc đề GDPT 2018 và câu phân vân
    let mcqTotal = 0, mcqCorrect = 0;
    let tfTotal = 0, tfCorrect = 0;
    let saTotal = 0, saCorrect = 0;
    let essayTotal = 0, essaySubmitted = 0;
    let flaggedTotal = 0, flaggedCorrect = 0;
    let reviewPaletteHtml = '';

    evaluatedQuestions.forEach((item) => {
        const { qIndex, qType, status } = item;
        const isFlag = !!flaggedQuestions[qIndex];
        const isCorrect = (status === 'correct');
        if (isFlag) {
            flaggedTotal++;
            if (isCorrect) flaggedCorrect++;
        }

        if (qType === 'true_false') {
            tfTotal++;
            if (isCorrect) tfCorrect++;
        } else if (qType === 'short_answer') {
            saTotal++;
            if (isCorrect) saCorrect++;
        } else if (qType === 'essay') {
            essayTotal++;
            if (status === 'essay_pending') essaySubmitted++;
        } else {
            mcqTotal++;
            if (isCorrect) mcqCorrect++;
        }

        reviewPaletteHtml += `
            <button type="button" class="azota-review-num ${status} ${isFlag ? 'flagged' : ''}" onclick="scrollToReviewQuestion(${qIndex})" title="Câu ${qIndex + 1}: ${status === 'correct' ? 'Đúng' : (status === 'wrong' ? 'Sai' : 'Chưa làm')}${isFlag ? ' (Đã phân vân)' : ''}">
                ${qIndex + 1}
            </button>
        `;
    });

    // 2. Render Score Board
    const st = window.currentQuizSettings || {};
    const maxAttemptsLimit = getMaxAttemptsLimit();
    const attemptsUsedCount = getCompletedAttemptsCount();
    const canRetryExam = (maxAttemptsLimit <= 0) || (attemptsUsedCount < maxAttemptsLimit);
    const remainingAttemptsCount = maxAttemptsLimit > 0 ? Math.max(0, maxAttemptsLimit - attemptsUsedCount) : 0;
    let hideScore = (st.show_score === 'never');
    if (st.show_score === 'after_closed' && st.end_time && Date.now() < new Date(st.end_time).getTime()) {
        hideScore = true;
    }
    let hideAnswers = false;
    if (st.show_answers === 'never') {
        hideAnswers = true;
    } else if ((st.show_answers === 'after_closed' || st.show_answers === 'after_all') && st.end_time && Date.now() < new Date(st.end_time).getTime()) {
        hideAnswers = true;
    }
    const hideLeaderboard = (st.leaderboard === false);

    const scoreBoard = document.getElementById('score-board');
    scoreBoard.style.display = 'block';
    scoreBoard.innerHTML = `
        <div class="azota-result-card">
            ${hideScore ? `
                <div style="width: 76px; height: 76px; border-radius: 50%; background: #eff6ff; color: #2563eb; display: flex; align-items: center; justify-content: center; font-size: 2.4rem; margin: 0 auto 14px auto; border: 2.5px solid #bfdbfe;">
                    <i class="ri-checkbox-circle-fill"></i>
                </div>
                <h2 class="azota-result-title">Nộp bài thi thành công!</h2>
                <p class="azota-result-subtitle" style="margin-bottom: 14px;">
                    ${st.show_score === 'after_closed' 
                        ? `Điểm số bài thi sẽ được công bố sau khi kết thúc đợt thi${st.end_time ? ' (' + new Date(st.end_time).toLocaleString('vi-VN') + ')' : ''} theo quy chế của giáo viên.`
                        : 'Điểm số bài thi được giáo viên bảo mật theo quy chế thi.'}
                </p>
            ` : `
                <div class="azota-score-circle">
                    <span class="big-num">${scaledScore}</span>
                    <span class="scale">Điểm / 10</span>
                </div>
                <h2 class="azota-result-title">
                    ${score >= totalMaxScore * 0.8 ? '🎉 Kết quả xuất sắc!' : (score >= totalMaxScore * 0.5 ? '👏 Bạn đã hoàn thành bài thi!' : '💪 Cần cố gắng thêm lần sau!')}
                </h2>
                <p class="azota-result-subtitle">
                    Bạn đạt <b>${Math.round(score * 100) / 100}</b> trên tổng số <b>${totalMaxScore}</b> điểm của đề thi.
                </p>
            `}

            <!-- Thẻ thông tin thí sinh nộp bài -->
            <div style="background: #f8fafc; border: 1.5px solid #e2e8f0; border-radius: 12px; padding: 12px 18px; margin: 12px auto 16px auto; max-width: 520px; text-align: left; font-size: 0.88rem;">
                <div style="font-weight: 700; color: #1e40af; margin-bottom: 6px; display: flex; align-items: center; gap: 6px;">
                    <i class="ri-id-card-line" style="color: #2563eb; font-size: 1.1rem;"></i> Thông tin thí sinh:
                </div>
                <div style="display: flex; flex-wrap: wrap; gap: 10px 18px; color: #334155;">
                    <span>Họ và tên: <b style="color: #0f172a;">${escapeHtml(studentName || 'Học sinh')}</b></span>
                    ${(quizProgress && quizProgress.studentSbd) ? `<span>SBD: <b style="font-family: monospace; color: #0f172a;">${escapeHtml(quizProgress.studentSbd)}</b></span>` : ''}
                    ${(quizProgress && quizProgress.studentClass) ? `<span>Lớp: <b style="color: #1d4ed8;">${escapeHtml(quizProgress.studentClass)}</b></span>` : ''}
                    ${(quizProgress && quizProgress.studentSchool) ? `<span>Trường: <b style="color: #475569;">${escapeHtml(quizProgress.studentSchool)}</b></span>` : ''}
                </div>
            </div>

            ${(window.examTabSwitchCount > 0 || (quizProgress && quizProgress.tabSwitchCount > 0)) ? `
                <div style="display:inline-flex; align-items:center; gap:6px; margin: 4px auto 14px; padding:6px 14px; border-radius:8px; background:#fff1f2; border:1px solid #fecaca; color:#be123c; font-size:0.88rem; font-weight:700;">
                    <i class="ri-alarm-warning-fill"></i> Ghi nhận rời tab / chuyển màn hình: ${window.examTabSwitchCount || quizProgress.tabSwitchCount} lần
                </div>
            ` : ''}

            ${!hideScore ? `
            <div class="azota-result-grid">
                <div class="azota-res-tile green">
                    <div class="val">${correctCount}</div>
                    <div class="desc"><i class="ri-checkbox-circle-line"></i> Số câu đúng</div>
                </div>
                <div class="azota-res-tile red">
                    <div class="val">${wrongCount}</div>
                    <div class="desc"><i class="ri-close-circle-line"></i> Số câu sai</div>
                </div>
                <div class="azota-res-tile gray">
                    <div class="val">${skippedCount}</div>
                    <div class="desc"><i class="ri-question-line"></i> Chưa làm</div>
                </div>
                <div class="azota-res-tile blue tile-time">
                    <div class="val" title="${formatTime(totalTimeElapsed)}">${formatTimeCompact(totalTimeElapsed)}</div>
                    <div class="desc"><i class="ri-time-line"></i> Thời gian</div>
                </div>
            </div>

            <!-- Thống kê tỷ lệ hoàn thành theo từng phần cấu trúc đề GDPT 2018 -->
            <div class="azota-res-breakdown">
                ${mcqTotal > 0 ? `
                    <div class="azota-res-breakdown-card">
                        <div class="part-name"><i class="ri-list-check-2"></i> Phần I: Trắc nghiệm</div>
                        <div class="part-stat">${mcqCorrect} / ${mcqTotal} câu</div>
                        <div class="part-rate">Đạt ${Math.round((mcqCorrect / mcqTotal) * 100)}%</div>
                    </div>` : ''}
                ${tfTotal > 0 ? `
                    <div class="azota-res-breakdown-card">
                        <div class="part-name"><i class="ri-checkbox-multiple-line"></i> Phần II: Đúng / sai</div>
                        <div class="part-stat">${tfCorrect} / ${tfTotal} câu</div>
                        <div class="part-rate">Đạt ${Math.round((tfCorrect / tfTotal) * 100)}%</div>
                    </div>` : ''}
                ${saTotal > 0 ? `
                    <div class="azota-res-breakdown-card">
                        <div class="part-name"><i class="ri-edit-line"></i> Phần III: Trả lời ngắn</div>
                        <div class="part-stat">${saCorrect} / ${saTotal} câu</div>
                        <div class="part-rate">Đạt ${Math.round((saCorrect / saTotal) * 100)}%</div>
                    </div>` : ''}
                ${essayTotal > 0 ? `
                    <div class="azota-res-breakdown-card">
                        <div class="part-name"><i class="ri-file-text-line"></i> Phần IV: Tự luận</div>
                        <div class="part-stat">${essaySubmitted} / ${essayTotal} câu đã nộp</div>
                        <div class="part-rate" style="color: #7e22ce;">Đang chờ chấm</div>
                    </div>` : ''}
            </div>
            ` : `
            <div class="azota-result-grid" style="grid-template-columns: repeat(2, 1fr);">
                <div class="azota-res-tile gray">
                    <div class="val">${totalQues}</div>
                    <div class="desc"><i class="ri-hashtag"></i> Tổng số câu</div>
                </div>
                <div class="azota-res-tile blue tile-time">
                    <div class="val" title="${formatTime(totalTimeElapsed)}">${formatTimeCompact(totalTimeElapsed)}</div>
                    <div class="desc"><i class="ri-time-line"></i> Thời gian làm bài</div>
                </div>
            </div>
            `}

            ${flaggedTotal > 0 && !hideScore ? `
                <div style="background: #fffbeb; border: 1px solid #fde68a; border-radius: 10px; padding: 10px 14px; font-size: 0.88rem; color: #92400e; margin: 12px 0; display: flex; align-items: center; gap: 8px; text-align: left;">
                    <i class="ri-flag-fill" style="color: #d97706; font-size: 1.15rem; flex-shrink: 0;"></i>
                    <span>Bạn đã đánh dấu phân vân <b>${flaggedTotal}</b> câu, trong đó làm đúng <b>${flaggedCorrect}/${flaggedTotal}</b> câu (${Math.round((flaggedCorrect / flaggedTotal) * 100)}%).</span>
                </div>` : ''}

            <!-- Bản đồ câu hỏi tương tác (Interactive Question Palette) -->
            ${!hideAnswers ? `
            <div style="margin: 14px 0 18px 0; text-align: left;">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px;">
                    <span style="font-size: 0.88rem; font-weight: 700; color: #475569;"><i class="ri-grid-line"></i> Bản đồ câu hỏi (nhấn để cuộn nhanh):</span>
                    <span style="font-size: 0.78rem; color: #64748b;">🟢 Đúng &bull; 🔴 Sai &bull; ⚪ Chưa làm</span>
                </div>
                <div class="azota-review-palette">
                    ${reviewPaletteHtml}
                </div>
            </div>
            ` : ''}

            <!-- Các nút hành động chính -->
            <div class="result-action-btns">
                ${maxAttemptsLimit > 0 ? `
                <div style="background: ${canRetryExam ? '#eff6ff' : '#fffbeb'}; border: 1px solid ${canRetryExam ? '#bfdbfe' : '#fde68a'}; border-radius: 10px; padding: 10px 14px; margin-bottom: 12px; font-size: 0.88rem; color: ${canRetryExam ? '#1e40af' : '#92400e'}; line-height: 1.5; text-align: left;">
                    <i class="${canRetryExam ? 'ri-history-line' : 'ri-alert-line'}"></i>
                    ${canRetryExam
                        ? `Đã hoàn thành <b>${attemptsUsedCount}/${maxAttemptsLimit}</b> lượt làm bài (còn <b>${remainingAttemptsCount}</b> lượt).`
                        : `Bạn đã sử dụng hết <b>${attemptsUsedCount}/${maxAttemptsLimit}</b> lượt làm bài cho phép.`}
                </div>
                ` : ''}
                ${!hideAnswers ? `
                <button type="button" class="btn-primary result-btn-primary" onclick="switchResultView('review')">
                    <i class="ri-file-list-3-line"></i> <span>Xem chi tiết đáp án & lời giải</span>
                </button>
                ` : `
                <div style="background: #f8fafc; border: 1px dashed #cbd5e1; border-radius: 10px; padding: 12px 16px; margin-bottom: 12px; font-size: 0.88rem; color: #64748b; line-height: 1.5;">
                    <i class="ri-shield-keyhole-line" style="color: #2563eb;"></i> ${st.show_answers === 'after_all' ? `Đáp án và lời giải sẽ mở sau khi ca thi kết thúc${st.end_time ? ' (' + new Date(st.end_time).toLocaleString('vi-VN') + ')' : ''}.` : 'Đáp án và lời giải chi tiết được giáo viên bảo mật theo quy chế thi.'}
                </div>
                `}
                <div class="result-btn-row">
                    ${!hideLeaderboard ? `
                    <button type="button" class="btn-outline result-btn-lb" onclick="switchResultView('leaderboard')">
                        <i class="ri-trophy-fill"></i> <span>Bảng xếp hạng</span>
                    </button>
                    ` : ''}
                    ${canRetryExam ? `
                    <button type="button" class="btn-outline result-btn-retry" onclick="${currentMode === 'practice' ? 'restartPractice()' : 'restartExam()'}">
                        <i class="ri-refresh-line"></i> <span>${maxAttemptsLimit > 0 ? `Làm lại đề (còn ${remainingAttemptsCount} lượt)` : 'Làm lại đề'}</span>
                    </button>
                    ` : `
                    <button type="button" class="btn-outline result-btn-retry" disabled style="opacity: 0.55; cursor: not-allowed;" title="Bạn đã hết số lượt làm bài cho phép">
                        <i class="ri-forbid-line"></i> <span>Đã hết lượt làm bài (${attemptsUsedCount}/${maxAttemptsLimit})</span>
                    </button>
                    `}
                </div>
                <button type="button" class="btn-outline result-btn-exit" onclick="exitMinimalMode()">
                    <i class="ri-logout-box-r-line"></i> <span>Thoát phòng thi</span>
                </button>
            </div>
        </div>
    `;

    // Render BỘ LỌC CÂU HỎI vào reviewFilterBarContainer (nằm ngay dưới tabs)
    const filterContainer = document.getElementById('reviewFilterBarContainer');
    if (filterContainer) {
        filterContainer.style.display = hideAnswers ? 'none' : 'block';
        filterContainer.innerHTML = `
            <div class="azota-review-filter-bar">
                <span class="filter-title"><i class="ri-filter-3-line"></i> Lọc:</span>
                <button type="button" class="azota-filter-tab active" data-filter="all" onclick="filterReviewQuestions('all')">
                    Tất cả <span class="tab-count">${totalQues}</span>
                </button>
                <button type="button" class="azota-filter-tab tab-wrong" data-filter="wrong" onclick="filterReviewQuestions('wrong')">
                    <i class="ri-close-circle-fill" style="color: #ef4444;"></i> Câu sai <span class="tab-count">${wrongCount}</span>
                </button>
                <button type="button" class="azota-filter-tab tab-correct" data-filter="correct" onclick="filterReviewQuestions('correct')">
                    <i class="ri-checkbox-circle-fill" style="color: #10b981;"></i> Câu đúng <span class="tab-count">${correctCount}</span>
                </button>
                <button type="button" class="azota-filter-tab tab-skipped" data-filter="skipped" onclick="filterReviewQuestions('skipped')">
                    <i class="ri-question-fill" style="color: #f59e0b;"></i> Chưa làm <span class="tab-count">${skippedCount}</span>
                </button>
            </div>
        `;
    }

    // Cập nhật tab số lượng câu hỏi
    const tabReviewCount = document.getElementById('tabReviewCount');
    if (tabReviewCount) tabReviewCount.innerText = `${totalQues} câu`;
    const tabNav = document.getElementById('resultNavTabs');
    if (tabNav) tabNav.style.display = hideAnswers ? 'none' : 'flex';
    const tabLb = document.getElementById('tabBtnLeaderboard');
    if (tabLb) tabLb.style.display = hideLeaderboard ? 'none' : 'inline-flex';

    // 3. Render TOÀN BỘ CÂU HỎI VÀO #quiz-container (Từ câu 1 đến câu N)
    const container = document.getElementById('quiz-container');
    container.replaceChildren();

    evaluatedQuestions.forEach((item) => {
        const { q, qIndex, qType, userAnswer, correctAnswer, explain, status, earnedScore, maxPoints, serverItem } = item;
        const card = document.createElement('div');
        card.className = `review-question-card status-${status}`;
        card.id = `review_q_${qIndex}`;
        card.dataset.resultStatus = status;

        let groupTitleHtml = q.group_title ? `<div style="background: #fef9c3; padding: 8px 12px; border-radius: 8px; margin-bottom: 12px; font-size: 0.9rem; font-weight: 600; color: #854d0e;">${formatRichContent(q.group_title)}</div>` : '';

        let typeBadge = '';
        if (qType === 'true_false') {
            typeBadge = '<span style="background: #e0f2fe; color: #0369a1; padding: 3px 8px; border-radius: 6px; font-size: 0.78rem; font-weight: 700; border: 1px solid #bae6fd;">Đúng / sai</span>';
        } else if (qType === 'short_answer') {
            typeBadge = '<span style="background: #fef3c7; color: #92400e; padding: 3px 8px; border-radius: 6px; font-size: 0.78rem; font-weight: 700; border: 1px solid #fde68a;">Trả lời ngắn</span>';
        } else if (qType === 'essay') {
            typeBadge = '<span style="background: #f3e8ff; color: #7e22ce; padding: 3px 8px; border-radius: 6px; font-size: 0.78rem; font-weight: 700; border: 1px solid #d8b4fe;">Tự luận</span>';
        } else {
            typeBadge = '<span style="background: #f1f5f9; color: #475569; padding: 3px 8px; border-radius: 6px; font-size: 0.78rem; font-weight: 700; border: 1px solid #e2e8f0;">Trắc nghiệm 4 lựa chọn</span>';
        }

        let statusBadge = '';
        const earnedDisplay = Math.round(earnedScore * 100) / 100;
        const maxPtDisplay = Math.round(maxPoints * 100) / 100;
        if (hideScore) {
            if (status === 'skipped') {
                statusBadge = `<span class="review-status-badge skipped"><i class="ri-question-fill"></i> Chưa làm</span>`;
            } else if (status === 'essay_pending') {
                statusBadge = `<span class="review-status-badge" style="background:#f3e8ff; color:#7e22ce;"><i class="ri-file-text-line"></i> Chờ chấm</span>`;
            } else {
                statusBadge = `<span class="review-status-badge" style="background:#e0f2fe; color:#0369a1;"><i class="ri-check-line"></i> Đã làm</span>`;
            }
        } else {
            if (status === 'correct') {
                statusBadge = `<span class="review-status-badge correct"><i class="ri-checkbox-circle-fill"></i> Đúng (+${earnedDisplay}/${maxPtDisplay}đ)</span>`;
            } else if (status === 'essay_pending') {
                statusBadge = `<span class="review-status-badge" style="background:#f3e8ff; color:#7e22ce;"><i class="ri-file-text-line"></i> Tự luận (tối đa ${maxPtDisplay}đ - chờ chấm)</span>`;
            } else if (status === 'skipped') {
                statusBadge = `<span class="review-status-badge skipped"><i class="ri-question-fill"></i> Chưa trả lời (0/${maxPtDisplay}đ)</span>`;
            } else {
                statusBadge = `<span class="review-status-badge wrong"><i class="ri-close-circle-fill"></i> Sai (+${earnedDisplay}/${maxPtDisplay}đ)</span>`;
            }
        }

        // Tìm chữ cái đáp án đúng và lựa chọn của học sinh cho câu MCQ (hỗ trợ cả xáo trộn phương án)
        let correctCharDisplay = '';
        let userCharDisplay = '';
        let revCorrectIdx = -1;
        let revUserPickIdx = -1;

        if (qType === 'mcq') {
            const mcqRes = resolveMcqIndices(q, userAnswer, correctAnswer, serverItem, status);
            revCorrectIdx = mcqRes.revCorrectIdx;
            revUserPickIdx = mcqRes.revUserPickIdx;
            userCharDisplay = mcqRes.userCharDisplay;
            correctCharDisplay = mcqRes.correctCharDisplay;
        }

        // Tóm tắt kết quả nhanh trên mỗi câu hỏi
        let summaryBannerHtml = '';
        if (!hideAnswers && qType === 'mcq') {
            if (status === 'correct') {
                const displayChar = correctCharDisplay || userCharDisplay || '';
                summaryBannerHtml = `
                    <div class="review-quick-banner is-correct">
                        <i class="ri-checkbox-circle-fill" style="font-size: 1.15rem;"></i> 
                        <span>Chính xác! Bạn đã chọn đúng đáp án <b>${displayChar}</b></span>
                    </div>
                `;
            } else if (status === 'skipped') {
                const displayCorrect = correctCharDisplay || (typeof correctAnswer === 'string' && (correctAnswer.match(/^[A-F]/i) ? correctAnswer.match(/^[A-F]/i)[0].toUpperCase() : correctAnswer.replace(/<[^>]+>/g, '').trim())) || '';
                summaryBannerHtml = `
                    <div class="review-quick-banner is-skipped">
                        <i class="ri-question-fill" style="font-size: 1.15rem;"></i> 
                        <span>Chưa trả lời! Đáp án đúng là: <b class="highlight-correct">${displayCorrect}</b></span>
                    </div>
                `;
            } else {
                const displayCorrect = correctCharDisplay || (typeof correctAnswer === 'string' && (correctAnswer.match(/^[A-F]/i) ? correctAnswer.match(/^[A-F]/i)[0].toUpperCase() : correctAnswer.replace(/<[^>]+>/g, '').trim())) || '';
                summaryBannerHtml = `
                    <div class="review-quick-banner is-wrong">
                        <i class="ri-close-circle-fill" style="font-size: 1.15rem;"></i> 
                        <span>Lựa chọn của bạn: <b class="highlight-wrong">${userCharDisplay || '(Chưa chọn)'}</b> &nbsp;|&nbsp; Đáp án chính xác: <b class="highlight-correct">${displayCorrect}</b></span>
                    </div>
                `;
            }
        }

        let cleanQText = (q.question || '').replace(/^(?:(?:\[|\()?\s*(?:Câu|Bài|Question|Q)\s*\d+[\.\:\-\/\)]?\s*(?:\]|\))?|\d+[\.\:\)\/])\s*/i, '');
        let cardHtml = `
            ${groupTitleHtml}
            <div class="review-q-header">
                <div class="review-q-number">
                    <span>Câu ${qIndex + 1} / ${totalQues}</span>
                    ${typeBadge}
                </div>
                <div>${statusBadge}</div>
            </div>
            <div class="review-q-text">${formatRichContent(cleanQText)}</div>
            ${summaryBannerHtml}
        `;

        if (qType === 'true_false') {
            const correctMap = (typeof correctAnswer === 'object' && correctAnswer) ? correctAnswer : {};
            const userMap = (typeof userAnswer === 'object' && userAnswer) ? userAnswer : {};
            
            cardHtml += `<div class="review-tf-list">`;
            ['a', 'b', 'c', 'd'].forEach((char, oIndex) => {
                let optText = (q.options && q.options[oIndex]) ? q.options[oIndex].replace(/^[a-d][\.\:\)]\s*/i, '') : `Ý kiến ${char.toUpperCase()}`;
                let isCorrectVal = (correctMap[char] !== undefined) ? correctMap[char] : correctMap[String(oIndex)];
                let userVal = (userMap[char] !== undefined) ? userMap[char] : userMap[String(oIndex)];
                let isMatch = (userVal !== undefined && toBoolTF(userVal) === toBoolTF(isCorrectVal));
                let tfState = (userVal === undefined) ? 'is-skipped' : (isMatch ? 'is-correct' : 'is-wrong');
                
                if (hideAnswers) {
                    cardHtml += `
                        <div class="review-tf-item">
                            <div class="review-tf-text">
                                <b class="review-tf-char">${char})</b> <span>${formatRichContent(optText)}</span>
                            </div>
                            <div class="review-tf-badges">
                                <span class="review-tf-user-pick">
                                    Bạn chọn: <b>${userVal === undefined || toBoolTF(userVal) === null ? 'Chưa chọn' : (toBoolTF(userVal) === true ? 'Đúng' : 'Sai')}</b>
                                </span>
                            </div>
                        </div>
                    `;
                } else {
                    cardHtml += `
                        <div class="review-tf-item ${tfState}">
                            <div class="review-tf-text">
                                <b class="review-tf-char">${char})</b> <span>${formatRichContent(optText)}</span>
                            </div>
                            <div class="review-tf-badges">
                                <span class="review-tf-user-pick ${userVal === undefined || toBoolTF(userVal) === null ? 'skipped' : (isMatch ? 'correct' : 'wrong')}">
                                    Bạn chọn: <b>${userVal === undefined || toBoolTF(userVal) === null ? 'Chưa chọn' : (toBoolTF(userVal) === true ? 'Đúng' : 'Sai')}</b>
                                </span>
                                <span class="review-tf-correct-ans">
                                    Đáp án: <b>${toBoolTF(isCorrectVal) === true ? 'Đúng' : (toBoolTF(isCorrectVal) === false ? 'Sai' : 'Chưa có')}</b>
                                </span>
                                <span class="review-tf-icon">${userVal === undefined ? '⚠️' : (isMatch ? '✅' : '❌')}</span>
                            </div>
                        </div>
                    `;
                }
            });
            cardHtml += `</div>`;
        } else if (qType === 'short_answer') {
            const uStr = String(userAnswer || '').trim();
            const cStr = String(correctAnswer || '').trim();
            const isMatch = (status === 'correct');
            
            if (hideAnswers) {
                cardHtml += `
                    <div class="review-sa-box">
                        <div class="review-sa-row">
                            <span class="review-sa-label">Câu trả lời của bạn:</span> 
                            <span class="review-sa-val">${escapeHtml(uStr) || '(Chưa điền)'}</span>
                        </div>
                    </div>
                `;
            } else {
                cardHtml += `
                    <div class="review-sa-box ${isMatch ? 'is-correct' : (uStr ? 'is-wrong' : 'is-skipped')}">
                        <div class="review-sa-row">
                            <span class="review-sa-label">Câu trả lời của bạn:</span> 
                            <span class="review-sa-val ${isMatch ? 'correct' : (uStr ? 'wrong' : 'skipped')}">${escapeHtml(uStr) || '(Chưa điền)'}</span>
                            <span class="review-sa-icon">${isMatch ? '✅' : (uStr ? '❌' : '⚠️')}</span>
                        </div>
                        <div class="review-sa-row">
                            <span class="review-sa-label">Đáp án chính xác:</span> 
                            <span class="review-sa-val correct highlight">${escapeHtml(cStr)}</span>
                        </div>
                    </div>
                `;
            }
        } else if (qType === 'essay') {
            const uStr = String(userAnswer || '').trim();
            const cStr = String(correctAnswer || '').trim();
            
            if (hideAnswers) {
                cardHtml += `
                    <div style="background: #fdf4ff; border: 1.5px solid #f0abfc; padding: 12px 14px; border-radius: 8px; margin-top: 10px;">
                        <div style="font-size: 0.8rem; color: #86198f; font-weight: 700; margin-bottom: 6px;"><i class="ri-edit-2-line"></i> Bài làm của bạn:</div>
                        <div style="font-size: 0.95rem; color: #334155; line-height: 1.6; word-break: break-word;">${uStr ? formatRichContent(uStr) : '<i style="color: #94a3b8;">(Chưa làm)</i>'}</div>
                    </div>
                `;
            } else {
                cardHtml += `
                    <div style="display: flex; flex-direction: column; gap: 10px; margin-top: 10px;">
                        <div style="background: #fdf4ff; border: 1.5px solid #f0abfc; padding: 12px 14px; border-radius: 8px;">
                            <div style="font-size: 0.8rem; color: #86198f; font-weight: 700; margin-bottom: 6px;"><i class="ri-edit-2-line"></i> Bài làm của bạn:</div>
                            <div style="font-size: 0.95rem; color: #334155; line-height: 1.6; word-break: break-word;">${uStr ? formatRichContent(uStr) : '<i style="color: #94a3b8;">(Chưa làm)</i>'}</div>
                        </div>
                        ${cStr ? `
                        <div style="background: #f8fafc; border: 1.5px solid #cbd5e1; padding: 12px 14px; border-radius: 8px;">
                            <div style="font-size: 0.8rem; color: #475569; font-weight: 700; margin-bottom: 6px;"><i class="ri-book-open-line"></i> Hướng dẫn chấm / đáp án gợi ý:</div>
                            <div style="font-size: 0.92rem; color: #334155; line-height: 1.6; word-break: break-word;">${formatRichContent(cStr)}</div>
                        </div>` : ''}
                    </div>
                `;
            }
        } else {
            // MCQ 4 lựa chọn: Dùng trực tiếp revCorrectIdx và revUserPickIdx đã đồng bộ chính xác
            cardHtml += `<div class="review-opt-list">`;
            (q.options || []).forEach((opt, oIndex) => {
                let char = opt.match(/^[A-F]/i) ? opt.match(/^[A-F]/i)[0].toUpperCase() : String.fromCharCode(65 + oIndex);
                let isThisCorrect = (oIndex === revCorrectIdx);
                let isThisUserPick = (oIndex === revUserPickIdx);
                
                let optClass = 'review-opt-item';
                let tagHtml = '';
                
                if (hideAnswers) {
                    if (isThisUserPick) {
                        optClass += ' is-user-pick-neutral';
                        tagHtml = `<span class="review-opt-tag" style="background:#e0f2fe; color:#0369a1;"><i class="ri-check-line"></i> Bạn đã chọn</span>`;
                    }
                } else {
                    if (isThisCorrect && isThisUserPick) {
                        optClass += ' is-correct';
                        tagHtml = `<span class="review-opt-tag tag-correct"><i class="ri-check-double-line"></i> Bạn đã chọn đúng</span>`;
                    } else if (isThisCorrect) {
                        optClass += ' is-correct';
                        tagHtml = `<span class="review-opt-tag tag-correct"><i class="ri-check-line"></i> Đáp án đúng</span>`;
                    } else if (isThisUserPick) {
                        optClass += ' is-user-wrong';
                        tagHtml = `<span class="review-opt-tag tag-wrong"><i class="ri-close-line"></i> Bạn đã chọn</span>`;
                    }
                }

                cardHtml += `
                    <div class="${optClass}">
                        <div class="review-opt-badge">${char}</div>
                        <div class="review-opt-content">${formatRichContent(opt.replace(/^[A-F][\.\:\)]\s*/i, ''))}</div>
                        ${tagHtml}
                    </div>
                `;
            });
            cardHtml += `</div>`;
        }

        // Khung Lời giải chi tiết
        if (hideAnswers) {
            cardHtml += `
                <div style="margin-top: 10px; font-style: italic; color: #64748b; font-size: 0.86rem; background: #f8fafc; border: 1px dashed #cbd5e1; border-radius: 8px; padding: 10px 14px;">
                    <i class="ri-shield-keyhole-line" style="color: #2563eb;"></i> ${st.show_answers === 'after_all' ? `Đáp án và lời giải chi tiết sẽ mở sau khi ca thi kết thúc${st.end_time ? ' (' + new Date(st.end_time).toLocaleString('vi-VN') + ')' : ''}.` : 'Đáp án đúng và lời giải chi tiết được giáo viên bảo mật.'}
                </div>
            `;
        } else if (explain && explain.trim() !== '') {
            cardHtml += `
                <div class="review-explain-box">
                    <div class="review-explain-title"><i class="ri-lightbulb-fill"></i> Hướng dẫn giải chi tiết:</div>
                    <div class="review-explain-body">${formatRichContent(explain)}</div>
                </div>
            `;
        } else if (correctCharDisplay) {
            cardHtml += `
                <div class="review-explain-box fallback">
                    <div class="review-explain-title"><i class="ri-information-fill"></i> Thông tin đáp án:</div>
                    <div class="review-explain-body">Đáp án chính xác của câu hỏi này là: <b>${correctCharDisplay}</b></div>
                </div>
            `;
        }

        card.innerHTML = cardHtml;

        // Tích hợp Gia sư ảo AI WebLLM cho từng câu hỏi (nếu bật tính năng)
        if (window.ENABLE_WEBLLM && window.WebLLMTutor) {
            const aiBox = document.createElement('div');
            aiBox.className = 'webllm-feedback-container';
            card.appendChild(aiBox);
            
            const isMistake = (status !== 'correct');
            const explainBtn = window.WebLLMTutor.createExplainButton(() => {
                window.WebLLMTutor.renderExplainCard(aiBox, q, userAnswer, isMistake);
                explainBtn.style.display = 'none';
            }, isMistake);
            explainBtn.style.marginTop = '12px';
            card.appendChild(explainBtn);
        }

        container.appendChild(card);
    });

    renderMath(container);
}

// --- QUẢN LÝ MODAL XÁC NHẬN NỘP BÀI (IN-PAGE MODAL, KHÔNG THOÁT TOÀN MÀN HÌNH) ---
let _examSubmitCallback = null;

function showExamSubmitConfirmModal(options) {
    options = options || {};
    const modal = document.getElementById('examSubmitConfirmModal');
    if (!modal) return false;

    const titleEl = document.getElementById('examSubmitConfirmTitle');
    const subEl = modal.querySelector('.exam-submit-modal-sub');
    const container = document.getElementById('examSubmitStatsContainer');
    const promptEl = document.getElementById('examSubmitConfirmPromptText');
    const confirmBtn = document.getElementById('btnConfirmSubmitExamFinal');

    if (titleEl) {
        titleEl.textContent = options.title || "Xác nhận nộp bài thi";
    }

    if (subEl) {
        subEl.textContent = options.subtitle || "Vui lòng kiểm tra lại tiến độ làm bài trước khi nộp";
    }

    if (promptEl) {
        promptEl.textContent = options.prompt || "Bạn có chắc chắn muốn nộp bài và kết thúc lượt thi ngay bây giờ không?";
    }

    if (confirmBtn) {
        confirmBtn.innerHTML = options.confirmText || '<i class="ri-send-plane-fill"></i> Nộp bài ngay';
    }

    if (container) {
        container.replaceChildren();
        if (Array.isArray(options.items) && options.items.length > 0) {
            options.items.forEach(item => {
                const div = document.createElement('div');
                div.className = `exam-submit-stat-item ${item.type || 'info'}`;
                const iconCls = item.icon || (item.type === 'warning' ? 'ri-alert-fill' : (item.type === 'alert' ? 'ri-error-warning-fill' : (item.type === 'success' ? 'ri-checkbox-circle-fill' : 'ri-information-line')));
                div.innerHTML = `
                    <i class="${iconCls}"></i>
                    <div>${item.html || escapeHtml(item.text || '')}</div>
                `;
                container.appendChild(div);
            });
        }
    }

    _examSubmitCallback = options.onConfirm || null;
    modal.style.display = 'flex';
    return true;
}

function closeExamSubmitModal() {
    const modal = document.getElementById('examSubmitConfirmModal');
    if (modal) {
        modal.style.display = 'none';
    }
    _examSubmitCallback = null;
    if (currentMode === 'exam' && !document.fullscreenElement && document.documentElement.requestFullscreen) {
        document.documentElement.requestFullscreen().catch(() => {});
    }
}

function confirmAndExecuteSubmit() {
    const cb = _examSubmitCallback;
    closeExamSubmitModal();
    // Vô hiệu hóa AntiCheat ngay khi thí sinh xác nhận nộp bài để ngăn lỗi thoát toàn màn hình ngoài ý muốn
    window.examAntiCheatActive = false;
    if (typeof cb === 'function') {
        cb();
    } else {
        submitExam(false, true);
    }
}

window.showExamSubmitConfirmModal = showExamSubmitConfirmModal;
window.closeExamSubmitModal = closeExamSubmitModal;
window.confirmAndExecuteSubmit = confirmAndExecuteSubmit;

function buildExamSubmitSummaryItems() {
    const unansweredList = [];
    const partialTfList = [];
    const flaggedList = [];
    if (Array.isArray(currentData)) {
        currentData.forEach((q, idx) => {
            const qNum = idx + 1;
            if (flaggedQuestions && flaggedQuestions[idx]) {
                flaggedList.push(qNum);
            }
            if (!isExamQuestionAnswered(idx)) {
                const qType = getRealQuestionType(q);
                const ansVal = quizProgress && quizProgress.answers ? quizProgress.answers[idx] : undefined;
                if (qType === 'true_false' && ansVal && typeof ansVal === 'object') {
                    const pickedCount = Object.keys(ansVal).filter(k => ansVal[k] === true || ansVal[k] === false).length;
                    if (pickedCount > 0) {
                        partialTfList.push(qNum);
                        return;
                    }
                }
                unansweredList.push(qNum);
            }
        });
    }

    const formatNumList = (arr) => arr.length <= 10 ? arr.join(', ') : `${arr.slice(0, 10).join(', ')}... (+${arr.length - 10} câu)`;
    const items = [];
    const confirmParts = [];
    if (unansweredList.length > 0) {
        items.push({
            type: 'warning',
            icon: 'ri-alert-fill',
            html: `<b>Còn ${unansweredList.length} câu chưa làm:</b> (Câu: ${escapeHtml(formatNumList(unansweredList))})`
        });
        confirmParts.push(`⚠️ Còn ${unansweredList.length} câu chưa làm (Câu: ${formatNumList(unansweredList)})`);
    }
    if (partialTfList.length > 0) {
        items.push({
            type: 'alert',
            icon: 'ri-checkbox-multiple-blank-line',
            html: `<b>Còn ${partialTfList.length} câu đúng/sai chưa chọn đủ 4 ý:</b> (Câu: ${escapeHtml(formatNumList(partialTfList))})`
        });
        confirmParts.push(`⚠️ Còn ${partialTfList.length} câu đúng/sai chưa chọn đủ 4 ý (câu: ${formatNumList(partialTfList)})`);
    }
    if (flaggedList.length > 0) {
        items.push({
            type: 'info',
            icon: 'ri-flag-fill',
            html: `<b>Đang đánh dấu phân vân ${flaggedList.length} câu:</b> (Câu: ${escapeHtml(formatNumList(flaggedList))})`
        });
        confirmParts.push(`🚩 Đang đánh dấu phân vân ${flaggedList.length} câu (Câu: ${formatNumList(flaggedList)})`);
    }
    if (items.length === 0 && Array.isArray(currentData) && currentData.length > 0) {
        items.push({
            type: 'success',
            icon: 'ri-checkbox-circle-fill',
            html: `<b>Tuyệt vời!</b> Bạn đã hoàn thành toàn bộ <b>${currentData.length}/${currentData.length}</b> câu hỏi.`
        });
    }

    return { items, confirmParts, unansweredList, partialTfList, flaggedList };
}

function restoreExamSecurityAfterSubmitFailure() {
    if (shouldActivateExamSecurity(currentMode) && document.body.classList.contains('minimal-mode') && !document.body.classList.contains('quiz-completed')) {
        window.examAntiCheatActive = true;
        requestExamFullscreenIfNeeded(currentMode);
    }
    if (!document.body.classList.contains('quiz-completed') && !window._examTimerPausedForAuthLogin) {
        const hasTimeLeft = currentTimeLimit <= 0
            || !quizProgress
            || !quizProgress.startedAt
            || ((currentTimeLimit * 60) - Math.floor((Date.now() - quizProgress.startedAt) / 1000)) > 0;
        if (hasTimeLeft && typeof startTimer === 'function') {
            startTimer(currentTimeLimit);
        }
    }
}

// --- HÀM NỘP BÀI THI & CHẤM ĐIỂM HOÀN CHỈNH (CHO CẢ LUYỆN TẬP VÀ THI THỬ) ---
async function submitExam(isReview = false, forceSubmit = false) {
    if (!isReview && !forceSubmit && Array.isArray(currentData) && currentData.length > 0) {
        if (currentMode === 'exam') {
            const { items, confirmParts } = buildExamSubmitSummaryItems();

            const modalShown = showExamSubmitConfirmModal({
                title: "Xác nhận nộp bài thi",
                items: items,
                prompt: "Bạn có chắc chắn muốn nộp bài và kết thúc lượt thi ngay bây giờ không?",
                confirmText: '<i class="ri-send-plane-fill"></i> Nộp bài ngay',
                onConfirm: () => {
                    submitExam(false, true);
                }
            });
            if (modalShown) return;

            // Fallback nếu modal DOM không sẵn sàng
            let confirmMsg = "";
            if (confirmParts.length > 0) {
                confirmMsg = `XÁC NHẬN NỘP BÀI THI:\n\n${confirmParts.join('\n')}\n\nBạn có chắc chắn muốn nộp bài và kết thúc lượt thi ngay bây giờ không?`;
            } else {
                confirmMsg = `Bạn đã hoàn thành toàn bộ ${currentData.length}/${currentData.length} câu hỏi.\nBạn có chắc chắn muốn nộp bài ngay bây giờ không?`;
            }
            if (!confirm(confirmMsg)) return;
        } else if (currentMode === 'practice') {
            if (getPracticeLivesState().isDepleted) {
                if (typeof showToast === 'function') {
                    showToast('Bạn đã hết số mạng cho phép nên không thể nộp bài. Hãy bấm "Bắt đầu lại từ câu 1" để thử lại!', 'warning');
                }
                return;
            }
            const remainingCount = currentData.filter((q, idx) => {
                const st = q._practiceStatus || (quizProgress && quizProgress.practiceResults && quizProgress.practiceResults[idx]);
                return !st;
            }).length;

            if (remainingCount > 0) {
                const modalShown = showExamSubmitConfirmModal({
                    title: "Xác nhận nộp bài luyện tập",
                    items: [
                        {
                            type: 'warning',
                            icon: 'ri-time-line',
                            html: `Bạn còn <b>${remainingCount}/${currentData.length}</b> câu chưa kiểm tra đáp án.`
                        }
                    ],
                    prompt: "Bạn có chắc chắn muốn nộp bài và xem bảng tổng kết ngay bây giờ không?",
                    confirmText: '<i class="ri-check-line"></i> Nộp bài & xem điểm',
                    onConfirm: () => {
                        submitExam(false, true);
                    }
                });
                if (modalShown) return;

                if (!confirm(`Bạn còn ${remainingCount}/${currentData.length} câu chưa kiểm tra đáp án.\nBạn có chắc chắn muốn nộp bài và xem bảng tổng kết ngay bây giờ không?`)) {
                    return;
                }
            }
        }
    }

    closeExamSubmitModal();
    clearInterval(timerInterval);
    const timerDisplay = document.getElementById('timerDisplay');
    if (timerDisplay) timerDisplay.style.display = 'none';
    
    if (!isReview) {
        showGlobalLoader({
            title: "Đang nộp bài & chấm điểm...",
            subtitle: "Hệ thống đang so khớp kết quả và lưu bài thi..."
        });
    }

    try {
        let sessionTime = startTime > 0 ? Math.floor((Date.now() - startTime) / 1000) : 0;
        let totalTimeElapsed = 0;
        if (isReview) {
            totalTimeElapsed = (quizProgress && quizProgress.timeElapsed) || 0;
        } else {
            if (currentTimeLimit > 0 && quizProgress && typeof quizProgress.timeRemaining === 'number') {
                totalTimeElapsed = Math.max(1, (currentTimeLimit * 60) - Math.max(0, quizProgress.timeRemaining));
            } else if (quizProgress && typeof quizProgress.timeElapsed === 'number' && quizProgress.timeElapsed > 0) {
                totalTimeElapsed = quizProgress.timeElapsed;
            } else {
                totalTimeElapsed = sessionTime > 0 ? sessionTime : 1;
            }
        }
        let score = 0;
    
    // 1. Thu thập câu trả lời của học sinh (hỗ trợ cả Luyện tập và Thi thử)
    let userAnswers = {};
    currentData.forEach((q, qIndex) => {
        let qType = getRealQuestionType(q);
        if (isReview && quizProgress && quizProgress.answers) {
            userAnswers[qIndex] = quizProgress.answers[qIndex];
        } else {
            if (currentMode === 'practice') {
                // Trong chế độ Luyện tập: Lấy câu trả lời đã lưu của từng câu
                if (q.user_answer_practice !== undefined) {
                    userAnswers[qIndex] = q.user_answer_practice;
                } else if (qIndex === currentQuestionIndex) {
                    // Nếu đang làm dở câu hiện tại
                    if (qType === 'true_false') {
                        userAnswers[qIndex] = window.currentPracticeTF || {};
                    } else if (qType === 'short_answer') {
                        const saInput = document.getElementById('pract_sa_input');
                        userAnswers[qIndex] = saInput ? saInput.value.trim() : '';
                    } else if (qType === 'essay') {
                        const essayInput = document.getElementById('pract_essay_input');
                        userAnswers[qIndex] = essayInput ? essayInput.value.trim() : '';
                    } else {
                        const checked = document.querySelector('input[name="pract_radio"]:checked');
                        if (checked && q.options) {
                            const optLabels = document.querySelectorAll('#quiz-container .option-practice');
                            optLabels.forEach((lbl, oIdx) => {
                                if (lbl.querySelector('input:checked')) userAnswers[qIndex] = q.options[oIdx];
                            });
                        }
                    }
                } else if (quizProgress && quizProgress.answers && quizProgress.answers[qIndex] !== undefined) {
                    userAnswers[qIndex] = quizProgress.answers[qIndex];
                } else {
                    userAnswers[qIndex] = null;
                }
            } else {
                // Trong chế độ Thi thử
                if (qType === 'true_false') {
                    userAnswers[qIndex] = (quizProgress && quizProgress.answers && quizProgress.answers[qIndex]) || {};
                } else if (qType === 'short_answer') {
                    const saInput = document.getElementById(`exam_sa_${qIndex}`);
                    userAnswers[qIndex] = saInput ? saInput.value.trim() : ((quizProgress && quizProgress.answers && quizProgress.answers[qIndex]) || '');
                } else if (qType === 'essay') {
                    const essayInput = document.getElementById(`exam_essay_${qIndex}`);
                    userAnswers[qIndex] = essayInput ? essayInput.value.trim() : ((quizProgress && quizProgress.answers && quizProgress.answers[qIndex]) || '');
                } else {
                    const selected = document.querySelector(`input[name="exam_${qIndex}"]:checked`);
                    userAnswers[qIndex] = selected ? selected.value : ((quizProgress && quizProgress.answers && quizProgress.answers[qIndex]) || null);
                }
            }
        }
    });

    const urlParams = new URLSearchParams(window.location.search);
    const quizId = (typeof getCurrentQuizId === 'function') ? getCurrentQuizId() : (urlParams.get('quiz_id') || urlParams.get('id'));
    let backendResults = null;
    let verifiedScore = null;
    let verifiedMaxScore = null;

    // 2. Chấm điểm phía Server nếu có kết nối và có mã đề thi
    if (!isReview && quizId) {
        // QUAN TRỌNG: Chuyển đổi đáp án từ chỉ số ĐÃ TRỘN sang chỉ số GỐC
        // để Backend so khớp đúng câu hỏi với đáp án tương ứng
        const serverAnswers = {};
        currentData.forEach((q, qIndex) => {
            const origIdx = (q._originalIndex !== undefined) ? q._originalIndex : qIndex;
            if (userAnswers[qIndex] !== undefined) {
                serverAnswers[origIdx] = userAnswers[qIndex];
            }
        });

        const latestToken = await ensureFreshAuthToken();
        const submitPayload = {
            quiz_id: quizId,
            student_name: studentName || 'Học sinh',
            class_name: (quizProgress && quizProgress.studentClass) || '',
            school_name: (quizProgress && quizProgress.studentSchool) || '',
            sbd: (quizProgress && quizProgress.studentSbd) || '',
            student_token: latestToken || '',
            answers: serverAnswers,
            time_elapsed: totalTimeElapsed,
            session_id: window.currentExamSessionId || (quizProgress && quizProgress.sessionId) || '',
            tab_switch_count: window.examTabSwitchCount || (quizProgress && quizProgress.tabSwitchCount) || 0
        };

        const trySubmit = async (baseUrl) => {
            const res = await fetchWithRetry(
                `${baseUrl}/api/student/submit_exam`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(submitPayload)
                },
                { retries: 2, baseDelayMs: 900, timeoutMs: 25000 }
            );
            let data = null;
            try {
                data = await res.json();
            } catch (parseErr) {
                data = null;
            }
            if (!res.ok) {
                const detailMsg = (data && (data.detail || data.message)) || `Lỗi máy chủ (mã ${res.status})`;
                const err = new Error(detailMsg);
                err.status = res.status;
                err.isClientError = (res.status >= 400 && res.status < 500 && res.status !== 429);
                throw err;
            }
            return data;
        };

        let resData = null;
        let serverBusinessError = null;
        const runSubmitAttempt = async () => {
            resData = null;
            serverBusinessError = null;
            try {
                resData = await trySubmit(API_BASE_URL);
            } catch(err) {
                if (err && err.isClientError) {
                    serverBusinessError = err;
                } else {
                    console.warn("Lỗi kết nối server chấm điểm qua API_BASE_URL, đang thử lại qua PROD_BACKEND_URL:", err);
                    if (API_BASE_URL !== PROD_BACKEND_URL) {
                        try {
                            resData = await trySubmit(PROD_BACKEND_URL);
                        } catch(fbErr) {
                            if (fbErr && fbErr.isClientError) {
                                serverBusinessError = fbErr;
                            } else {
                                console.error("Lỗi kết nối cả PROD_BACKEND_URL:", fbErr);
                            }
                        }
                    }
                }
            }
        };

        await runSubmitAttempt();

        if (serverBusinessError && serverBusinessError.status === 401 && typeof tryRefreshAuthToken === 'function') {
            const refreshed = await tryRefreshAuthToken();
            if (refreshed && getLatestAuthToken()) {
                submitPayload.student_token = authToken;
                await runSubmitAttempt();
            }
        }

        if (serverBusinessError) {
            hideGlobalLoader();
            if (serverBusinessError.status === 401) {
                // QUAN TRỌNG: Bật cờ miễn trừ chống gian lận và mở modal đăng nhập TRƯỚC khi thoát toàn màn hình
                // để tránh sự kiện fullscreenchange/blur kích hoạt cảnh báo vi phạm quy chế thi
                window._pendingExamSubmitAfterLogin = true;
                window._examTimerPausedForAuthLogin = true;
                window._examAuthPopupInProgress = true;
                if (typeof openExamLoginModal === 'function') {
                    openExamLoginModal();
                }
                if (document.fullscreenElement && document.exitFullscreen) {
                    document.exitFullscreen().catch(() => {});
                }
                setTimeout(() => { window._examAuthPopupInProgress = false; }, 1500);
                if (typeof showToast === 'function') {
                    showToast("⚠️ Phiên đăng nhập đã hết hạn. Bài làm vẫn được giữ nguyên, vui lòng đăng nhập lại để nộp bài ngay.", "warning");
                }
                if (shouldActivateExamSecurity(currentMode) && document.body.classList.contains('minimal-mode') && !document.body.classList.contains('quiz-completed')) {
                    window.examAntiCheatActive = true;
                }
                return;
            }
            const maxAttemptsLimit = getMaxAttemptsLimit();
            if (serverBusinessError.status === 403 && maxAttemptsLimit > 0) {
                window.serverAttemptsUsed = Math.max(window.serverAttemptsUsed || 0, maxAttemptsLimit);
                disableRetryButtonsUI(getCompletedAttemptsCount(), maxAttemptsLimit);
            }
            alert(`⚠️ ${serverBusinessError.message}`);
            restoreExamSecurityAfterSubmitFailure();
            return;
        }

        if (resData && resData.status === 'success') {
            verifiedScore = resData.score;
            if (resData.max_score !== undefined && resData.max_score !== null) {
                verifiedMaxScore = Number(resData.max_score);
            }
            backendResults = resData.results;
            // Xóa phiên thi đã nộp để lượt làm lại sau luôn xin phiên mới từ server
            window.currentExamSessionId = null;
            if (quizProgress) {
                delete quizProgress.sessionId;
            }
            if (typeof resData.attempts_used === 'number') {
                window.serverAttemptsUsed = Math.max(window.serverAttemptsUsed || 0, resData.attempts_used);
            }
        }
    }

    // Nếu ở chế độ THI THỬ (exam) mà không nhận được kết quả chấm điểm từ server:
    // Tuyệt đối không tự chấm cục bộ vì chế độ thi thử đã bị Anti-Cheat ẩn đáp án đúng,
    // tránh việc toàn bộ câu hỏi bị chấm 0đ và không hiển thị đáp án đúng.
    if (currentMode === 'exam' && !isReview && !backendResults) {
        hideGlobalLoader();
        alert("⚠️ Không thể kết nối với máy chủ chấm điểm bài thi (Máy chủ đang khởi động hoặc đường truyền mạng chập chờn).\n\nBài làm của bạn vẫn được lưu nguyên vẹn. Vui lòng kiểm tra lại kết nối mạng Internet và bấm nút 'Nộp bài' lại một lần nữa!");
        restoreExamSecurityAfterSubmitFailure();
        return;
    }

    // 3. Fallback chấm điểm cục bộ nếu không có kết quả từ server
    if (verifiedScore !== null) {
        score = verifiedScore;
    } else {
        currentData.forEach((q, qIndex) => {
            let userAnswer = userAnswers[qIndex];
            let qType = getRealQuestionType(q);
            const qPt = (q.points !== undefined && q.points !== null) ? Number(q.points) : 1.0;
            
            if (qType === 'true_false') {
                let correctMap = (typeof q.correct_answer === 'object' && q.correct_answer) ? q.correct_answer : {};
                let userMap = (typeof userAnswer === 'object' && userAnswer) ? userAnswer : {};
                let matchCount = 0;
                let keys = Object.keys(correctMap);
                if (keys.length === 0) keys = ['a', 'b', 'c', 'd']; // Fallback
                keys.forEach(char => {
                    const uBool = toBoolTF(userMap[char]);
                    const cBool = toBoolTF(correctMap[char]);
                    if (uBool !== null && cBool !== null && uBool === cBool) {
                        matchCount++;
                    }
                });
                // Thang điểm chuẩn Bộ GD&ĐT cho câu Đúng/Sai 4 ý; khác 4 ý tính theo tỷ lệ
                const tfScale = {0: 0, 1: 0.1, 2: 0.25, 3: 0.5, 4: 1.0};
                let rawRatio = (keys.length === 4 && (matchCount in tfScale))
                    ? tfScale[matchCount]
                    : (keys.length > 0 ? matchCount / keys.length : 0.0);
                score += rawRatio * qPt;
            } else if (qType === 'short_answer') {
                if (evaluateShortAnswerJS(userAnswer, q.correct_answer)) score += qPt;
            } else if (qType === 'essay') {
                // Tự luận chờ giáo viên chấm
            } else {
                let oIndex = 0;
                if (q.options && q.options.length > 0) {
                    oIndex = q.options.indexOf(userAnswer);
                    if (oIndex === -1) oIndex = 0;
                }
                if (matchOptionToTarget(userAnswer, oIndex, q.correct_answer)) score += qPt;
            }
        });
        score = Math.round(score * 100) / 100;
    }

    // 4. Cập nhật các trạng thái nút bấm và giao diện
    const submitBtn = document.getElementById('submitBtn');
    if (submitBtn) submitBtn.style.display = 'none';
    const stickySubmit = document.getElementById('stickySubmitBtn');
    if (stickySubmit) stickySubmit.style.display = 'none';
    const sideCol = document.getElementById('azotaSideExamCol');
    if (sideCol) sideCol.style.setProperty('display', 'none', 'important');
    const mobileBar = document.getElementById('azotaMobileExamBar');
    if (mobileBar) mobileBar.style.setProperty('display', 'none', 'important');
    toggleMobileNavSheet(false);
    document.body.classList.add('quiz-completed');
    const exitMinimalBtn = document.getElementById('exitMinimalBtn');
    if (exitMinimalBtn) {
        exitMinimalBtn.setAttribute('title', 'Thoát phòng thi');
    }
    destroyExamAntiCheat();
    destroyExamSessionUnique();

    // 5. Lưu tiến trình và cập nhật lịch sử làm bài TRƯỚC khi render màn hình kết quả (để đếm chính xác số lượt còn lại)
    if (!isReview && isStudentMode) { 
        if (!quizProgress.answers) quizProgress.answers = {};
        Object.assign(quizProgress.answers, userAnswers);
        quizProgress.completed = true;
        quizProgress.score = score;
        quizProgress.maxScore = (verifiedMaxScore !== null && verifiedMaxScore > 0)
            ? verifiedMaxScore
            : (currentData.reduce((acc, q) => acc + ((q.points !== undefined && q.points !== null && !isNaN(Number(q.points))) ? Number(q.points) : 1), 0) || currentData.length);
        quizProgress.timeElapsed = totalTimeElapsed;
        delete quizProgress.sessionId;
        
        if (!quizProgress.history) quizProgress.history = [];
        quizProgress.history.push({
            score: score,
            total: currentData.length,
            timeElapsed: totalTimeElapsed,
            date: new Date().toLocaleString('vi-VN'),
            mode: currentMode === 'practice' ? 'Luyện tập' : 'Thi thử'
        });
        
        saveProgressToLocal(false);
        syncProgressToCloudNow(quizId);
        sendPing();
    }

    // 6. Render toàn bộ bảng điểm tổng kết và danh sách tất cả câu hỏi có giải thích
    renderSubmissionReview(score, currentData.length, totalTimeElapsed, userAnswers, backendResults, verifiedMaxScore);

    // Luôn tải bảng xếp hạng sau khi nộp bài
    await fetchLeaderboard(quizId);
    switchResultView('review');

        showToast("🎉 Đã nộp bài thành công!", "success");

        // 7. Cuộn trang mượt mà lên đầu để xem kết quả
        const quizContainer = document.getElementById('quiz-container');
        if (quizContainer) quizContainer.scrollTo({ top: 0, behavior: 'smooth' });
        window.scrollTo({ top: 0, behavior: 'smooth' });
    } finally {
        hideGlobalLoader();
    }
}

function exitMinimalMode() {
    const isCompleted = document.body.classList.contains('quiz-completed');
    if (isCompleted) {
        window.allowExamExitWithoutPrompt = true;
        destroyExamAntiCheat();
        destroyExamSessionUnique();
        document.body.classList.remove('minimal-mode');
        document.body.classList.remove('quiz-completed');
        if (document.fullscreenElement) {
            document.exitFullscreen().catch(err => console.log(err));
        }
        window.location.href = '/';
        return;
    }

    // Nếu đây là tab mở trùng (đang hiển thị cảnh báo xung đột phiên thi), cho thoát về trang chủ
    // mà không nộp bài, không đặt paused và không xóa khóa phiên của tab đang thi chính.
    const conflictModal = document.getElementById('examSessionConflictModal');
    if (conflictModal && conflictModal.style.display === 'flex') {
        window.allowExamExitWithoutPrompt = true;
        destroyExamAntiCheat();
        clearInterval(window._examSessionHeartbeat);
        if (window.examBroadcastChannel) {
            try {
                window.examBroadcastChannel.close();
            } catch (e) {}
            window.examBroadcastChannel = null;
        }
        if (typeof closeExamSessionConflictModal === 'function') {
            closeExamSessionConflictModal();
        }
        document.body.classList.remove('minimal-mode');
        document.body.classList.remove('quiz-completed');
        if (document.fullscreenElement) {
            document.exitFullscreen().catch(err => console.log(err));
        }
        window.location.href = '/';
        return;
    }

    // Chế độ thi: không cho phép tạm dừng hoặc thoát giữa chừng; bắt buộc nộp bài mới được thoát.
    if (currentMode === 'exam') {
        const { items: summaryItems, confirmParts } = buildExamSubmitSummaryItems();
        const exitItems = [
            {
                type: 'alert',
                icon: 'ri-shield-keyhole-line',
                html: '<b>Chế độ thi không cho phép tạm dừng hoặc thoát giữa chừng.</b> Để thoát khỏi phòng thi, bạn bắt buộc phải <b>nộp bài ngay</b> với kết quả hiện tại.'
            },
            ...summaryItems
        ];

        const shown = showExamSubmitConfirmModal({
            title: "Cần nộp bài trước khi thoát",
            subtitle: "Chế độ thi yêu cầu nộp bài trước khi rời phòng thi",
            items: exitItems,
            prompt: "Bạn có muốn nộp bài ngay bây giờ để kết thúc lượt thi không?",
            confirmText: '<i class="ri-send-plane-fill"></i> Nộp bài ngay',
            onConfirm: () => {
                submitExam(false, true);
            }
        });
        if (shown) return;

        // Fallback native confirm nếu modal chưa sẵn sàng (không bao giờ cho thoát/tạm dừng khi chưa nộp)
        const partsText = confirmParts.length > 0 ? `\n\n${confirmParts.join('\n')}` : '';
        const msg = `Chế độ thi không cho phép tạm dừng hoặc thoát giữa chừng.${partsText}\n\nBạn có muốn nộp bài ngay bây giờ để kết thúc lượt thi không?`;
        if (confirm(msg)) {
            submitExam(false, true);
        }
        return;
    }

    const shown = showExamSubmitConfirmModal({
        title: "Tạm dừng & thoát bài luyện tập",
        items: [
            {
                type: 'info',
                icon: 'ri-pause-circle-line',
                html: `Tiến trình bài làm của bạn sẽ được lưu tự động trên thiết bị này.`
            }
        ],
        prompt: "Bạn có chắc chắn muốn tạm dừng và thoát khỏi giao diện làm bài không?",
        confirmText: '<i class="ri-logout-box-r-line"></i> Xác nhận thoát',
        onConfirm: () => {
            window.allowExamExitWithoutPrompt = true;
            destroyExamAntiCheat();
            destroyExamSessionUnique();
            document.body.classList.remove('minimal-mode');
            document.body.classList.remove('quiz-completed');
            const mobileBar = document.getElementById('azotaMobileExamBar');
            if (mobileBar) mobileBar.style.display = 'none';
            toggleMobileNavSheet(false);
            if (document.fullscreenElement) {
                document.exitFullscreen().catch(err => console.log(err));
            }
            if (quizProgress && !quizProgress.completed) {
                quizProgress.paused = true;
                saveProgressToLocal();
            }
            window.location.reload();
        }
    });
    if (shown) return;

    // Fallback native confirm nếu modal chưa sẵn sàng
    const msg = "Bạn có muốn tạm dừng và thoát khỏi giao diện làm bài không? (Tiến trình của bạn vẫn được bảo lưu)";
    if (confirm(msg)) {
        window.allowExamExitWithoutPrompt = true;
        destroyExamAntiCheat();
        destroyExamSessionUnique();
        document.body.classList.remove('minimal-mode');
        document.body.classList.remove('quiz-completed');
        const mobileBar = document.getElementById('azotaMobileExamBar');
        if (mobileBar) mobileBar.style.display = 'none';
        toggleMobileNavSheet(false);
        if (document.fullscreenElement) {
            document.exitFullscreen().catch(err => console.log(err));
        }
        if (quizProgress && !quizProgress.completed) {
            quizProgress.paused = true;
            saveProgressToLocal();
        }
        window.location.reload();
    }
}

// Hàm hỗ trợ chèn nhanh text vào khung Code Editor
function insertTextToEditor(text) {
    const editor = document.getElementById('codeEditor');
    if (!editor) return;
    
    const start = editor.selectionStart;
    const end = editor.selectionEnd;
    const val = editor.value;
    
    editor.value = val.substring(0, start) + text + val.substring(end);
    editor.selectionStart = editor.selectionEnd = start + text.length;
    editor.focus();
    
    updateSyntaxHighlight();
    currentData = parseEditorText(editor.value, currentData);
    syncEditedCurrentDataToServerData();
    renderPreviewAll();
}

// Hàm xử lý Highlight Code (Syntax Highlighting)
function updateSyntaxHighlight() {
    const codeEditor = document.getElementById('codeEditor');
    const codeHighlight = document.getElementById('codeHighlight');
    if (!codeEditor || !codeHighlight) return;
    
    let text = codeEditor.value;
    let escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    
    // Đổi màu các keyword và pattern
    escaped = escaped.replace(/(\[HÌNH_ẢNH_\d+\])/g, '<span class="hl-image">$1</span>');
    escaped = escaped.replace(/(\\\([\s\S]*?\\\))/g, '<span class="hl-math">$1</span>');
    escaped = escaped.replace(/^(\s*)(Câu|Bài|Question|Q)(\s*\d+[\.\:\-\)])/gim, '$1<span class="hl-question">$2$3</span>');
    escaped = escaped.replace(/^(\s*)(\*\s*[A-F][\.\:\)])/gim, '$1<span class="hl-correct">$2</span>');
    escaped = escaped.replace(/^(\s*)([A-F][\.\:\)])/gim, '$1<span class="hl-option">$2</span>');
    escaped = escaped.replace(/^(\s*)((?:PHẦN|PHAN|PART|CHƯƠNG|CHUONG)\s+(?:IV|III|II|I|VI|V|[1-9]\d?|[A-D])(?:\s*[\.\:\-\–\—\)]|\s|$)|(?:PHẦN|PHAN|PART)\s+(?:TỰ\s*LUẬN|TRẮC\s*NGHIỆM|ĐÚNG\s*[\/\-]?\s*SAI|TRẢ\s*LỜI\s*NGẮN|ĐỌC\s*HIỂU)|(?:I{1,3}|IV|V|VI{0,3})\.\s+(?:[A-ZÀ-Ỹ\s]{4,}|.*(?:TRẮC\s*NGHIỆM|TỰ\s*LUẬN|ĐÚNG\s*[\/\-]?\s*SAI|TRẢ\s*LỜI\s*NGẮN|ĐỌC\s*HIỂU)))(.*)$/gm, '$1<span class="hl-group">$2$3</span>');
    escaped = escaped.replace(/(&lt;\/?(b|i|u|sub|sup|MARK)&gt;)/gi, '<span class="hl-html">$1</span>');
    
    // Fix lỗi mất padding-bottom khi người dùng gõ Enter xuống dòng mới nhất
    if (escaped.endsWith('\n')) escaped += ' ';
    
    codeHighlight.innerHTML = escaped;
}

// --- XỬ LÝ NÚT CÂU TIẾP TRÊN MOBILE BOTTOM BAR ---
function updateMobileExamNextBtnState() {
    if (currentMode !== 'exam' || document.body.classList.contains('quiz-completed')) return;
    const mobileNextBtn = document.getElementById('mobileNextBtn');
    if (!mobileNextBtn) return;
    const questions = document.querySelectorAll('#quiz-container .question-box');
    if (!questions.length) return;

    let hasNextBelow = false;
    for (let i = 0; i < questions.length; i++) {
        const rect = questions[i].getBoundingClientRect();
        if (rect.top > 120) {
            hasNextBelow = true;
            break;
        }
    }
    const nearBottom = (window.innerHeight + window.scrollY) >= (document.documentElement.scrollHeight - 100);
    if (!hasNextBelow || nearBottom) {
        mobileNextBtn.innerHTML = 'Nộp bài <i class="ri-check-double-line"></i>';
        mobileNextBtn.dataset.atEnd = 'true';
    } else {
        mobileNextBtn.innerHTML = 'Câu tiếp <i class="ri-arrow-down-line"></i>';
        mobileNextBtn.dataset.atEnd = 'false';
    }
}
window.addEventListener('scroll', updateMobileExamNextBtnState, { passive: true });

window.mobileNextQuestionAction = function() {
    if (currentMode === 'practice') {
        if (getPracticeLivesState().isDepleted) {
            restartPracticeAfterLivesDepleted();
            return;
        }
        const isLast = (currentQuestionIndex === currentData.length - 1);
        if (!practiceAnswered) {
            showToast("Vui lòng trả lời câu hỏi trước khi sang câu tiếp theo!", "info");
            return;
        }
        if (isLast) {
            submitExam();
        } else {
            nextPracticeQuestion();
        }
    } else {
        // Trong chế độ thi thử (exam) - tìm câu hỏi tiếp theo bên dưới vị trí cuộn hiện tại
        const questions = document.querySelectorAll('#quiz-container .question-box');
        let targetIndex = -1;
        for (let i = 0; i < questions.length; i++) {
            const rect = questions[i].getBoundingClientRect();
            if (rect.top > 120) {
                targetIndex = i;
                break;
            }
        }

        const nearBottom = (window.innerHeight + window.scrollY) >= (document.documentElement.scrollHeight - 100);
        if (targetIndex !== -1 && !nearBottom) {
            const yOffset = -80; // Trừ hao khoảng cách header dính
            const element = questions[targetIndex];
            const y = element.getBoundingClientRect().top + window.pageYOffset + yOffset;
            window.scrollTo({ top: y, behavior: 'smooth' });
            setTimeout(updateMobileExamNextBtnState, 400);
        } else {
            submitExam();
        }
    }
};

function showNextQuestionButton() {
    const isLast = (currentQuestionIndex === currentData.length - 1);
    const livesState = (currentMode === 'practice') ? getPracticeLivesState() : { isDepleted: false };
    const nextBtn = document.getElementById('nextBtn');
    if (nextBtn) {
        nextBtn.style.display = 'inline-flex';
        if (livesState.isDepleted) {
            nextBtn.style.background = '#dc2626';
            nextBtn.style.borderColor = '#dc2626';
            nextBtn.style.boxShadow = '0 4px 14px rgba(220,38,38,0.28)';
            nextBtn.innerHTML = 'Bắt đầu lại từ câu 1 <i class="ri-restart-line"></i>';
            nextBtn.onclick = restartPracticeAfterLivesDepleted;
        } else {
            nextBtn.style.background = '';
            nextBtn.style.borderColor = '';
            nextBtn.style.boxShadow = '0 4px 14px rgba(37,99,235,0.25)';
            nextBtn.innerHTML = isLast ? 'Xem kết quả tổng kết <i class="ri-check-double-line"></i>' : 'Câu tiếp theo <i class="ri-arrow-right-line"></i>';
            nextBtn.onclick = nextPracticeQuestion;
        }
        setTimeout(() => {
            // Chỉ cuộn tới nút này nếu trên desktop (nút này visible)
            if (window.innerWidth > 960) {
                nextBtn.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }
        }, 100);
    }
    const mobileNextBtn = document.getElementById('mobileNextBtn');
    if (mobileNextBtn) {
        if (livesState.isDepleted) {
            mobileNextBtn.style.background = 'linear-gradient(135deg, #ef4444 0%, #dc2626 100%)';
            mobileNextBtn.style.borderColor = '#dc2626';
            mobileNextBtn.innerHTML = 'Làm lại câu 1 <i class="ri-restart-line"></i>';
            mobileNextBtn.onclick = restartPracticeAfterLivesDepleted;
        } else {
            mobileNextBtn.style.background = '';
            mobileNextBtn.style.borderColor = '';
            mobileNextBtn.innerHTML = isLast ? 'Kết quả <i class="ri-check-double-line"></i>' : 'Câu tiếp <i class="ri-arrow-right-line"></i>';
            mobileNextBtn.onclick = mobileNextQuestionAction;
        }
    }
}

// Hàm hiển thị màn hình đăng nhập cho thí sinh tự do khi đang ở trang làm bài
window.forceShowLogin = function() {
    openExamLoginModal();
};

// =========================================================================
// ĐIỀU KHIỂN MODAL PHÁP LÝ & BẢO MẬT (PRIVACY POLICY, TERMS, ABOUT, CONTACT)
// =========================================================================
function openLegalModal(tab = 'privacy', pushHistory = true) {
    const modal = document.getElementById('legalModal');
    if (!modal) return;
    modal.style.display = 'flex';
    switchLegalTab(tab, false);
    if (pushHistory && ['privacy', 'terms', 'about', 'contact'].includes(tab)) {
        if (window.location.pathname !== '/' + tab) {
            history.pushState({ modal: 'legal', tab: tab }, '', '/' + tab);
        }
    }
}

function closeLegalModal(updateHistory = true) {
    const modal = document.getElementById('legalModal');
    if (modal) modal.style.display = 'none';
    if (updateHistory && ['/privacy', '/terms', '/about', '/contact'].includes(window.location.pathname)) {
        history.pushState(null, '', '/');
    }
}

function switchLegalTab(tabName, updateHistory = true) {
    const tabs = ['privacy', 'terms', 'about', 'contact'];
    const titleMap = {
        'privacy': 'Chính sách bảo mật (Privacy Policy)',
        'terms': 'Điều khoản dịch vụ & sử dụng',
        'about': 'Giới thiệu về dự án HocNhanhTN',
        'contact': 'Liên hệ & đóng góp ý kiến'
    };

    const titleEl = document.getElementById('legalModalTitle');
    if (titleEl && titleMap[tabName]) {
        titleEl.innerText = titleMap[tabName];
    }

    tabs.forEach(t => {
        const btn = document.getElementById(`tabBtn${t.charAt(0).toUpperCase() + t.slice(1)}`);
        const content = document.getElementById(`legalContent${t.charAt(0).toUpperCase() + t.slice(1)}`);
        
        if (btn) {
            if (t === tabName) {
                btn.style.background = '#ffffff';
                btn.style.color = '#2563eb';
            } else {
                btn.style.background = 'transparent';
                btn.style.color = '#64748b';
            }
        }
        if (content) {
            content.style.display = (t === tabName) ? 'block' : 'none';
        }
    });

    if (updateHistory && tabs.includes(tabName) && window.location.pathname !== '/' + tabName) {
        history.replaceState({ modal: 'legal', tab: tabName }, '', '/' + tabName);
    }
}

// =========================================================================
// TUÂN THỦ PHÁP LUẬT VIỆT NAM: BÁO CÁO BẢN QUYỀN (LUẬT SHTT 2022) &
// QUYỀN XÓA DỮ LIỆU CÁ NHÂN / COOKIE CONSENT (NGHỊ ĐỊNH 13/2023/NĐ-CP)
// =========================================================================
function openReportQuizModal() {
    const modal = document.getElementById('reportViolationModal');
    if (!modal) return;
    const qidInput = document.getElementById('reportQuizIdInput');
    if (qidInput) {
        const curQuizId = (typeof getCurrentQuizId === 'function' ? getCurrentQuizId() : null) || editingQuizId || '';
        qidInput.value = curQuizId ? `${curQuizId} (${window.location.href})` : window.location.href;
    }
    if (typeof window.initDashboardCustomSelects === 'function') {
        window.initDashboardCustomSelects();
    }
    modal.style.display = 'flex';
}

function closeReportQuizModal() {
    const modal = document.getElementById('reportViolationModal');
    if (modal) modal.style.display = 'none';
}

async function submitReportQuizAction() {
    const rType = document.getElementById('reportQuizType')?.value || 'copyright';
    const qId = (document.getElementById('reportQuizIdInput')?.value || '').trim();
    const email = (document.getElementById('reportQuizEmailInput')?.value || '').trim();
    const desc = (document.getElementById('reportQuizDescInput')?.value || '').trim();

    if (!email) {
        alert("Vui lòng nhập email hoặc số điện thoại để ban quản trị thông báo kết quả xử lý.");
        document.getElementById('reportQuizEmailInput')?.focus();
        return;
    }
    if (desc.length < 5) {
        alert("Vui lòng mô tả cụ thể nội dung vi phạm hoặc căn cứ bản quyền cần gỡ bỏ.");
        document.getElementById('reportQuizDescInput')?.focus();
        return;
    }

    const btn = document.getElementById('btnSubmitReportQuiz');
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<i class="ri-loader-4-line ri-spin"></i> Đang gửi...';
    }

    try {
        const res = await fetch(`${API_BASE_URL}/api/auth/legal_report`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                report_type: rType,
                quiz_id: qId,
                reporter_name: localStorage.getItem('user_name') || localStorage.getItem('last_student_name') || 'Người báo cáo',
                reporter_email: email,
                reporter_role: localStorage.getItem('auth_role') || 'other',
                description: desc,
                consent_pdpd: true
            })
        });
        const data = await res.json();
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = '<i class="ri-send-plane-fill"></i> Gửi báo cáo';
        }
        closeReportQuizModal();
        const descEl = document.getElementById('reportQuizDescInput');
        if (descEl) descEl.value = '';
        showToast(data.message || "Đã tiếp nhận báo cáo vi phạm! Ban quản trị sẽ xử lý trong 24h.", "success");
    } catch (e) {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = '<i class="ri-send-plane-fill"></i> Gửi báo cáo';
        }
        alert("Lỗi kết nối máy chủ khi gửi báo cáo. Vui lòng thử lại hoặc gửi email tới khieunai@hocnhanhtn.online.");
    }
}

function clearLocalPersonalDataPdpd() {
    if (!confirm("Xác nhận xóa toàn bộ dữ liệu làm bài tạm thời, tên thí sinh đã lưu và lịch sử cục bộ trên thiết bị này (theo Điều 9 & Điều 16 Nghị định 13/2023/NĐ-CP)?")) {
        return;
    }
    const keysToRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && (k.startsWith('quiz_progress_') || k.startsWith('exam_history') || k === 'last_student_name' || k === 'student_exam_token' || k === 'hntn_pdpd_consent')) {
            keysToRemove.push(k);
        }
    }
    keysToRemove.forEach(k => localStorage.removeItem(k));
    const nameInp = document.getElementById('studentNameInput');
    if (nameInp) nameInp.value = '';
    showToast("🗑️ Đã xóa sạch dữ liệu cá nhân & lịch sử làm bài lưu trên thiết bị này.", "success");
}

async function requestDeleteMyAccountPdpd() {
    const token = localStorage.getItem('auth_token');
    if (!token) {
        alert("Bạn hiện chưa đăng nhập tài khoản trên máy chủ.\n• Nếu bạn làm bài tự do: hãy bấm nút 'Xóa dữ liệu làm bài trên thiết bị này'.\n• Nếu muốn yêu cầu xóa một tài khoản cũ qua email: vui lòng gửi yêu cầu tại trang Liên hệ (/contact).");
        return;
    }
    const confirmText = prompt("CẢNH BÁO (Điều 16 Nghị định 13/2023/NĐ-CP):\nThao tác này sẽ XÓA VĨNH VIỄN tài khoản và toàn bộ lịch sử làm bài cá nhân của bạn trên máy chủ, không thể khôi phục.\n\nVui lòng nhập chữ XOA để xác nhận:");
    if (!confirmText || confirmText.trim().toUpperCase() !== 'XOA') {
        return;
    }
    try {
        const res = await fetch(`${API_BASE_URL}/api/auth/delete_my_account`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: token, reason: "User self-service deletion under Decree 13/2023/ND-CP" })
        });
        const data = await res.json();
        if (res.ok && data.status === 'success') {
            alert(data.message || "Đã xóa vĩnh viễn tài khoản và dữ liệu cá nhân của bạn.");
            localStorage.clear();
            window.location.href = '/';
        } else {
            alert("Không thể xóa tài khoản: " + (data.detail || data.message || "Vui lòng thử lại."));
        }
    } catch (e) {
        alert("Lỗi kết nối máy chủ khi thực hiện yêu cầu xóa tài khoản.");
    }
}

function acceptPdpdConsent(level = 'all') {
    try {
        const choices = level === 'all' ? [true, true, true] : (window.__u225_getChoices ? window.__u225_getChoices() : [true, true, true]);
        localStorage.setItem('hntn_pdpd_consent', JSON.stringify({
            level: level,
            choices: choices,
            accepted_at: new Date().toISOString(),
            regulation: 'ND-13-2023-ND-CP'
        }));
    } catch (e) {}
    const banner = document.getElementById('pdpdConsentBanner');
    if (banner) {
        if (banner.classList.contains('u225')) {
            banner.classList.remove('is-bite');
            void banner.offsetWidth;
            banner.classList.add('is-bite', 'is-done');
            setTimeout(() => {
                banner.classList.remove('is-on', 'is-done', 'is-x', 'is-bite', 'is-fab');
                banner.style.display = 'none';
                const fab = banner.querySelector('.u225-fab');
                if (fab) fab.tabIndex = -1;
            }, 500);
        } else {
            banner.style.display = 'none';
        }
    }
}

document.addEventListener('DOMContentLoaded', () => {
    try {
        const hasConsent = localStorage.getItem('hntn_pdpd_consent');
        const isQuizRoute = document.documentElement.classList.contains('hntn-is-quiz-route') || /[?&](id|quiz_id)=/i.test(window.location.search);
        const banner = document.getElementById('pdpdConsentBanner');
        if (banner && !banner.classList.contains('u225') && !hasConsent && !isQuizRoute) {
            banner.style.display = 'block';
        }
    } catch (e) {}
});

// =========================================================================
// BẢO LƯU TIẾN TRÌNH TỨC THÌ KHI HỌC SINH TẮT TRÌNH DUYỆT HOẶC ĐỔI TRANG
// =========================================================================
window.addEventListener('beforeunload', (e) => {
    if (isStudentMode && quizProgress && !quizProgress.completed && quizProgress.startedAt) {
        const quizId = getCurrentQuizId();
        if (quizId) {
            if (currentTimeLimit > 0) {
                const elapsed = Math.floor((Date.now() - quizProgress.startedAt) / 1000);
                quizProgress.timeRemaining = Math.max(0, (currentTimeLimit * 60) - elapsed);
                quizProgress.timeElapsed = Math.min(currentTimeLimit * 60, elapsed);
            } else {
                quizProgress.timeElapsed = Math.floor((Date.now() - quizProgress.startedAt) / 1000);
            }
            try {
                localStorage.setItem(`quiz_progress_${quizId}`, JSON.stringify(quizProgress));
            } catch(e) {}
        }
    }

    const isActiveExamUnload = !window.allowExamExitWithoutPrompt
        && isStudentMode
        && currentMode === 'exam'
        && document.body.classList.contains('minimal-mode')
        && !document.body.classList.contains('quiz-completed');
    if (isActiveExamUnload) {
        e.preventDefault();
        e.returnValue = '';
        return;
    }

    const saveBtnEl = document.getElementById('saveBtn');
    const hasUnsavedTeacherQuizOnIndex = !window.allowIndexExitWithoutPrompt
        && !isStudentMode
        && ((saveBtnEl && saveBtnEl.style.display !== 'none' && Array.isArray(currentData) && currentData.length > 0 && !editingQuizId) || !!window.hasUnsavedIndexQuiz);
    if (hasUnsavedTeacherQuizOnIndex) {
        e.preventDefault();
        e.returnValue = '';
    }
});

window.addEventListener('pagehide', () => {
    if (isStudentMode && quizProgress && !quizProgress.completed && quizProgress.startedAt) {
        const quizId = getCurrentQuizId();
        if (quizId) {
            try {
                localStorage.setItem(`quiz_progress_${quizId}`, JSON.stringify(quizProgress));
            } catch(e) {}
        }
    }
});

/* =========================================================================
   TÍNH NĂNG TRẢI NGHIỆM ĐỀ THI MẪU & ĐIỀU HƯỚNG CÔNG KHAI (CHUẨN GOOGLE ADSENSE)
   ========================================================================= */

function focusLoginForm(tab = 'login') {
    openAuthPage(tab);
}
window.focusLoginForm = focusLoginForm;

function startDemoQuiz() {
    const demoQuiz = {
        title: "Đề thi thử mẫu chuẩn GDPT 2018 - môn Toán & khoa học",
        time_limit: 15,
        mode: "practice",
        is_shuffle: false,
        data: [
            {
                group_title: "PHẦN I. Câu trắc nghiệm nhiều phương án lựa chọn",
                question: "Cho hàm số $y = f(x)$ liên tục trên $\\mathbb{R}$ và có đạo hàm $f'(x) = x(x-1)(x+2)^2$. Số điểm cực trị của hàm số đã cho là:",
                options: [
                    "A. 1 điểm",
                    "B. 2 điểm",
                    "C. 3 điểm",
                    "D. 0 điểm"
                ],
                correct_answer: "B. 2 điểm",
                explain: "Ta có: $f'(x) = 0 \\Leftrightarrow x = 0$ hoặc $x = 1$ hoặc $x = -2$. Vì nghiệm $x = -2$ là nghiệm bội chẵn nên đạo hàm không đổi dấu khi đi qua điểm này. Do đó hàm số chỉ đổi dấu qua 2 điểm $x = 0$ và $x = 1$, suy ra hàm số có đúng 2 điểm cực trị.",
                type: "mcq"
            },
            {
                question: "Trong không gian $Oxyz$, cho mặt phẳng $(P): 2x - 3y + z - 5 = 0$. Một vectơ pháp tuyến của mặt phẳng $(P)$ là:",
                options: [
                    "A. $\\vec{n} = (2; -3; 1)$",
                    "B. $\\vec{n} = (2; 3; 1)$",
                    "C. $\\vec{n} = (2; -3; -5)$",
                    "D. $\\vec{n} = (-2; -3; 1)$"
                ],
                correct_answer: "A. $\\vec{n} = (2; -3; 1)$",
                explain: "Phương trình tổng quát mặt phẳng $Ax + By + Cz + D = 0$ có một vectơ pháp tuyến là $\\vec{n} = (A; B; C) = (2; -3; 1)$.",
                type: "mcq"
            },
            {
                question: "Một vật dao động điều hòa theo phương trình $x = 5\\cos(4\\pi t)$ (cm). Tần số dao động của vật là:",
                options: [
                    "A. 2 Hz",
                    "B. 4 Hz",
                    "C. 0,5 Hz",
                    "D. $4\\pi$ Hz"
                ],
                correct_answer: "A. 2 Hz",
                explain: "Tần số góc $\\omega = 4\\pi\\text{ rad/s}$. Tần số dao động: $f = \\frac{\\omega}{2\\pi} = \\frac{4\\pi}{2\\pi} = 2\\text{ Hz}$.",
                type: "mcq"
            },
            {
                group_title: "PHẦN II. Câu trắc nghiệm đúng/sai (thí sinh chọn đúng hoặc sai ở mỗi ý a, b, c, d)",
                question: "Cho hàm số $f(x) = x^3 - 3x + 2$. Xét tính đúng sai của các mệnh đề sau:",
                options: [
                    "a. Đạo hàm của hàm số đã cho là $f'(x) = 3x^2 - 3$.",
                    "b. Hàm số đồng biến trên khoảng $(-1; 1)$.",
                    "c. Giá trị cực đại của hàm số bằng $4$.",
                    "d. Đồ thị hàm số cắt trục tung tại điểm có tung độ bằng $2$."
                ],
                correct_answer: { "a": true, "b": false, "c": true, "d": true },
                explain: "- Ý a) **Đúng**: $f'(x) = 3x^2 - 3$.\n- Ý b) **Sai**: Trên khoảng $(-1; 1)$ ta có $f'(x) < 0$ nên hàm số nghịch biến.\n- Ý c) **Đúng**: Hàm số đạt cực đại tại $x = -1$, khi đó $y_{CĐ} = f(-1) = (-1)^3 - 3(-1) + 2 = 4$.\n- Ý d) **Đúng**: Thay $x = 0$ vào hàm số được $f(0) = 2$.",
                type: "true_false"
            },
            {
                group_title: "PHẦN III. Câu trắc nghiệm trả lời ngắn",
                question: "Biết giá trị lớn nhất của hàm số $y = -x^2 + 4x + 1$ trên đoạn $[0; 3]$ bằng $M$. Tìm giá trị của $M$.",
                options: [],
                correct_answer: "5",
                explain: "Hàm số bậc hai $y = -x^2 + 4x + 1 = -(x - 2)^2 + 5 \\le 5$ với mọi $x \\in [0; 3]$. Đẳng thức xảy ra khi $x = 2 \\in [0; 3]$, suy ra $M = 5$.",
                type: "short_answer"
            }
        ]
    };

    // 1. Ẩn khối Landing Page & Header công khai
    ensureNativeScrollUnlocked();
    const pubHeader = document.getElementById('publicHeader');
    if (pubHeader) pubHeader.style.display = 'none';
    const mainLanding = document.getElementById('mainLandingContent');
    if (mainLanding) mainLanding.style.display = 'none';
    const landingHero = document.getElementById('landingHero');
    if (landingHero) landingHero.style.display = 'none';
    const landingStats = document.getElementById('landingStats');
    if (landingStats) landingStats.style.display = 'none';
    const authBox = document.getElementById('authContainer');
    if (authBox) authBox.style.setProperty('display', 'none', 'important');
    const landingExtra = document.getElementById('publicLandingExtras');
    if (landingExtra) landingExtra.style.display = 'none';
    const welcomeScreen = document.getElementById('welcomeScreen');
    if (welcomeScreen) welcomeScreen.style.display = 'none';

    // 2. Kích hoạt giao diện phòng thi tối giản (Student Minimal Mode)
    document.documentElement.classList.add('hntn-not-home-route', 'hntn-is-quiz-route');
    document.body.classList.add('minimal-mode');
    try {
        if (!window.location.search.includes('id=')) {
            history.pushState(null, '', '/?id=demo');
        }
    } catch(e) {}
    const mainApp = document.getElementById('mainAppContainer');
    if (mainApp) mainApp.style.display = 'block';
    const studentHeader = document.getElementById('studentHeader');
    if (studentHeader) studentHeader.style.display = 'block';
    const azotaNav = document.getElementById('azotaNavbar');
    if (azotaNav) azotaNav.style.display = 'none';
    const hub = document.getElementById('creationHub');
    if (hub) hub.style.display = 'none';
    const btnEdit = document.getElementById('btnEdit');
    if (btnEdit) btnEdit.style.display = 'none';

    const titleEl = document.getElementById('studentQuizTitle');
    if (titleEl) titleEl.innerText = demoQuiz.title;
    document.title = `${demoQuiz.title} - HocNhanhTN`;

    studentName = "Thí sinh trải nghiệm";
    updateStudentNameDisplay(studentName);

    // 3. Nạp dữ liệu câu hỏi mẫu
    currentData = structuredClone(demoQuiz.data);
    currentData.forEach((q, i) => { q._originalIndex = i; });
    serverData = structuredClone(currentData);
    currentTimeLimit = demoQuiz.time_limit || 15;
    currentDataMode = 'practice';
    isStudentMode = true;
    flaggedQuestions = {};
    quizProgress = {
        startedAt: Date.now(),
        timeLimit: currentTimeLimit,
        studentName: studentName,
        answers: {},
        flagged: {},
        practiceResults: {},
        completed: false,
        paused: false
    };

    // 4. Khởi tạo trạng thái và render giao diện làm bài
    currentQuestionIndex = 0;
    practiceScore = 0;
    practiceAnswered = false;
    resetSubmissionReviewUI();
    switchMode('practice');
    startTimer(currentTimeLimit);

    // 5. Kích hoạt MathJax hiển thị công thức Toán chuẩn nét
    if (typeof renderMath === 'function') {
        renderMath(document.getElementById('quiz-container'));
        setTimeout(() => {
            renderMath(document.getElementById('quiz-container'));
        }, 150);
    }

    window.scrollTo({ top: 0, behavior: 'smooth' });
    showToast("🎉 Đang mở bài thi mẫu chuẩn GDPT 2018! Bấm chọn đáp án để xem kết quả và lời giải.", "info");
}
window.startDemoQuiz = startDemoQuiz;

// Lắng nghe URL hash để mở chính sách trực tiếp (#privacy, #terms, #about, #contact)
(function initPolicyHashRouting() {
    function handleHash() {
        const h = (window.location.hash || '').replace('#', '').toLowerCase();
        if (['privacy', 'terms', 'about', 'contact'].includes(h)) {
            if (typeof openLegalModal === 'function') openLegalModal(h);
        }
    }
    if (document.readyState === 'loading') {
        window.addEventListener('DOMContentLoaded', handleHash);
    } else {
        handleHash();
    }
    window.addEventListener('hashchange', handleHash);
})();

// ==========================================
// TIỆN ÍCH TRANG CHỦ MỚI: VÀO PHÒNG THI NHANH & CÂU HỎI TƯƠNG TÁC HERO
// ==========================================
window.joinQuizByCode = joinQuizByCode;

function handleHeroDemoChoice(btn, isCorrect, explanation) {
    const card = document.getElementById('heroInteractiveQuizCard');
    if (!card) return;
    const allOptions = card.querySelectorAll('.hero-quiz-option');
    allOptions.forEach(opt => {
        opt.classList.remove('selected', 'correct', 'incorrect');
        opt.setAttribute('aria-pressed', 'false');
    });
    btn.classList.add('selected');
    btn.setAttribute('aria-pressed', 'true');
    const feedbackBox = document.getElementById('heroQuizFeedback');
    if (isCorrect) {
        btn.classList.add('correct');
        if (feedbackBox) {
            feedbackBox.className = 'hero-quiz-feedback correct';
            feedbackBox.innerHTML = `
                <div class="feedback-badge"><i class="ri-checkbox-circle-fill"></i> Chính xác! Tuyệt vời 🎉</div>
                <div class="feedback-text">${explanation}</div>
                <button type="button" class="btn-hero-launch-full" onclick="startDemoQuiz()">
                    <i class="ri-play-circle-fill"></i> Làm bài thi mẫu đầy đủ (5 câu có chấm điểm) <i class="ri-arrow-right-line"></i>
                </button>
            `;
            feedbackBox.style.display = 'block';
        }
    } else {
        btn.classList.add('incorrect');
        if (feedbackBox) {
            feedbackBox.className = 'hero-quiz-feedback incorrect';
            feedbackBox.innerHTML = `
                <div class="feedback-badge"><i class="ri-close-circle-fill"></i> Chưa chính xác!</div>
                <div class="feedback-text">Gợi ý: Nghiệm $x = -2$ là nghiệm bội chẵn nên đạo hàm $f'(x)$ không đổi dấu khi đi qua điểm này. Hãy thử chọn lại đáp án <b>B</b> xem sao nhé!</div>
            `;
            feedbackBox.style.display = 'block';
        }
    }
    if (window.MathJax && window.MathJax.typesetPromise) {
        window.MathJax.typesetPromise([feedbackBox]).catch(function(){});
    }
}
window.handleHeroDemoChoice = handleHeroDemoChoice;


// Gán nhanh câu lệnh mẫu cho AI rà soát
function setAIQuickPrompt(text) {
    const input = document.getElementById('aiCustomPrompt');
    if (input) {
        input.value = text;
        input.focus();
    }
}


// ========================================================
// NÂNG CẤP UX TOÀN DIỆN (TASK G):
// 1. Phím tắt thông minh cho học sinh (Accessible Keyboard Navigation)
// 2. Bàn phím ký hiệu toán nhanh & Live Math Preview
// 3. Giám sát kết nối mạng Online/Offline tự động
// 4. Skeleton loader tải đề tức thì
// 5. Cuộn nhanh đến câu hỏi trong màn hình xem lại kết quả
// ========================================================


// ========================================================
// BÀN PHÍM RIÊNG CHUYÊN BIỆT CHO CÂU TRẢ LỜI NGẮN (GDPT 2018)
// ========================================================

// 1. So khớp thông minh câu trả lời ngắn chuẩn Bộ GD&ĐT
function evaluateShortAnswerJS(userAns, correctAns) {
    if (userAns === null || userAns === undefined || correctAns === null || correctAns === undefined) return false;
    const decodeEntities = (str) => String(str || '')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#0?39;/gi, "'")
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&');

    const cStr = String(correctAns || '').trim();
    // Bảo vệ các HTML entity (&lt;, &gt;, &amp;, &quot;, &#...;) trước khi kiểm tra tách dấu ';'
    const cForSplit = cStr.replace(/&(?:lt|gt|amp|quot|nbsp|#\d+|#x[0-9a-fA-F]+);/gi, (m) => m.slice(0, -1) + '\uFFF2');
    if (cForSplit.includes('|') || (cForSplit.includes(';') && !/\d+;\d+/.test(cForSplit))) {
        const cands = cForSplit.split(/[|;]/).map(p => p.replace(/\uFFF2/g, ';').trim()).filter(Boolean);
        return cands.some(cand => evaluateShortAnswerJS(userAns, cand));
    }

    // So khớp nguyên văn cho đáp án chứa thẻ HTML / mã nguồn (ví dụ: <br>, <b>Hello</b>, <code>&lt;table&gt;</code>)
    const uRaw = String(userAns || '').trim();
    const cUnwrapped = cStr.replace(/^<code\b[^>]*>([\s\S]*?)<\/code>$/i, '$1').trim();
    const isHtmlOrCodeAnswer = /<[a-zA-Z\/!][^>]*>/.test(uRaw) || /&lt;\/?[a-zA-Z!]/i.test(cUnwrapped) || /^<code\b/i.test(cStr);
    if (isHtmlOrCodeAnswer) {
        const normLit = (s) => decodeEntities(s).replace(/[\u00a0\u200b\s]+/g, ' ').trim().toLowerCase();
        const uLit = normLit(uRaw);
        const cLit = normLit(cUnwrapped);
        return Boolean(uLit && cLit && uLit === cLit);
    }

    function clean(s) {
        let t = String(s || '').trim();
        t = t.replace(/<[^>]+>/g, '').replace(/\\\(|\\\)|[\$]/g, '');
        t = t.replace(/[−–—]/g, '-').replace(/[\s\u00a0\u200b]+/g, '');
        t = t.replace(/^(?:x|y|z|t|kết\s*quả|đáp\s*số|ans|answer|ket\s*qua|dap\s*so)[:=]\s*/i, '');
        // Loại bỏ chú thích trong ngoặc ở cuối (VD: "(m)", "(cm)", "(đvdt)")
        t = t.replace(/\s*\([^\)]*\)\s*$/g, '').trim();
        // Loại bỏ đơn vị đo lường ở đuôi sau số (VD: 5m, 10cm, 2.5km/h, 30°, 50%)
        t = t.replace(/(?<=\d)\s*(?:[a-zA-Z°%]+(?:\/[a-zA-Z]+)?(?:\^\d+)?)\s*$/g, '').trim();
        return t.toLowerCase();
    }
    const u = clean(userAns);
    const c = clean(correctAns);
    if (!u || !c) return false;
    if (u === c) return true;

    // So sánh số thực chặt chẽ (tránh parseFloat('2abc') === 2)
    const parseStrictNum = (str) => {
        const norm = String(str || '').replace(',', '.').trim();
        if (!/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(norm)) return NaN;
        return Number(norm);
    };
    const uNum = parseStrictNum(u);
    const cNum = parseStrictNum(c);
    if (!isNaN(uNum) && !isNaN(cNum)) {
        if (Math.abs(uNum - cNum) < 1e-6) return true;
    }

    // So sánh phân số cơ bản
    function parseFrac(str) {
        if (!str.includes('/')) return null;
        const parts = str.split('/');
        if (parts.length === 2) {
            const num = parseStrictNum(parts[0]);
            const den = parseStrictNum(parts[1]);
            if (!isNaN(num) && !isNaN(den) && Math.abs(den) > 1e-9) return num / den;
        }
        return null;
    }
    const uFrac = parseFrac(u);
    const cFrac = parseFrac(c);
    const uVal = uFrac !== null ? uFrac : (!isNaN(uNum) ? uNum : null);
    const cVal = cFrac !== null ? cFrac : (!isNaN(cNum) ? cNum : null);
    if (uVal !== null && cVal !== null && Math.abs(uVal - cVal) < 1e-6) return true;

    return false;
}
window.evaluateShortAnswerJS = evaluateShortAnswerJS;

// 2. Chèn ký tự từ bàn phím riêng vào ô input
function keypadInsertChar(inputId, previewId, char, qIndex) {
    const input = document.getElementById(inputId);
    if (!input) return;
    const start = (input.selectionStart !== undefined) ? input.selectionStart : input.value.length;
    const end = (input.selectionEnd !== undefined) ? input.selectionEnd : input.value.length;
    const oldVal = input.value;
    
    // Kiểm tra tính hợp lệ: Không cho phép nhập 2 dấu chấm liên tiếp
    if (char === '.' && (oldVal.slice(start - 1, start) === '.' || oldVal.slice(start, start + 1) === '.')) {
        return;
    }

    input.value = oldVal.substring(0, start) + char + oldVal.substring(end);
    let newCursorPos = start + char.length;
    if (char.includes('{}')) {
        newCursorPos = start + char.indexOf('{}') + 1;
    }
    input.focus();
    if (input.setSelectionRange) input.setSelectionRange(newCursorPos, newCursorPos);
    
    syncSaInputState(input, qIndex, previewId);
}
window.keypadInsertChar = keypadInsertChar;

// 3. Xóa lùi 1 ký tự (Backspace)
function keypadBackspace(inputId, previewId, qIndex) {
    const input = document.getElementById(inputId);
    if (!input) return;
    const start = (input.selectionStart !== undefined) ? input.selectionStart : input.value.length;
    const end = (input.selectionEnd !== undefined) ? input.selectionEnd : input.value.length;
    const oldVal = input.value;
    
    if (start === end) {
        if (start === 0) return;
        input.value = oldVal.substring(0, start - 1) + oldVal.substring(end);
        input.focus();
        if (input.setSelectionRange) input.setSelectionRange(start - 1, start - 1);
    } else {
        input.value = oldVal.substring(0, start) + oldVal.substring(end);
        input.focus();
        if (input.setSelectionRange) input.setSelectionRange(start, start);
    }
    syncSaInputState(input, qIndex, previewId);
}
window.keypadBackspace = keypadBackspace;

// 4. Xóa sạch toàn bộ (Clear)
function keypadClear(inputId, previewId, qIndex) {
    const input = document.getElementById(inputId);
    if (!input) return;
    input.value = '';
    input.focus();
    syncSaInputState(input, qIndex, previewId);
}
window.keypadClear = keypadClear;

// 5. Đảo dấu âm/dương (+/-)
function keypadToggleSign(inputId, previewId, qIndex) {
    const input = document.getElementById(inputId);
    if (!input) return;
    let val = input.value.trim();
    if (!val) {
        input.value = '-';
    } else if (val.startsWith('-')) {
        input.value = val.substring(1);
    } else {
        input.value = '-' + val;
    }
    input.focus();
    const len = input.value.length;
    if (input.setSelectionRange) input.setSelectionRange(len, len);
    syncSaInputState(input, qIndex, previewId);
}
window.keypadToggleSign = keypadToggleSign;

// 6. Chuyển đổi trạng thái Khóa số an toàn
window._saSafeModeMap = window._saSafeModeMap || {};
function keypadToggleSafeMode(inputId, btn) {
    const isCurrentlySafe = window._saSafeModeMap[inputId] !== false;
    window._saSafeModeMap[inputId] = !isCurrentlySafe;
    const isNowSafe = window._saSafeModeMap[inputId];
    if (btn) {
        btn.classList.toggle('active', isNowSafe);
        btn.innerHTML = isNowSafe 
            ? '<i class="ri-lock-2-line"></i> Khóa số: BẬT' 
            : '<i class="ri-lock-unlock-line"></i> Nhập tự do';
        btn.title = isNowSafe 
            ? 'Đang chặn ký tự lạ và chữ cái không mong muốn' 
            : 'Đang cho phép gõ tự do cả chữ cái';
    }
    const warnEl = document.getElementById(`${inputId}_guard_warn`);
    if (warnEl) warnEl.classList.remove('active');
}
window.keypadToggleSafeMode = keypadToggleSafeMode;

// 7. Thu gọn / Mở rộng bàn phím
function keypadToggleCollapse(kpId, btn) {
    const kp = document.getElementById(kpId);
    if (!kp) return;
    const isCollapsed = kp.classList.toggle('collapsed');
    if (btn) {
        btn.innerHTML = isCollapsed 
            ? '<i class="ri-keyboard-line"></i> Hiện bàn phím ▾' 
            : '<i class="ri-keyboard-line"></i> Thu gọn ▴';
    }
}
window.keypadToggleCollapse = keypadToggleCollapse;

// 8. Đồng bộ trạng thái input khi có thay đổi
function syncSaInputState(input, qIndex, previewId) {
    input.dispatchEvent(new Event('input', { bubbles: true }));
    if (qIndex !== undefined && qIndex !== null && typeof selectExamShortAnswer === 'function') {
        selectExamShortAnswer(qIndex, input.value);
    }
    if (previewId && typeof updateMathPreview === 'function') {
        updateMathPreview(input.value, previewId);
    }
}

// 9. Bộ lọc phím cứng (Physical Keyboard Guard)
function handleSaKeydown(e, input, warnId) {
    const inputId = input.id;
    const isSafe = window._saSafeModeMap[inputId] !== false;
    if (!isSafe) return;

    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const allowedKeys = [
        'Backspace', 'Delete', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown',
        'Tab', 'Enter', 'Escape', 'Home', 'End'
    ];
    if (allowedKeys.includes(e.key)) return;

    const allowedChars = /^[0-9\.\,\-\s\/\+\*\^\(\)\\\{\}]$/;
    if (allowedChars.test(e.key)) {
        if (e.key === '.' && input.value.slice(-1) === '.') {
            e.preventDefault();
        }
        return;
    }

    e.preventDefault();
    triggerSaGuardWarning(input, warnId);
}
window.handleSaKeydown = handleSaKeydown;

function triggerSaGuardWarning(input, warnId) {
    input.classList.remove('guard-flash');
    void input.offsetWidth;
    input.classList.add('guard-flash');

    const warnEl = document.getElementById(warnId);
    if (warnEl) {
        warnEl.classList.add('active');
        clearTimeout(warnEl._timer);
        warnEl._timer = setTimeout(() => {
            warnEl.classList.remove('active');
        }, 2200);
    }
}

// 10. Xử lý sự kiện input & paste để dọn sạch ký tự lạ
function handleSaInput(e, input, qIndex, previewId) {
    const inputId = input.id;
    const isSafe = window._saSafeModeMap[inputId] !== false;
    let val = input.value;

    if (isSafe && val) {
        val = val.replace(/[−–—]/g, '-');
        val = val.replace(/[^0-9\.\,\-\s\/\+\*\^\(\)\\\{\}\w]/g, '');
        val = val.replace(/\.{2,}/g, '.');
        if (val !== input.value) {
            input.value = val;
        }
    }

    if (qIndex !== undefined && qIndex !== null && typeof selectExamShortAnswer === 'function') {
        selectExamShortAnswer(qIndex, input.value);
    }
    if (previewId && typeof updateMathPreview === 'function') {
        updateMathPreview(input.value, previewId);
    }
}
window.handleSaInput = handleSaInput;

// 11. Render HTML Bàn phím ảo riêng biệt
function renderCustomKeypadHtml(inputId, previewId, qIndex) {
    const kpId = `${inputId}_keypad`;
    return `
        <div class="hntn-keypad-header">
            <span class="hntn-keypad-title">
                <i class="ri-keyboard-box-line" style="color: #2563eb;"></i> Bàn phím số & toán
            </span>
            <div class="hntn-keypad-actions">
                <button type="button" class="hntn-kp-toggle-btn active" id="${inputId}_safebtn" onclick="keypadToggleSafeMode('${inputId}', this)" title="Chế độ an toàn: chặn nhập nhầm chữ cái và ký tự lạ">
                    <i class="ri-lock-2-line"></i> Khóa số: BẬT
                </button>
                <button type="button" class="hntn-kp-toggle-btn" onclick="keypadToggleCollapse('${kpId}', this)">
                    <i class="ri-keyboard-line"></i> Thu gọn ▴
                </button>
            </div>
        </div>
        <div class="hntn-custom-keypad" id="${kpId}" role="toolbar" aria-label="Bàn phím nhập đáp án ngắn">
            <div class="hntn-kp-math-row">
                <button type="button" class="hntn-kp-math-btn" onclick="keypadInsertChar('${inputId}', '${previewId}', '/', ${qIndex})" title="Phân số (a/b)">a/b</button>
                <button type="button" class="hntn-kp-math-btn" onclick="keypadInsertChar('${inputId}', '${previewId}', '\\\\sqrt{}', ${qIndex})" title="Căn bậc hai">√x</button>
                <button type="button" class="hntn-kp-math-btn" onclick="keypadInsertChar('${inputId}', '${previewId}', '^2', ${qIndex})" title="Bình phương">x²</button>
                <button type="button" class="hntn-kp-math-btn" onclick="keypadInsertChar('${inputId}', '${previewId}', '\\\\pi', ${qIndex})" title="Số Pi">π</button>
                <button type="button" class="hntn-kp-math-btn" onclick="keypadInsertChar('${inputId}', '${previewId}', '(', ${qIndex})" title="Mở ngoặc">(</button>
                <button type="button" class="hntn-kp-math-btn" onclick="keypadInsertChar('${inputId}', '${previewId}', ')', ${qIndex})" title="Đóng ngoặc">)</button>
            </div>
            <div class="hntn-kp-numpad">
                <button type="button" class="hntn-kp-key key-num" onclick="keypadInsertChar('${inputId}', '${previewId}', '7', ${qIndex})">7</button>
                <button type="button" class="hntn-kp-key key-num" onclick="keypadInsertChar('${inputId}', '${previewId}', '8', ${qIndex})">8</button>
                <button type="button" class="hntn-kp-key key-num" onclick="keypadInsertChar('${inputId}', '${previewId}', '9', ${qIndex})">9</button>
                <button type="button" class="hntn-kp-key key-backspace" onclick="keypadBackspace('${inputId}', '${previewId}', ${qIndex})" title="Xóa 1 ký tự">⌫</button>

                <button type="button" class="hntn-kp-key key-num" onclick="keypadInsertChar('${inputId}', '${previewId}', '4', ${qIndex})">4</button>
                <button type="button" class="hntn-kp-key key-num" onclick="keypadInsertChar('${inputId}', '${previewId}', '5', ${qIndex})">5</button>
                <button type="button" class="hntn-kp-key key-num" onclick="keypadInsertChar('${inputId}', '${previewId}', '6', ${qIndex})">6</button>
                <button type="button" class="hntn-kp-key key-clear" onclick="keypadClear('${inputId}', '${previewId}', ${qIndex})" title="Xóa toàn bộ">C</button>

                <button type="button" class="hntn-kp-key key-num" onclick="keypadInsertChar('${inputId}', '${previewId}', '1', ${qIndex})">1</button>
                <button type="button" class="hntn-kp-key key-num" onclick="keypadInsertChar('${inputId}', '${previewId}', '2', ${qIndex})">2</button>
                <button type="button" class="hntn-kp-key key-num" onclick="keypadInsertChar('${inputId}', '${previewId}', '3', ${qIndex})">3</button>
                <button type="button" class="hntn-kp-key key-sign" onclick="keypadToggleSign('${inputId}', '${previewId}', ${qIndex})" title="Đảo dấu âm / dương">±</button>

                <button type="button" class="hntn-kp-key key-num" onclick="keypadInsertChar('${inputId}', '${previewId}', '0', ${qIndex})">0</button>
                <button type="button" class="hntn-kp-key key-op" onclick="keypadInsertChar('${inputId}', '${previewId}', '.', ${qIndex})" title="Dấu thập phân">.</button>
                <button type="button" class="hntn-kp-key key-op" onclick="keypadInsertChar('${inputId}', '${previewId}', ',', ${qIndex})" title="Dấu phẩy">,</button>
                <button type="button" class="hntn-kp-key key-op" onclick="keypadInsertChar('${inputId}', '${previewId}', '-', ${qIndex})" title="Dấu trừ">-</button>
            </div>
        </div>
    `;
}
window.renderCustomKeypadHtml = renderCustomKeypadHtml;

function renderMathToolbarHtml(inputId, previewId) {
    const symbols = [
        { label: '√x', insert: '\\sqrt{}' },
        { label: 'a/b', insert: '\\frac{}{}' },
        { label: 'x²', insert: '^2' },
        { label: 'xⁿ', insert: '^{}' },
        { label: 'π', insert: '\\pi' },
        { label: '±', insert: '\\pm' },
        { label: '≤', insert: '\\le' },
        { label: '≥', insert: '\\ge' },
        { label: '≠', insert: '\\ne' },
        { label: '×', insert: '\\times' },
        { label: '÷', insert: '\\div' },
        { label: '°', insert: '^\\circ' },
        { label: 'Δ', insert: '\\Delta' },
        { label: 'α', insert: '\\alpha' },
        { label: 'β', insert: '\\beta' },
        { label: '∞', insert: '\\infty' }
    ];
    let btns = symbols.map(s => 
        `<button type="button" class="azota-math-btn" onclick="insertMathSymbol('${inputId}', '${previewId}', '${s.insert}')" title="Chèn ký hiệu ${s.label}">${s.label}</button>`
    ).join('');
    return `<div class="azota-math-toolbar">${btns}</div>`;
}
window.renderMathToolbarHtml = renderMathToolbarHtml;

function insertMathSymbol(inputElemId, previewId, symbol) {
    const input = document.getElementById(inputElemId);
    if (!input) return;
    const start = (input.selectionStart !== undefined) ? input.selectionStart : input.value.length;
    const end = (input.selectionEnd !== undefined) ? input.selectionEnd : input.value.length;
    const oldVal = input.value;
    input.value = oldVal.substring(0, start) + symbol + oldVal.substring(end);
    
    // Đặt con trỏ thông minh (nếu chèn cặp ngoặc {} thì trỏ vào giữa)
    let newCursorPos = start + symbol.length;
    if (symbol.includes('{}')) {
        newCursorPos = start + symbol.indexOf('{}') + 1;
    }
    input.focus();
    if (input.setSelectionRange) input.setSelectionRange(newCursorPos, newCursorPos);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    updateMathPreview(input.value, previewId);
}
window.insertMathSymbol = insertMathSymbol;

function updateMathPreview(val, previewId) {
    const previewBox = document.getElementById(previewId);
    if (!previewBox) return;
    const trimmed = String(val || '').trim();
    if (!trimmed) {
        previewBox.classList.remove('active');
        previewBox.style.display = 'none';
        return;
    }
    previewBox.classList.add('active');
    previewBox.style.display = 'flex';
    const renderTarget = previewBox.querySelector('.preview-render');
    if (renderTarget) {
        renderTarget.innerHTML = `$${trimmed}$`;
        if (window.MathJax && MathJax.typesetPromise) {
            MathJax.typesetPromise([renderTarget]).catch(() => {});
        }
    }
}
window.updateMathPreview = updateMathPreview;

function initOfflineDetection() {
    function updateOnlineStatus(isOnline) {
        let banner = document.getElementById('hntnOfflineBanner');
        if (!banner) return;
        if (!isOnline) {
            banner.classList.remove('online-recovered');
            banner.innerHTML = `<i class="ri-wifi-off-line"></i> <span>Mất kết nối Internet - Đã kích hoạt chế độ Offline. Mọi câu trả lời của bạn vẫn được lưu an toàn trên máy!</span>`;
            banner.style.display = 'flex';
        } else {
            banner.classList.add('online-recovered');
            banner.innerHTML = `<i class="ri-wifi-line"></i> <span>Đã kết nối lại Internet - Tiếp tục đồng bộ bài làm an toàn!</span>`;
            banner.style.display = 'flex';
            setTimeout(() => {
                if (banner && banner.classList.contains('online-recovered')) {
                    banner.style.display = 'none';
                }
            }, 3500);
        }
    }

    window.addEventListener('offline', () => updateOnlineStatus(false));
    window.addEventListener('online', () => updateOnlineStatus(true));
}
window.initOfflineDetection = initOfflineDetection;

function initKeyboardShortcuts() {
    document.addEventListener('keydown', function(e) {
        const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
        if (tag === 'input' || tag === 'textarea' || (e.target && e.target.isContentEditable)) return;
        if (typeof currentMode !== 'undefined' && currentMode === 'edit') return;
        
        const quizContainer = document.getElementById('quiz-container');
        if (!quizContainer || quizContainer.style.display === 'none') return;

        const key = e.key.toUpperCase();

        const optKeys = { '1': 0, '2': 1, '3': 2, '4': 3, 'A': 0, 'B': 1, 'C': 2, 'D': 3 };
        if (key in optKeys) {
            const optIndex = optKeys[key];
            handleKeyboardSelectOption(optIndex);
        } else if (key === 'F') {
            handleKeyboardToggleFlag();
        } else if (key === 'ARROWDOWN' || key === 'J' || key === 'N') {
            handleKeyboardNavQuestion(1);
        } else if (key === 'ARROWUP' || key === 'K' || key === 'P') {
            handleKeyboardNavQuestion(-1);
        }
    });
}
window.initKeyboardShortcuts = initKeyboardShortcuts;

function getFocusedQuestionIndex() {
    if (typeof currentMode !== 'undefined' && currentMode === 'practice') {
        return typeof currentQuestionIndex !== 'undefined' ? currentQuestionIndex : 0;
    }
    const qCards = document.querySelectorAll('.azota-question-card');
    if (!qCards.length) return 0;
    const headerHeight = 90;
    for (let i = 0; i < qCards.length; i++) {
        const rect = qCards[i].getBoundingClientRect();
        if (rect.bottom > headerHeight + 60 && rect.top < window.innerHeight * 0.6) {
            return i;
        }
    }
    return 0;
}

function handleKeyboardSelectOption(optIndex) {
    const qIndex = getFocusedQuestionIndex();
    if (!currentData || !currentData[qIndex]) return;
    const q = currentData[qIndex];
    const qType = typeof getRealQuestionType === 'function' ? getRealQuestionType(q) : 'mcq';
    
    if (typeof currentMode !== 'undefined' && currentMode === 'practice') {
        if (qType === 'mcq' && typeof checkPracticeAnswer === 'function') {
            checkPracticeAnswer(optIndex);
        }
    } else {
        if (qType === 'mcq' && typeof selectExamOption === 'function') {
            selectExamOption(qIndex, optIndex);
            const lbl = document.getElementById(`exam_opt_${qIndex}_${optIndex}`);
            if (lbl) {
                lbl.classList.add('selected');
                lbl.focus();
            }
        }
    }
}

function handleKeyboardToggleFlag() {
    if (typeof currentMode !== 'undefined' && currentMode !== 'exam') return;
    const qIndex = getFocusedQuestionIndex();
    if (typeof toggleFlagQuestion === 'function') {
        toggleFlagQuestion(qIndex);
        const isFlag = !!flaggedQuestions[qIndex];
        if (typeof showToast === 'function') {
            showToast(isFlag ? `🚩 Đã đánh dấu phân vân Câu ${qIndex + 1}` : `Đã bỏ đánh dấu Câu ${qIndex + 1}`, "info");
        }
    }
}

function handleKeyboardNavQuestion(direction) {
    if (typeof currentMode !== 'undefined' && currentMode === 'practice') {
        if (direction > 0) {
            if (currentQuestionIndex >= currentData.length - 1) {
                if (typeof showToast === 'function') {
                    showToast("Bạn đang ở câu hỏi cuối cùng. Nhấn nộp bài để xem kết quả.", "info");
                }
                return;
            }
            if (typeof nextPracticeQuestion === 'function') nextPracticeQuestion();
        } else if (direction < 0 && typeof prevPracticeQuestion === 'function') {
            prevPracticeQuestion();
        }
    } else {
        const curr = getFocusedQuestionIndex();
        const next = Math.max(0, Math.min(currentData.length - 1, curr + direction));
        if (typeof scrollToQuestion === 'function') scrollToQuestion(next);
    }
}

function renderQuizSkeleton() {
    const container = document.getElementById('quiz-container');
    if (!container) return;
    let html = '';
    for (let i = 0; i < 3; i++) {
        html += `
            <div class="hntn-skeleton-card">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px;">
                    <div class="hntn-shimmer" style="width: 130px; height: 28px;"></div>
                    <div class="hntn-shimmer" style="width: 110px; height: 28px;"></div>
                </div>
                <div class="hntn-shimmer" style="width: 92%; height: 20px; margin-bottom: 10px;"></div>
                <div class="hntn-shimmer" style="width: 65%; height: 20px; margin-bottom: 22px;"></div>
                <div style="display: flex; flex-direction: column; gap: 10px;">
                    <div class="hntn-shimmer" style="width: 100%; height: 48px; border-radius: 8px;"></div>
                    <div class="hntn-shimmer" style="width: 100%; height: 48px; border-radius: 8px;"></div>
                    <div class="hntn-shimmer" style="width: 100%; height: 48px; border-radius: 8px;"></div>
                    <div class="hntn-shimmer" style="width: 100%; height: 48px; border-radius: 8px;"></div>
                </div>
            </div>
        `;
    }
    container.innerHTML = html;
}
window.renderQuizSkeleton = renderQuizSkeleton;

function scrollToReviewQuestion(qIndex) {
    if (typeof switchResultView === 'function') {
        switchResultView('review', false);
    }

    const card = document.getElementById(`review_q_${qIndex}`);
    if (card && card.style.display === 'none') {
        if (typeof filterReviewQuestions === 'function') {
            filterReviewQuestions('all');
        } else {
            card.style.display = 'block';
        }
    }

    setTimeout(() => {
        const targetCard = document.getElementById(`review_q_${qIndex}`);
        if (!targetCard) return;

        targetCard.style.display = 'block';
        const header = document.getElementById('studentHeader');
        const hOffset = (header && header.style.display !== 'none') ? header.offsetHeight : 70;
        const rect = targetCard.getBoundingClientRect();
        const scrollY = window.pageYOffset !== undefined ? window.pageYOffset : (document.documentElement || document.body.parentNode || document.body).scrollTop;
        const targetTop = rect.top + scrollY - hOffset - 15;

        window.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });

        targetCard.style.transition = 'box-shadow 0.3s ease, border-color 0.3s ease, transform 0.2s ease';
        targetCard.style.boxShadow = '0 0 0 3px #3b82f6, 0 10px 25px -5px rgba(59, 130, 246, 0.25)';
        targetCard.style.borderColor = '#3b82f6';
        targetCard.style.transform = 'translateY(-2px)';
        setTimeout(() => {
            targetCard.style.boxShadow = '';
            targetCard.style.borderColor = '';
            targetCard.style.transform = '';
        }, 1800);
    }, 50);
}
window.scrollToReviewQuestion = scrollToReviewQuestion;

// ----------------------------------------------------
// TÍNH NĂNG AI THÔNG MINH: GỢI Ý ĐÁP ÁN, KIỂM TRA CHÉO & SINH CÂU TƯƠNG TỰ
// ----------------------------------------------------

function syncDataToEditorSafe() {
    if (typeof syncDataToEditor === 'function') {
        syncDataToEditor();
    } else {
        const codeEditor = document.getElementById('codeEditor');
        if (codeEditor) {
            if (typeof dataToEditorText === 'function') {
                if (codeEditor.tagName === 'TEXTAREA' || codeEditor.value !== undefined) {
                    codeEditor.value = dataToEditorText(currentData);
                } else {
                    codeEditor.innerHTML = dataToEditorText(currentData);
                }
            }
            if (typeof updateSyntaxHighlight === 'function') updateSyntaxHighlight();
        }
    }
}

window.confirmAISuggestedAnswer = function(qIndex, event) {
    if (event) event.stopPropagation();
    if (!currentData[qIndex]) return;
    delete currentData[qIndex].is_ai_suggested;
    delete currentData[qIndex].ai_suggestion_note;
    syncDataToEditorSafe();
    renderPreviewAll();
    if (typeof saveDraftToSession === 'function') saveDraftToSession();
    showToast("Đã xác nhận đáp án do AI đề xuất!");
};

window.runCrossCheckAI = async function() {
    const btn = document.getElementById('btnCrossCheckAI');
    if (!currentData || currentData.length === 0) {
        alert("Chưa có câu hỏi nào trong đề để kiểm tra chéo!");
        return;
    }
    const origHtml = btn ? btn.innerHTML : '';
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<i class="ri-loader-4-line ri-spin"></i> Đang đối chiếu...';
    }
    if (typeof showStudioLoader === 'function') {
        showStudioLoader({
            title: "⚖️ AI đang giải độc lập & kiểm tra chéo đáp án...",
            subtitle: "AI độc lập giải lại từng câu hỏi không nhìn trước đáp án gốc để tìm kiếm sai sót (10-30s)..."
        });
    }
    try {
        const lightweightQuiz = buildLightweightAIQuizPayload(currentData);
        const { res, data } = await postAIWithFallback('/api/teacher/cross_check_answers', {
            teacher_token: authToken || '',
            quiz_data: lightweightQuiz
        });
        if (typeof hideStudioLoader === 'function') hideStudioLoader();

        if (res.ok && data.status === 'success') {
            const rawQuiz = data.quiz_data || data.data || [];
            if (Array.isArray(rawQuiz) && rawQuiz.length > 0) {
                currentData = rawQuiz.map((q, idx) => mergeAIQuestionPreservingMeta(q, currentData[idx]));
            }
            const totalChecked = data.total_checked || data.total_questions || currentData.length;
            const mismatches = (data.mismatches_found !== undefined) ? data.mismatches_found : ((data.mismatch_count !== undefined) ? data.mismatch_count : (data.mismatches ? data.mismatches.length : 0));
            syncDataToEditorSafe();
            renderPreviewAll();
            if (typeof saveDraftToSession === 'function') saveDraftToSession();
            if (mismatches > 0) {
                setTimeout(() => {
                    const firstWarn = document.querySelector('.cross-check-warning-box');
                    if (firstWarn) {
                        firstWarn.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    }
                }, 300);
                alert(`⚠️ KẾT QUẢ KIỂM TRA CHÉO:\n\nĐã đối soát xong ${totalChecked} câu hỏi.\nPhát hiện ${mismatches} câu hỏi có đáp án AI giải KHÁC với đáp án ban đầu!\n\nHệ thống đã đánh dấu các khung cảnh báo MÀU CAM tại từng câu hỏi tương ứng để bạn rà soát và quyết định cập nhật.`);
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
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = origHtml || '<i class="ri-scales-3-line"></i> Kiểm tra chéo đáp án';
        }
        if (typeof hideStudioLoader === 'function') hideStudioLoader();
    }
};
window.crossCheckQuizAnswers = window.runCrossCheckAI;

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
    syncDataToEditorSafe();
    renderPreviewAll();
    if (typeof saveDraftToSession === 'function') saveDraftToSession();
    showToast("Đã cập nhật sang đáp án do AI giải!");
};

window.dismissAICrossCheck = function(qIndex) {
    if (!currentData[qIndex]) return;
    delete currentData[qIndex].has_cross_check_warning;
    delete currentData[qIndex].cross_check_info;
    renderPreviewAll();
    if (typeof saveDraftToSession === 'function') saveDraftToSession();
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
            ${baseQ.options.map(o => `<div>• ${escapeHtml(o)}</div>`).join('')}
        </div>`;
    }
    let ansHtml = baseQ.correct_answer ? `<div style="margin-top: 6px; font-size: 0.85rem; font-weight: 600; color: #16a34a;">Đáp án: ${escapeHtml(typeof baseQ.correct_answer === 'object' ? JSON.stringify(baseQ.correct_answer) : String(baseQ.correct_answer))}</div>` : '';

    if (preview) {
        preview.innerHTML = `
            <div style="font-weight: 700; color: #1e293b; margin-bottom: 4px;">Câu gốc (Câu ${qIndex + 1}):</div>
            <div style="color: #334155; line-height: 1.4;">${escapeHtml(qClean)}</div>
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
        modal.style.display = 'flex';
        if (window.MathJax && typeof window.MathJax.typesetPromise === 'function') {
            window.MathJax.typesetPromise([preview]).catch(() => {});
        }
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
                    let opts = Array.isArray(sq.options) ? sq.options.map(o => `<div style="padding: 2px 0;">• ${escapeHtml(o)}</div>`).join('') : '';
                    let ans = sq.correct_answer ? `<div style="margin-top: 6px; font-weight: 700; color: #16a34a;">Đáp án: ${escapeHtml(typeof sq.correct_answer === 'object' ? JSON.stringify(sq.correct_answer) : String(sq.correct_answer))}</div>` : '';
                    let exp = sq.explain ? `<div style="margin-top: 4px; font-size: 0.85rem; color: #64748b;"><b>Lời giải:</b> ${escapeHtml(sq.explain)}</div>` : '';
                    
                    sqCard.innerHTML = `
                        <div style="font-weight: 700; color: #7c3aed; margin-bottom: 4px;">Câu tương tự #${idx + 1}:</div>
                        <div style="color: #1e293b; margin-bottom: 6px;">${escapeHtml(sq.question || '')}</div>
                        ${opts ? `<div style="margin-left: 8px; color: #475569;">${opts}</div>` : ''}
                        ${ans}
                        ${exp}
                    `;
                    genList.appendChild(sqCard);
                });
                if (window.MathJax && typeof window.MathJax.typesetPromise === 'function') {
                    window.MathJax.typesetPromise([genList]).catch(() => {});
                }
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
    
    syncDataToEditorSafe();
    renderPreviewAll();
    if (typeof updateQCountBadge === 'function') updateQCountBadge();
    if (typeof saveDraftToSession === 'function') saveDraftToSession();
    closeSimilarModal();
    showToast(`Đã thêm ${activeGeneratedSimilarQuestions.length} câu hỏi mới vào đề thi!`);
};


// ========================================================
// HỆ THỐNG BẢO MẬT & CHỐNG GIAN LẬN THI THỬ (EXAM ANTI-CHEAT)
// CHỈ ÁP DỤNG DUY NHẤT TRONG CHẾ ĐỘ THI THỬ (EXAM MODE)
// TUYỆT ĐỐI KHÔNG ÁP DỤNG TRONG CHẾ ĐỘ LUYỆN TẬP HOẶC BIÊN SOẠN
// CÁC QUY TẮC:
// 1. NGHIÊM CẤM CHỤP MÀN HÌNH (PrtScn, Snipping Tool, Win+Shift+S, Cmd+Shift+3/4/5)
// 2. NGHIÊM CẤM QUAY MÀN HÌNH (WebRTC getDisplayMedia, MediaRecorder, Game Bar, Cmd+Shift+5)
// 3. MÀN CHẮN BẢO MẬT TỰ ĐỘNG KHI CỬA SỔ BỊ MẤT FOCUS (CHỐNG CHỤP/QUAY TỪ BÊN NGOÀI)
// 4. MỌI HÀNH VI ĐỀU BỊ GHI NHẬN VÀ CẢNH BÁO VI PHẠM (QUÁ 3 LẦN TỰ ĐỘNG THU BÀI)
// ========================================================
window.currentExamSessionId = null;
window.examTabSwitchCount = 0;
window.examAwayTimeTotal = 0;
window.examClientInstanceId = null;
window.examBroadcastChannel = null;
window.examAntiCheatActive = false;
window._examLeaveTimestamp = null;
window._examListeners = {};
window._examSessionHeartbeat = null;

function clearExamClipboard() {
    try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText('').catch(() => {});
        }
    } catch (err) {}
}

function flashAntiScreenShield() {
    const shield = document.getElementById('examScreenShield');
    if (shield) {
        shield.classList.add('active');
        shield.style.display = 'flex';
        setTimeout(() => {
            const isFocused = typeof document.hasFocus === 'function' ? document.hasFocus() : true;
            if (isFocused && shield) {
                shield.classList.remove('active');
                shield.style.display = 'none';
            }
        }, 800);
    }
}

function hookScreenRecordingAPIs() {
    // 1. Chặn API quay / chia sẻ màn hình trình duyệt (Loom, Screen Recorder, Browser Extensions)
    if (navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia) {
        if (!window._origGetDisplayMedia) {
            window._origGetDisplayMedia = navigator.mediaDevices.getDisplayMedia;
        }
        navigator.mediaDevices.getDisplayMedia = async function(...args) {
            if (window.examAntiCheatActive && shouldActivateExamSecurity(currentMode) && !document.body.classList.contains('quiz-completed')) {
                handleExamViolation('screen_record', 'Phát hiện hành vi kích hoạt quay màn hình hoặc chia sẻ màn hình bài thi!');
                throw new DOMException('Chế độ thi thử nghiêm cấm hành vi quay hoặc chia sẻ màn hình!', 'NotAllowedError');
            }
            return window._origGetDisplayMedia.apply(this, args);
        };
    }

    // 2. Chặn captureStream từ HTMLCanvasElement
    if (HTMLCanvasElement.prototype.captureStream) {
        if (!window._origCanvasCaptureStream) {
            window._origCanvasCaptureStream = HTMLCanvasElement.prototype.captureStream;
        }
        HTMLCanvasElement.prototype.captureStream = function(...args) {
            if (window.examAntiCheatActive && shouldActivateExamSecurity(currentMode) && !document.body.classList.contains('quiz-completed')) {
                handleExamViolation('screen_record', 'Phát hiện hành vi quay video canvas màn hình bài thi!');
                throw new DOMException('Chế độ thi thử nghiêm cấm quay video màn hình!', 'NotAllowedError');
            }
            return window._origCanvasCaptureStream.apply(this, args);
        };
    }

    // 3. Chặn MediaRecorder nếu cố tình ghi lại stream trong trang
    if (window.MediaRecorder) {
        if (!window._origMediaRecorder) {
            window._origMediaRecorder = window.MediaRecorder;
        }
        window.MediaRecorder = function(stream, options) {
            if (window.examAntiCheatActive && shouldActivateExamSecurity(currentMode) && !document.body.classList.contains('quiz-completed')) {
                handleExamViolation('screen_record', 'Phát hiện hành vi kích hoạt công cụ ghi hình (MediaRecorder) trong phòng thi!');
                throw new DOMException('Chế độ thi thử nghiêm cấm quay màn hình!', 'NotAllowedError');
            }
            return new window._origMediaRecorder(stream, options);
        };
        window.MediaRecorder.prototype = window._origMediaRecorder.prototype;
        window.MediaRecorder.isTypeSupported = window._origMediaRecorder.isTypeSupported;
    }
}

function initExamWatermark() {
    let wm = document.getElementById('examWatermarkOverlay');
    if (!wm) {
        wm = document.createElement('div');
        wm.id = 'examWatermarkOverlay';
        wm.className = 'exam-watermark-overlay';
        document.body.appendChild(wm);
    }
    
    const name = (typeof studentName !== 'undefined' && studentName) || (quizProgress && quizProgress.studentName) || 'Thí sinh';
    const sId = (window.currentExamSessionId || (quizProgress && quizProgress.sessionId) || '').slice(-6);
    const dateStr = new Date().toLocaleDateString('vi-VN');
    const line1 = `${name}${sId ? ' • #' + sId : ''} • ${dateStr}`;

    const rawTitle = String(
        window.currentQuizTitle ||
        (document.getElementById('studentQuizTitle') && document.getElementById('studentQuizTitle').innerText) ||
        ''
    ).trim();
    const shortTitle = rawTitle.length > 32 ? `${rawTitle.slice(0, 32).trim()}…` : rawTitle;
    const quizCode = String((typeof getCurrentQuizId === 'function' ? getCurrentQuizId() : '') || '').trim();
    let line2 = '';
    if (shortTitle && quizCode) {
        line2 = `${shortTitle} • ${quizCode}`;
    } else if (shortTitle) {
        line2 = shortTitle;
    } else if (quizCode) {
        line2 = `Mã đề: ${quizCode}`;
    }
    
    let itemsHtml = '';
    for (let i = 0; i < 24; i++) {
        itemsHtml += `<span class="exam-wm-item"><span class="exam-wm-line1">${escapeHtml(line1)}</span>${line2 ? `<span class="exam-wm-line2">${escapeHtml(line2)}</span>` : ''}</span>`;
    }
    wm.innerHTML = itemsHtml;
    wm.style.display = 'grid';
}

function destroyExamWatermark() {
    const wm = document.getElementById('examWatermarkOverlay');
    if (wm) {
        wm.style.display = 'none';
        wm.replaceChildren();
    }
}

function unhookScreenRecordingAPIs() {
    if (window._origGetDisplayMedia && navigator.mediaDevices) {
        navigator.mediaDevices.getDisplayMedia = window._origGetDisplayMedia;
        window._origGetDisplayMedia = null;
    }
    if (window._origCanvasCaptureStream && typeof HTMLCanvasElement !== 'undefined') {
        HTMLCanvasElement.prototype.captureStream = window._origCanvasCaptureStream;
        window._origCanvasCaptureStream = null;
    }
    if (window._origMediaRecorder) {
        window.MediaRecorder = window._origMediaRecorder;
        window._origMediaRecorder = null;
    }
}

function initExamAntiCheat() {
    // Áp dụng khi ở chế độ Thi thử hoặc bài thi có bật các tùy chọn bảo mật trong phòng thi (minimal-mode)
    if (!shouldActivateExamSecurity(currentMode) || !document.body.classList.contains('minimal-mode') || document.body.classList.contains('quiz-completed')) {
        destroyExamAntiCheat();
        return;
    }

    if (window.examAntiCheatActive) return;
    window.examAntiCheatActive = true;
    document.body.classList.add('exam-mode');

    // Chặn API quay màn hình trong chế độ thi thử
    hookScreenRecordingAPIs();

    // Kích hoạt Watermark bảo vệ bản quyền & chống chụp trộm (Mobile & Desktop)
    initExamWatermark();

    window.examTabSwitchCount = (quizProgress && quizProgress.tabSwitchCount) || 0;
    window._examLeaveTimestamp = null;

    const isTargetInsideAuthModal = (target) => {
        return Boolean(target && target.closest && (target.closest('#authContainer') || target.closest('#forgotPasswordModal')));
    };

    // 1. Chặn menu ngữ cảnh (chuột phải)
    const onContextMenu = (e) => {
        if (!window.examAntiCheatActive || !shouldActivateExamSecurity(currentMode) || document.body.classList.contains('quiz-completed')) return;
        if ((window.currentQuizSettings || {}).anti_copy === false) return;
        if (isTargetInsideAuthModal(e.target)) return;
        e.preventDefault();
        showToast("⚠️ Chế độ thi thử: Không cho phép mở menu chuột phải!", "warning");
        return false;
    };

    // 2. Chặn sao chép (copy/cut)
    const onCopyCut = (e) => {
        if (!window.examAntiCheatActive || !shouldActivateExamSecurity(currentMode) || document.body.classList.contains('quiz-completed')) return;
        if ((window.currentQuizSettings || {}).anti_copy === false) return;
        const target = e.target;
        if (isTargetInsideAuthModal(target) || (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable))) {
            return;
        }
        e.preventDefault();
        showToast("⚠️ Chế độ thi thử: Không cho phép sao chép nội dung câu hỏi!", "warning");
        return false;
    };

    // 3. Chặn dán vào các vùng ngoài ô trả lời tự luận
    const onPaste = (e) => {
        if (!window.examAntiCheatActive || !shouldActivateExamSecurity(currentMode) || document.body.classList.contains('quiz-completed')) return;
        if ((window.currentQuizSettings || {}).anti_copy === false) return;
        const target = e.target;
        if (isTargetInsideAuthModal(target) || (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable))) {
            return;
        }
        e.preventDefault();
        return false;
    };

    // 4. Chặn bôi đen câu hỏi trong đề thi
    const onSelectStart = (e) => {
        if (!window.examAntiCheatActive || !shouldActivateExamSecurity(currentMode) || document.body.classList.contains('quiz-completed')) return;
        if ((window.currentQuizSettings || {}).anti_copy === false) return;
        const target = e.target;
        if (isTargetInsideAuthModal(target) || (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable))) {
            return;
        }
        e.preventDefault();
        return false;
    };

    // 5. Chặn F12, DevTools, phím tắt chụp màn hình, phím tắt quay màn hình
    const onKeyDown = (e) => {
        if (!window.examAntiCheatActive || !shouldActivateExamSecurity(currentMode) || document.body.classList.contains('quiz-completed')) return;
        const key = e.key || '';
        const keyCode = e.keyCode || e.which;
        const ctrlOrCmd = e.ctrlKey || e.metaKey;

        // 5.0. Hỗ trợ phím Escape để đóng nhanh hộp thoại nộp bài thi
        if (key === 'Escape') {
            const submitModal = document.getElementById('examSubmitConfirmModal');
            if (submitModal && submitModal.style.display === 'flex') {
                e.preventDefault();
                e.stopPropagation();
                closeExamSubmitModal();
                return false;
            }
        }

        // 5.1. Phím PrintScreen (PrtScn)
        if (key === 'PrintScreen' || keyCode === 44) {
            e.preventDefault();
            e.stopPropagation();
            clearExamClipboard();
            flashAntiScreenShield();
            handleExamViolation('screenshot', 'Phát hiện hành vi chụp ảnh màn hình bài thi (phím PrintScreen)!');
            return false;
        }

        // 5.2. Tổ hợp phím chụp màn hình Snipping Tool & macOS (Shift + Win/Cmd + S / 3 / 4 / 5 / 6)
        if (ctrlOrCmd && e.shiftKey) {
            // macOS: Cmd + Shift + 3 / 4 / 5 / 6
            if (['3', '4', '5', '6'].includes(key)) {
                e.preventDefault();
                e.stopPropagation();
                clearExamClipboard();
                flashAntiScreenShield();
                const isRec = key === '5';
                const msg = isRec ? 'Phát hiện tổ hợp phím quay màn hình (Cmd + Shift + 5)!' : `Phát hiện tổ hợp phím chụp ảnh màn hình (Cmd + Shift + ${key})!`;
                handleExamViolation(isRec ? 'screen_record' : 'screenshot', msg);
                return false;
            }

            // Windows / Linux / macOS: Win/Ctrl + Shift + S (Snipping Tool / Screenshot)
            if (key === 'S' || key === 's' || keyCode === 83) {
                e.preventDefault();
                e.stopPropagation();
                clearExamClipboard();
                flashAntiScreenShield();
                handleExamViolation('screenshot', 'Phát hiện tổ hợp phím chụp ảnh màn hình (Shift + S)!');
                return false;
            }
        }

        // 5.3. Phím tắt quay màn hình Windows Game Bar (Win + G, Win + Alt + R) & Ctrl + Shift + R
        if (e.metaKey && (key === 'g' || key === 'G' || keyCode === 71)) {
            e.preventDefault();
            e.stopPropagation();
            handleExamViolation('screen_record', 'Phát hiện tổ hợp phím mở công cụ quay màn hình (Game Bar)!');
            return false;
        }
        if (e.metaKey && e.altKey && (key === 'r' || key === 'R' || keyCode === 82)) {
            e.preventDefault();
            e.stopPropagation();
            handleExamViolation('screen_record', 'Phát hiện tổ hợp phím quay video màn hình (Win + Alt + R)!');
            return false;
        }
        if (ctrlOrCmd && e.shiftKey && (key === 'R' || key === 'r' || keyCode === 82)) {
            e.preventDefault();
            e.stopPropagation();
            handleExamViolation('screen_record', 'Phát hiện tổ hợp phím quay video màn hình (Ctrl + Shift + R)!');
            return false;
        }

        // 5.4. F12
        if (key === 'F12' || keyCode === 123) {
            e.preventDefault();
            e.stopPropagation();
            showToast("⚠️ Chế độ thi thử: Phím F12 bị vô hiệu hóa!", "warning");
            return false;
        }

        // 5.5. Ctrl+Shift+I / J / C (DevTools)
        if (ctrlOrCmd && e.shiftKey && ['I', 'i', 'J', 'j', 'C', 'c'].includes(key)) {
            e.preventDefault();
            e.stopPropagation();
            showToast("⚠️ Chế độ thi thử: Không cho phép mở công cụ nhà phát triển!", "warning");
            return false;
        }

        // 5.6. Ctrl+U (Xem mã nguồn trang)
        if (ctrlOrCmd && (key === 'u' || key === 'U')) {
            e.preventDefault();
            e.stopPropagation();
            showToast("⚠️ Chế độ thi thử: Không cho phép xem mã nguồn trang!", "warning");
            return false;
        }

        // 5.7. Ctrl+S (Lưu trang) / Ctrl+P (In trang)
        if (ctrlOrCmd && ['s', 'S', 'p', 'P'].includes(key)) {
            e.preventDefault();
            e.stopPropagation();
            return false;
        }
    };

    // 5.8. Lắng nghe thêm keyup cho phím PrintScreen (vì Chrome/Windows thường gửi PrintScreen qua keyup)
    const onKeyUp = (e) => {
        if (!window.examAntiCheatActive || !shouldActivateExamSecurity(currentMode) || document.body.classList.contains('quiz-completed')) return;
        const key = e.key || '';
        const keyCode = e.keyCode || e.which;
        if (key === 'PrintScreen' || keyCode === 44) {
            e.preventDefault();
            e.stopPropagation();
            clearExamClipboard();
            flashAntiScreenShield();
            handleExamViolation('screenshot', 'Phát hiện hành vi chụp ảnh màn hình bài thi (phím PrintScreen)!');
        }
    };

    // 5.9. Chặn in trang / xuất trang (Print to PDF)
    const onBeforePrint = (e) => {
        if (!window.examAntiCheatActive || !shouldActivateExamSecurity(currentMode) || document.body.classList.contains('quiz-completed')) return;
        if (e && e.preventDefault) e.preventDefault();
        handleExamViolation('print_or_screenshot', 'Không cho phép in hoặc chụp lưu toàn bộ trang đề thi!');
        return false;
    };

    // 6. Phát hiện chuyển tab hoặc rời cửa sổ (visibilitychange & blur/focus)
    const isExamAuthModalOpen = () => {
        if (window._examAuthPopupInProgress) return true;
        const authBox = document.getElementById('authContainer');
        const forgotModal = document.getElementById('forgotPasswordModal');
        const authOpen = Boolean(authBox && authBox.classList.contains('modal-mode') && !authBox.classList.contains('hidden') && authBox.style.display !== 'none');
        const forgotOpen = Boolean(forgotModal && forgotModal.style.display === 'flex');
        return authOpen || forgotOpen;
    };

    const onVisibilityChange = () => {
        if (!window.examAntiCheatActive || !shouldActivateExamSecurity(currentMode) || document.body.classList.contains('quiz-completed')) return;
        const submitModal = document.getElementById('examSubmitConfirmModal');
        if ((submitModal && submitModal.style.display === 'flex') || isExamAuthModalOpen()) {
            window._examLeaveTimestamp = null;
            return;
        }
        if (document.visibilityState === 'hidden') {
            window._examLeaveTimestamp = Date.now();
            const shield = document.getElementById('examScreenShield');
            if (shield) {
                shield.classList.add('active');
                shield.style.display = 'flex';
            }
        } else if (document.visibilityState === 'visible') {
            const shield = document.getElementById('examScreenShield');
            if (shield) {
                shield.classList.remove('active');
                shield.style.display = 'none';
            }
            clearExamClipboard();
            if (window._examLeaveTimestamp) {
                const awayDurationMs = Date.now() - window._examLeaveTimestamp;
                window._examLeaveTimestamp = null;
                if (awayDurationMs >= 800) {
                    const awaySeconds = Math.max(1, Math.round(awayDurationMs / 1000));
                    window.examAwayTimeTotal = (window.examAwayTimeTotal || 0) + awaySeconds;
                    handleExamViolation('tab_switch', `Bạn vừa rời tab thi trong ${awaySeconds} giây!`);
                }
            }
        }
    };

    const onWindowBlur = () => {
        if (!window.examAntiCheatActive || !shouldActivateExamSecurity(currentMode) || document.body.classList.contains('quiz-completed')) return;
        const submitModal = document.getElementById('examSubmitConfirmModal');
        if ((submitModal && submitModal.style.display === 'flex') || isExamAuthModalOpen()) {
            window._examLeaveTimestamp = null;
            return;
        }
        if (!window._examLeaveTimestamp) {
            window._examLeaveTimestamp = Date.now();
        }
        // Kích hoạt màn chắn bảo mật che nội dung bài thi chống chụp màn hình bằng Snipping Tool hoặc phần mềm ngoài
        const shield = document.getElementById('examScreenShield');
        if (shield) {
            shield.classList.add('active');
            shield.style.display = 'flex';
        }
    };

    const onWindowFocus = () => {
        if (!window.examAntiCheatActive || !shouldActivateExamSecurity(currentMode) || document.body.classList.contains('quiz-completed')) return;
        const submitModal = document.getElementById('examSubmitConfirmModal');
        if ((submitModal && submitModal.style.display === 'flex') || isExamAuthModalOpen()) {
            const shield = document.getElementById('examScreenShield');
            if (shield) {
                shield.classList.remove('active');
                shield.style.display = 'none';
            }
            window._examLeaveTimestamp = null;
            return;
        }
        
        // Hạ màn chắn bảo mật khi học sinh quay lại bài thi
        const shield = document.getElementById('examScreenShield');
        if (shield) {
            shield.classList.remove('active');
            shield.style.display = 'none';
        }

        // Xoá clipboard để vô hiệu hoá ảnh chụp từ Snipping Tool ngoài
        clearExamClipboard();

        if (window._examLeaveTimestamp) {
            const awayDurationMs = Date.now() - window._examLeaveTimestamp;
            window._examLeaveTimestamp = null;
            if (awayDurationMs >= 800) {
                const awaySeconds = Math.max(1, Math.round(awayDurationMs / 1000));
                window.examAwayTimeTotal = (window.examAwayTimeTotal || 0) + awaySeconds;
                handleExamViolation('window_blur', `Bạn vừa chuyển cửa sổ hoặc rời màn hình làm bài trong ${awaySeconds} giây!`);
            }
        }
    };

    // 7. Giám sát toàn màn hình (fullscreenchange) & tự kích hoạt lại fullscreen ở tương tác đầu tiên nếu bị trình duyệt chặn
    const onFullscreenChange = () => {
        if (!window.examAntiCheatActive || !shouldEnforceExamFullscreen(currentMode) || document.body.classList.contains('quiz-completed')) return;
        const submitModal = document.getElementById('examSubmitConfirmModal');
        if ((submitModal && submitModal.style.display === 'flex') || isExamAuthModalOpen()) return;
        if (!document.fullscreenElement) {
            handleExamViolation('fullscreen_exit', 'Bạn vừa thoát khỏi chế độ toàn màn hình bài thi!');
        }
    };

    const onExamPointerDown = (e) => {
        if (!window.examAntiCheatActive || !shouldEnforceExamFullscreen(currentMode) || document.body.classList.contains('quiz-completed')) return;
        if (document.fullscreenElement) return;
        const target = e.target;
        if (target && target.closest && (target.closest('#examViolationModal') || target.closest('#examSubmitConfirmModal') || target.closest('#examSessionConflictModal') || target.closest('#authContainer') || target.closest('#forgotPasswordModal'))) {
            return;
        }
        if (target && target.closest && target.closest('#quiz-container') && document.documentElement && document.documentElement.requestFullscreen) {
            document.documentElement.requestFullscreen().catch(() => {});
        }
    };

    window._examListeners = {
        contextmenu: onContextMenu,
        copy: onCopyCut,
        cut: onCopyCut,
        paste: onPaste,
        selectstart: onSelectStart,
        keydown: onKeyDown,
        keyup: onKeyUp,
        beforeprint: onBeforePrint,
        visibilitychange: onVisibilityChange,
        blur: onWindowBlur,
        focus: onWindowFocus,
        fullscreenchange: onFullscreenChange,
        webkitfullscreenchange: onFullscreenChange,
        pointerdown: onExamPointerDown
    };

    document.addEventListener('contextmenu', onContextMenu, true);
    document.addEventListener('copy', onCopyCut, true);
    document.addEventListener('cut', onCopyCut, true);
    document.addEventListener('paste', onPaste, true);
    document.addEventListener('selectstart', onSelectStart, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('beforeprint', onBeforePrint);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('focus', onWindowFocus);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange);
    document.addEventListener('pointerdown', onExamPointerDown, true);
}

function destroyExamAntiCheat() {
    window.examAntiCheatActive = false;
    document.body.classList.remove('exam-mode');

    // Gỡ chặn API quay màn hình
    unhookScreenRecordingAPIs();

    // Gỡ bỏ Watermark
    destroyExamWatermark();

    // Ẩn màn chắn bảo mật
    const shield = document.getElementById('examScreenShield');
    if (shield) {
        shield.classList.remove('active');
        shield.style.display = 'none';
    }

    if (window._examListeners) {
        if (window._examListeners.contextmenu) document.removeEventListener('contextmenu', window._examListeners.contextmenu, true);
        if (window._examListeners.copy) document.removeEventListener('copy', window._examListeners.copy, true);
        if (window._examListeners.cut) document.removeEventListener('cut', window._examListeners.cut, true);
        if (window._examListeners.paste) document.removeEventListener('paste', window._examListeners.paste, true);
        if (window._examListeners.selectstart) document.removeEventListener('selectstart', window._examListeners.selectstart, true);
        if (window._examListeners.keydown) window.removeEventListener('keydown', window._examListeners.keydown, true);
        if (window._examListeners.keyup) window.removeEventListener('keyup', window._examListeners.keyup, true);
        if (window._examListeners.beforeprint) window.removeEventListener('beforeprint', window._examListeners.beforeprint);
        if (window._examListeners.visibilitychange) document.removeEventListener('visibilitychange', window._examListeners.visibilitychange);
        if (window._examListeners.blur) window.removeEventListener('blur', window._examListeners.blur);
        if (window._examListeners.focus) window.removeEventListener('focus', window._examListeners.focus);
        if (window._examListeners.fullscreenchange) document.removeEventListener('fullscreenchange', window._examListeners.fullscreenchange);
        if (window._examListeners.webkitfullscreenchange) document.removeEventListener('webkitfullscreenchange', window._examListeners.webkitfullscreenchange);
        if (window._examListeners.pointerdown) document.removeEventListener('pointerdown', window._examListeners.pointerdown, true);
        window._examListeners = {};
    }

    closeExamViolationModal();
    closeExamSubmitModal();
}

function handleExamViolation(reason, msg) {
    if (!window.examAntiCheatActive || !document.body.classList.contains('minimal-mode') || document.body.classList.contains('quiz-completed')) return;

    // Không kích hoạt cảnh báo vi phạm nếu người dùng đang ở trong hộp thoại xác nhận nộp bài hoặc cửa sổ đăng nhập
    const submitModal = document.getElementById('examSubmitConfirmModal');
    if (submitModal && submitModal.style.display === 'flex') return;
    if (typeof window.isExamAuthModalOpen === 'function' && window.isExamAuthModalOpen()) return;

    const st = window.currentQuizSettings || {};
    // Nếu giáo viên tắt giám sát chuyển tab
    if (st.detect_tab === false && (reason === 'tab_switch' || reason === 'window_blur')) {
        return;
    }

    window.examTabSwitchCount = (window.examTabSwitchCount || 0) + 1;
    if (quizProgress) {
        quizProgress.tabSwitchCount = window.examTabSwitchCount;
        saveProgressToLocal();
    }

    const count = window.examTabSwitchCount;
    const maxViolations = (st.max_tab_violations !== undefined && st.max_tab_violations !== null) ? parseInt(st.max_tab_violations, 10) : 3;

    if (maxViolations > 0 && count >= maxViolations) {
        closeExamViolationModal();
        alert(`🚨 VI PHẠM QUY CHẾ THI!\n\nBạn đã vi phạm quy chế thi ${count} lần (vượt quá giới hạn ${maxViolations} lần cho phép do chụp màn hình, quay màn hình hoặc rời màn hình làm bài).\n\nHệ thống tự động dừng thời gian và thu bài nộp ngay bây giờ.`);
        submitExam(false, true);
        return;
    }

    showExamViolationModal(count, maxViolations > 0 ? maxViolations : "Không giới hạn", msg);
}

function showExamViolationModal(count, maxViolations, detailMsg) {
    const modal = document.getElementById('examViolationModal');
    if (!modal) return;

    const countEl = document.getElementById('examViolationCount');
    if (countEl) countEl.innerText = `${count} / ${maxViolations}`;

    const titleEl = document.getElementById('examViolationTitle');
    if (titleEl) {
        const lowerMsg = (detailMsg || '').toLowerCase();
        if (lowerMsg.includes('chụp') || lowerMsg.includes('screenshot') || lowerMsg.includes('printscreen')) {
            titleEl.innerHTML = '<i class="ri-camera-lens-fill" style="color: #dc2626;"></i> CẢNH BÁO: PHÁT HIỆN HÀNH VI CHỤP MÀN HÌNH!';
        } else if (lowerMsg.includes('quay') || lowerMsg.includes('ghi hình') || lowerMsg.includes('chia sẻ')) {
            titleEl.innerHTML = '<i class="ri-record-circle-fill" style="color: #dc2626;"></i> CẢNH BÁO: PHÁT HIỆN HÀNH VI QUAY MÀN HÌNH!';
        } else {
            titleEl.innerHTML = '<i class="ri-alarm-warning-fill" style="color: #dc2626;"></i> CẢNH BÁO RỜI MÀN HÌNH BÀI THI!';
        }
    }

    const descEl = document.getElementById('examViolationDesc');
    if (descEl) {
        const remainingText = (typeof maxViolations === 'number' && maxViolations > 0) 
            ? `Bạn còn <b>${maxViolations - count}</b> lần cảnh báo trước khi bài thi bị tự động thu bài và chấm điểm!`
            : `Hệ thống ghi nhận vi phạm để báo cáo cho giáo viên phụ trách.`;
        descEl.innerHTML = `
            ${detailMsg ? `<div style="font-size: 0.95rem; color: #dc2626; font-weight: 700; margin-bottom: 8px;"><i class="ri-error-warning-fill"></i> ${escapeHtml(detailMsg)}</div>` : ''}
            <div>Thí sinh tuyệt đối <b>không được phép chụp ảnh màn hình, quay video màn hình, chia sẻ màn hình</b>, chuyển tab hoặc rời khỏi chế độ toàn màn hình trong suốt thời gian làm bài thi.</div>
            <div style="margin-top: 8px; font-weight: 700; color: #b91c1c;">${remainingText}</div>
        `;
    }

    modal.style.display = 'flex';
}

function dismissExamViolationModal() {
    closeExamViolationModal();
    if (shouldEnforceExamFullscreen(currentMode) && !document.fullscreenElement && document.documentElement.requestFullscreen) {
        document.documentElement.requestFullscreen().catch(() => {});
    }
}

function closeExamViolationModal() {
    const modal = document.getElementById('examViolationModal');
    if (modal) modal.style.display = 'none';
}

// ========================================================
// QUẢN TRỊ PHIÊN THI DUY NHẤT (SESSION EXAM UNIQUE)
// ========================================================
function initExamSessionUnique(quizId) {
    if (!quizId || !shouldActivateExamSecurity(currentMode)) return;

    if (!window.examClientInstanceId) {
        window.examClientInstanceId = 'inst_' + Date.now() + '_' + Math.random().toString(36).substr(2, 7);
    }
    const currentInst = window.examClientInstanceId;
    const storageKey = `hntn_exam_active_${quizId}`;

    // 1. Kiểm tra trạng thái tab đang hoạt động từ localStorage
    try {
        const raw = localStorage.getItem(storageKey);
        if (raw) {
            const data = JSON.parse(raw);
            const now = Date.now();
            if (data && data.instanceId && data.instanceId !== currentInst && (now - (data.ts || 0) < 15000)) {
                showExamSessionConflictModal();
            }
        }
    } catch (e) {
        console.warn("Storage check error:", e);
    }

    // 2. Thiết lập kênh BroadcastChannel để phát hiện xung đột thời gian thực
    try {
        if (window.BroadcastChannel) {
            if (window.examBroadcastChannel) {
                window.examBroadcastChannel.close();
            }
            window.examBroadcastChannel = new BroadcastChannel(`hntn_exam_channel_${quizId}`);
            
            window.examBroadcastChannel.postMessage({
                type: 'EXAM_TAB_OPENED',
                instanceId: currentInst,
                sessionId: window.currentExamSessionId
            });

            window.examBroadcastChannel.onmessage = (event) => {
                const msg = event.data;
                if (!msg || !window.examAntiCheatActive || !shouldActivateExamSecurity(currentMode) || document.body.classList.contains('quiz-completed')) return;

                if (msg.type === 'EXAM_TAB_OPENED' && msg.instanceId !== currentInst) {
                    window.examBroadcastChannel.postMessage({
                        type: 'EXAM_TAB_ALREADY_ACTIVE',
                        instanceId: currentInst,
                        sessionId: window.currentExamSessionId
                    });
                } else if (msg.type === 'EXAM_TAB_ALREADY_ACTIVE' && msg.instanceId !== currentInst) {
                    showExamSessionConflictModal();
                } else if (msg.type === 'EXAM_SESSION_CLAIMED' && msg.instanceId !== currentInst) {
                    showExamSessionConflictModal();
                }
            };
        }
    } catch (e) {
        console.warn("BroadcastChannel error:", e);
    }

    // 3. Heartbeat định kỳ cập nhật quyền sở hữu phiên
    clearInterval(window._examSessionHeartbeat);
    window._examSessionHeartbeat = setInterval(() => {
        if (!window.examAntiCheatActive || !shouldActivateExamSecurity(currentMode) || document.body.classList.contains('quiz-completed')) {
            clearInterval(window._examSessionHeartbeat);
            return;
        }
        try {
            localStorage.setItem(storageKey, JSON.stringify({
                instanceId: currentInst,
                sessionId: window.currentExamSessionId,
                ts: Date.now()
            }));
        } catch (e) {}
    }, 4000);
}

function showExamSessionConflictModal() {
    const modal = document.getElementById('examSessionConflictModal');
    if (modal) modal.style.display = 'flex';
}

function closeExamSessionConflictModal() {
    const modal = document.getElementById('examSessionConflictModal');
    if (modal) modal.style.display = 'none';
}

function claimExamSessionHere() {
    const quizId = getCurrentQuizId();
    if (!quizId) return;

    closeExamSessionConflictModal();
    if (!window.examClientInstanceId) {
        window.examClientInstanceId = 'inst_' + Date.now() + '_' + Math.random().toString(36).substr(2, 7);
    }
    const currentInst = window.examClientInstanceId;
    const storageKey = `hntn_exam_active_${quizId}`;

    try {
        localStorage.setItem(storageKey, JSON.stringify({
            instanceId: currentInst,
            sessionId: window.currentExamSessionId,
            ts: Date.now()
        }));
        if (window.examBroadcastChannel) {
            window.examBroadcastChannel.postMessage({
                type: 'EXAM_SESSION_CLAIMED',
                instanceId: currentInst,
                sessionId: window.currentExamSessionId
            });
        }
    } catch (e) {}

    showToast("✅ Đã chuyển phiên làm bài sang tab hiện tại!", "success");
    if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
        document.documentElement.requestFullscreen().catch(() => {});
    }
}

function destroyExamSessionUnique() {
    const quizId = getCurrentQuizId();
    if (quizId) {
        try {
            localStorage.removeItem(`hntn_exam_active_${quizId}`);
        } catch (e) {}
    }
    clearInterval(window._examSessionHeartbeat);
    if (window.examBroadcastChannel) {
        try {
            window.examBroadcastChannel.close();
        } catch (e) {}
        window.examBroadcastChannel = null;
    }
    closeExamSessionConflictModal();
}

window.openDedicatedExportPageFromIndex = function() {
    if (currentExportQuizId) {
        try {
            const transient = sessionStorage.getItem('export_quiz_data');
            if (transient) {
                const parsed = JSON.parse(transient);
                const trId = parsed.quiz_id || parsed.id;
                if (trId && trId !== currentExportQuizId) {
                    sessionStorage.removeItem('export_quiz_data');
                }
            }
        } catch (e) {}
    }
    const targetUrl = currentExportQuizId ? `/export/${encodeURIComponent(currentExportQuizId)}` : '/export';
    window.open(targetUrl, '_blank');
    if (typeof closeExportDocxModal === 'function') closeExportDocxModal();
};

function openTeacherNoteModal() {
    const modal = document.getElementById('teacherNoteModal');
    const content = document.getElementById('teacherNoteModalContent');
    if (content) content.textContent = window.currentQuizDescription || 'Không có lời dặn bổ sung từ giáo viên.';
    if (modal) modal.style.display = 'flex';
}

function closeTeacherNoteModal() {
    const modal = document.getElementById('teacherNoteModal');
    if (modal) modal.style.display = 'none';
}

window.openTeacherNoteModal = openTeacherNoteModal;
window.closeTeacherNoteModal = closeTeacherNoteModal;
window.editPublishSettings = editPublishSettings;
