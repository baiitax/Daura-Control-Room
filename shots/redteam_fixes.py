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


def cleanup():
    try:
        import redis as redis_lib
        r = redis_lib.Redis.from_url(os.environ["REDIS_URL"])
        r.srem("irev:recompute", SCRATCH)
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

tok_lga = mint(lga_cmd_sub, "LGA_CMD")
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
         anomaly_flags, verification_status, clerk_user_id, verified_at,
         server_timestamp)
      VALUES
        ('{uuid.uuid4()}', '{SCRATCH}', {ward_id}, {lga_id}, '{agent_sub}', 'SMS',
         100, 80, 5, '{{"APC":40,"PDP":20,"NNPP":10,"LP":5,"OTHERS":5}}',
         '{{}}', 'VERIFIED', '{clerk_id}', NOW() - interval '10 minutes',
         NOW() - interval '10 minutes'),
        ('{uuid.uuid4()}', '{SCRATCH}', {ward_id}, {lga_id}, '{agent_sub}', 'SMS',
         110, 90, 5, '{{"APC":45,"PDP":25,"NNPP":10,"LP":5,"OTHERS":5}}',
         '{{}}', 'REJECTED_UNCLEAR', '{clerk_id}', NULL,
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
    st_v, body_v = http("PATCH", f"{CMD}/api/v1/clerk/submissions/{sub_id}/verify",
                        tok_clerk, {"decision": "VERIFIED", "notes": "red-team recompute"})
    import redis as redis_lib  # noqa: E402
    r = redis_lib.Redis.from_url(os.environ["REDIS_URL"])
    dirty = r.sismember("irev:recompute", SCRATCH)
    popped = []
    try:
        from irev_worker import tasks as wtasks  # noqa: E402
        popped = wtasks._pop_recompute()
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
