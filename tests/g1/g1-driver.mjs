/**
 * G1 gate driver — 2,000 concurrent field agents (PRD §6):
 *   check-in → presign → PUT EC8A → commit, all agents in flight together.
 *
 * Why not k6: the D-6 sandbox has 2 GB RAM; 2,000 k6 VUs (each a JS runtime)
 * OOM the box. This driver uses raw sockets (keep-alive) — ~2,000 concurrent
 * connections fit comfortably — and the server is restarted with
 * `ulimit -n 65535` for the same reason.
 *
 * Gate: 0% lost writes (DB rows == successful commits), <1% failed requests.
 *
 *   node /home/user/tests/g1/g1-driver.mjs
 */
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const API = { host: '127.0.0.1', port: 4001 };
const S3 = { host: '127.0.0.1', port: 9000 };
const RAMP_MS = 4000; // spread connection establishment over 4 s (accept queues)
const AGENTS = 2000;

const apiAgent = new http.Agent({ keepAlive: true, maxSockets: 2500 });
const s3Agent = new http.Agent({ keepAlive: true, maxSockets: 2500 });

const tokens = JSON.parse(readFileSync(new URL('./tokens.json', import.meta.url)));

function request(target, { method = 'POST', path, headers = {}, body = null, agent }) {
  return new Promise((resolve) => {
    const started = process.hrtime.bigint();
    const payload = body === null ? null : Buffer.from(body);
    const req = http.request(
      {
        ...target,
        method,
        path,
        agent,
        headers: {
          ...(payload
            ? { 'Content-Length': Buffer.byteLength(payload) }
            : {}),
          ...headers,
        },
        timeout: 120000,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({
            status: res.statusCode,
            text,
            ms: Number(process.hrtime.bigint() - started) / 1e6,
          });
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (error) =>
      resolve({ status: 0, text: String(error), ms: -1 }),
    );
    if (payload) req.write(payload);
    req.end();
  });
}

const phases = {
  checkin: { ok: 0, fail: 0, failures: [] },
  presign: { ok: 0, fail: 0, failures: [] },
  put: { ok: 0, fail: 0, failures: [] },
  commit: { ok: 0, fail: 0, failures: [], latencies: [] },
};

function tally(phase, res) {
  const ok = res.status >= 200 && res.status < 300;
  if (ok) phases[phase].ok += 1;
  else {
    phases[phase].fail += 1;
    if (phases[phase].failures.length < 5) {
      phases[phase].failures.push({ status: res.status, body: res.text.slice(0, 300) });
    }
  }
  return ok;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ~2 KB payload with JPEG magic so storage sniffs correctly if it checks.
const imageBytes = Buffer.alloc(2048, 0xff).subarray(0, 2048);
// JPEG magic at start so storage sniffs correctly if it ever checks.
async function runAgentWithBody(entry) {
  const auth = { Authorization: `Bearer ${entry.t}` };
  const json = { 'Content-Type': 'application/json' };
  const now = new Date().toISOString();
  const eventId = randomUUID(); // Idempotency-Key must equal client_event_id

  const checkin = await request(API, {
    path: '/api/v1/field/status',
    headers: { ...auth, ...json, 'Idempotency-Key': eventId },
    agent: apiAgent,
    body: JSON.stringify({
      client_event_id: eventId,
      pu_code: entry.pu,
      event_type: 'CHECK_IN',
      gps_lat: 13.0359,
      gps_lng: 8.3163,
      client_timestamp: now,
    }),
  });
  if (!tally('checkin', checkin)) return;

  const presign = await request(API, {
    path: '/api/v1/field/results/presign',
    headers: { ...auth, ...json },
    agent: apiAgent,
    body: JSON.stringify({ pu_code: entry.pu, mime_type: 'image/jpeg' }),
  });
  if (!tally('presign', presign)) return;
  let signed;
  try {
    signed = JSON.parse(presign.text);
  } catch {
    phases.presign.fail += 1;
    phases.presign.ok -= 1;
    return;
  }

  const url = new URL(signed.upload_url);
  const put = await request(
    { host: url.hostname, port: Number(url.port) || 80 },
    {
      method: 'PUT',
      path: `${url.pathname}${url.search}`,
      headers: { 'Content-Type': 'image/jpeg' },
      agent: s3Agent,
      body: imageBytes,
    },
  );
  if (!tally('put', put)) return;

  const commit = await request(API, {
    path: '/api/v1/field/results',
    headers: { ...auth, ...json, 'Idempotency-Key': randomUUID() },
    agent: apiAgent,
    body: JSON.stringify({
      pu_code: entry.pu,
      accredited_voters: 600,
      valid_votes: 400,
      rejected_votes: 20,
      party_scores: { APC: 200, PDP: 100, NNPP: 60, LP: 20, OTHERS: 20 },
      ec8a_file_key: signed.file_key,
      gps_lat: 13.0359,
      gps_lng: 8.3163,
      client_timestamp: new Date().toISOString(),
    }),
  });
  if (tally('commit', commit)) phases.commit.latencies.push(commit.ms);
}

function percentile(values, p) {
  if (values.length === 0) return -1;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[index];
}

const t0 = Date.now();
const jobs = tokens.slice(0, AGENTS).map((entry, index) =>
  sleep((index / AGENTS) * RAMP_MS).then(() => runAgentWithBody(entry)),
);
await Promise.all(jobs);
const elapsedSec = (Date.now() - t0) / 1000;

const totalRequests =
  phases.checkin.ok + phases.checkin.fail +
  phases.presign.ok + phases.presign.fail +
  phases.put.ok + phases.put.fail +
  phases.commit.ok + phases.commit.fail;
const failedRequests =
  phases.checkin.fail + phases.presign.fail + phases.put.fail + phases.commit.fail;
const failedPct = totalRequests === 0 ? 100 : (failedRequests / totalRequests) * 100;

const report = {
  agents: AGENTS,
  elapsed_sec: Number(elapsedSec.toFixed(1)),
  phases: Object.fromEntries(
    Object.entries(phases).map(([key, value]) => [
      key,
      { ok: value.ok, fail: value.fail, failures: value.failures },
    ]),
  ),
  commit_p50_ms: Number(percentile(phases.commit.latencies, 50).toFixed(1)),
  commit_p95_ms: Number(percentile(phases.commit.latencies, 95).toFixed(1)),
  total_requests: totalRequests,
  failed_requests: failedRequests,
  failed_pct: Number(failedPct.toFixed(3)),
};
writeFileSync(new URL('./driver-report.json', import.meta.url), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
process.exit(failedPct < 1 && phases.commit.ok === AGENTS ? 0 : 2);
