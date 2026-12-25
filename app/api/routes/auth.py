"""
Authentication Router for HocNhanhTN.
Endpoint declarations for User Authentication, Registration, Role Selection, and Token Refresh.
"""

from typing import Optional

from fastapi import APIRouter, BackgroundTasks, Depends, Header, Request
from fastapi.concurrency import run_in_threadpool

from app.core.dependencies import RateLimiter
from app.schemas.auth import (
    ConfirmPasswordResetRequest,
    DeleteAccountRequest,
    ForgotPasswordRequest,
    GoogleAuthRequest,
    LegalReportRequest,
    LoginRequest,
    RefreshTokenRequest,
    RegisterRequest,
    SelectRoleRequest,
    UpdateProfileRequest,
)
from app.services.auth_service import auth_service
from core.rate_limiter import get_client_ip
from services.firebase_service import get_db  # noqa: F401 (for test mocking compatibility)

router = APIRouter(prefix="/api/auth", tags=["Authentication"])


@router.get("/config", summary="Lấy cấu hình xác thực công khai")
async def get_auth_config():
    """Trả về các cấu hình frontend cần dùng, như Google Client ID."""
    client_id = await run_in_threadpool(auth_service.get_google_client_id)
    return {
        "status": "success",
        "google_client_id": client_id,
    }


@router.post("/google", summary="Đăng nhập hoặc đăng ký nhanh bằng Google")
async def google_login(req: GoogleAuthRequest):
    """
    Xác thực qua tài khoản Google.
    - Tài khoản Admin chỉ định luôn được cấp quyền Admin cao nhất.
    - Người dùng mới đăng nhập lần đầu sẽ phải chọn vai trò: Học sinh hoặc Giáo viên (được kích hoạt sử dụng ngay).
    """
    return await auth_service.authenticate_google(
        credential=getattr(req, "credential", None),
        access_token=getattr(req, "access_token", None),
    )


@router.post("/select_role", summary="Chọn vai trò và cập nhật thông tin cá nhân")
async def select_role(req: SelectRoleRequest):
    """
    Xử lý cập nhật thông tin cá nhân (Tên, Lớp, SĐT, Trường) và vai trò sau đăng nhập Google:
    - Cấp quyền ngay (status=approved), trả về JWT Token cho cả Học sinh và Giáo viên để sử dụng ngay mà không cần chờ duyệt.
    """
    return await run_in_threadpool(
        auth_service.select_role,
        user_id=getattr(req, "user_id", ""),
        role=getattr(req, "role", ""),
        full_name=getattr(req, "full_name", "") or "",
        class_name=getattr(req, "class_name", "") or "",
        phone=getattr(req, "phone", "") or "",
        school=getattr(req, "school", "") or "",
        extra_info=getattr(req, "extra_info", "") or "",
    )


@router.get("/check_approval_status", summary="Kiểm tra trạng thái duyệt tài khoản")
async def check_approval_status(user_id: str):
    """Kiểm tra tài khoản giáo viên đã được Admin duyệt hay chưa để kích hoạt ngay mà không cần đăng nhập lại."""
    return await run_in_threadpool(auth_service.check_approval_status, user_id=user_id)


@router.get("/me", summary="Lấy thông tin tài khoản hiện tại từ Token")
async def get_current_user_profile(
    token: Optional[str] = None,
    authorization: Optional[str] = Header(default=None),
):
    """
    Xác thực token người dùng, đảm bảo vai trò và trạng thái chính xác.
    Nếu tài khoản chưa hoàn tất chọn vai trò hoặc đang chờ duyệt, trả về trạng thái tương ứng.
    """
    resolved_token = (token or "").strip() or None
    if not resolved_token and authorization:
        auth_val = authorization.strip()
        if auth_val.lower().startswith("bearer "):
            resolved_token = auth_val[7:].strip() or None
        elif auth_val:
            resolved_token = auth_val
    return await run_in_threadpool(auth_service.get_user_profile, token=resolved_token)


@router.post(
    "/update_profile",
    summary="Cập nhật thông tin hồ sơ cá nhân",
    dependencies=[Depends(RateLimiter(times=15, seconds=60, key_prefix="auth_upd_prof"))],
)
async def update_profile(req: UpdateProfileRequest):
    """Cập nhật thông tin họ tên, lớp, trường, số điện thoại của người dùng."""
    return await run_in_threadpool(
        auth_service.update_user_profile,
        token=req.token,
        full_name=req.full_name,
        class_name=req.class_name,
        phone=req.phone,
        school=req.school,
    )


