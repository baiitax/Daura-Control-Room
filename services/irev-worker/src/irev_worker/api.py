"""FastAPI shell for the IReV worker service (liveness/readiness probes)."""

from __future__ import annotations

import redis
from fastapi import FastAPI
from fastapi.responses import JSONResponse

from . import db
from .config import settings

app = FastAPI(title="daura-irev-worker", version="0.1.0")


@app.get("/health")
def health() -> dict:
    return {"status": "ok", "service": "irev-worker"}


@app.get("/readyz")
def readyz() -> JSONResponse:
    checks: dict[str, str] = {}
    try:
        db.query_one("SELECT 1 AS ok")
        checks["postgres"] = "ok"
    except Exception as exc:  # noqa: BLE001 — probe must report any failure
        checks["postgres"] = f"error: {exc}"
    try:
        client = redis.Redis.from_url(settings.redis_url, socket_connect_timeout=2)
        client.ping()
        checks["redis"] = "ok"
    except Exception as exc:  # noqa: BLE001
        checks["redis"] = f"error: {exc}"
    healthy = all(value == "ok" for value in checks.values())
    return JSONResponse(
        status_code=200 if healthy else 503,
        content={"status": "ready" if healthy else "degraded", "checks": checks},
    )
