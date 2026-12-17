/**
 * ============================================================================
 * Daura Command — M-1.1 full-zone register expansion (Phase 4)
 * ============================================================================
 *
 * Expands the Phase-1 sample seed to the PRD's full zone structure:
 *   12 LGAs · 128 electoral wards · ~1,984 polling units (PRD §1),
 *   plus the G4 dry-run roster:
 *   - one LGA Commander per LGA (12)
 *   - one Ward Supervisor per ward (128)
 *   - one PU Agent per polling unit that does not already have one
 *
 * Ward split: first 8 LGAs (by official code order) get 11 wards, the rest
 * 10 → 8×11 + 4×10 = 128. PU split: first 64 wards (zone order) get 16 PUs,
 * the rest 15 → 64×16 + 64×15 = 1,984.
 *
 * Idempotent: every insert is ON CONFLICT DO NOTHING keyed on the natural
 * key (ward code / pu_code / phone), and PU top-ups only add suffixes that
 * are missing. Re-runs are no-ops.
 *
 * Names are structure fixtures (D-3): codes are the official INEC register
 * codes; the verified official ward/PU name import still lands from INEC's
 * register file before the Hard Code Freeze.
 *
 * Usage (from workspace root):
 *   pnpm --filter @daura/seed build && pnpm --filter @daura/seed run register
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { Pool, type PoolClient } from 'pg';
import { DAURA_ZONE_LGAS } from '@daura/shared-types';

// ---------------------------------------------------------------------------
// .env loader (walks up from cwd to the workspace root)
// ---------------------------------------------------------------------------
function loadEnvFile(): void {
  if (process.env['DATABASE_URL']) return;
  let dir = process.cwd();
  for (let i = 0; i < 6; i += 1) {
    const candidate = path.join(dir, '.env');
    if (fs.existsSync(candidate)) {
      const content = fs.readFileSync(candidate, 'utf8');
      for (const line of content.split('\n')) {
        const match = /^\s*([A-Za-z_][A-Za-z_0-9]*)\s*=\s*(.*)\s*$/.exec(line);
        if (match === null) continue;
        const key = match[1];
        let value = match[2] ?? '';
        if (
          (value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))
        ) {
          value = value.slice(1, -1);
        }
        if (key !== undefined && process.env[key] === undefined) {
          process.env[key] = value;
        }
      }
      return;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
}

const ZONE_WARDS = 128;
const ZONE_PUS = 1_984;
const WARD_TARGET = (lgaIdx: number): number => (lgaIdx < 8 ? 11 : 10);
/** wardSeq is global zone order (lgaIdx then wardIdx), 0-based. */
const PU_TARGET = (wardSeq: number): number => (wardSeq < 64 ? 16 : 15);

const PU_NAMES = [
  'PRIMARY SCHOOL I',
  'PRIMARY SCHOOL II',
  'HEALTH CENTRE',
  'PRIMARY SCHOOL III',
  'MARKET SQUARE',
  'DISTRICT HEAD PALACE',
  'CENTRAL MOSQUE',
  'WATER BOARD',
  'FARM SETTLEMENT',
  'POLICE STATION',
  'LOW COST HOUSING',
  'TOWN HALL',
  'POST OFFICE',
  'TERMINAL PARK',
  'OLD MARKET',
  'POLLING POINT',
];

function registeredVotersFor(lgaIdx: number, wardIdx: number, puIdx: number): number {
  return 380 + ((lgaIdx * 137 + wardIdx * 61 + puIdx * 29) % 520);
}

function gpsFor(
  lga: (typeof DAURA_ZONE_LGAS)[number],
  wardIdx: number,
  puIdx: number,
): [number, number] {
  const [lng, lat] = lga.approxCentroid;
  const outLat = Number((lat + wardIdx * 0.012 + puIdx * 0.0035).toFixed(6));
  const outLng = Number((lng - wardIdx * 0.009 + puIdx * 0.0045).toFixed(6));
  return [outLat, outLng];
}

interface Counts {
  wardsAdded: number;
  pusAdded: number;
  cmdAdded: number;
  supAdded: number;
  agentsAdded: number;
}

