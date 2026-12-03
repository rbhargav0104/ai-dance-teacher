# API + analysis worker image (same image, different command). Build context: the repo root.
#   docker build -f backend/Dockerfile -t ai-dance-teacher-api .
# API:    default CMD (runs migrations, then uvicorn on $PORT, default 8000)
# Worker: python -m app.jobs.run_worker
FROM python:3.12-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PROJECT_ENVIRONMENT=/opt/venv

# ffmpeg/ffprobe for intake + transcode; EGL/GLES for MediaPipe; curl for the model download + healthcheck.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg libegl1 libgles2 libgl1 curl ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && pip install --no-cache-dir uv==0.11.32

WORKDIR /app

# Dependencies first (cached layer), from the lockfile only.
COPY backend/pyproject.toml backend/uv.lock backend/
RUN cd backend && uv sync --locked --extra vision --no-dev --no-install-project

# Pose model: downloaded and SHA-256 verified at build time, never committed (docs/SOURCING.md).
COPY scripts/download_model.sh scripts/
RUN scripts/download_model.sh /app/models/pose_landmarker_full.task

COPY backend/ backend/
COPY fixtures/ fixtures/
RUN cd backend && uv sync --locked --extra vision --no-dev

RUN useradd --system --uid 10001 --home-dir /data app \
 && mkdir -p /data && chown app:app /data && chmod 0700 /data

ENV PATH=/opt/venv/bin:$PATH \
    DATA_DIR=/data \
    MODEL_PATH=/app/models/pose_landmarker_full.task

USER app
WORKDIR /app/backend
EXPOSE 8000

HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=6 \
  CMD curl -fsS "http://127.0.0.1:${PORT:-8000}/api/health/live" || exit 1

# Keep-alive 65 s: longer than the Node proxy's idle-socket timeout (5 s), so the API never closes a pooled
# connection at the moment the proxy reuses it (ECONNRESET → 500 seen once in CI, session 19).
CMD ["sh", "-c", "alembic upgrade head && exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --timeout-keep-alive 65"]
