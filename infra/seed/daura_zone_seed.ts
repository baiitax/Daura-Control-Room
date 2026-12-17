/**
 * ============================================================================
 * Daura Command — Phase 1 master-data seed
 * ============================================================================
 *
 * Seeds, idempotently and inside one transaction:
 *   1. All 12 Daura Zone LGAs with their official INEC LGA codes
 *      (state 20 — see BUILD_TRACKER open decision D-1 for why DAURA is
 *      `20/10`, not the `20/08` used in the PRD/TRD examples).
 *   2. SAMPLE electoral wards and polling units with valid `20/XX/XX/XXX`
 *      codes (Daura LGA includes the spec's example unit
 *      `KOFAR FADA PRIMARY SCHOOL I`). These are fixtures — the verified
 *      128-ward / ~1,984-PU INEC register import replaces them before the
 *      Hard Code Freeze (BUILD_TRACKER M-1.1).
 *   3. Test accounts for EVERY RBAC role (PRD §3), PIN-hashed with Argon2id
 *      (TRD §1.1) — never plaintext.
 *   4. One append-only audit_logs row recording the seed run (FR-3.3).
 *
 * Usage:
 *   pnpm db:migrate && pnpm db:seed
 * ============================================================================
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { Pool, type PoolClient } from 'pg';
import { hash, type Options } from '@node-rs/argon2';
import {
  DAURA_ZONE_LGAS,
  type DauraLga,
  type UserRole,
} from '@daura/shared-types';

// ---------------------------------------------------------------------------
// Test PIN — matches the TRD §2.1 example (agent login). TEST ACCOUNTS ONLY;
// production provisioning hashes per-agent PINs at enrolment time.
// ---------------------------------------------------------------------------
const TEST_PIN = '482910';

// @node-rs/argon2 defaults to Argon2id (m=19456 KiB, t=2, p=1 — the OWASP
// baseline); we still pass the parameters explicitly and assert the encoded
// prefix below, because users.pin_hash is CHECK-constrained to $argon2id$.
const ARGON2: Options = {
  memoryCost: Number.parseInt(process.env['ARGON2_MEMORY_KIB'] ?? '19456', 10),
  timeCost: Number.parseInt(process.env['ARGON2_TIME_COST'] ?? '2', 10),
  parallelism: Number.parseInt(process.env['ARGON2_PARALLELISM'] ?? '1', 10),
};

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
        const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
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

// ---------------------------------------------------------------------------
// Sample geography (see file header — fixtures pending official register)
// ---------------------------------------------------------------------------

interface SamplePu {
  suffix: string;
  name: string;
  registeredVoters: number;
  /** [lat, lng] WGS84 */
  gps: [number, number];
}

interface SampleWard {
  suffix: string;
  name: string;
  pus: SamplePu[];
}

interface LgaPlan {
  lga: DauraLga;
  wards: SampleWard[];
}

/** Deterministic registered-voter counts (stable across re-runs). */
function registeredVotersFor(lgaIdx: number, wardIdx: number, puIdx: number): number {
  return 380 + ((lgaIdx * 137 + wardIdx * 61 + puIdx * 29) % 520);
}

/** Deterministic PU GPS near the LGA centroid (sample fixtures). */
function gpsFor(
  lga: DauraLga,
  wardIdx: number,
  puIdx: number,
): [number, number] {
  const [lng, lat] = lga.approxCentroid;
  const outLat = Number((lat + wardIdx * 0.012 + puIdx * 0.0035).toFixed(6));
  const outLng = Number((lng - wardIdx * 0.009 + puIdx * 0.0045).toFixed(6));
  return [outLat, outLng];
}

function buildPlan(): LgaPlan[] {
  return DAURA_ZONE_LGAS.map((lga, lgaIdx) => {
    const isDaura = lga.name === 'DAURA';
    const wardNames = isDaura
      ? ['SARKIN YARA A', 'SARKIN YARA B']
      : [`${lga.name} A`, `${lga.name} B`];

    const wards: SampleWard[] = wardNames.map((wardName, wardIdx) => {
      // Daura ward 01 carries the spec's example unit
      // `KOFAR FADA PRIMARY SCHOOL I` as PU 004 (TRD §2.1 / §2.3).
      const suffixes =
        isDaura && wardIdx === 0
          ? ['001', '002', '003', '004']
          : ['001', '002', '003'];

      const pus: SamplePu[] = suffixes.map((suffix, puIdx) => {
        const isSpecExample = isDaura && wardIdx === 0 && suffix === '004';
        const genericNames = ['PRIMARY SCHOOL I', 'PRIMARY SCHOOL II', 'HEALTH CENTRE'];
        const name = isSpecExample
          ? 'KOFAR FADA PRIMARY SCHOOL I'
          : `${wardName} ${genericNames[puIdx] ?? `POLLING POINT ${puIdx + 1}`}`;
        const gps: [number, number] = isSpecExample
          ? [13.0359, 8.3163]
          : gpsFor(lga, wardIdx, puIdx);
        const rv = isSpecExample
          ? 642 // TRD §2.1 example registered_voters
          : registeredVotersFor(lgaIdx, wardIdx, puIdx);
        return { suffix, name, registeredVoters: rv, gps };
      });

      return {
        suffix: String(wardIdx + 1).padStart(2, '0'),
        name: wardName,
        pus,
      };
    });

    return { lga, wards };
  });
}

