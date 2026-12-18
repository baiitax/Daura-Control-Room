"""Celery tasks: ward polling → archive → Dual-OCR → reconciliation.

Flow (TRD §3.3):
  beat (60 s) → poll_all → per-ward poll_ward with random jitter so the
  effective cadence lands inside the mandated 60–120 s window →
  for each PU document: download → SHA-256 → skip when unchanged →
  upload to private R2 (irev/<pu_code>/<ts>.jpg) → insert snapshot
  (overwrite ⇒ archive both + IREV_FILE_REPLACED event) → ocr_dual →
  consensus ⇒ reconcile_snapshot.

Isolation rule: this worker never calls the Field Write API — it writes
Postgres + R2 directly and publishes on Redis channel `irev_events`.
"""

from __future__ import annotations

import datetime as dt
import logging
import random

from celery import Celery
from redis import Redis

from . import db, hashing, irev_client, reconcile, storage
from .config import settings
from .ocr import consensus, run_azure, run_gemini

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s: %(message)s",
)
log = logging.getLogger(__name__)

celery_app = Celery(
    "irev_worker",
    broker=settings.redis_url,
    backend=settings.redis_url,
    include=["irev_worker.tasks"],
)
celery_app.conf.update(
    task_acks_late=True,
    task_reject_on_worker_loss=True,
    worker_prefetch_multiplier=1,
    beat_schedule={
        "poll-wards": {
            "task": "irev_worker.tasks.poll_all",
            "schedule": float(settings.poll_interval_min_sec),
        },
        # WF-01 (red-team): drain PUs whose reconciliation basis changed
        # (clerk verify / agent commit SADD here from core-api).
        "drain-recompute": {
            "task": "irev_worker.tasks.drain_recompute",
            "schedule": 30.0,
        },
    },
    timezone="UTC",
)


def _now_stamp() -> str:
    return dt.datetime.now(dt.UTC).strftime("%Y%m%dT%H%M%S%fZ")


@celery_app.task(name="irev_worker.tasks.poll_all", bind=True)
def poll_all(self) -> dict:
    """Gate on the activation flag, then fan out to wards with jitter."""
    if not settings.feature_irev_polling:
        return {"status": "disabled", "reason": "FEATURE_IREV_POLLING is off"}
    election_id = db.active_election_id()
    if not election_id:
        return {"status": "inactive", "reason": "no active irev election id"}
    wards = db.wards_to_poll()
    window = max(
        settings.poll_interval_min_sec,
        settings.poll_interval_max_sec,
    ) - settings.poll_interval_min_sec
    dispatched = 0
    for ward in wards:
        jitter = random.randint(0, max(0, window))
        poll_ward.apply_async(
            args=[election_id, ward["irev_ward_object_id"], ward["id"]],
            countdown=jitter,
        )
        dispatched += 1
    # Liveness heartbeat consumed by GET /dashboard/system (age ≤180 s = ok).
    Redis.from_url(settings.redis_url).set(
        "irev:heartbeat",
        dt.datetime.now(dt.UTC).isoformat(),
        ex=3600,
    )
    return {"status": "dispatched", "wards": dispatched}


@celery_app.task(name="irev_worker.tasks.poll_ward", bind=True, max_retries=3)
def poll_ward(self, election_id: str, ward_object_id: str, ward_id: int) -> dict:
    try:
        documents = irev_client.fetch_ward_pus(election_id, ward_object_id)
    except irev_client.IrevError as exc:
        log.warning("ward %s poll failed: %s", ward_object_id, exc)
        raise self.retry(exc=exc, countdown=30)

    discovered = 0
    skipped = 0
    for document in documents:
        if not document.document_url:
            continue
        try:
            if _ingest_document(election_id, ward_id, document):
                discovered += 1
            else:
                skipped += 1
        except irev_client.IrevError as exc:
            # One bad PU must not stall the ward loop.
            log.warning("PU %s ingest failed: %s", document.pu_code, exc)
    return {"ward": ward_object_id, "discovered": discovered, "skipped": skipped}


