/**
 * G4 — In-sandbox zone dry run (accelerated simulation of the Jan 9–10 drill).
 * Five phases: morning check-in · SOS dispatch · EC8A upload (counting) ·
 * clerk desk verification · IReV discrepancy resolution.
 * Self-contained: no deps (fetch + crypto), tokens pre-minted into tokens.json.
 *
 * Run:  node tests/g4/dry-run.mjs
 * Exit: 0 = G4 DRILL PASS, 1 = failed assertions (see tests/g4/g4-report.json).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { randomUUID, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIELD = 'http://127.0.0.1:4001/api/v1/field';
const CMD = 'http://127.0.0.1:4002/api/v1';
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const roster = JSON.parse(readFileSync(join(HERE, 'roster.json'), 'utf8'));
const tokens = JSON.parse(readFileSync(join(HERE, 'tokens.json'), 'utf8'));

const failures = [];
const phases = [];
const t0 = Date.now();
function assert(cond, msg) {
  if (!cond) failures.push(msg);
  return cond;
}
async function phase(name, fn) {
  const start = Date.now();
  const before = failures.length;
  process.stdout.write(`▶ ${name} ... `);
  let details;
  try {
    details = await fn();
  } catch (e) {
    failures.push(`${name} threw: ${e.message}`);
    details = { error: e.message };
  }
  const ms = Date.now() - start;
  phases.push({ name, ms, ok: failures.length === before, details });
  console.log(failures.length === before ? `✓ (${ms} ms)` : `✗ (${ms} ms)`);
  return details;
}
function uuid() {
  return randomUUID();
}
async function j(method, url, { token, body, idem } = {}) {
  const headers = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (idem) headers['Idempotency-Key'] = idem;
  const payload = body !== undefined ? JSON.stringify(body) : undefined;
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, { method, headers, body: payload });
      let json = null;
      try {
        json = await res.json();
      } catch {
        /* non-json */
      }
      return { status: res.status, json };
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 200 * (attempt + 1)));
    }
  }
  throw lastErr;
}

// ---------------------------------------------------------------- P1 gate
const gate = await phase('P1 roster + readiness gate', async () => {
  const kpis = await j('GET', `${CMD}/dashboard/kpis`, { token: tokens.exec });
  assert(kpis.status === 200, `kpis gate HTTP ${kpis.status}`);
  const deployed = kpis.json?.morning_readiness?.deployed ?? 0;
  assert(roster.agents.length === 128, `roster agents ${roster.agents.length} != 128`);
  assert(Object.keys(roster.cmds).length === 12, 'roster cmds != 12');
  assert(new Set(roster.agents.map((a) => a.ward_code)).size === 128, 'ward coverage != 128');
  assert(new Set(roster.agents.map((a) => a.lga_code)).size === 12, 'lga coverage != 12');
  assert(deployed >= 1984, `deployed PUs ${deployed} < 1984`);
  return { deployed, agents: roster.agents.length };
});

// ------------------------------------------------- P2 morning check-in
const checkin = await phase('P2 morning check-in (128 ward representatives)', async () => {
  const before = (await j('GET', `${CMD}/dashboard/kpis`, { token: tokens.exec })).json;
  let ok = 0;
  const sample = [];
  for (let i = 0; i < roster.agents.length; i += 32) {
    const batch = roster.agents.slice(i, i + 32);
    const results = await Promise.all(
      batch.map((a) => {
        const ce = uuid();
        return j('POST', `${FIELD}/status`, {
          token: tokens[`agent:${a.phone}`],
          idem: ce,
          body: {
            client_event_id: ce,
            pu_code: a.pu_code,
            client_timestamp: new Date().toISOString(),
            event_type: 'CHECK_IN',
            gps_lat: 13.0359 + (i % 7) * 0.001,
            gps_lng: 8.3163 + (i % 5) * 0.001,
          },
        });
      }),
    );
    for (const r of results) if (r.status === 201 || r.status === 200) ok += 1;
    sample.push(...results.filter((r) => r.status >= 400).slice(0, 2));
  }
  assert(ok === 128, `check-ins ok ${ok}/128; sample errors ${JSON.stringify(sample)}`);
  const after = (await j('GET', `${CMD}/dashboard/kpis`, { token: tokens.exec })).json;
  const b = before.morning_readiness?.checked_in ?? 0;
  const a = after.morning_readiness?.checked_in ?? 0;
  const delta = a - b;
  // First gps-enabled run shows +128; later reruns saturate (distinct users) — assert level + monotonicity.
  assert(a >= 128, `checked_in total ${a} < 128`);
  assert(a >= b, `checked_in went backwards ${b} -> ${a}`);
  return { checkins_ok: ok, readiness_before: b, readiness_after: a, readiness_delta: delta };
});

