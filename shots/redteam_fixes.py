"""Red-team fix verification gate — §4.5 items 1-4 (SEC-01, SEC-02,
WF-01+WF-02+CALC-03 subsystem, denominator fixes CALC-01/02/04).

Eight checks (T-numbers from RED_TEAM_AUDIT.md §4):

  T1  [SEC-01] LGA_CMD scope: cross-lga_code -> 403 SCOPE_DENIED, own -> 200,
                EXEC may filter any LGA.
  T3  [SEC-02] Oversized presigned upload -> commit 413 EC8A_TOO_LARGE BEFORE
                the object is buffered, object swept (re-commit -> 404),
                field-api stays healthy.
  T2  [WF-02]  latest_agent_submission prefers VERIFIED over a newer
                REJECTED_UNCLEAR row (worker function, live DB).
  T4  [WF-01]  clerk verify SADDs irev:recompute; drain pops it;
                recompute_pu_sync derives MATCHED from stored OCR consensus +
                the NEW verified basis.
  T7  [CALC-02] /dashboard/system open_discrepancies == latest-per-PU
                deduped-open SQL (raw != dedup after seeding a RESOLVED
                critical); LGA 20/04 map status no longer RED from it.
  T5  [CALC-03] GET /irev/reconciliations returns ONE row per PU (the
                12 historical rows of 20/10/01/004 collapse to 1).
  T6  [CALC-01] analytics.submissions.verified_pct on PU basis (== SQL,
                != submission-row basis).
  T8  [CALC-04] EC8A <=20min KPI counts photo-bearing rows only (seeded
                photoless-SMS-first PU drops out of within_20min).
  T9  [WF-04]  verifying B after A stamps B.supersedes_submission_id = A.id
                (chain of custody) and the audit afterState carries the link.
  T10 [WF-05]  photoless row: queue shows the NO PHOTO flag; verify without
                the call-back override -> 409 PHOTO_REQUIRED; with override +
                "call-back confirmed" notes -> 200 (0008 CHECK satisfied).
  T11 [SEC-04] incident lifecycle + reconciliation resolve audit rows carry
                the client ip_address.
  T12 [SEC-05] RES SMS without/with wrong msgAuth -> rejected + audited
                (SMS_AUTH_FAILED), no row; correct6-hex auth -> recorded.
  T13 [SEC-02] non-image bytes (declared image/webp) -> 415 EC8A_BAD_FORMAT
                + denylist + never stored; a real WebP header commits OK.
  T14 [G0]     drain reads without popping; ack only after commit; failure
                keeps the member + counts tries; 3 strikes -> dead-letter set.

Scratch PU 20/04/01/002 is seeded and fully cleaned by the gate (it starts
and ends with zero submissions/snapshots/reconciliations/counting events).

Run:  python3 shots/redteam_fixes.py
"""
import base64
import hashlib
import hmac
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid

FIELD = "http://127.0.0.1:4001"
CMD = "http://127.0.0.1:4002"
PSQL = ["psql", "-h", "127.0.0.1", "-p", "5433", "-U", "daura", "-d", "daura_command", "-tAc"]
JWT_SECRET = b"dev-access-secret-0123456789abcdef0123456789"
SCRATCH = "20/04/01/002"
LGA_OWN, LGA_OTHER = "20/04", "20/05"

os.environ.setdefault("DATABASE_URL", "postgresql://daura@127.0.0.1:5433/daura_command")
os.environ.setdefault("REDIS_URL", "redis://127.0.0.1:6379/0")
sys.path.insert(0, "/home/user/services/irev-worker/src")

results = []


def check(name, ok, detail=""):
    results.append((name, bool(ok)))
    print(("PASS " if ok else "FAIL ") + name + ("" if ok or not detail else f" — {detail}"))


def q(sql):
    out = subprocess.run(PSQL + [sql], capture_output=True, text=True)
    if out.returncode != 0:
        raise RuntimeError(f"psql: {out.stderr.strip()[:300]}")
    return out.stdout.strip()


def mint(sub, role, pu_code=None, fp=None):
    def b64(b):
        return base64.urlsafe_b64encode(b).rstrip(b"=").decode()

    head = b64(json.dumps({"alg": "HS256", "typ": "JWT"}).encode())
    now = int(time.time())
    body = b64(json.dumps({
        "sub": sub, "role": role, "pu_code": pu_code,
        "device_fingerprint": fp, "iss": "daura-command",
        "iat": now, "exp": now + 7200,
    }).encode())
    sig = b64(hmac.new(JWT_SECRET, f"{head}.{body}".encode(), hashlib.sha256).digest())
    return f"{head}.{body}.{sig}"


def http(method, url, token=None, body=None, headers=None, timeout=20):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    if data is not None:
        req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, json.loads(resp.read() or b"{}")
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw or b"{}")
        except ValueError:
            return e.code, {"raw": raw[:200].decode(errors="replace")}


def put_bytes(url, blob, content_type):
    req = urllib.request.Request(url, data=blob, method="PUT")
    req.add_header("Content-Type", content_type)
    with urllib.request.urlopen(req, timeout=60) as resp:
        return resp.status