def _ingest_document(
    election_id: str, ward_id: int, document: irev_client.PuDocument
) -> bool:
    """Returns True when a new snapshot row was created."""
    pu = db.pu_for_code(document.pu_code)
    if pu is None:
        log.warning("IReV returned unknown PU %s — not in register", document.pu_code)
        return False

    body, content_type = irev_client.download_document(document.document_url)  # type: ignore[arg-type]
    digest = hashing.sha256_hex(body)
    if db.snapshot_exists_for_hash(document.pu_code, digest):
        return False  # FR-4.2: same PU + same hash = unchanged, skip re-upload

    previous = db.latest_snapshot(document.pu_code)
    is_overwrite = previous is not None and previous["file_sha256"] != digest
    archived_version = (int(previous["archived_version"]) + 1) if is_overwrite else 1

    file_key = (
        f"irev/{document.pu_code.replace('/', '-')}/"
        f"{_now_stamp()}.doc"
    )
    storage.put_object(file_key, body, content_type)
    snapshot_id = db.insert_snapshot(
        pu_code=document.pu_code,
        ward_id=int(pu["ward_id"]),
        lga_id=int(pu["lga_id"]),
        election_id=election_id,
        source_document_url=document.document_url,
        file_key=file_key,
        file_sha256=digest,
        file_bytes=len(body),
        content_type=content_type,
        exif=hashing.extract_exif(body),
        previous_snapshot_id=str(previous["id"]) if previous else None,
        is_overwrite=is_overwrite,
        archived_version=archived_version,
    )
    if is_overwrite:
        # Security rule #5: never a silent overwrite — both versions stay in
        # irev_snapshots (previous_snapshot_id links them) and the event fires.
        db.publish_irev_event(
            {
                "type": "IREV_FILE_REPLACED",
                "pu_code": document.pu_code,
                "snapshot_id": snapshot_id,
                "previous_snapshot_id": str(previous["id"]),
                "old_sha256": previous["file_sha256"],
                "new_sha256": digest,
            }
        )
        db.publish_irev_event({"type": "irev:discrepancy", "reason": "overwrite",
                               "pu_code": document.pu_code})
        log.warning(
            "IReV file replaced for %s: %s → %s",
            document.pu_code,
            previous["file_sha256"][:12],
            digest[:12],
        )

    ocr_dual.delay(snapshot_id, file_key)
    return True


@celery_app.task(name="irev_worker.tasks.ocr_dual", bind=True, max_retries=2)
def ocr_dual(self, snapshot_id: str, file_key: str) -> dict:
    """Dual-Vision OCR (FR-4.3): both engines must agree 100% or the row
    stays ocr_needs_human_review for Clerk Manual Transcription."""
    try:
        image_bytes = storage.get_object(file_key)
    except storage.StorageError as exc:
        log.error("snapshot %s object missing: %s", snapshot_id, exc)
        reconcile.reconcile_snapshot(
            snapshot_id,
            ocr_accredited=None,
            ocr_party_scores=None,
            ocr_consensus=None,
            ocr_error=f"archived object unreadable: {exc}",
        )
        return {"status": "unreadable", "snapshot_id": snapshot_id}

    preprocessed = _deskew(image_bytes)
    reading_a = run_gemini(preprocessed)
    reading_b = run_azure(preprocessed)
    agreed, accredited, scores, reason = consensus(reading_a, reading_b)

    db.update_ocr(
        snapshot_id,
        engine_a=reading_a.to_json(),
        engine_b=reading_b.to_json(),
        consensus=agreed,
        accredited=accredited,
        party_scores=scores,
        needs_human_review=not agreed,
    )
    reconcile.reconcile_snapshot(
        snapshot_id,
        ocr_accredited=accredited,
        ocr_party_scores=scores,
        ocr_consensus=agreed,
        ocr_error=None if (reading_a.available or reading_b.available) else reason,
    )
    return {
        "snapshot_id": snapshot_id,
        "consensus": agreed,
        "reason": reason,
    }


def _deskew(image_bytes: bytes) -> bytes:
    """Mild deskew/contrast normalisation with OpenCV; returns original bytes
    on any failure (never destroys the evidence to improve an OCR guess)."""
    try:
        import cv2
        import numpy as np

        array = np.frombuffer(image_bytes, dtype=np.uint8)
        image = cv2.imdecode(array, cv2.IMREAD_GRAYSCALE)
        if image is None:
            return image_bytes
        coords = np.column_stack(np.where(image < 128))
        if len(coords) < 100:
            return image_bytes
        angle = cv2.minAreaRect(coords)[-1]
        if angle < -45:
            angle = -(90 + angle)
        else:
            angle = -angle
        if abs(angle) < 0.1 or abs(angle) > 15:
            return image_bytes
        height, width = image.shape
        matrix = cv2.getRotationMatrix2D((width / 2, height / 2), angle, 1.0)
        rotated = cv2.warpAffine(
            image, matrix, (width, height), flags=cv2.INTER_CUBIC,
            borderMode=cv2.BORDER_REPLICATE,
        )
        ok, encoded = cv2.imencode(".png", rotated)
        return encoded.tobytes() if ok else image_bytes
    except Exception:  # noqa: BLE001 — preprocessing is best-effort; the
        # original evidence bytes must survive any OpenCV failure untouched.
        return image_bytes


# ---------------------------------------------------------------------------
# WF-01 (red-team): reconciliation recompute subsystem
#
# core-api SADDs `pu_code` into the `irev:recompute` dirty-set whenever the
# agent-side basis changes (clerk verify/reject/flag, PWA result commit).
# Beat drains the set every 30 s into `recompute_pu`, which re-derives the
# verdict from the latest snapshot's stored OCR consensus + the NEW basis —
# without this, a row computed at OCR time stayed final all election day.
# ---------------------------------------------------------------------------

