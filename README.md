# Daura Command

**Offline-first Senatorial Election Monitoring, Situation Room & INEC IReV
Reconciliation System** for Daura Zone — Katsina North Senatorial District,
Katsina State (INEC State Code `20`).

Built by Decidido Limited · 12 LGAs · 128 Electoral Wards · ~1,980–1,984
Polling Units · Election Day **2027-01-16** · Hard Code Freeze **2027-01-14**.

## Monorepo layout

```
├── apps/
│   ├── core-api/            NestJS — two entry points:
│   │                        src/field-main.ts  (field-api, write-heavy)
│   │                        src/cmd-main.ts    (command-api, read/WS-heavy)
│   ├── field-pwa/           Next.js 15 App Router PWA — Serwist SW,
│   │                        Dexie offline queue, EN/HA
│   └── command-dashboard/   Next.js 15 Situation Room — Tailwind 4,
│                            interactive 12-LGA GeoJSON map (SVG, D-7),
│                            Recharts dual-tally, Socket.io live feed
├── services/
│   └── irev-worker/         Python 3.12 FastAPI + Celery — IReV polling,
│                            SHA-256 archiving, Dual-Vision OCR, reconciliation
├── packages/
│   └── shared-types/        Zod contracts, RBAC matrix, enums, INEC PU-code
│                            validators, anomaly engine, SMS grammar
├── infra/
│   ├── docker-compose.yml   PostgreSQL 16 + PostGIS 3.4 · Redis 7 (AOF) ·
│   │                        MinIO (private, versioned evidence bucket)
│   ├── migrations/          0001–0007 SQL (run.sh tracks schema_migrations)
│   ├── seed/                daura_zone_seed.ts — 12 LGAs, sample wards/PUs,
│   │                        RBAC test accounts (Argon2id)
│   └── waf/                 daura-waf-rules.conf — edge rate-limit ruleset
├── tests/
│   └── g1/                  G1 2,000-agent burst driver + k6 NFR script
└── BUILD_TRACKER.md         Master checklist mapping all three spec PDFs
```

## Quick start

```bash
pnpm install                 # pnpm 9.15+ (corepack: corepack enable)
pnpm build                   # turbo build — all 5 TS workspaces
pnpm typecheck               # strict tsc across the workspace

# Infrastructure (PostGIS, Redis, MinIO)
cp .env.example .env         # fill secrets
docker compose -f infra/docker-compose.yml up -d

# Database
pnpm db:migrate              # applies infra/migrations/*.sql in order
pnpm db:seed                 # 12 LGAs + sample wards/PUs + test accounts

# APIs (dev)
pnpm --filter @daura/core-api dev:field   # :4001
pnpm --filter @daura/core-api dev:cmd     # :4002
```

Test accounts seeded for every RBAC role (`PU_AGENT`, `WARD_SUP`, `LGA_CMD`,
`CLERK`, `INCIDENT_OPS`, `LEGAL`, `EXEC`, `ADMIN`) share PIN **`482910`** —
**test only**, printed by the seed.

## Non-negotiable engineering rules

1. **Strict RBAC isolation** — PU agents are bound to one `pu_code` +
   `device_fingerprint` + `phone_e164` and can never receive Ward/LGA/Zone
   vote totals (`packages/shared-types/src/rbac.ts`, DB CHECKs in `0003`).
2. **Offline-first & idempotent** — every field write carries a
   `client_event_id` UUID with a UNIQUE constraint.
3. **Section 84 evidence integrity** — SHA-256 on every Form EC8A (agent +
   IReV), private bucket with signed URLs only, append-only `audit_logs`
   enforced by triggers.
4. **Dual-stage verification** — `SUBMITTED → VERIFIED` by a clerk before any
   PVT total; automatic anomaly checks at ingestion.
5. **No silent overwrites** — changed IReV hash ⇒ both versions archived +
   `IREV_FILE_REPLACED` alert.
6. **Zero placeholders** in security, hashing, or schema layers.

## Verification status (Phases 1–4)

