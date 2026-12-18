-- ============================================================================
-- DAURA COMMAND — Election-Day Operational Sweep (Q1–Q8)
-- Red-team audit §4 deliverable: eight live queries for the situation room.
--
-- Run any time after polls close / during counting:
--   psql -h 127.0.0.1 -p 5433 -U daura -d daura_command \
--        -f infra/audit/election_day_sweep.sql
-- (adjust host/port to the deployment; all queries are read-only)
--
-- Q1 PU completeness ........ every LGA: PUs with no reconciliation, PUs that
--                             never started, and the "started but zero results"
--                             suspects — chase these first.
-- Q2 zero-submission PUs .... counting started but not a single result row —
--                             contact ward supervisors.
-- Q3 EC8A upload SLA ........ per-PU minutes from COUNTING_STARTED to first
--                             EC8A photo submission; >20 min is the FR-1.3
--                             breach (rows sorted worst-first).
-- Q4 IReV unreadable/missing  latest-verdict PUs where IReV is unreadable or
--                             the agent never reported (IREV_AHEAD) — candidates
--                             for manual paper-form fallback.
-- Q5 party variance > 5 ..... unresolved reconciliations whose per-party vote
--                             deltas exceed ±5 (the server-side threshold) —
--                             these are DISCREPANCY candidates for adjudication.
-- Q6 IReV overwrite watch ... snapshots that superseded an earlier IReV file
--                             (superseded_sha256 set) — every one must have an
--                             IREV_FILE_REPLACED audit trail in the console.
-- Q7 open criticals ......... unresolved DISCREPANCY_CRITICAL, latest verdict
--                             per PU — the adjudication worklist.
-- Q8 stale verified basis ... PUs whose VERIFIED agent consensus predates the
--                             newest IReV snapshot — re-run reconcile
--                             (irev:recompute) before trusting the figures.
--
-- "latest verdict" everywhere = DISTINCT ON (pu_code) ordered by computed_at
-- DESC — mirrors the patched dashboard/irev-service semantics (CALC-02/03).
-- ============================================================================

-- Q1 — PU completeness per LGA (missing data map)
SELECT l.code  AS lga_code,
       l.name  AS lga_name,
       count(p.*)                                          AS total_pus,
       count(*) FILTER (WHERE r.pu_code IS NULL)           AS pus_without_reconciliation,
       count(*) FILTER (WHERE e.pu_code IS NULL)           AS pus_never_started,
       count(*) FILTER (WHERE r.pu_code IS NULL
                         AND e.pu_code IS NOT NULL)        AS started_but_no_result
FROM lgas l
JOIN polling_units p ON p.lga_id = l.id
LEFT JOIN (SELECT DISTINCT pu_code FROM reconciliations) r ON r.pu_code = p.pu_code
LEFT JOIN (SELECT DISTINCT pu_code FROM pu_status_events) e ON e.pu_code = p.pu_code
GROUP BY l.id, l.code, l.name
ORDER BY started_but_no_result DESC, pus_without_reconciliation DESC, l.code;

-- Q2 — counting started, zero result rows (contact list)
SELECT p.pu_code,
       w.code AS ward_code,
       l.code AS lga_code,
       min(e.server_timestamp) AS counting_started_at
FROM polling_units p
JOIN wards w ON w.id = p.ward_id
JOIN lgas l  ON l.id = p.lga_id
JOIN pu_status_events e ON e.pu_code = p.pu_code AND e.event_type = 'COUNTING_STARTED'
WHERE NOT EXISTS (SELECT 1 FROM agent_submissions s WHERE s.pu_code = p.pu_code)
GROUP BY p.pu_code, w.code, l.code
ORDER BY counting_started_at, p.pu_code;

-- Q3 — EC8A upload SLA (worst first; >20 min breaches FR-1.3)
WITH counting AS (
    SELECT pu_code, min(server_timestamp) AS started
      FROM pu_status_events
     WHERE event_type = 'COUNTING_STARTED'
     GROUP BY pu_code
),
first_ec8a AS (
    SELECT pu_code, min(server_timestamp) AS submitted
      FROM agent_submissions
     WHERE ec8a_file_key IS NOT NULL
     GROUP BY pu_code
)
SELECT c.pu_code,
       c.started AS counting_started_at,
       f.submitted AS first_ec8a_at,
       round(EXTRACT(EPOCH FROM (f.submitted - c.started)) / 60.0, 1) AS minutes_to_ec8a,
       (f.submitted <= c.started + interval '20 minutes') AS within_20min
FROM counting c
JOIN first_ec8a f USING (pu_code)
ORDER BY (f.submitted <= c.started + interval '20 minutes') ASC,
         minutes_to_ec8a DESC NULLS LAST;

-- Q4 — IReV unreadable / agent missing (manual-form fallback candidates)
SELECT latest.pu_code,
       latest.state,
       latest.vote_variance,
       latest.computed_at,
       latest.resolved_at
