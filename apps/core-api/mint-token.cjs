/**
 * G4 drill helper — bulk JWT minter (read-only vs identity tables).
 * Usage: node mint-token.cjs roster.json > tokens.json
 * roster.json: { "agents": [{phone}...], "cmds": {"<lga_code>": phone}, "misc": {"ops": phone, "clerk": phone, "legal": phone, "exec": phone} }
 * Emits: { "agent:<phone>": token, "cmd:<lga_code>": token, "ops": token, ... } with the SAME
 * claim shapes the guards validate (field: sub/role/pu_code/device_fingerprint; desk: sub/role/assigned_*).
 */
const fs = require('fs');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');

const ACCESS_SECRET =
  process.env.JWT_ACCESS_SECRET || 'dev-access-secret-0123456789abcdef0123456789';

async function main() {
  const roster = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const out = {};

  const agentPhones = roster.agents.map((a) => a.phone);
  if (agentPhones.length) {
    const { rows } = await pool.query(
      `SELECT phone_e164, id, role, assigned_pu_code, device_fingerprint
         FROM users WHERE phone_e164 = ANY($1)`,
      [agentPhones],
    );
    for (const r of rows) {
      out[`agent:${r.phone_e164}`] = jwt.sign(
        { sub: r.id, role: r.role, pu_code: r.assigned_pu_code, device_fingerprint: r.device_fingerprint },
        ACCESS_SECRET,
        { expiresIn: 7200 },
      );
    }
  }

  const cmdPhones = Object.values(roster.cmds || {});
  if (cmdPhones.length) {
    const { rows } = await pool.query(
      `SELECT phone_e164, id, role, assigned_lga_id, assigned_ward_id
         FROM users WHERE phone_e164 = ANY($1)`,
      [cmdPhones],
    );
    for (const r of rows) out[`cmd:${r.phone_e164}`] = desk(r);
  }

  const misc = roster.misc || {};
  const miscPhones = Object.values(misc);
  if (miscPhones.length) {
    const { rows } = await pool.query(
      `SELECT phone_e164, id, role, assigned_lga_id, assigned_ward_id
         FROM users WHERE phone_e164 = ANY($1)`,
      [miscPhones],
    );
    const byPhone = new Map(rows.map((r) => [r.phone_e164, r]));
    for (const [key, phone] of Object.entries(misc)) {
      const r = byPhone.get(phone);
      if (!r) throw new Error(`misc user not found: ${key} ${phone}`);
      out[key] = desk(r);
    }
  }

  function desk(r) {
    const payload = { sub: r.id, role: r.role };
    if (r.assigned_lga_id) payload.assigned_lga_id = r.assigned_lga_id;
    if (r.assigned_ward_id) payload.assigned_ward_id = r.assigned_ward_id;
    return jwt.sign(payload, ACCESS_SECRET, { expiresIn: 7200 });
  }

  await pool.end();
  process.stdout.write(JSON.stringify(out, null, 1));
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