// ------------------------------------------------------- P3 SOS drill
const sos = await phase('P3 SOS drill (12 LGAs: raise → dispatch → resolve)', async () => {
  const byLga = new Map();
  for (const a of roster.agents) if (!byLga.has(a.lga_code)) byLga.set(a.lga_code, a);
  assert(byLga.size === 12, `sos lga picks ${byLga.size} != 12`);
  let raised = 0,
    dispatched = 0,
    resolved = 0;
  for (const [lga, a] of byLga) {
    const sosCe = uuid();
    const s = await j('POST', `${FIELD}/sos`, {
      token: tokens[`agent:${a.phone}`],
      idem: sosCe,
      body: { client_event_id: sosCe, category: 'THUGGERY_DISRUPTION', note: `G4 drill ${lga}` },
    });
    if (s.status === 201 || s.status === 200) raised += 1;
    else {
      failures.push(`sos ${lga} HTTP ${s.status} ${JSON.stringify(s.json)}`);
      continue;
    }
    const id = s.json.incident_id;
    const d = await j('PATCH', `${CMD}/incidents/${id}`, {
      token: tokens.ops,
      body: { status: 'DISPATCHED', note: 'G4 drill dispatch' },
    });
    if (d.status === 200) dispatched += 1;
    else failures.push(`dispatch ${lga} HTTP ${d.status}`);
    const cmdToken = tokens[`cmd:${roster.cmds[lga]}`];
    const r = await j('PATCH', `${CMD}/incidents/${id}`, {
      token: cmdToken,
      body: { status: 'RESOLVED', note: 'G4 drill resolved by LGA command' },
    });
    if (r.status === 200) resolved += 1;
    else failures.push(`resolve ${lga} HTTP ${r.status} ${JSON.stringify(r.json)}`);
  }
  assert(raised === 12 && dispatched === 12 && resolved === 12, `sos lifecycle ${raised}/${dispatched}/${resolved} != 12/12/12`);
  const list = await j('GET', `${CMD}/incidents?status=RESOLVED&page_size=5`, { token: tokens.ops });
  assert(list.status === 200, `incidents list HTTP ${list.status}`);
  return { raised, dispatched, resolved, resolved_list_ok: list.status === 200 };
});