FROM (
    SELECT DISTINCT ON (pu_code)
           pu_code, state, vote_variance, computed_at, resolved_at
      FROM reconciliations
     ORDER BY pu_code, computed_at DESC
) latest
WHERE latest.resolved_at IS NULL
  AND (latest.state IN ('IREV_UNREADABLE', 'PENDING_OCR_REVIEW')
       OR latest.state = 'IREV_AHEAD')          -- IReV ahead = agent never reported
ORDER BY latest.computed_at DESC;

-- Q5 — unresolved per-party vote deltas beyond ±5 (adjudication candidates)
SELECT latest.pu_code,
       latest.state,
       latest.vote_variance,
       latest.party_variance,
       latest.computed_at
FROM (
    SELECT DISTINCT ON (pu_code)
           pu_code, state, vote_variance, party_variance, computed_at, resolved_at
      FROM reconciliations
     ORDER BY pu_code, computed_at DESC
) latest
WHERE latest.resolved_at IS NULL
  AND latest.party_variance IS NOT NULL
  AND EXISTS (
        SELECT 1 FROM jsonb_each_text(latest.party_variance) d
         WHERE abs(d.value::numeric) > 5)
ORDER BY latest.computed_at DESC;

-- Q6 — IReV overwrite watch (each row must map to an IREV_FILE_REPLACED event;
--       the superseded row is kept archived via previous_snapshot_id)
SELECT s.file_key,
       s.file_sha256,
       s.previous_snapshot_id,
       s.archived_version,
       s.discovered_at
FROM irev_snapshots s
WHERE s.is_overwrite = true
ORDER BY s.discovered_at DESC;

-- Q7 — open DISCREPANCY_CRITICAL worklist (latest verdict per PU)
SELECT latest.pu_code,
       latest.state,
       latest.vote_variance,
       latest.party_variance,
       latest.computed_at
FROM (
    SELECT DISTINCT ON (pu_code)
           pu_code, state, vote_variance, party_variance, computed_at, resolved_at
      FROM reconciliations
     ORDER BY pu_code, computed_at DESC
) latest
WHERE latest.state = 'DISCREPANCY_CRITICAL'
  AND latest.resolved_at IS NULL
ORDER BY latest.computed_at DESC;

-- Q8 — stale VERIFIED basis (newer IReV snapshot than the agent consensus
--      AND not reconciled since — a fresh recompute clears the row)
-- Q9  over-voting rows missing the OVER_VOTING flag (target: 0)
-- Q10 VERIFIED photoless rows without a recorded call-back (target: 0,
--     chk_verified_requires_photo from 0008 enforces this)
-- Q11 critical audit actions missing ip (pre-2026-12-18 rows are historical;
--     anything newer is an SEC-04 regression)
-- Orphan evidence objects (bucket listing vs table) run gate-side — see
-- shots/redteam_fixes.py T13 (the SQL sweep cannot list the bucket).
SELECT DISTINCT ON (a.pu_code)
       a.pu_code,
       a.valid_votes   AS agent_valid_votes,
       a.verified_at   AS agent_verified_at,
       snap.discovered_at AS latest_irev_at,
       snap.file_key    AS latest_irev_file
FROM agent_submissions a
JOIN LATERAL (
    SELECT s.discovered_at, s.file_key
      FROM irev_snapshots s
     WHERE s.pu_code = a.pu_code
     ORDER BY s.discovered_at DESC
     LIMIT 1
) snap ON true
WHERE a.verification_status = 'VERIFIED'
  AND a.verified_at < snap.discovered_at
  AND NOT EXISTS (
        -- cleared once the PU has been re-reconciled AFTER the snapshot
        SELECT 1 FROM reconciliations r
         WHERE r.pu_code = a.pu_code
           AND r.computed_at > snap.discovered_at)
ORDER BY a.pu_code, a.verified_at DESC;

-- Q9 — over-voting rows lacking the flag (INV-1; DB CHECK guarantees, belt+braces)
SELECT count(*) AS unflagged_overvotes
FROM agent_submissions
WHERE valid_votes + rejected_votes > accredited_voters
  AND NOT ('OVER_VOTING' = ANY(anomaly_flags));

-- Q10 — VERIFIED without photo AND without a recorded call-back (WF-05; target 0)
SELECT count(*) AS unbacked_photoless_verified
FROM agent_submissions
WHERE verification_status = 'VERIFIED'
  AND ec8a_file_key IS NULL
  AND NOT (clerk_notes IS NOT NULL AND clerk_notes ILIKE '%call-back confirmed%');

-- Q11 — critical audit actions missing ip_address (SEC-04; rows written
--        before the 2026-12-18 hardening batch legitimately show NULL)
SELECT action, count(*) AS missing_ip
FROM audit_logs
WHERE action IN ('SUBMISSION_VERIFIED', 'SUBMISSION_REJECTED',
                 'INCIDENT_DISPATCHED', 'INCIDENT_RESOLVED',
                 'RECONCILIATION_RESOLVED')
  AND ip_address IS NULL
GROUP BY action
ORDER BY action;
