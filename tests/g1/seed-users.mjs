/**
 * G1 harness — seed 2,000 PU_AGENT identities (Daura zone PUs, same PIN) and
 * mint one access JWT per identity for the k6 run. Run from apps/core-api:
 *
 *   node /home/user/tests/g1/seed-users.mjs
 *
 * Reuses an existing agent's argon2id pin_hash (same PIN 482910) so the
 * CHECK-constrained $argon2id$ format is preserved without a re-hash.
 */
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// Resolve deps from apps/core-api (workspace install) regardless of cwd.
const require = createRequire('/home/user/apps/core-api/package.json');
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');

const AGENT_COUNT = 2000;
const JWT_SECRET = process.env['JWT_ACCESS_SECRET'];

if (!JWT_SECRET || JWT_SECRET.length < 32) {
  console.error('JWT_ACCESS_SECRET must be set (>=32 chars)');
  process.exit(1);
}

const pool = new Pool({ connectionString: process.env['DATABASE_URL'] });

const { rows: puRows } = await pool.query(
  "SELECT pu_code FROM polling_units WHERE pu_code LIKE '20/10/%' ORDER BY pu_code",
);
const pus = puRows.map((r) => r.pu_code);
if (pus.length === 0) throw new Error('no PUs found');

const { rows: hashRows } = await pool.query(
  "SELECT pin_hash FROM users WHERE role = 'PU_AGENT' AND is_active LIMIT 1",
);
const pinHash = hashRows[0].pin_hash;

// Insert identities (phone + fingerprint unique; re-runs are idempotent).
const client = await pool.connect();
try {
  await client.query('BEGIN');
  const batch = [];
  for (let i = 1; i <= AGENT_COUNT; i += 1) {
    const phone = `+23481${String(10000000 + i).padStart(8, '0')}`;
    const fp = `sha256-g1-${String(i).padStart(6, '0')}-loadtest`;
    const pu = pus[(i - 1) % pus.length];
    batch.push(
      client.query(
        `INSERT INTO users (full_name, phone_e164, role, assigned_pu_code,
                            pin_hash, device_fingerprint, is_active)
         VALUES ($1, $2, 'PU_AGENT', $3, $4, $5, true)
         ON CONFLICT (phone_e164) DO NOTHING`,
        [`G1 Agent ${i}`, phone, pu, pinHash, fp],
      ),
    );
  }
  await Promise.all(batch);
  await client.query('COMMIT');
} catch (error) {
  await client.query('ROLLBACK');
  throw error;
} finally {
  client.release();
}

const { rows } = await pool.query(
  `SELECT id, phone_e164, assigned_pu_code, device_fingerprint
     FROM users
    WHERE phone_e164 LIKE '+23481%' AND role = 'PU_AGENT' AND is_active
    ORDER BY phone_e164`,
);
if (rows.length < AGENT_COUNT) {
  console.error(`expected ${AGENT_COUNT} agents, found ${rows.length}`);
  process.exit(1);
}

const tokens = rows.slice(0, AGENT_COUNT).map((row) => ({
  t: jwt.sign(
    {
      sub: row.id,
      role: 'PU_AGENT',
      pu_code: row.assigned_pu_code,
      device_fingerprint: row.device_fingerprint,
    },
    JWT_SECRET,
    { expiresIn: 7200 },
  ),
  pu: row.assigned_pu_code,
}));

writeFileSync('/home/user/tests/g1/tokens.json', JSON.stringify(tokens));
console.log(`seeded ${rows.length} agents, wrote ${tokens.length} JWTs`);
await pool.end();
