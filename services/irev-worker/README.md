# irev-worker — Daura Command IReV Sync & OCR Microservice

Python 3.12 (FastAPI + Celery + Redis) service that:

- polls INEC IReV ward/PU endpoints on staggered 60–120s intervals with
  jitter and exponential backoff (PRD FR-4.2),
- downloads every discovered Form EC8A/eEC8A, computes SHA-256, parses EXIF,
  and archives to the private Cloudflare R2 bucket,
- detects silent file replacements (same `pu_code`, different hash) →
  archives both versions and fires `IREV_FILE_REPLACED` (no silent overwrites),
- runs Dual-Vision OCR (Gemini Vision + Azure Document Intelligence) with
  consensus gating, routing disagreements/blur to the human review queue
  (PRD FR-4.3),
- reconciles Agent `VERIFIED` results against IReV extracts into the six
  TRD reconciliation states (PRD FR-4.4),
- publishes results to Redis Pub/Sub channel `irev_events` consumed by
  command-api (TRD §3.3 — never talks to the Field Write API).

## Status

Phase 2: **fully implemented and live-verified** against a local stack
(PostgreSQL+PostGIS, Redis, S3-compatible store, mock IReV portal, mock
Gemini/Azure endpoints):

- 19/19 unit tests (`python3 -m pytest tests/`) · `ruff check src tests` clean
- E2E driver proved: poll → SHA-256 archive → dual-OCR consensus →
  `MATCHED` reconciliation (zero variance) → unchanged-file skip →
  changed-file overwrite (`is_overwrite` + `IREV_FILE_REPLACED` event)

### Run

```bash
# env (see config.py for the full list): DATABASE_URL, REDIS_URL,
# FEATURE_IREV_POLLING=true, IREV_API_BASE, IREV_ALLOWED_HOSTS,
# S3_*, GEMINI_API_KEY, AZURE_DI_ENDPOINT/KEY
pip install -e .

# API probes
uvicorn irev_worker.api:app --host 0.0.0.0 --port 4003

# worker + beat (poll cadence 60–120 s with jitter)
celery -A irev_worker.tasks:celery_app worker --loglevel=info &
celery -A irev_worker.tasks:celery_app beat --loglevel=info &
```

## Layout

```
services/irev-worker/
├── pyproject.toml
├── src/irev_worker/        # FastAPI app, celery workers, OCR adapters
└── tests/
```