// --------------------------------------- P4 counting + EC8A upload
const upload = await phase('P4 EC8A upload (128 PUs: counting → presign → PUT → commit)', async () => {
  let commits = 0,
    anomalies = 0;
  const errors = [];
  for (let i = 0; i < roster.agents.length; i += 16) {
    const batch = roster.agents.slice(i, i + 16);
    await Promise.all(
      batch.map(async (a, k) => {
        const token = tokens[`agent:${a.phone}`];
        const idx = i + k;
        const countCe = uuid();
        const counting = await j('POST', `${FIELD}/status`, {
          token,
          idem: countCe,
          body: {
            client_event_id: countCe,
            pu_code: a.pu_code,
            client_timestamp: new Date().toISOString(),
            event_type: 'COUNTING_STARTED',
            gps_lat: 13.03,
            gps_lng: 8.31,
          },
        });
        if (counting.status >= 400) {
          errors.push(`counting ${a.pu_code} HTTP ${counting.status}`);
          return;
        }
        const presign = await j('POST', `${FIELD}/results/presign`, {
          token,
          body: { pu_code: a.pu_code, mime_type: 'image/jpeg' },
        });
        if (presign.status >= 400) {
          errors.push(`presign ${a.pu_code} HTTP ${presign.status} ${JSON.stringify(presign.json)}`);
          return;
        }
        const put = await fetch(presign.json.upload_url, {
          method: 'PUT',
          headers: { 'Content-Type': 'image/jpeg' },
          body: Buffer.concat([PNG_SIG, randomBytes(96)]),
        });
        if (!put.ok) {
          errors.push(`PUT ${a.pu_code} HTTP ${put.status}`);
          return;
        }
        const isAnomaly = idx % 43 === 7; // deliberate over-voting rows
        const body = isAnomaly
          ? {
              pu_code: a.pu_code,
              accredited_voters: 250,
              valid_votes: 300,
              rejected_votes: 20,
              party_scores: { APC: 140, PDP: 80, NNPP: 45, LP: 20, OTHERS: 15 },
              ec8a_file_key: presign.json.file_key,
              gps_lat: 13.03,
              gps_lng: 8.31,
            }
          : {
              pu_code: a.pu_code,
              accredited_voters: 250,
              valid_votes: 200,
              rejected_votes: 20,
              party_scores: { APC: 90, PDP: 50, NNPP: 30, LP: 15, OTHERS: 15 },
              ec8a_file_key: presign.json.file_key,
              gps_lat: 13.03,
              gps_lng: 8.31,
            };
        const commitCe = uuid();
        const commit = await j('POST', `${FIELD}/results`, { token, idem: commitCe, body: { ...body, client_event_id: commitCe } });
        if (commit.status >= 400) {
          errors.push(`commit ${a.pu_code} HTTP ${commit.status} ${JSON.stringify(commit.json)}`);
          return;
        }
        commits += 1;
        if (isAnomaly) {
          const flags = commit.json.anomaly_flags ?? [];
          if (flags.length > 0) anomalies += 1;
          else failures.push(`expected anomaly flags for ${a.pu_code}, got []`);
        }
      }),
    );
  }
  assert(commits === 128, `commits ${commits}/128; errors ${JSON.stringify(errors.slice(0, 5))}`);
  assert(anomalies >= 2, `anomaly rows flagged ${anomalies} < 2`);
  const kpis = (await j('GET', `${CMD}/dashboard/kpis`, { token: tokens.exec })).json;
  const tx = kpis.ec8a_transmission ?? {};
  assert((tx.total_counting_pus ?? 0) >= 128, `ec8a_transmission total ${tx.total_counting_pus} < 128`);
  assert((tx.within_20min ?? 0) >= 128, `within-20min ${tx.within_20min} < 128`);
  assert((tx.pct ?? 0) >= 95, `ec8a within-20min pct ${tx.pct} < 95`);
  return { commits, anomalies, transmission: tx };
});

// ------------------------------------------------ P5 desk verification
const desk = await phase('P5 desk verification (FIFO + double-verify guard)', async () => {
  const q = await j('GET', `${CMD}/clerk/queue?page_size=15`, { token: tokens.clerk });
  assert(q.status === 200, `queue HTTP ${q.status}`);
  const rows = q.json?.items ?? [];
  if (rows.length < 10) {
    failures.push(`queue rows ${rows.length} < 10 — nothing to verify`);
    return { queue_rows: rows.length };
  }
  let verified = 0;
  for (const row of rows.slice(0, 10)) {
    const v = await j('PATCH', `${CMD}/clerk/submissions/${row.submission_id}/verify`, {
      token: tokens.clerk,
      body: { decision: 'VERIFIED', notes: 'G4 drill desk verify' },
    });
    if (v.status === 200) verified += 1;
    else failures.push(`verify ${row.submission_id} HTTP ${v.status} ${JSON.stringify(v.json)}`);
  }
  assert(verified === 10, `verified ${verified}/10`);
  const again = await j('PATCH', `${CMD}/clerk/submissions/${rows[0].submission_id}/verify`, {
    token: tokens.clerk,
    body: { decision: 'VERIFIED', notes: 'duplicate' },
  });
  assert(again.status === 409, `double-verify HTTP ${again.status} (want 409)`);
  const kpis = (await j('GET', `${CMD}/dashboard/kpis`, { token: tokens.exec })).json;
  assert((kpis.clerk_verification?.verified ?? 0) >= 12, `clerk verified KPI ${kpis.clerk_verification?.verified} < 12`);
  return { verified, double_verify: again.status, clerk_kpi: kpis.clerk_verification };
});