async function expand(client: PoolClient): Promise<Counts> {
  const counts: Counts = {
    wardsAdded: 0,
    pusAdded: 0,
    cmdAdded: 0,
    supAdded: 0,
    agentsAdded: 0,
  };

  const { rows: pinRows } = await client.query<{ pin_hash: string }>(
    `SELECT pin_hash FROM users
      WHERE role = 'PU_AGENT' AND is_active AND pin_hash LIKE '$argon2id$%'
      LIMIT 1`,
  );
  const pinHash = pinRows[0]?.pin_hash;
  if (pinHash === undefined) {
    throw new Error('no existing PU_AGENT PIN hash to reuse (run db:seed first)');
  }

  let wardSeq = 0;
  let puSeq = 0;

  for (const [lgaIdx, lga] of DAURA_ZONE_LGAS.entries()) {
    const { rows: lgaRows } = await client.query<{ id: number }>(
      'SELECT id FROM lgas WHERE code = $1',
      [lga.code],
    );
    const lgaId = lgaRows[0]?.id;
    if (lgaId === undefined) throw new Error(`missing lga ${lga.code} — run db:seed first`);

    // -- LGA Commander (skip when the LGA already has one) ------------------
    const cmd = await client.query(
      `INSERT INTO users (full_name, phone_e164, role, assigned_lga_id,
                          pin_hash, device_fingerprint, is_active)
       SELECT $1, $2, 'LGA_CMD', $3, $4, $5, true
        WHERE NOT EXISTS (
          SELECT 1 FROM users WHERE role = 'LGA_CMD' AND assigned_lga_id = $3)`,
      [
        `LGA Commander ${lga.name}`,
        `+234816${String(lgaIdx + 1).padStart(7, '0')}`,
        lgaId,
        pinHash,
        `sha256-cmd-${lga.code.replace('/', '-')}`,
      ],
    );
    counts.cmdAdded += cmd.rowCount ?? 0;

    const wardTarget = WARD_TARGET(lgaIdx);
    for (let wardIdx = 0; wardIdx < wardTarget; wardIdx += 1) {
      const wardCode = `${lga.code}/${String(wardIdx + 1).padStart(2, '0')}`;
      const wardName = `WARD ${String(wardIdx + 1).padStart(2, '0')} ${lga.name}`;
      const seqThisWard = wardSeq;

      // -- Ward (insert only when missing; never rename existing fixtures) --
      const wardRes = await client.query<{ id: number }>(
        `INSERT INTO wards (lga_id, code, name)
         VALUES ($1, $2, $3)
         ON CONFLICT (code) DO NOTHING
         RETURNING id`,
        [lgaId, wardCode, wardName],
      );
      let wardId = wardRes.rows[0]?.id;
      if (wardId === undefined) {
        const existing = await client.query<{ id: number }>(
          'SELECT id FROM wards WHERE code = $1',
          [wardCode],
        );
        wardId = existing.rows[0]?.id;
      } else {
        counts.wardsAdded += 1;
      }
      if (wardId === undefined) throw new Error(`failed to resolve ward ${wardCode}`);

      // -- Ward Supervisor (one per ward) -----------------------------------
      const sup = await client.query(
        `INSERT INTO users (full_name, phone_e164, role, assigned_ward_id,
                            pin_hash, device_fingerprint, is_active)
         SELECT $1, $2, 'WARD_SUP', $3, $4, $5, true
          WHERE NOT EXISTS (
            SELECT 1 FROM users WHERE role = 'WARD_SUP' AND assigned_ward_id = $3)`,
        [
          `Ward Supervisor ${wardCode}`,
          `+234817${String(seqThisWard + 1).padStart(7, '0')}`,
          wardId,
          pinHash,
          `sha256-ws-${wardCode.replace(/\//g, '-')}`,
        ],
      );
      counts.supAdded += sup.rowCount ?? 0;

      // -- Polling units: top the ward up to its target ---------------------
      const puTarget = PU_TARGET(seqThisWard);
      const { rows: existingPu } = await client.query<{ suffix: string }>(
        'SELECT split_part(pu_code, \'/\', 4) AS suffix FROM polling_units WHERE ward_id = $1',
        [wardId],
      );
      const have = new Set(existingPu.map((row) => row.suffix));

      for (let puIdx = 0; puIdx < puTarget; puIdx += 1) {
        const suffix = String(puIdx + 1).padStart(3, '0');
        if (have.has(suffix)) continue;
        const puCode = `${wardCode}/${suffix}`;
        const [lat, lng] = gpsFor(lga, wardIdx, puIdx);
        const name = `${wardName} ${PU_NAMES[puIdx] ?? `POLLING POINT ${puIdx + 1}`}`;
        const pu = await client.query(
          `INSERT INTO polling_units
             (pu_code, ward_id, lga_id, name, registered_voters, location)
           VALUES ($1, $2, $3, $4, $5,
                   ST_SetSRID(ST_MakePoint($6, $7), 4326)::geometry)
           ON CONFLICT (pu_code) DO NOTHING`,
          [
            puCode,
            wardId,
            lgaId,
            name,
            registeredVotersFor(lgaIdx, wardIdx, puIdx),
            lng,
            lat,
          ],
        );
        if ((pu.rowCount ?? 0) > 0) counts.pusAdded += 1;
      }

      wardSeq += 1;
    }
  }

  // -- PU Agents: one per PU that has no active agent yet -------------------
  const { rows: agentless } = await client.query<{ pu_code: string }>(
    `SELECT p.pu_code FROM polling_units p
      WHERE NOT EXISTS (
        SELECT 1 FROM users u
         WHERE u.role = 'PU_AGENT' AND u.is_active
           AND u.assigned_pu_code = p.pu_code)
      ORDER BY p.pu_code`,
  );
  for (const row of agentless) {
    puSeq += 1;
    const agent = await client.query(
      `INSERT INTO users (full_name, phone_e164, role, assigned_pu_code,
                          pin_hash, device_fingerprint, is_active)
       VALUES ($1, $2, 'PU_AGENT', $3, $4, $5, true)
       ON CONFLICT (phone_e164) DO NOTHING`,
      [
        `PU Agent ${row.pu_code}`,
        `+234818${String(puSeq).padStart(7, '0')}`,
        row.pu_code,
        pinHash,
        `sha256-reg-${row.pu_code.replace(/\//g, '-')}`,
      ],
    );
    counts.agentsAdded += agent.rowCount ?? 0;
  }

  return counts;
}