@router.post(
    "/register",
    summary="Đăng ký tài khoản mới",
    dependencies=[Depends(RateLimiter(times=40, seconds=60, key_prefix="auth_reg"))],
)
async def register(req: RegisterRequest):
    """Đăng ký tài khoản hệ thống mới bằng mật khẩu với cơ chế chống Spam đăng ký."""
    return await run_in_threadpool(
        auth_service.register_user,
        username=getattr(req, "username", ""),
        password=getattr(req, "password", ""),
        full_name=getattr(req, "full_name", ""),
        role=getattr(req, "role", "student"),
        class_name=getattr(req, "class_name", "") or "",
        phone=getattr(req, "phone", "") or "",
        school=getattr(req, "school", "") or "",
    )


@router.post(
    "/login",
    summary="Đăng nhập và nhận JWT Token",
    dependencies=[Depends(RateLimiter(times=60, seconds=60, key_prefix="auth_login"))],
)
async def login(req: LoginRequest):
    """Đăng nhập và nhận JWT Access Token + Refresh Token với giới hạn tốc độ chống Brute Force."""
    return await run_in_threadpool(
        auth_service.login_user,
        username=getattr(req, "username", ""),
        password=getattr(req, "password", ""),
    )


@router.post(
    "/refresh",
    summary="Làm mới JWT Access Token bằng Refresh Token",
    dependencies=[Depends(RateLimiter(times=120, seconds=60, key_prefix="auth_refresh"))],
)
async def refresh_token(req: RefreshTokenRequest):
    """Cấp phát Access Token mới khi Access Token cũ hết hạn bằng Refresh Token hợp lệ."""
    return await run_in_threadpool(auth_service.refresh_access_token, refresh_token=req.refresh_token)


@router.post(
    "/delete_my_account",
    summary="Xóa tài khoản & dữ liệu cá nhân (Theo Điều 9 & Điều 16 Nghị định 13/2023/NĐ-CP)",
    dependencies=[Depends(RateLimiter(times=5, seconds=60, key_prefix="auth_del_acc"))],
)
async def delete_my_account(req: DeleteAccountRequest):
    """Cho phép chủ thể dữ liệu tự rút lại sự đồng ý và xóa vĩnh viễn tài khoản, dữ liệu cá nhân."""
    return await run_in_threadpool(auth_service.delete_my_account, token=req.token, reason=req.reason or "")


@router.post(
    "/forgot-password",
    summary="Yêu cầu gửi mã OTP đặt lại mật khẩu qua email",
    dependencies=[Depends(RateLimiter(times=5, seconds=300, key_prefix="auth_forgot_pwd"))],
)
async def forgot_password(req: ForgotPasswordRequest, request: Request, background_tasks: BackgroundTasks):
    """Gửi mã OTP 6 số có thời hạn ngắn tới email đã đăng ký mật khẩu."""
    return await run_in_threadpool(
        auth_service.request_password_reset,
        email=req.email,
        client_ip=get_client_ip(request),
        background_tasks=background_tasks,
    )


@router.post(
    "/reset-password",
    summary="Xác nhận mã OTP và đặt lại mật khẩu mới",
    dependencies=[Depends(RateLimiter(times=10, seconds=300, key_prefix="auth_reset_pwd"))],
)
async def reset_password(req: ConfirmPasswordResetRequest, request: Request):
    """Kiểm tra mã OTP 6 số (dùng 1 lần) và cập nhật mật khẩu mới cho tài khoản."""
    return await run_in_threadpool(
        auth_service.confirm_password_reset,
        email=req.email,
        otp=req.otp,
        new_password=req.new_password,
        client_ip=get_client_ip(request),
    )


@router.post(
    "/legal_report",
    summary="Gửi báo cáo bản quyền (Điều 198b Luật SHTT), nội dung vi phạm hoặc yêu cầu dữ liệu cá nhân",
    dependencies=[Depends(RateLimiter(times=10, seconds=60, key_prefix="legal_rep"))],
)
async def submit_legal_report(req: LegalReportRequest, background_tasks: BackgroundTasks):
    """Tiếp nhận yêu cầu gỡ bỏ nội dung vi phạm bản quyền (Notice & Takedown), phản ánh nội dung hoặc liên hệ pháp lý."""
    payload = req.model_dump() if hasattr(req, "model_dump") else req.dict()
    return await run_in_threadpool(auth_service.submit_legal_report, payload, background_tasks=background_tasks)


# Re-exports cho tương thích ngược nếu có module khác gọi trực tiếp
get_current_google_client_id = auth_service.get_google_client_id
verify_google_payload = auth_service.verify_google_payload
