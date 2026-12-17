/**
 * P3 NFR (tracker §1.7): ≥500 EC8A uploads/min sustained, p95 < 500 ms.
 * Full upload path per iteration: presign → signed PUT → commit.
 *
 * App-side write limit is RATE_LIMIT_WRITE_PER_MIN=0 on field-api for this
 * run (single-IP test — the production WAF applies 60/min/IP per client IP,
 * see infra/waf/daura-waf-rules.conf).
 *
 *   XDG_CONFIG_HOME=/home/user/.xdg-config k6 run nfr-upload.js
 */
import http from 'k6/http';
import { check } from 'k6';
import { randomBytes } from 'k6/crypto';

const BASE = __ENV.BASE_URL || 'http://127.0.0.1:4001';
const tokens = JSON.parse(open('../g1/tokens.json'));

export const options = {
  scenarios: {
    nfr_uploads: {
      executor: 'constant-arrival-rate',
      rate: 500,
      timeUnit: '1m',
      duration: '3m',
      preAllocatedVUs: 60,
      maxVUs: 150,
    },
  },
  thresholds: {
    http_req_duration: ['p(95)<500'],
    http_req_failed: ['rate<0.01'],
  },
  noUsageReport: true,
};

function uuidV4() {
  const b = new Uint8Array(randomBytes(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const imageBody = randomBytes(2048);
const headersJson = { 'Content-Type': 'application/json' };

export default function () {
  const entry = tokens[__VU % tokens.length];
  const auth = { Authorization: `Bearer ${entry.t}` };
  const pu = entry.pu;

  const resPresign = http.post(
    `${BASE}/api/v1/field/results/presign`,
    JSON.stringify({ pu_code: pu, mime_type: 'image/jpeg' }),
    { headers: { ...auth, ...headersJson } },
  );
  if (!check(resPresign, { 'presign 2xx': (r) => r.status >= 200 && r.status < 300 })) {
    return;
  }
  const { upload_url: uploadUrl, file_key: fileKey } = resPresign.json();

  const resPut = http.put(uploadUrl, imageBody, {
    headers: { 'Content-Type': 'image/jpeg' },
  });
  if (!check(resPut, { 'put 2xx': (r) => r.status >= 200 && r.status < 300 })) {
    return;
  }

  const resCommit = http.post(
    `${BASE}/api/v1/field/results`,
    JSON.stringify({
      pu_code: pu,
      accredited_voters: 610,
      valid_votes: 410,
      rejected_votes: 25,
      party_scores: { APC: 210, PDP: 105, NNPP: 65, LP: 15, OTHERS: 15 },
      ec8a_file_key: fileKey,
      gps_lat: 13.0359,
      gps_lng: 8.3163,
      client_timestamp: new Date().toISOString(),
    }),
    { headers: { ...auth, ...headersJson, 'Idempotency-Key': uuidV4() } },
  );
  check(resCommit, { 'commit 2xx': (r) => r.status >= 200 && r.status < 300 });
}