| Check | Result |
|-------|--------|
| `pnpm build` (turbo, 5 workspaces incl. both `next build`) | ✅ 5/5 |
| `pnpm typecheck` (strict, `noUncheckedIndexedAccess`) | ✅ 5/5 (6 workspaces) |
| `docker compose config` (defaults + with `--env-file`) | ✅ exit 0 |
| Migration SQL static parse (sqlglot, postgres dialect) | ✅ 7/7 files |
| API boot smoke (`/health`, `/readyz` on both entry points) | ✅ |
| shared-types runtime assertions (RBAC, anomalies, SMS, Zod) | ✅ |
| Live DB migrate + seed | ✅ Phase 2 — local stack (micromamba PostgreSQL 19 + PostGIS, Redis 7.2): migrations 0001–0007 applied, seed applied, full HTTP integration suite green |
| Field API integration (auth/idempotency/geofence/SHA-256/RBAC) | ✅ Phase 2 — live against PG+Redis+S3 mock (BUILD_TRACKER §0.6) |
| `services/irev-worker` (pytest + ruff + live E2E) | ✅ Phase 2 — 19/19, `INTEGRATION OK` incl. overwrite archive path |
| Field PWA end-to-end via `/api` rewrite | ✅ Phase 2 — login → check-in → presign → CORS PUT → commit (hash match) → SOS replay; bundle 164 kB ≤ 350 kB |
| Situation Room backend (desk-login, incidents, clerk, dashboard, reconciliations, legal) | ✅ Phase 3 — full curl battery green incl. RBAC splits (403/404 isolation) + legal ZIP hash-verified (BUILD_TRACKER §0.7) |
| Situation Room UI (login, wall, clerk desk, incident board, report) | ✅ Phase 3 — typecheck 0, build 0, Playwright browser smoke on all 4 roles |
| WebSocket rooms & events (JWT handshake, room matrix) | ✅ Phase 3 — EXEC zone-only / OPS desk / EXEC 0 incident events |
| **Gate G1** — 2,000 concurrent agents, 0% lost writes, <1% failed | ✅ Phase 3 — 8,000/8,000 requests OK, DB 2,000 check-ins + 2,000 submissions == successes |
| **Gate G2** — airplane-mode EC8A + MTN/Airtel SMS failover | ✅ Phase 3 — Dexie outbox drained on reconnect (SHA-256 row) + both networks' RES MOs landed `channel='SMS'` while data dead |
| NFR — ≥500 uploads/min, p95 <500 ms (k6) | ✅ Phase 3 — 500.3/min sustained, p95 **19.32 ms**, 0/4,503 failed |
| WAF rate limits (60/min write, 10/min auth) | ✅ Phase 3 — `RATE_LIMIT_*` wired app-side + `infra/waf/daura-waf-rules.conf` (edge deploy → go-live T-7) |
| Zone register expansion (M-1.1) | ✅ Phase 4 — 12 LGAs / 128 wards / 1,984 PUs / 3,979 agents, every PU staffed, audit `REGISTER_EXPANDED`, rerun-safe (`infra/seed/full_register.ts`; official INEC import at T-7) |
| KPI aggregation endpoints (PRD §1.3) | ✅ Phase 4 — `GET /api/v1/dashboard/kpis` (readiness %, EC8A ≤20 min %, clerk median; LGA_CMD scoped) + `/report` KPI cards |
| Reconciliation adjudication (no silent overwrite) | ✅ Phase 4 — `PATCH /irev/reconciliations/:id/resolve` with state guards (404/409/409) + audit + `irev:resolved` event; report-page inspector UI |
| **Gate G4** — full zone dry run | ✅ Phase 4 — `tests/g4/dry-run.mjs` in-sandbox accelerated simulation: 6 phases, 0 failures (check-ins ×128, 12-LGA SOS lifecycle, 128 EC8A uploads + anomalies, clerk FIFO + double-verify 409, IReV discrepancy → legal resolve); physical drill Jan 9–10, 2027 |
| Go-live checklist + backup runbook | ✅ Phase 4 — `infra/runbooks/go-live-checklist.md` (T-7→T+3, election-day run order) + `infra/runbooks/backup.sh` (dump + row-count verify + audit CSV + rotation, run green) |
| Situation-room analytics & video wall | ✅ Phase 4 add-on — `GET /dashboard/analytics` (velocity × channel, verification stack, anomalies, incident medians, per-LGA readiness; LGA_CMD scoped) · `/video-wall` TV board with progress bars, donut, feed slots · wall stats chips + 3 charts · report KPI target bars — typecheck 6/6, build 5/5, `shots/p4-*.png` |
| Sidebar UX + interactive map drill-down | ✅ Phase 4 add-on — left sidebar nav (role-aware) · map click → `/lga?code=` deep view (wards table, party split, scoped KPIs) · new pages `/analytics`, `/reconciliations` (LEGAL adjudication hub), `/system` (measured service checks + `irev:heartbeat`) · resident IReV worker+beat — typecheck 6/6, build 5/5, `shots/p4-*.png` |
| PWA offline audit + P0 fixes | ✅ `shots/pwa_audit.py` — service worker (precache shell, hashed chunks excluded, navigation fallback, warm `SKIP_WAITING`), 3 sizes + maskable 512/192 icons, valid `manifest.webmanifest`, no `next/image` un-manifested, offline pages served → `AUDIT PASS`, `EXIT=0` (see `PWA_GAP_ANALYSIS.md`) |
| Failed-outbox drawer + retry (P1-3) | ✅ red `SyncBadge` opens drawer (kind, age, lastError), per-row and Retry-all reset `failed → pending` with fresh backoff, bad payload re-parks with visible server error, re-login auto-drains parked rows |
| Commit receipt + `GET /field/submissions/mine` (P1-4) | ✅ receipt persisted before outbox delete; home card shows time, figures, SHA-256 tap-to-copy, status chip, anomaly flags; `mine` endpoint own-PU scoped, agent-only (`field:submit_result`), clerk verdict surfaced |
| Offline navigation robustness (P1-5) | ✅ `daura-rsc` NetworkFirst cache for App Router `?_rsc=` flights (`ignoreVary` — RSC sends `Vary: next-router-state-tree`); offline forward client navs stay in-SPA with zero document requests, offline back lands on the SW document fallback; E2E `shots/p1_offline_nav.py` **17/17** |
| Result-entry UX batch (P2-6/7/8) | ✅ guided camera overlay (live viewfinder, four-corner frame, preview-before-compress, gallery fallback) · ≥52 px keypad for the primary figures (`inputMode=none`) · Accredited > Registered live warning (non-blocking; server flags `ACCREDITATION_ANOMALY`) · E2E `shots/p2_result_ux.py` **18/18** |
| Field-day polish batch (P2-9…P2-13) | ✅ result-done reset + last-submitted strip · wake lock while session valid · weak-signal SMS prefill from outbox contents (`RES …` vs `IN <pu>`) · slate-600/700 daylight contrast · server-derived milestones via `GET /field/status` · E2E `shots/p2_batch2.py` **16/16** |
| Pre-deployment red-team audit + §4.5 fixes | ✅ `RED_TEAM_AUDIT.md` (21 findings, invariant matrix) → fixed SEC-01 scope guard, SEC-02 pre-hash size probe + sweep/denylist, WF-01/02+CALC-03 recompute subsystem (beat drain → MATCHED on new basis), CALC-01/02/04 denominator fixes · gate `shots/redteam_fixes.py` **14/14** (T9–T14 = pre-poll backlog: WF-04/05, SEC-04/05, SEC-02 magic, G0 drain) · Election-Day sweep `infra/audit/election_day_sweep.sql` (Q1–Q11) · regressions 6/6·19·19·17·18·16 + g2_drill green |

See **`BUILD_TRACKER.md`** for the full PRD/TRD/App-Flow deliverable matrix,
invariants (I-1…I-10), open decisions (D-1…D-8), and the phase plan.