RECOMPUTE_SET = "irev:recompute"
# WF-01 (red-team): members are READ, never popped up-front. recompute_pu
# acks (SREM) only AFTER the reconcile transaction commits to Postgres; a
# failed attempt increments a try counter and leaves the member in place so
# the next beat cycle retries it. After RECOMPUTE_MAX_TRIES the PU moves to
# the dead set — visible, never silently lost.
RECOMPUTE_TRIES = "irev:recompute:tries"
RECOMPUTE_DEAD = "irev:recompute:dead"
RECOMPUTE_MAX_TRIES = 3


def _redis():
    import redis as redis_lib

    return redis_lib.Redis.from_url(settings.redis_url, socket_connect_timeout=2)


def _read_recompute(limit: int = 200) -> list[str]:
    """Non-destructive read of up to `limit` dirty PUs.

    The member is removed only by `_recompute_succeeded` after the Postgres
    commit inside `recompute_pu` (at-least-once: a crash before the ack
    re-dispatches, and the upsert makes the duplicate harmless).
    """
    r = _redis()
    members = r.srandmember(RECOMPUTE_SET, limit) or []
    if isinstance(members, (bytes, str)):
        members = [members]
    return [
        m.decode() if isinstance(m, bytes) else str(m) for m in members
    ]


def _recompute_succeeded(pu_code: str) -> None:
    """Ack AFTER commit: drop the dirty flag + clear the try counter."""
    r = _redis()
    r.srem(RECOMPUTE_SET, pu_code)
    r.hdel(RECOMPUTE_TRIES, pu_code)


def _recompute_failed(pu_code: str) -> bool:
    """Record a failed attempt. Returns True when the PU is dead-lettered."""
    r = _redis()
    tries = int(r.hincrby(RECOMPUTE_TRIES, pu_code, 1))
    r.expire(RECOMPUTE_TRIES, 86_400)
    if tries >= RECOMPUTE_MAX_TRIES:
        r.srem(RECOMPUTE_SET, pu_code)
        r.hdel(RECOMPUTE_TRIES, pu_code)
        r.sadd(RECOMPUTE_DEAD, pu_code)
        return True
    return False


def recompute_pu_sync(pu_code: str) -> dict:
    """Re-derive one PU's reconciliation from stored OCR + current basis.

    Safe to run repeatedly (upsert replaces the (snapshot, agent) row) and
    never invents figures: no stored consensus ⇒ AGENT_AHEAD / PENDING path.
    """
    snap = db.latest_snapshot(pu_code)
    if snap is None:
        return {"status": "no_snapshot", "pu_code": pu_code}
    consensus = snap.get("ocr_consensus") is True
    accredited = snap.get("ocr_accredited_voters")
    scores = snap.get("ocr_party_scores")
    if consensus and (accredited is None or not scores):
        consensus = False  # payload guard (chk_ocr_consensus_payload)
    state = reconcile.reconcile_snapshot(
        str(snap["id"]),
        ocr_accredited=accredited if consensus else None,
        ocr_party_scores=scores if consensus else None,
        ocr_consensus=consensus,
        ocr_error=None,
    )
    return {"status": state, "pu_code": pu_code, "snapshot_id": str(snap["id"])}


@celery_app.task(name="irev_worker.tasks.recompute_pu", bind=True, max_retries=3)
def recompute_pu(self, pu_code: str) -> dict:
    try:
        # Commits the new verdict to Postgres inside reconcile_snapshot.
        result = recompute_pu_sync(pu_code)
    except Exception as exc:  # noqa: BLE001 — celery retry wants any error
        if _recompute_failed(pu_code):
            log.error(
                "recompute %s dead-lettered after %d attempts: %s",
                pu_code,
                RECOMPUTE_MAX_TRIES,
                exc,
            )
            return {"status": "dead", "pu_code": pu_code, "error": str(exc)}
        log.warning("recompute %s failed (dirty flag kept for retry): %s", pu_code, exc)
        raise self.retry(exc=exc, countdown=30)
    # WF-01: ack only now that Postgres has the new verdict.
    _recompute_succeeded(pu_code)
    return result


@celery_app.task(name="irev_worker.tasks.drain_recompute")
def drain_recompute() -> dict:
    # Non-destructive read — duplicates across cycles are safe (idempotent
    # upsert) and a member can never be lost before its commit.
    pus = _read_recompute()
    for pu_code in pus:
        recompute_pu.delay(pu_code)
    if pus:
        log.info("recompute dispatched for %d PU(s): %s", len(pus), pus[:5])
    return {"dispatched": len(pus), "pus": pus[:20]}