// ---------------------------------------------------------------------------
// Test accounts — one (or more) per PRD §3 role
// ---------------------------------------------------------------------------

interface SeedUser {
  label: string;
  fullName: string;
  phone: string;
  role: UserRole;
  assignedPu?: string;
  assignedWard?: string;
  assignedLga?: string;
  deviceFingerprint?: string;
}

const DAURA_WARD_01 = '20/10/01';
const DAURA_LGA = '20/10';

const TEST_USERS: SeedUser[] = [
  {
    label: 'PU agent (Daura — spec example account)',
    fullName: 'Musa Abdullahi',
    phone: '+2348031234567',
    role: 'PU_AGENT',
    assignedPu: '20/10/01/004',
    deviceFingerprint: 'sha256-android-9f8e7d6c5b4a',
  },
  {
    label: 'PU agent (Zango border LGA)',
    fullName: 'Halima Garba',
    phone: '+2348031234575',
    role: 'PU_AGENT',
    assignedPu: '20/34/01/001',
    deviceFingerprint: 'sha256-android-1a2b3c4d5e6f',
  },
  {
    label: 'Ward Supervisor (Sarkin Yara A)',
    fullName: 'Aisha Bello',
    phone: '+2348031234568',
    role: 'WARD_SUP',
    assignedWard: DAURA_WARD_01,
  },
  {
    label: 'LGA Commander (Daura)',
    fullName: 'Idris Kabir',
    phone: '+2348031234569',
    role: 'LGA_CMD',
    assignedLga: DAURA_LGA,
  },
  {
    label: 'Verification Desk Clerk',
    fullName: 'Fatima Yusuf',
    phone: '+2348031234570',
    role: 'CLERK',
  },
  {
    label: 'Incident & Security Officer',
    fullName: 'Sani Danjuma',
    phone: '+2348031234571',
    role: 'INCIDENT_OPS',
  },
  {
    label: 'Legal & Audit Officer',
    fullName: 'Hauwa Aliyu',
    phone: '+2348031234572',
    role: 'LEGAL',
  },
  {
    label: 'Executive / Candidate',
    fullName: 'Alhaji Bello Usman',
    phone: '+2348031234573',
    role: 'EXEC',
  },
  {
    label: 'Super Admin (Decidido)',
    fullName: 'Decidido Ops Admin',
    phone: '+2348031234574',
    role: 'ADMIN',
  },
];

// ---------------------------------------------------------------------------
// Seeding
// ---------------------------------------------------------------------------

interface SeedCounts {
  lgas: number;
  wards: number;
  pollingUnits: number;
  users: number;
}

