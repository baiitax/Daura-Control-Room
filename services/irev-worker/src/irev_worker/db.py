"""PostgreSQL access for the IReV worker (sync psycopg3, per-thread conn)."""

from __future__ import annotations

import json
import threading
from typing import Any

import psycopg
from psycopg.rows import dict_row

from .config import settings

_local = threading.local()


def conn() -> psycopg.Connection:
    """One connection per thread (celery prefork workers are per-process)."""
    existing = getattr(_local, "conn", None)
    if existing is not None and not existing.closed:
        return existing
    _local.conn = psycopg.connect(settings.database_url, row_factory=dict_row)
    return _local.conn


def query(sql: str, params: tuple | list = ()) -> list[dict[str, Any]]:
    with conn().cursor() as cur:
        cur.execute(sql, params)
        if cur.description is None:
            return []
        return cur.fetchall()


def query_one(sql: str, params: tuple | list = ()) -> dict[str, Any] | None:
    rows = query(sql, params)
    return rows[0] if rows else None


def execute(sql: str, params: tuple | list = ()) -> None:
    with conn().cursor() as cur:
        cur.execute(sql, params)
    conn().commit()


# ---------------------------------------------------------------------------
# Reads
# ---------------------------------------------------------------------------

def active_election_id() -> str | None:
    """Activation lives in Redis (mirrored by admin/irev/activate); the
    durable copy in irev_election_config is the fallback after a flush."""
    try:
        import redis
        from redis.exceptions import RedisError

        r = redis.Redis.from_url(settings.redis_url, socket_connect_timeout=2)
        value = r.get("config:irev_election_id")
        if value:
            return value.decode() if isinstance(value, bytes) else str(value)
    except (RedisError, OSError):
        # Redis down/flushed — fall through to the durable copy.
        pass
    row = query_one(
        "SELECT election_id FROM irev_election_config WHERE is_active LIMIT 1"
    )
    return row["election_id"] if row else None


def wards_to_poll() -> list[dict[str, Any]]:
    return query(
        """
        SELECT w.id, w.code, w.name, w.irev_ward_object_id, w.lga_id
          FROM wards w
         WHERE w.irev_ward_object_id IS NOT NULL
         ORDER BY w.id
        """
    )


def pu_for_code(pu_code: str) -> dict[str, Any] | None:
    return query_one(
        "SELECT pu_code, ward_id, lga_id, registered_voters FROM polling_units "
        "WHERE pu_code = %s",
        (pu_code,),
    )


def latest_snapshot(pu_code: str) -> dict[str, Any] | None:
    return query_one(
        """
        SELECT id, file_sha256, file_key, archived_version,
               ocr_consensus, ocr_accredited_voters, ocr_party_scores
          FROM irev_snapshots
         WHERE pu_code = %s
         ORDER BY discovered_at DESC
         LIMIT 1
        """,
        (pu_code,),
    )


def snapshot_exists_for_hash(pu_code: str, sha256: str) -> bool:
    return (
        query_one(
            "SELECT 1 AS ok FROM irev_snapshots WHERE pu_code = %s AND file_sha256 = %s",
            (pu_code, sha256),
        )
        is not None
    )


def get_snapshot(snapshot_id: str) -> dict[str, Any] | None:
    return query_one("SELECT * FROM irev_snapshots WHERE id = %s", (snapshot_id,))


def latest_agent_submission(pu_code: str) -> dict[str, Any] | None:
    """Reconciliation basis for the PU (WF-02, red-team): VERIFIED first,
    then provisional SUBMITTED, then recency — a newer REJECTED_UNCLEAR row
    must never displace the verified figures a clerk already adjudicated."""
    return query_one(
        """
        SELECT id, accredited_voters, valid_votes, rejected_votes, party_scores,
               verification_status, server_timestamp
          FROM agent_submissions
         WHERE pu_code = %s
         ORDER BY (verification_status = 'VERIFIED') DESC,
                  (verification_status = 'SUBMITTED') DESC,
                  server_timestamp DESC
         LIMIT 1
        """,
        (pu_code,),
    )


# ---------------------------------------------------------------------------
# Writes
# ---------------------------------------------------------------------------

