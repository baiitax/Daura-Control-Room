/**
 * G1 gate — 2,000 concurrent field agents (PRD §6):
 *   each agent performs one write burst: check-in → presign → PUT → commit.
 * Gate: 0% lost writes (DB rows == successful commits) and <1% failed requests.
 *
 *   k6 run --summary-export /home/user/tests/g1/summary.json \
 *          --out json=/home/user/tests/g1/results.json \
 *          /home/user/tests/g1/g1.js
 *
 * NOTE: RATE_LIMIT_WRITE_PER_MIN=0 on field-api for this run — the WAF (edge)
 * owns the 60/min/IP limit in production (infra/waf/daura-waf-rules.conf).
 */
import http from 'k6/http';
import { check } from 'k6';
import { Counter, Rate } from 'k6/metrics';
import { randomBytes } from 'k6/crypto';

const BASE = __ENV.BASE_URL || 'http://127.0.0.1:4001';
const tokens = JSON.parse(open('./tokens.json'));

const checkinsOk = new Counter('g1_checkins_ok');
const presignsOk = new Counter('g1_presigns_ok');
const putsOk = new Counter('g1_puts_ok');
const commitsOk = new Counter('g1_commits_ok');
const writeFailures = new Rate('g1_write_failure');

export const options = {
  scenarios: {
    g1_agents: {
      executor: 'shared-iterations',
      vus: 2000,
      iterations: 2000,
      maxDuration: '10m',
    },
  },
  thresholds: {
    // G1: <1% failed across the write path.
    g1_write_failure: ['rate<0.01'],
    http_req_failed: ['rate<0.01'],
  },
  noUsageReport: true,
  discardResponseBodies: true,
};

function uuidV4() {
  const b = new Uint8Array(randomBytes(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// Shared ~2 KB JPEG-ish payload (server stores + hashes exact bytes).
const imageBody = randomBytes(2048);
const headersJson = { 'Content-Type': 'application/json' };

export default function () {
  const entry = tokens[__ITER % tokens.length];
  const auth = { Authorization: `Bearer ${entry.t}` };
  const pu = entry.pu;
  let failed = false;

  // 1) check-in (idempotent via client_event_id)
  const checkinId = uuidV4();
  const resCheckin = http.post(
    `${BASE}/api/v1/field/status`,
    JSON.stringify({
      client_event_id: checkinId,
      pu_code: pu,
      event_type: 'CHECK_IN',
      gps_lat: 13.0359,
      gps_lng: 8.3163,
      client_timestamp: new Date().toISOString(),
    }),
    { headers: { ...auth, ...headersJson } },
  );
  if (resCheckin.status >= 200 && resCheckin.status < 300) checkinsOk.add(1);
  else failed = true;

  // 2) presign EC8A upload
  const resPresign = http.post(
    `${BASE}/api/v1/field/results/presign`,
    JSON.stringify({ pu_code: pu, mime_type: 'image/jpeg' }),
    { headers: { ...auth, ...headersJson } },
  );
  if (resPresign.status < 200 || resPresign.status >= 300) {
    failed = true;
    writeFailures.add(1);
    return;
  }
  presignsOk.add(1);
  const { upload_url: uploadUrl, file_key: fileKey } = resPresign.json();

  // 3) direct-to-storage PUT (signed URL)
  const resPut = http.put(uploadUrl, imageBody, {
    headers: { 'Content-Type': 'image/jpeg' },
  });
  if (resPut.status < 200 || resPut.status >= 300) {
    failed = true;
    writeFailures.add(1);
    return;
  }
  putsOk.add(1);

  // 4) commit Form EC8A (server-side SHA-256 of stored bytes)
  const resCommit = http.post(
    `${BASE}/api/v1/field/results`,
    JSON.stringify({
      pu_code: pu,
      accredited_voters: 600,
      valid_votes: 400,
      rejected_votes: 20,
      party_scores: { APC: 200, PDP: 100, NNPP: 60, LP: 20, OTHERS: 20 },
      ec8a_file_key: fileKey,
      gps_lat: 13.0359,
      gps_lng: 8.3163,
      client_timestamp: new Date().toISOString(),
    }),
    { headers: { ...auth, ...headersJson } },
  );
  const commitOk = resCommit.status >= 200 && resCommit.status < 300;
  if (commitOk) {
    commitsOk.add(1);
    check(resCommit, { 'commit 2xx': (r) => r.status >= 200 && r.status < 300 });
  }
  if (!commitOk) failed = true;
  writeFailures.add(failed ? 1 : 0);
}