async function seed(client: PoolClient): Promise<SeedCounts> {
  const counts: SeedCounts = { lgas: 0, wards: 0, pollingUnits: 0, users: 0 };
  const plan = buildPlan();

  // -- 1. LGAs --------------------------------------------------------------
  const lgaIdByCode = new Map<string, number>();
  for (const { lga } of plan) {
    const res = await client.query<{ id: number }>(
      `INSERT INTO lgas (code, name, federal_constituency)
       VALUES ($1, $2, $3)
       ON CONFLICT (code) DO UPDATE
         SET name = EXCLUDED.name,
             federal_constituency = EXCLUDED.federal_constituency
       RETURNING id`,
      [lga.code, lga.name, lga.federalConstituency],
    );
    const row = res.rows[0];
    if (row === undefined) throw new Error(`failed to upsert lga ${lga.code}`);
    lgaIdByCode.set(lga.code, row.id);
    counts.lgas += 1;
  }

  // -- 2. Wards + Polling Units --------------------------------------------
  const wardIdByCode = new Map<string, number>();
  for (const { lga, wards } of plan) {
    const lgaId = lgaIdByCode.get(lga.code);
    if (lgaId === undefined) throw new Error(`missing lga id for ${lga.code}`);

    for (const ward of wards) {
      const wardCode = `${lga.code}/${ward.suffix}`;
      const wardRes = await client.query<{ id: number }>(
        `INSERT INTO wards (lga_id, code, name)
         VALUES ($1, $2, $3)
         ON CONFLICT (code) DO UPDATE
           SET lga_id = EXCLUDED.lga_id,
               name = EXCLUDED.name
         RETURNING id`,
        [lgaId, wardCode, ward.name],
      );
      const wardRow = wardRes.rows[0];
      if (wardRow === undefined) throw new Error(`failed to upsert ward ${wardCode}`);
      wardIdByCode.set(wardCode, wardRow.id);
      counts.wards += 1;

      for (const pu of ward.pus) {
        const puCode = `${wardCode}/${pu.suffix}`;
        const [lat, lng] = pu.gps;
        await client.query(
          `INSERT INTO polling_units
             (pu_code, ward_id, lga_id, name, registered_voters, location)
           VALUES ($1, $2, $3, $4, $5,
                   ST_SetSRID(ST_MakePoint($6, $7), 4326)::geometry)
           ON CONFLICT (pu_code) DO UPDATE
             SET ward_id = EXCLUDED.ward_id,
                 lga_id = EXCLUDED.lga_id,
                 name = EXCLUDED.name,
                 registered_voters = EXCLUDED.registered_voters,
                 location = EXCLUDED.location`,
          [puCode, wardRow.id, lgaId, pu.name, pu.registeredVoters, lng, lat],
        );
        counts.pollingUnits += 1;
      }
    }
  }

  // -- 3. RBAC test accounts (Argon2id PIN hashes) --------------------------
  const pinHash = await hash(TEST_PIN, ARGON2);
  if (!pinHash.startsWith('$argon2id$')) {
    throw new Error(
      `refusing to seed: PIN hash is not Argon2id (got ${pinHash.slice(0, 14)}…)`,
    );
  }
  for (const user of TEST_USERS) {
    const res = await client.query<{ id: string }>(
      `INSERT INTO users
         (full_name, phone_e164, role, assigned_pu_code, assigned_ward_id,
          assigned_lga_id, pin_hash, device_fingerprint, is_active)
       VALUES ($1, $2, $3, $4,
               (SELECT id FROM wards  WHERE code = $5),
               (SELECT id FROM lgas   WHERE code = $6),
               $7, $8, TRUE)
       ON CONFLICT (phone_e164) DO UPDATE
         SET full_name = EXCLUDED.full_name,
             role = EXCLUDED.role,
             assigned_pu_code = EXCLUDED.assigned_pu_code,
             assigned_ward_id = EXCLUDED.assigned_ward_id,
             assigned_lga_id = EXCLUDED.assigned_lga_id,
             pin_hash = EXCLUDED.pin_hash,
             device_fingerprint = EXCLUDED.device_fingerprint,
             is_active = TRUE
       RETURNING id`,
      [
        user.fullName,
        user.phone,
        user.role,
        user.assignedPu ?? null,
        user.assignedWard ?? null,
        user.assignedLga ?? null,
        pinHash,
        user.deviceFingerprint ?? null,
      ],
    );
    if (res.rows[0] === undefined) {
      throw new Error(`failed to upsert user ${user.phone}`);
    }
    counts.users += 1;
  }

  // -- 4. Append-only audit record of this seed run -------------------------
  await client.query(
    `INSERT INTO audit_logs
       (actor_label, action, entity_type, entity_id, after_state, metadata)
     VALUES ('SYSTEM', 'SEED_APPLIED', 'DATABASE', 'daura_zone_seed',
             $1::jsonb,
             $2::jsonb)`,
    [
      JSON.stringify(counts),
      JSON.stringify({
        pin: 'argon2id (test PIN shared across seeded accounts — TEST ONLY)',
        source: 'infra/seed/daura_zone_seed.ts',
        sampleGeography: true,
      }),
    ],
  );

  return counts;
}

async function main(): Promise<void> {
  loadEnvFile();
  const databaseUrl = process.env['DATABASE_URL'];
  if (!databaseUrl) {
    throw new Error(
      'DATABASE_URL is not set (export it or create a .env at the repo root — see .env.example)',
    );
  }

  const pool = new Pool({ connectionString: databaseUrl });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const counts = await seed(client);
    await client.query('COMMIT');

    console.log('── Daura Zone seed complete ─────────────────────────────');
    console.log(`  LGAs            : ${counts.lgas} / 12`);
    console.log(`  Sample wards    : ${counts.wards}`);
    console.log(`  Polling units   : ${counts.pollingUnits} (valid 20/XX/XX/XXX)`);
    console.log(`  RBAC test users : ${counts.users}`);
    console.log('─────────────────────────────────────────────────────────');
    console.log('  Test accounts (phone → role) — PIN ' + TEST_PIN + ' (TEST ONLY):');
    for (const user of TEST_USERS) {
      const scope =
        user.assignedPu ??
        user.assignedWard ??
        user.assignedLga ??
        '(situation room)';
      console.log(
        `    ${user.phone}  ${user.role.padEnd(13)} ${scope.padEnd(14)} ${user.fullName}`,
      );
    }
    console.log('─────────────────────────────────────────────────────────');
    console.log(
      '  Note: ward/PU rows are SAMPLE fixtures — replace with the official',
    );
    console.log(
      '  INEC register import before the Hard Code Freeze (BUILD_TRACKER M-1.1).',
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
  console.error('seed failed:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
