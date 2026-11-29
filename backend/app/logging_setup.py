"""Structured JSON logs with request correlation IDs. Never log media, tokens or secrets."""

from __future__ import annotations

import json
import logging
import time
import uuid
from collections.abc import Awaitable, Callable

from fastapi import FastAPI, Request, Response

_RESERVED = set(vars(logging.makeLogRecord({})).keys()) | {"message", "asctime"}


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, object] = {
            "ts": round(record.created, 3),
            "level": record.levelname.lower(),
            "logger": record.name,
            "event": record.getMessage(),
        }
        for key, value in vars(record).items():
            if key not in _RESERVED and not key.startswith("_"):
                payload[key] = value
        if record.exc_info:
            payload["exc_type"] = record.exc_info[0].__name__ if record.exc_info[0] else None
        return json.dumps(payload, default=str)


def configure_logging(level: str = "INFO") -> None:
    handler = logging.StreamHandler()
    handler.setFormatter(JsonFormatter())
    root = logging.getLogger("app")
    root.handlers = [handler]
    root.setLevel(level)
    root.propagate = False
    # Uvicorn's access log prints full request lines, which would put signed media tokens in the
    # logs; our JSON request log (route template, masked media path) replaces it.
    logging.getLogger("uvicorn.access").disabled = True


# Upload endpoints: every acceptance/rejection is logged with its reason (spec 29).
UPLOAD_ROUTES = {
    ("POST", "/api/projects"),
    ("POST", "/api/projects/sample"),
    ("POST", "/api/projects/{project_id}/practice-sessions"),
}


def install_request_logging(app: FastAPI) -> None:
    from app.observability import metrics

    log = logging.getLogger("app.request")

    @app.middleware("http")
    async def _request_id(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        incoming = request.headers.get("x-request-id", "")
        request_id = incoming if incoming.isalnum() and len(incoming) <= 64 else uuid.uuid4().hex
        request.state.request_id = request_id
        start = time.perf_counter()
        try:
            response = await call_next(request)
        except Exception:
            metrics.inc("http_requests_total", route="unhandled", status="5xx")
            raise
        response.headers["X-Request-ID"] = request_id
        duration_ms = round((time.perf_counter() - start) * 1000, 1)
        route = request.scope.get("route")
        template = getattr(route, "path", None) or "unmatched"
        status_class = f"{response.status_code // 100}xx"
        error_code = getattr(request.state, "error_code", None)
        metrics.inc(
            "http_requests_total", route=template, method=request.method, status=status_class
        )
        metrics.observe("http_request_ms", duration_ms, route=template, method=request.method)
        if error_code:
            metrics.inc("http_errors_total", code=error_code, status=response.status_code)
        path = request.url.path
        if path.startswith("/api/media/"):
            path = "/api/media/<token>"  # signed tokens never reach the logs
        log.info(
            "request",
            extra={
                "request_id": request_id,
                "method": request.method,
                "path": path,  # no query string either
                "route": template,
                "status": response.status_code,
                "error_code": error_code,
                "duration_ms": duration_ms,
            },
        )
        if (request.method, template) in UPLOAD_ROUTES:
            accepted = response.status_code in (200, 201)
            kind = "attempt" if "practice" in template else "reference"
            metrics.inc(
                "uploads_total",
                kind=kind,
                outcome="accepted" if accepted else "rejected",
                reason=error_code or "ok",
            )
            log.info(
                "upload_accepted" if accepted else "upload_rejected",
                extra={"request_id": request_id, "kind": kind, "reason": error_code},
            )
        return response
