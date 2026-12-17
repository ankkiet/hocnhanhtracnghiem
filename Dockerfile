# =================================================================
# DOCKERFILE CHO HỆ THỐNG HOCNHANHTRACNGHIEM (MULTI-STAGE < 0.5 GB)
# =================================================================

FROM python:3.11-slim AS builder

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /build

# Cài đặt công cụ biên dịch chỉ trong tầng builder (không đưa vào image cuối)
RUN apt-get update && apt-get install -y --no-install-recommends \
    gcc \
    g++ \
    build-essential \
    libxml2-dev \
    libxslt-dev \
    libffi-dev \
    && rm -rf /var/lib/apt/lists/*

RUN python -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

COPY requirements.txt .
RUN pip install --no-cache-dir --upgrade pip setuptools wheel && \
    pip install --no-cache-dir -r requirements.txt && \
    find /opt/venv -type d -name "__pycache__" -exec rm -rf {} + 2>/dev/null || true

# =================================================================
# TẦNG CHẠY THỰC TẾ (RUNTIME NHẸ CHO KOYEB & GOOGLE CLOUD RUN)
# =================================================================
FROM python:3.11-slim AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PATH="/opt/venv/bin:$PATH" \
    PORT=8000 \
    ENVIRONMENT=production \
    HOST=0.0.0.0

WORKDIR /app

# Chỉ cài đặt thư viện runtime tối thiểu cho lxml và healthcheck
RUN apt-get update && apt-get install -y --no-install-recommends \
    libxml2 \
    libxslt1.1 \
    curl \
    && rm -rf /var/lib/apt/lists/*

# Tạo user không phải root để tăng tính bảo mật
RUN useradd -m -u 1000 appuser

# Sao chép môi trường ảo đã biên dịch từ tầng builder
COPY --from=builder /opt/venv /opt/venv

# Sao chép toàn bộ mã nguồn ứng dụng
COPY . .

# Tạo thư mục uploads và phân quyền cho appuser
RUN mkdir -p uploads/images && chown -R appuser:appuser /app

# Chuyển sang user không phải root
USER appuser

# Expose cổng ứng dụng (Koyeb: 8000, Cloud Run: tự truyền PORT=8080)
EXPOSE 8000

# Kiểm tra trạng thái ứng dụng
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
    CMD curl -f http://localhost:${PORT:-8000}/api/health || exit 1

# Khởi chạy ứng dụng với Gunicorn (Production-grade ASGI server)
CMD gunicorn main:app --workers=1 --worker-class=uvicorn.workers.UvicornWorker --bind=0.0.0.0:${PORT:-8000} --timeout=120 --access-logfile=- --error-logfile=- --log-level=info