def insert_snapshot(
    *,
    pu_code: str,
    ward_id: int,
    lga_id: int,
    election_id: str,
    source_document_url: str | None,
    file_key: str,
    file_sha256: str,
    file_bytes: int,
    content_type: str | None,
    exif: dict | None,
    previous_snapshot_id: str | None,
    is_overwrite: bool,
    archived_version: int,
) -> str:
    row = query_one(
        """
        INSERT INTO irev_snapshots
            (pu_code, ward_id, lga_id, irev_election_id, source_document_url,
             file_key, file_sha256, file_bytes, content_type, exif,
             previous_snapshot_id, is_overwrite, archived_version)
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb, %s, %s, %s)
        RETURNING id
        """,
        (
            pu_code,
            ward_id,
            lga_id,
            election_id,
            source_document_url,
            file_key,
            file_sha256,
            file_bytes,
            content_type,
            json.dumps(exif or {}),
            previous_snapshot_id,
            is_overwrite,
            archived_version,
        ),
    )
    assert row is not None
    conn().commit()
    return str(row["id"])


def update_ocr(
    snapshot_id: str,
    *,
    engine_a: dict | None,
    engine_b: dict | None,
    consensus: bool | None,
    accredited: int | None,
    party_scores: dict | None,
    needs_human_review: bool,
) -> None:
    execute(
        """
        UPDATE irev_snapshots
           SET ocr_engine_a = %s::jsonb,
               ocr_engine_b = %s::jsonb,
               ocr_consensus = %s,
               ocr_accredited_voters = %s,
               ocr_party_scores = %s::jsonb,
               ocr_needs_human_review = %s
         WHERE id = %s
        """,
        (
            json.dumps(engine_a) if engine_a is not None else None,
            json.dumps(engine_b) if engine_b is not None else None,
            consensus,
            accredited,
            json.dumps(party_scores) if party_scores is not None else None,
            needs_human_review,
            snapshot_id,
        ),
    )


def upsert_reconciliation(
    *,
    pu_code: str,
    snapshot_id: str,
    agent_submission_id: str | None,
    state: str,
    vote_variance: int | None,
    party_variance: dict | None,
    notes: str | None,
) -> None:
    """A fresh computation replaces the previous row for the same
    (snapshot, agent) pair so dashboards always show the latest verdict."""
    if agent_submission_id is None:
        execute(
            """
            INSERT INTO reconciliations
                (pu_code, irev_snapshot_id, agent_submission_id, state,
                 vote_variance, party_variance, notes)
            VALUES (%s, %s, NULL, %s, %s, %s::jsonb, %s)
            ON CONFLICT (irev_snapshot_id) WHERE agent_submission_id IS NULL
            DO UPDATE SET state = EXCLUDED.state,
                          vote_variance = EXCLUDED.vote_variance,
                          party_variance = EXCLUDED.party_variance,
                          computed_at = NOW(),
                          notes = EXCLUDED.notes
            """,
            (pu_code, snapshot_id, state, vote_variance,
             json.dumps(party_variance) if party_variance else None, notes),
        )
    else:
        execute(
            """
            INSERT INTO reconciliations
                (pu_code, agent_submission_id, irev_snapshot_id, state,
                 vote_variance, party_variance, notes)
            VALUES (%s, %s, %s, %s, %s, %s::jsonb, %s)
            ON CONFLICT (irev_snapshot_id, agent_submission_id)
               WHERE agent_submission_id IS NOT NULL
            DO UPDATE SET state = EXCLUDED.state,
                          vote_variance = EXCLUDED.vote_variance,
                          party_variance = EXCLUDED.party_variance,
                          computed_at = NOW(),
                          notes = EXCLUDED.notes
            """,
            (pu_code, agent_submission_id, snapshot_id, state, vote_variance,
             json.dumps(party_variance) if party_variance else None, notes),
        )


def publish_irev_event(event: dict) -> None:
    """Redis pub/sub consumed by command-api to refresh dashboards (TRD §3.3
    isolation rule: the worker never calls the Field Write API)."""
    import redis

    r = redis.Redis.from_url(settings.redis_url, socket_connect_timeout=2)
    r.publish("irev_events", json.dumps(event))