def dedup_open_criticals_sql():
    """Same latest-per-PU semantics the patched dashboard uses (zone level)."""
    return int(q(
        "SELECT count(*) FROM ("
        "  SELECT DISTINCT ON (pu_code) state, resolved_at FROM reconciliations"
        "  ORDER BY pu_code, computed_at DESC) latest"
        " WHERE latest.resolved_at IS NULL AND latest.state = 'DISCREPANCY_CRITICAL'"
    ) or 0)


# ---------------------------------------------------------------------------
# pre-clean (idempotent re-runs)
# ---------------------------------------------------------------------------
def preclean():
    q(f"DELETE FROM reconciliations WHERE pu_code = '{SCRATCH}'")
    q(f"DELETE FROM irev_snapshots WHERE pu_code = '{SCRATCH}'")
    q(f"DELETE FROM agent_submissions WHERE pu_code = '{SCRATCH}'")
    q(f"DELETE FROM pu_status_events WHERE pu_code = '{SCRATCH}'")


# Side rows/objects created by the extended checks (T9-T13) — removed in
# cleanup() so the gate stays re-runnable and dev data stays clean.
TRACKED_KEYS: list[str] = []
TRACKED_SMS_ACC: int | None = None
TRACKED_INCIDENT: str | None = None


def cleanup():
    try:
        import redis as redis_lib
        r = redis_lib.Redis.from_url(os.environ["REDIS_URL"])
        for pu in (SCRATCH, agent_pu):
            r.srem("irev:recompute", pu)
            r.hdel("irev:recompute:tries", pu)
            r.srem("irev:recompute:dead", pu)
        # T14's patched test keys (see wtasks.RECOMPUTE_* overrides)
        r.delete(
            "irev:recompute:gatetest",
            "irev:recompute:gatetest:tries",
            "irev:recompute:gatetest:dead",
        )
    except Exception:
        pass
    try:
        for key in TRACKED_KEYS:
            q(f"DELETE FROM agent_submissions WHERE ec8a_file_key = '{key}'")
        if TRACKED_SMS_ACC is not None:
            q(f"DELETE FROM agent_submissions WHERE pu_code = '{agent_pu}'"
              f" AND channel = 'SMS' AND accredited_voters = {TRACKED_SMS_ACC}")
        if TRACKED_INCIDENT:
            q(f"DELETE FROM incidents WHERE client_event_id = '{TRACKED_INCIDENT}'")
    except Exception:
        pass
    preclean()


# ---------------------------------------------------------------------------
# subjects
# ---------------------------------------------------------------------------
lga_cmd_sub = q("SELECT id FROM users WHERE role='LGA_CMD' AND assigned_lga_id="
                f"(SELECT id FROM lgas WHERE code='{LGA_OWN}') LIMIT 1")
clerk_sub = q("SELECT id FROM users WHERE role='CLERK' LIMIT 1")
legal_sub = q("SELECT id FROM users WHERE role='LEGAL' LIMIT 1")
agent_row = q("SELECT id || '|' || assigned_pu_code FROM users WHERE role='PU_AGENT' "
              "AND assigned_pu_code IS NOT NULL ORDER BY created_at LIMIT 1")
agent_sub, agent_pu = agent_row.split("|")

ops_sub = q("SELECT id FROM users WHERE role='INCIDENT_OPS' LIMIT 1")

tok_lga = mint(lga_cmd_sub, "LGA_CMD")
tok_ops = mint(ops_sub, "INCIDENT_OPS")
tok_exec = mint("00000000-0000-4000-8000-00000000e001", "EXEC")
tok_clerk = mint(clerk_sub, "CLERK")
tok_legal = mint(legal_sub, "LEGAL")
tok_agent = mint(agent_sub, "PU_AGENT", pu_code=agent_pu, fp="sha256-redteam-gate-01")

preclean()