// ------------------------------------ P6 IReV discrepancy resolution
const recon = await phase('P6 IReV mock discrepancy → legal resolution', async () => {
  const helper = spawnSync('python3', [join(HERE, 'irev_discrepancy.py')], {
    env: { ...process.env, PYTHONPATH: '/home/user/services/irev-worker' },
    encoding: 'utf8',
    timeout: 150_000,
  });
  const out = `${helper.stdout ?? ''}\n${helper.stderr ?? ''}`;
  const m = out.match(/OPEN_DISCREPANCY: \{"id": "([0-9a-f-]{36})"/);
  if (!m) {
    failures.push(`helper produced no OPEN_DISCREPANCY (status=${helper.status}): ${out.slice(-600)}`);
    return { helper_status: helper.status };
  }
  const id = m[1];
  const res = await j('PATCH', `${CMD}/irev/reconciliations/${id}/resolve`, {
    token: tokens.legal,
    body: { decision: 'ACCEPT_IREV', notes: 'G4 drill — IReV sheet wins after side-by-side review' },
  });
  assert(res.status === 200, `resolve HTTP ${res.status} ${JSON.stringify(res.json)}`);
  const open = await j('GET', `${CMD}/irev/reconciliations?status=DISCREPANCY_CRITICAL&resolved=false&page_size=50`, {
    token: tokens.legal,
  });
  assert(open.status === 200, `open list HTTP ${open.status} ${JSON.stringify(open.json)}`);
  const openIds = (open.json?.items ?? []).map((x) => x.id);
  assert(!openIds.includes(id), 'resolved discrepancy still open in list');
  const done = await j('GET', `${CMD}/irev/reconciliations?resolved=true&page_size=50`, { token: tokens.legal });
  assert(done.status === 200, `resolved list HTTP ${done.status} ${JSON.stringify(done.json)}`);
  const doneRow = (done.json?.items ?? []).find((x) => x.id === id);
  assert(doneRow?.resolution?.decision === 'ACCEPT_IREV', `resolved list row missing/decision ${doneRow?.resolution?.decision}`);
  const rere = await j('PATCH', `${CMD}/irev/reconciliations/${id}/resolve`, {
    token: tokens.legal,
    body: { decision: 'ACCEPT_IREV' },
  });
  assert(rere.status === 409, `re-resolve HTTP ${rere.status} (want 409)`);
  return { discrepancy_id: id, resolve: res.status, reresolve: rere.status, in_resolved_list: !!doneRow };
});

// -------------------------------------------------------------- report
const report = {
  gate: 'G4',
  mode: 'in-sandbox accelerated simulation (physical dry run: Jan 9–10, 2027)',
  started_at: new Date(t0).toISOString(),
  finished_at: new Date().toISOString(),
  total_ms: Date.now() - t0,
  phases,
  failures,
  verdict: failures.length === 0 ? 'G4 DRILL PASS' : 'G4 DRILL FAIL',
};
writeFileSync(join(HERE, 'g4-report.json'), JSON.stringify(report, null, 2));
console.log(`\n${report.verdict} — ${phases.length} phases, ${failures.length} failures, ${report.total_ms} ms`);
if (failures.length) {
  for (const f of failures) console.log(`  ✗ ${f}`);
  process.exit(1);
}