async function main(): Promise<void> {
  loadEnvFile();
  const url = process.env['DATABASE_URL'];
  if (!url) throw new Error('DATABASE_URL is not configured');
  const pool = new Pool({ connectionString: url, max: 1 });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const counts = await expand(client);

    const { rows: totals } = await client.query<{
      wards: number;
      pus: number;
      lga_cmds: number;
      ward_sups: number;
      agents: number;
    }>(
      `SELECT
         (SELECT count(*) FROM wards)::int AS wards,
         (SELECT count(*) FROM polling_units)::int AS pus,
         (SELECT count(*) FROM users WHERE role='LGA_CMD' AND is_active)::int AS lga_cmds,
         (SELECT count(*) FROM users WHERE role='WARD_SUP' AND is_active)::int AS ward_sups,
         (SELECT count(*) FROM users WHERE role='PU_AGENT' AND is_active)::int AS agents`,
    );
    const total = totals[0];
    if (total === undefined) throw new Error('failed to read register totals');
    if (total.wards !== ZONE_WARDS) {
      throw new Error(`register invariant failed: ${total.wards} wards ≠ ${ZONE_WARDS}`);
    }
    if (total.pus < 1_980 || total.pus > ZONE_PUS) {
      throw new Error(`register invariant failed: ${total.pus} PUs outside 1,980–${ZONE_PUS}`);
    }
    if (total.lga_cmds !== 12) {
      throw new Error(`roster invariant failed: ${total.lga_cmds} LGA_CMDs ≠ 12`);
    }
    if (total.ward_sups !== ZONE_WARDS) {
      throw new Error(`roster invariant failed: ${total.ward_sups} ward sups ≠ ${ZONE_WARDS}`);
    }

    await client.query(
      `INSERT INTO audit_logs
         (actor_label, action, entity_type, entity_id, after_state, metadata)
       VALUES ('SYSTEM', 'REGISTER_EXPANDED', 'DATABASE', 'daura_zone_register',
               $1::jsonb, $2::jsonb)`,
      [
        JSON.stringify({ ...counts, totals: total }),
        JSON.stringify({
          source: 'infra/seed/full_register.ts',
          structureComplete: true,
          officialNamesPending: true,
        }),
      ],
    );
    await client.query('COMMIT');

    console.log(
      JSON.stringify(
        { counts, totals: total, target: { wards: ZONE_WARDS, pus: ZONE_PUS } },
        null,
        2,
      ),
    );
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