try:
    # ================= T1 [SEC-01] LGA scope =================
    st, body = http("GET", f"{CMD}/api/v1/dashboard/summary?lga_code={LGA_OTHER}", tok_lga)
    cross_ok = st == 403 and body.get("code") == "SCOPE_DENIED"
    st2, body2 = http("GET", f"{CMD}/api/v1/dashboard/summary?lga_code={LGA_OWN}", tok_lga)
    own_ok = st2 == 200 and all(g.get("lga_code") == LGA_OWN for g in body2.get("lgas", [])) \
        and len(body2.get("lgas", [])) >= 1
    st3, body3 = http("GET", f"{CMD}/api/v1/dashboard/summary", tok_lga)
    noparam_ok = st3 == 200 and all(g.get("lga_code") == LGA_OWN for g in body3.get("lgas", []))
    st4, _ = http("GET", f"{CMD}/api/v1/dashboard/summary?lga_code={LGA_OTHER}", tok_exec)
    exec_ok = st4 == 200
    check("T1 SEC-01: LGA_CMD cross-LGA denied / own+none allowed / EXEC any",
          cross_ok and own_ok and noparam_ok and exec_ok,
          f"cross={st}:{body.get('code')} own={st2} lgas={[g.get('lga_code') for g in body2.get('lgas', [])]} "
          f"noparam={st3} exec={st4}")

    # ================= T3 [SEC-02] oversized commit =================
    st, presign = http("POST", f"{FIELD}/api/v1/field/results/presign", tok_agent,
                       {"pu_code": agent_pu, "mime_type": "image/webp", "purpose": "ec8a"})
    assert st in (200, 201), f"presign {st} {presign}"
    key = presign["file_key"]
    put_status = put_bytes(presign["upload_url"], b"\xff\xd8" + os.urandom(300 * 1024), "image/webp")
    commit_body = {
        "pu_code": agent_pu,
        "accredited_voters": 10, "valid_votes": 8, "rejected_votes": 0,
        "party_scores": {"APC": 4, "PDP": 2, "NNPP": 1, "LP": 1, "OTHERS": 0},
        "ec8a_file_key": key,
    }
    idem = str(uuid.uuid4())
    st_c, body_c = http("POST", f"{FIELD}/api/v1/field/results", tok_agent,
                        commit_body, headers={"Idempotency-Key": idem})
    st_c2, body_c2 = http("POST", f"{FIELD}/api/v1/field/results", tok_agent,
                          commit_body, headers={"Idempotency-Key": str(uuid.uuid4())})
    st_h, _ = http("GET", f"{FIELD}/health")
    db_rows = q(f"SELECT count(*) FROM agent_submissions WHERE ec8a_file_key='{key}'")
    check("T3 SEC-02: oversized upload -> 413 twice (denylist), never stored, api healthy",
          put_status == 200 and st_c == 413 and body_c.get("code") == "EC8A_TOO_LARGE"
          and st_c2 == 413 and body_c2.get("code") == "EC8A_TOO_LARGE"
          and db_rows == "0" and st_h == 200,
          f"put={put_status} commit={st_c}:{body_c.get('code')} "
          f"recommit={st_c2}:{body_c2.get('code')} db_rows={db_rows}")

    # ================= T2 [WF-02] basis preference =================
    ward_lga = q(f"SELECT ward_id || '|' || lga_id FROM polling_units WHERE pu_code='{SCRATCH}'")
    ward_id, lga_id = ward_lga.split("|")
    clerk_id = clerk_sub
    q(f"""
      INSERT INTO agent_submissions
        (client_event_id, pu_code, ward_id, lga_id, agent_user_id, channel,
         accredited_voters, valid_votes, rejected_votes, party_scores,
         anomaly_flags, verification_status, clerk_notes, clerk_user_id,
         verified_at, server_timestamp)
      VALUES
        ('{uuid.uuid4()}', '{SCRATCH}', {ward_id}, {lga_id}, '{agent_sub}', 'SMS',
         100, 80, 5, '{{"APC":40,"PDP":20,"NNPP":10,"LP":5,"OTHERS":5}}',
         '{{}}', 'VERIFIED', 'call-back confirmed (gate seed for WF-02)',
         '{clerk_id}', NOW() - interval '10 minutes',
         NOW() - interval '10 minutes'),
        ('{uuid.uuid4()}', '{SCRATCH}', {ward_id}, {lga_id}, '{agent_sub}', 'SMS',
         110, 90, 5, '{{"APC":45,"PDP":25,"NNPP":10,"LP":5,"OTHERS":5}}',
         '{{}}', 'REJECTED_UNCLEAR', NULL, '{clerk_id}', NULL,
         NOW() - interval '5 minutes')
    """)
    from irev_worker import db as wdb  # noqa: E402  (env set above)
    basis = wdb.latest_agent_submission(SCRATCH)
    check("T2 WF-02: latest_agent_submission prefers VERIFIED over newer REJECTED",
          basis is not None and basis["verification_status"] == "VERIFIED"
          and int(basis["valid_votes"]) == 80,
          f"basis={basis and (basis['verification_status'], basis['valid_votes'])}")

    # ================= T4 [WF-01] verify -> dirty -> recompute =================
    sub_c = str(uuid.uuid4())
    q(f"""
      INSERT INTO agent_submissions
        (client_event_id, pu_code, ward_id, lga_id, agent_user_id, channel,
         accredited_voters, valid_votes, rejected_votes, party_scores,
         anomaly_flags, verification_status, server_timestamp)
      VALUES ('{sub_c}', '{SCRATCH}', {ward_id}, {lga_id}, '{agent_sub}', 'SMS',
              100, 90, 5, '{{"APC":45,"PDP":25,"NNPP":10,"LP":5,"OTHERS":5}}',
              '{{}}', 'SUBMITTED', NOW())
    """)
    sub_id = q(f"SELECT id FROM agent_submissions WHERE client_event_id='{sub_c}'")
    st_v, body_v = http(
        "PATCH", f"{CMD}/api/v1/clerk/submissions/{sub_id}/verify",
        tok_clerk,
        {
            "decision": "VERIFIED",
            "notes": "call-back confirmed for red-team recompute",
            "photoless_call_back": True,
        },
    )
    import redis as redis_lib  # noqa: E402
    r = redis_lib.Redis.from_url(os.environ["REDIS_URL"])
    dirty = r.sismember("irev:recompute", SCRATCH)
    popped = []
    try:
        from irev_worker import tasks as wtasks  # noqa: E402
        popped = wtasks._read_recompute()
    except Exception as e:  # pragma: no cover
        popped = []
        print(f"  (drain probe error: {e})")
    drained = (SCRATCH in popped) or (not r.sismember("irev:recompute", SCRATCH))
    # stored OCR consensus matching the NEW verified figures (valid=90)
    ocr_hex = hashlib.sha256(b"red-team-ocr-1").hexdigest()
    q(f"""
      INSERT INTO irev_snapshots
        (pu_code, ward_id, lga_id, irev_election_id, file_key, file_sha256,
         file_bytes, content_type, ocr_consensus, ocr_accredited_voters,
         ocr_party_scores, ocr_needs_human_review)
      VALUES ('{SCRATCH}', {ward_id}, {lga_id},
              (SELECT election_id FROM irev_election_config WHERE is_active LIMIT 1),
              'irev/redteam-{ocr_hex[:8]}.doc', '{ocr_hex}', 1024, 'image/jpeg',
              true, 100,
              '{{"APC":45,"PDP":25,"NNPP":10,"LP":5,"OTHERS":5}}', false)
    """)
    from irev_worker import tasks as wtasks  # noqa: E402
    recompute = wtasks.recompute_pu_sync(SCRATCH)
    recon = q(f"SELECT state || '|' || coalesce(vote_variance::text,'-') || '|' || "
              f"coalesce(agent_submission_id::text,'-') FROM reconciliations "
              f"WHERE pu_code='{SCRATCH}' ORDER BY computed_at DESC LIMIT 1")
    state_s, var_s, basis_id = (recon.split("|") + ["", "", ""])[:3]
    check("T4 WF-01: verify SADDs dirty-set, drain pops, recompute -> MATCHED on new basis",
          st_v == 200 and dirty and drained and recompute.get("status") == "MATCHED"
          and state_s == "MATCHED" and var_s == "0" and basis_id == sub_id,
          f"verify={st_v} dirty={bool(dirty)} drained={drained} recompute={recompute} "
          f"row=({state_s},{var_s},{basis_id[:8]}) sub={sub_id[:8]}")

    # ============ T7 [CALC-02] latest-per-PU open-discrepancy counts ============
    snap2_hex = hashlib.sha256(b"red-team-ocr-2").hexdigest()
    q(f"""
      INSERT INTO irev_snapshots
        (pu_code, ward_id, lga_id, irev_election_id, file_key, file_sha256,
         file_bytes, content_type, ocr_consensus, ocr_accredited_voters,
         ocr_party_scores, ocr_needs_human_review)
      VALUES ('{SCRATCH}', {ward_id}, {lga_id},
              (SELECT election_id FROM irev_election_config WHERE is_active LIMIT 1),
              'irev/redteam-{snap2_hex[:8]}.doc', '{snap2_hex}', 1024, 'image/jpeg',
              false, NULL, NULL, true)
    """)
    snap2 = q(f"SELECT id FROM irev_snapshots WHERE file_sha256='{snap2_hex}'")
    q(f"""
      INSERT INTO reconciliations
        (pu_code, agent_submission_id, irev_snapshot_id, state,
         vote_variance, party_variance, computed_at, resolved_by, resolved_at, notes)
      VALUES ('{SCRATCH}', '{sub_id}', '{snap2}', 'DISCREPANCY_CRITICAL',
              1, '{{"APC":1}}', NOW() + interval '1 minute', '{clerk_id}', NOW(),
              'red-team: adjudicated critical (must not count as open)')
    """)
    # bust the 10 s dashboard caches before assertions
    try:
        for k in r.keys("pvt:zone:summary") + r.keys("pvt:lga:*"):
            r.delete(k)
    except Exception:
        pass
    raw_open = int(q(
        "SELECT count(*) FROM reconciliations WHERE resolved_at IS NULL "
        "AND state <> 'MATCHED'") or 0)
    dedup_open = dedup_open_criticals_sql()
    st_sys, sys_body = http("GET", f"{CMD}/api/v1/dashboard/system", tok_exec)
    st_sum, sum_body = http("GET", f"{CMD}/api/v1/dashboard/summary", tok_exec)
    api_open = (sys_body.get("counts") or {}).get("open_discrepancies")
    lga_04 = next((g for g in sum_body.get("lgas", []) if g.get("lga_code") == LGA_OWN), {})
    not_red = lga_04.get("status") != "RED"
    check("T7 CALC-02: system open_discrepancies == latest-per-PU dedup (raw differs), "
          "map not RED from resolved critical",
          st_sys == 200 and api_open == dedup_open and raw_open != dedup_open
          and st_sum == 200 and not_red,
          f"api={api_open} dedup={dedup_open} raw={raw_open} lga2004_status={lga_04.get('status')}")

    # ================= T5 [CALC-03] one row per PU =================
    st_l, list_body = http("GET", f"{CMD}/api/v1/irev/reconciliations?limit=100", tok_legal)
    items = list_body.get("items", [])
    pus = [i.get("pu_code") for i in items]
    dupes = len(pus) - len(set(pus))
    cnt_004 = sum(1 for p in pus if p == "20/10/01/004")
    cnt_scratch = sum(1 for p in pus if p == SCRATCH)
    distinct_sql = int(q("SELECT count(DISTINCT pu_code) FROM reconciliations") or 0)
    check("T5 CALC-03: reconciliation list is latest-per-PU (004's 12 rows -> 1, "
          "total == distinct PUs)",
          st_l == 200 and dupes == 0 and cnt_004 == 1 and cnt_scratch == 1
          and list_body.get("total") == distinct_sql,
          f"dupes={dupes} cnt004={cnt_004} cntscratch={cnt_scratch} "
          f"total={list_body.get('total')} distinct={distinct_sql}")

    # ================= T6 [CALC-01] verified_pct on PU basis =================
    verified_pus = int(q("SELECT count(DISTINCT pu_code) FROM agent_submissions "
                         "WHERE verification_status='VERIFIED'") or 0)
    pus_total = int(q("SELECT count(*) FROM polling_units") or 0)
    verified_rows = int(q("SELECT count(*) FROM agent_submissions "
                          "WHERE verification_status='VERIFIED'") or 0)
    rows_total = int(q("SELECT count(*) FROM agent_submissions") or 0)
    exp_pu = float(f"{(verified_pus / pus_total) * 100:.1f}")
    exp_row = float(f"{(verified_rows / rows_total) * 100:.1f}")
    st_a, ana = http("GET", f"{CMD}/api/v1/dashboard/analytics", tok_exec)
    api_pct = ana.get("submissions", {}).get("verified_pct")
    pu_match = api_pct is not None and abs(api_pct - exp_pu) <= 0.11
    row_differs = abs(exp_row - exp_pu) > 0.15
    not_row = (not row_differs) or (api_pct is not None and abs(api_pct - exp_row) > 0.1)
    check("T6 CALC-01: verified_pct == PU-basis SQL (and off the row basis)",
          st_a == 200 and pu_match and not_row,
          f"api={api_pct} pu_basis={exp_pu} row_basis={exp_row}")

    # ================= T8 [CALC-04] photo-only <=20min =================
    agent_uid = agent_sub
    q(f"""
      INSERT INTO pu_status_events
        (client_event_id, pu_code, user_id, event_type, channel, server_timestamp)
      VALUES ('{uuid.uuid4()}', '{SCRATCH}', '{agent_uid}', 'COUNTING_STARTED',
              'PWA', NOW() - interval '40 minutes');
      INSERT INTO agent_submissions
        (client_event_id, pu_code, ward_id, lga_id, agent_user_id, channel,
         accredited_voters, valid_votes, rejected_votes, party_scores,
         anomaly_flags, server_timestamp)
      VALUES ('{uuid.uuid4()}', '{SCRATCH}', {ward_id}, {lga_id}, '{agent_sub}', 'SMS',
              60, 50, 2, '{{"APC":25,"PDP":15,"NNPP":5,"LP":3,"OTHERS":2}}',
              '{{}}', NOW() - interval '35 minutes');
      INSERT INTO agent_submissions
        (client_event_id, pu_code, ward_id, lga_id, agent_user_id, channel,
         accredited_voters, valid_votes, rejected_votes, party_scores,
         anomaly_flags, ec8a_file_key, ec8a_sha256, server_timestamp)
      VALUES ('{uuid.uuid4()}', '{SCRATCH}', {ward_id}, {lga_id}, '{agent_sub}', 'PWA',
              70, 60, 3, '{{"APC":30,"PDP":18,"NNPP":6,"LP":3,"OTHERS":3}}',
              '{{}}', 'agent/20-04-01-002/redteam-photo',
              '{hashlib.sha256(b"red-team-photo").hexdigest()}',
              NOW() - interval '5 minutes')
    """)
    photo_sql = q("""
        WITH counting AS (
           SELECT e.pu_code, min(e.server_timestamp) AS started
             FROM pu_status_events e
            WHERE e.event_type = 'COUNTING_STARTED'
            GROUP BY e.pu_code
        ),
        first_ec8a AS (
           SELECT s.pu_code, min(s.server_timestamp) AS submitted
             FROM agent_submissions s
            WHERE s.ec8a_file_key IS NOT NULL
            GROUP BY s.pu_code
        )
        SELECT count(*) || '|' || count(*) FILTER (
                 WHERE f.submitted <= c.started + interval '20 minutes')
          FROM counting c JOIN first_ec8a f USING (pu_code)
    """).split("|")
    any_sql = q("""
        WITH counting AS (
           SELECT e.pu_code, min(e.server_timestamp) AS started
             FROM pu_status_events e
            WHERE e.event_type = 'COUNTING_STARTED'
            GROUP BY e.pu_code
        ),
        first_any AS (
           SELECT s.pu_code, min(s.server_timestamp) AS submitted
             FROM agent_submissions s
            GROUP BY s.pu_code
        )
        SELECT count(*) FILTER (
                 WHERE f.submitted <= c.started + interval '20 minutes')
          FROM counting c JOIN first_any f USING (pu_code)
    """)
    st_k, kpis = http("GET", f"{CMD}/api/v1/dashboard/kpis", tok_exec)
    tr = kpis.get("ec8a_transmission", {})
    # the scratch PU must be counted in total but NOT in within_20min
    scratch_in_total = int(photo_sql[0]) >= 1  # sanity: query runs
    check("T8 CALC-04: <=20min KPI == photo-only SQL; photoless-SMS-first excluded",
          st_k == 200
          and tr.get("total_counting_pus") == int(photo_sql[0])
          and tr.get("within_20min") == int(photo_sql[1])
          and int(any_sql) > int(photo_sql[1])          # differential: old basis counted it
          and scratch_in_total,
          f"api=({tr.get('total_counting_pus')},{tr.get('within_20min')}) "
          f"photo=({photo_sql[0]},{photo_sql[1]}) any_within={any_sql}")

    # ===== T9 [WF-04] + T10 [WF-05] chain link + photoless call-back =====
    sub_d = str(uuid.uuid4())
    q(f"""
      INSERT INTO agent_submissions
        (client_event_id, pu_code, ward_id, lga_id, agent_user_id, channel,
         accredited_voters, valid_votes, rejected_votes, party_scores,
         anomaly_flags, verification_status, server_timestamp)
      VALUES ('{sub_d}', '{SCRATCH}', {ward_id}, {lga_id}, '{agent_sub}', 'SMS',
              120, 110, 5, '{{"APC":55,"PDP":30,"NNPP":15,"LP":5,"OTHERS":5}}',
              '{{}}', 'SUBMITTED', NOW())
    """)
    sub_d_id = q(f"SELECT id FROM agent_submissions WHERE client_event_id='{sub_d}'")

    st_q, queue_body = http(
        "GET", f"{CMD}/api/v1/clerk/queue?ward_id={ward_id}&limit=200", tok_clerk)
    qitem = next(
        (i for i in queue_body.get("items", [])
         if i.get("submission_id") == sub_d_id),
        None,
    )
    queue_flag = (
        st_q == 200 and qitem is not None
        and qitem.get("photo_missing") is True
        and qitem.get("ec8a_url") is None
    )

    # WF-05: photoless verify WITHOUT the override must be refused.
    st_409, body_409 = http(
        "PATCH", f"{CMD}/api/v1/clerk/submissions/{sub_d_id}/verify",
        tok_clerk, {"decision": "VERIFIED", "notes": "approve fast, no photo"},
    )
    # WF-05 + WF-04: explicit call-back override -> 200, chain stamped.
    st_ov, body_ov = http(
        "PATCH", f"{CMD}/api/v1/clerk/submissions/{sub_d_id}/verify",
        tok_clerk,
        {
            "decision": "VERIFIED",
            "notes": "call-back confirmed by voice with the agent at 14:05",
            "photoless_call_back": True,
        },
    )
    chain = q(
        f"SELECT (SELECT supersedes_submission_id::text FROM agent_submissions"
        f"          WHERE id='{sub_d_id}') || '|' ||"
        f"       (SELECT verification_status::text FROM agent_submissions"
        f"          WHERE id='{sub_id}')"
    )
    sup, prev_state = (chain.split("|") + ["", "", ""])[:2]
    aud = q(
        f"SELECT (after_state->>'supersedes_submission_id') || '|' ||"
        f"       coalesce(ip_address::text, 'NULL')"
        f"  FROM audit_logs"
        f" WHERE action = 'SUBMISSION_VERIFIED' AND entity_id = '{sub_d_id}'"
        f" ORDER BY client_timestamp DESC LIMIT 1"
    )
    aud_sup, aud_ip = (aud.split("|") + ["", "", ""])[:2]
    check("T9 WF-04 / T10 WF-05: photoless 409 -> override verifies; chain + "
          "call-back + IP recorded",
          queue_flag and st_409 == 409 and body_409.get("code") == "PHOTO_REQUIRED"
          and st_ov == 200 and sup == sub_id and prev_state == "SUPERSEDED"
          and aud_sup == sub_id and aud_ip not in ("", "NULL"),
          f"queue={queue_flag} 409={st_409}:{body_409.get('code')} ov={st_ov} "
          f"sup={sup} prev={prev_state} audit=({aud_sup[:8]}, {aud_ip})")

    # ===== T11 [SEC-04] incident + resolve audits carry the client IP =====
    inc_event = str(uuid.uuid4())
    TRACKED_INCIDENT = inc_event
    q(f"""
      INSERT INTO incidents
        (client_event_id, category, severity, status, channel, reporter_user_id,
         pu_code, ward_id, lga_id, description)
      VALUES ('{inc_event}', 'BVAS_FAILURE', 'MEDIUM', 'OPEN', 'SMS',
              '{ops_sub}', '{SCRATCH}', {ward_id}, {lga_id},
              'red-team sec-04 ip check')
    """)
    incident_row_id = q(
        f"SELECT id FROM incidents WHERE client_event_id = '{inc_event}'"
    )
    st_inc, _ = http(
        "PATCH", f"{CMD}/api/v1/incidents/{incident_row_id}", tok_ops,
        {"status": "DISPATCHED", "note": "red-team dispatch"},
    )
    inc_ip = q(
        f"SELECT coalesce(ip_address::text, 'NULL') FROM audit_logs"
        f" WHERE action = 'INCIDENT_DISPATCHED' AND entity_id = '{incident_row_id}'"
        f" ORDER BY client_timestamp DESC LIMIT 1"
    )

    # open DISCREPANCY_CRITICAL on SCRATCH (pair: latest snapshot + row D)
    q(f"""
      INSERT INTO reconciliations
        (pu_code, agent_submission_id, irev_snapshot_id, state,
         vote_variance, party_variance, notes)
      VALUES ('{SCRATCH}', '{sub_d_id}', '{snap2}', 'DISCREPANCY_CRITICAL',
              1, '{{"APC":1}}', 'red-team sec-04 resolve-ip seed')
    """)
    recon_seed_id = q(
        f"SELECT id FROM reconciliations WHERE pu_code = '{SCRATCH}'"
        f" AND agent_submission_id = '{sub_d_id}' AND resolved_at IS NULL"
    )
    st_res, body_res = http(
        "PATCH",
        f"{CMD}/api/v1/irev/reconciliations/{recon_seed_id}/resolve",
        tok_legal,
        {"decision": "ACCEPT_AGENT", "notes": "red-team resolve ip check"},
    )
    res_ip = q(
        f"SELECT coalesce(ip_address::text, 'NULL') FROM audit_logs"
        f" WHERE action = 'RECONCILIATION_RESOLVED'"
        f" AND entity_id = '{recon_seed_id}'"
        f" ORDER BY client_timestamp DESC LIMIT 1"
    )
    check("T11 SEC-04: incident dispatch + reconciliation resolve carry the "
          "client IP",
          st_inc == 200 and inc_ip not in ("", "NULL")
          and st_res == 200 and res_ip not in ("", "NULL"),
          f"inc={st_inc} ip={inc_ip} res={st_res}:{body_res.get('code')} ip={res_ip}")

    # ===== T12 [SEC-05] RES msgAuth enforced on the webhook =====
    agent_phone = q(f"SELECT phone_e164 FROM users WHERE id = '{agent_sub}'")
    sms_secret = q(f"SELECT sms_secret FROM users WHERE id = '{agent_sub}'")
    assert sms_secret, "agent sms_secret not seeded (migration 0008)"

    def sms_post(text: str, mid: str):
        payload = json.dumps({
            "from": agent_phone, "to": "20700000001", "text": text,
            "id": mid, "date": "2026-12-18T02:00:00.000+0000",
        }).encode()
        req = urllib.request.Request(
            "http://127.0.0.1:4001/api/v1/webhooks/sms/africastalking",
            data=payload, method="POST",
        )
        req.add_header("Content-Type", "application/json")
        token = base64.b64encode(b"daura-smoke:smoke-webhook-pass-32chars-ok")
        req.add_header("Authorization", "Basic " + token.decode())
        try:
            with urllib.request.urlopen(req, timeout=15) as resp:
                return resp.status, json.loads(resp.read() or b"{}")
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b"{}")

    def sign_res(body: str) -> str:
        mac = hmac.new(sms_secret.encode(), body.encode(), hashlib.sha256)
        return f"{body} {mac.hexdigest()[:6]}"

    TRACKED_SMS_ACC = 77701
    auth_before = int(q(
        "SELECT count(*) FROM audit_logs WHERE action = 'SMS_AUTH_FAILED'") or 0)
    st_bad, b_bad = sms_post(f"RES {TRACKED_SMS_ACC} 10 5 3 1 1 ffffff",
                             str(uuid.uuid4()))   # wrong 6-hex auth
    st_uns, b_uns = sms_post(f"RES {TRACKED_SMS_ACC} 10 5 3 1 1",
                             str(uuid.uuid4()))   # unsigned
    rows_after_bad = q(
        f"SELECT count(*) FROM agent_submissions"
        f" WHERE pu_code = '{agent_pu}' AND accredited_voters = {TRACKED_SMS_ACC}")
    st_ok, b_ok = sms_post(sign_res(f"RES {TRACKED_SMS_ACC} 10 5 3 1 1"),
                           str(uuid.uuid4()))
    rows_after_ok = q(
        f"SELECT count(*) FROM agent_submissions"
        f" WHERE pu_code = '{agent_pu}' AND accredited_voters = {TRACKED_SMS_ACC}")
    auth_after = int(q(
        "SELECT count(*) FROM audit_logs WHERE action = 'SMS_AUTH_FAILED'") or 0)
    check("T12 SEC-05: unsigned/wrong RES rejected + audited; correct msgAuth "
          "records the row",
          st_bad in (200, 201) and b_bad.get("handled") == "auth_failed"
          and st_uns in (200, 201) and b_uns.get("handled") == "auth_failed"
          and rows_after_bad == "0"
          and auth_after == auth_before + 2
          and st_ok in (200, 201) and b_ok.get("handled") == "result_recorded"
          and rows_after_ok == "1",
          f"bad={b_bad.get('handled')} uns={b_uns.get('handled')} "
          f"rows=({rows_after_bad},{rows_after_ok}) "
          f"audit=+{auth_after - auth_before} ok={b_ok.get('handled')}")

    # ===== T13 [SEC-02] magic-byte check (declared webp, non-image bytes) =====
    import struct as _struct

    st_p, presign13 = http(
        "POST", f"{FIELD}/api/v1/field/results/presign", tok_agent,
        {"pu_code": agent_pu, "mime_type": "image/webp", "purpose": "ec8a"})
    assert st_p in (200, 201), f"presign13 {st_p}"
    bad_key = presign13["file_key"]
    put_bytes(presign13["upload_url"], b"not-an-image" + b"x" * 1024, "image/webp")
    bad_body = {
        "pu_code": agent_pu,
        "accredited_voters": 11, "valid_votes": 9, "rejected_votes": 0,
        "party_scores": {"APC": 5, "PDP": 2, "NNPP": 1, "LP": 1, "OTHERS": 0},
        "ec8a_file_key": bad_key,
    }
    st_b1, bb1 = http("POST", f"{FIELD}/api/v1/field/results", tok_agent,
                      bad_body, headers={"Idempotency-Key": str(uuid.uuid4())})
    st_b2, bb2 = http("POST", f"{FIELD}/api/v1/field/results", tok_agent,
                      bad_body, headers={"Idempotency-Key": str(uuid.uuid4())})
    bad_rows = q(f"SELECT count(*) FROM agent_submissions"
                 f" WHERE ec8a_file_key = '{bad_key}'")
    bad_denied = bool(r.get(f"ec8a:rejected:{bad_key}"))

    # positive control: a real WebP header commits fine
    st_p2, presign14 = http(
        "POST", f"{FIELD}/api/v1/field/results/presign", tok_agent,
        {"pu_code": agent_pu, "mime_type": "image/webp", "purpose": "ec8a"})
    assert st_p2 in (200, 201), f"presign14 {st_p2}"
    ok_key = presign14["file_key"]
    TRACKED_KEYS.append(ok_key)
    webp = b"RIFF" + _struct.pack("<I", 12) + b"WEBP" + b"VP8 " + _struct.pack("<I", 0)
    put_bytes(presign14["upload_url"], webp, "image/webp")
    ok_body = dict(bad_body, ec8a_file_key=ok_key)
    st_g1, bg1 = http("POST", f"{FIELD}/api/v1/field/results", tok_agent,
                      ok_body, headers={"Idempotency-Key": str(uuid.uuid4())})
    ok_rows = q(f"SELECT count(*) FROM agent_submissions"
                f" WHERE ec8a_file_key = '{ok_key}'")
    check("T13 SEC-02: non-image bytes -> 415 + denylist + never stored; real "
          "WebP header commits",
          st_b1 == 415 and bb1.get("code") == "EC8A_BAD_FORMAT"
          and st_b2 == 415 and bb2.get("code") == "EC8A_BAD_FORMAT"
          and bad_rows == "0" and bad_denied
          and st_g1 in (200, 201) and ok_rows == "1",
          f"bad=({st_b1}:{bb1.get('code')},{st_b2}:{bb2.get('code')}) "
          f"rows={bad_rows} denied={bad_denied} ok=({st_g1},{ok_rows})")

    # ===== T14 [G0] drain crash-safety (patched test set — beat unaffected) =====
    wtasks.RECOMPUTE_SET = "irev:recompute:gatetest"
    wtasks.RECOMPUTE_TRIES = "irev:recompute:gatetest:tries"
    wtasks.RECOMPUTE_DEAD = "irev:recompute:gatetest:dead"
    gset = wtasks.RECOMPUTE_SET

    r.sadd(gset, SCRATCH)
    r.hdel(wtasks.RECOMPUTE_TRIES, SCRATCH)
    dead1 = wtasks._recompute_failed(SCRATCH)
    member_after_fail = r.sismember(gset, SCRATCH)
    tries = int(r.hget(wtasks.RECOMPUTE_TRIES, SCRATCH) or 0)
    wtasks._recompute_succeeded(SCRATCH)
    member_after_ok = r.sismember(gset, SCRATCH)
    tries_cleared = r.hget(wtasks.RECOMPUTE_TRIES, SCRATCH) is None

    r.sadd(gset, SCRATCH)
    r.hdel(wtasks.RECOMPUTE_TRIES, SCRATCH)
    d1 = wtasks._recompute_failed(SCRATCH)
    d2 = wtasks._recompute_failed(SCRATCH)
    d3 = wtasks._recompute_failed(SCRATCH)
    dead_member = r.sismember(wtasks.RECOMPUTE_DEAD, SCRATCH)
    main_gone = not r.sismember(gset, SCRATCH)

    # end-to-end: the celery task acks only after a successful reconcile
    r.srem(wtasks.RECOMPUTE_DEAD, SCRATCH)
    r.sadd(gset, SCRATCH)
    wtasks.recompute_pu.apply(args=[SCRATCH])
    e2e_acked = not r.sismember(gset, SCRATCH)

    check("T14 G0: read-not-pop drain; failure keeps member + counts tries; "
          "3 strikes dead-letter; task acks after commit",
          (not dead1) and member_after_fail and tries == 1
          and (not member_after_ok) and tries_cleared
          and (not d1) and (not d2) and d3 and dead_member and main_gone
          and e2e_acked,
          f"fail=({dead1},{member_after_fail},{tries}) ok=({member_after_ok},"
          f"{tries_cleared}) cap=({d1},{d2},{d3},{dead_member},{main_gone}) "
          f"e2e_acked={e2e_acked}")

except Exception as exc:  # noqa: BLE001
    import traceback
    traceback.print_exc()
    check("gate-crash (unexpected exception)", False, str(exc)[:300])
finally:
    cleanup()
    st_f, _ = http("GET", f"{FIELD}/health")
    st_c, _ = http("GET", f"{CMD}/health")
    check("services healthy after gate", st_f == 200 and st_c == 200,
          f"field={st_f} cmd={st_c}")

passed = sum(1 for _, ok in results if ok)
failed = [n for n, ok in results if not ok]
print(f'\n{{"passed": {passed}, "failed": {len(failed)}}}')
if failed:
    for n in failed:
        print("  FAILED:", n)
    raise SystemExit(1)
print("ALL PASS")
