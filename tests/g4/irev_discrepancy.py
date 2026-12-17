#!/usr/bin/env python3
"""G4 dry-run helper — mock IReV discrepancy (PRD §9.4 phase 5).

Requires the local integration stack (PG :5433, Redis :6379, S3 mock :9000)
and the IReV/OCR mocks from /home/user/.cache/irev_mocks.py (ports
9999/9998/9997) to be running.

Drives the real worker chain (poll → archive → dual-OCR → reconcile) in
eager mode:
  1. baseline poll (skips when nothing changed),
  2. GET /control/revise — new sheet bytes AND drifted OCR figures
     (+6 APC / +6 accredited, consensus still 100%),
  3. overwrite poll → new snapshot + DISCREPANCY_CRITICAL reconciliation
     against the agent submission for 20/10/01/004,
  4. prints the open discrepancy id for the API resolve step.

Usage:
  PYTHONPATH=/home/user/services/irev-worker/src python3 tests/g4/irev_discrepancy.py
"""
import json
import os
import sys
import time
import urllib.request

os.environ.update(
    {
        "DATABASE_URL": "postgresql://daura@127.0.0.1:5433/daura_command",
        "REDIS_URL": "redis://127.0.0.1:6379/0",
        "FEATURE_IREV_POLLING": "true",
        "IREV_API_BASE": "http://127.0.0.1:9999/api/v1",
        "IREV_ALLOWED_HOSTS": "127.0.0.1,inecelectionresults.ng",
        "POLL_INTERVAL_MIN_SEC": "60",
        "POLL_INTERVAL_MAX_SEC": "60",
        "S3_ENDPOINT": "http://127.0.0.1:9000",
        "S3_ACCESS_KEY": "minioadmin",
        "S3_SECRET_ACCESS_KEY": "minioadmin",
        "S3_BUCKET": "daura-ec8a-evidence",
        "GEMINI_API_KEY": "test-key",
        "GEMINI_API_BASE": "http://127.0.0.1:9998",
        "AZURE_DI_ENDPOINT": "http://127.0.0.1:9997",
        "AZURE_DI_KEY": "test-key",
    }
)

sys.path.insert(0, "/home/user/services/irev-worker/src")

from irev_worker.config import reset_settings_cache  # noqa: E402

reset_settings_cache()

from irev_worker.tasks import celery_app, poll_all  # noqa: E402

celery_app.conf.task_always_eager = True
celery_app.conf.task_eager_propagates = True

import subprocess  # noqa: E402

PSQL = "/home/user/.cache/pgstack/bin/psql"
DBURL = os.environ["DATABASE_URL"]


def psql(sql: str) -> str:
    return subprocess.run(
        [PSQL, DBURL, "-tAF", "\t", "-c", sql],
        check=True, capture_output=True, text=True,
    ).stdout.strip()

# 1) baseline poll
first = poll_all.apply().get()
print("poll #1:", json.dumps(first))
assert first["status"] == "dispatched", first

# 2) drift the sheet (bytes + figures)
with urllib.request.urlopen("http://127.0.0.1:9999/control/revise", timeout=5) as resp:
    assert resp.status == 200, resp.status
print("mocks revised (bytes + figures drifted)")

# 3) overwrite poll → new snapshot + reconciliation
time.sleep(3)
second = poll_all.apply().get()
print("poll #2:", json.dumps(second))
assert second["status"] == "dispatched", second
time.sleep(3)

# 4) verify an open DISCREPANCY_CRITICAL row exists
raw = psql(
    "SELECT id || '|' || state::text || '|' || COALESCE(vote_variance::text,'') "
    "|| '|' || COALESCE(resolved_at::text,'') FROM reconciliations "
    "WHERE pu_code = '20/10/01/004' ORDER BY computed_at DESC"
)
rows = [line.split("|") for line in raw.splitlines() if line]
assert rows, "no reconciliations for 20/10/01/004"
open_critical = [r for r in rows if r[1] == "DISCREPANCY_CRITICAL" and r[3] == ""]
assert open_critical, f"no open DISCREPANCY_CRITICAL row; got: {rows}"
print(
    "OPEN_DISCREPANCY:",
    json.dumps(
        {"id": open_critical[0][0], "state": open_critical[0][1],
         "vote_variance": int(open_critical[0][2])}
    ),
)
print("snapshots_for_004:", psql(
    "SELECT count(*) FROM irev_snapshots WHERE pu_code = '20/10/01/004'"))
print("G4 DISCREPANCY READY")
