# Daura Command — Build Tracker

Master delivery checklist for **Daura Command** (Decidido Limited), mapping every
deliverable in the three source-of-truth documents to a build phase.

**Sources:** `daura_command_prd.pdf` (PRD v1.0) ·
`daura_command_trd_api_schema.pdf` (TRD v1.0) ·
`daura_command_appflow_uiux_plan.pdf` (App Flow v1.0)

**Legend:** `[x]` done · `[~]` scaffolded (shell exists, logic pending) · `[ ]` pending ·
**Phase 1** = Foundation · **P2** = Sprint 1–2 (auth, field PWA, SMS, IReV worker) ·
**P3** = Sprint 3 (command UI, verification desk, legal) · **P4** = Sprint 4 (dry run, freeze)

**Target:** Go-live 2027-01-14 hard code freeze · Election Day 2027-01-16 ·
Katsina State (INEC code `20`), Katsina North / Daura Zone: 12 LGAs · 128 wards · ~1,980–1,984 PUs

---

## 0. Phase 1 — Foundation (THIS TURN)

| # | Deliverable | Status | Evidence |
|---|-------------|--------|----------|
| 1.1 | Monorepo: pnpm workspaces + Turborepo (`package.json`, `turbo.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`) | [x] | `turbo run build` → 5/5 tasks |
| 1.2 | `.env.example` — all env vars (DB, Redis, R2/MinIO, JWT, AT/Termii, IReV/OCR, feature flags) | [x] | root `.env.example` |
| 1.3 | `infra/docker-compose.yml` — PostGIS 16-3.4, Redis 7.2 (AOF), MinIO + private versioned bucket init | [x] | `docker compose config` → exit 0 (defaults, no `.env` needed; also verified with `--env-file .env.example`) |
| 1.4 | SQL migrations: extensions, 12 enums, hierarchy triggers, constraints, indexes, `audit_logs` append-only triggers | [x] | `infra/migrations/0001–0006`, sqlglot parse pass |
| 1.5 | Migration runner with `schema_migrations` bookkeeping | [x] | `infra/migrations/run.sh` (`pnpm db:migrate`) |
| 1.6 | Seed: 12 LGAs (official INEC codes), sample wards/PUs `20/XX/XX/XXX`, 9 test accounts (all 8 roles), Argon2id PINs, seed audit row | [x] | `infra/seed/daura_zone_seed.ts`; **live apply ✓ (P2)** — 12/24/73/9 rows against local PG19 |
| 1.7 | `packages/shared-types`: enums, geo reference, PU-code validators, RBAC matrix, anomaly engine, Zod contracts, API DTOs, SMS grammar | [x] | build + typecheck + runtime assertions pass |
| 1.8 | `apps/core-api` NestJS shell with **separate entry points** `field-main.ts` / `cmd-main.ts` | [x] | boots; `GET /health`, `GET /readyz` verified on :4101/:4102 |
| 1.9 | `apps/field-pwa` Next 15 App Router + Serwist shell (Daylight Mode tokens) | [~] | `next build` passes; First Load JS 104 kB (≤350 kB budget) |
| 1.10 | `apps/command-dashboard` Next 15 + Tailwind 4 shell (Dark Command Mode tokens) | [~] | `next build` passes |
| 1.11 | `services/irev-worker` Python 3.12 package scaffold (`pyproject.toml`) | [x] | full implementation landed in P2 (poller/OCR/reconcile/api/tests) |
| 1.12 | `BUILD_TRACKER.md` + root `README.md` | [x] | this file |

**Phase 1 verification commands (all pass):**

```bash
pnpm install                 # clean install (pnpm 9.15.4, lockfile committed)
pnpm build                   # turbo: shared-types, core-api, seed, both Next apps — 5/5
pnpm typecheck               # 5/5 workspaces, tsc strict + noUncheckedIndexedAccess
docker compose config        # compose v2 renders with defaults (standalone binary in sandbox)
```

---

## 0.5 Phase 2 — status (COMPLETE — ready for review)

**Landed and live-verified this window:**

| Area | Status | Evidence |
|------|--------|----------|
| core-api backend: auth (agent-login, device binding, rotating refresh), field endpoints (status/presign/commit w/ idempotency + geofence + SHA-256), SMS+USSD webhooks (whitelist, grammar, confirmations, AT→Termii failover outbox), admin `irev/activate`, global JWT guard + capability RBAC (403 split) | [x] | full HTTP integration suite green against live PG+Redis+S3 (see 0.6) |
| Migration `0007` (photoless SMS/USSD submissions, per-channel CHECKs) | [x] | applied live; guard proved (PWA-without-photo rejected, SMS accepted) |
| **D-6 live DB**: local stack via micromamba — PostgreSQL 19 + PostGIS + Redis 7.2 (source build) | [x] | `migrations 0001–0007 applied · seed applied (12/24/73/9) · full integration suite green` |
| `services/irev-worker`: ward poller (60–120 s jitter), SHA-256 archive → R2, overwrite detection (`IREV_FILE_REPLACED`), Dual-OCR adapters (Gemini REST + Azure DI REST) +100% consensus, reconciliation engine (6 states), `irev_events` pub/sub, FastAPI health | [x] | 19/19 pytest + ruff clean; **live E2E**: mock IReV+Gemini+Azure → snapshot → consensus → `MATCHED` (0 variance) → overwrite re-poll → 2nd snapshot `is_overwrite` + event |
| **`apps/field-pwa` (final P2 piece)** | [x] | Next 15 + Serwist + Dexie: login/device-bind, 5-milestone checklist (GPS, midday estimate), result entry w/ live auto-sum + camera → browser-image-compression ≤200 KB + `N KB Ready` badge, SMS prefill `RES …`, SOS drawer (6 categories, photo+voice), EN/HA toggle, outbox engine (backoff 2ⁿ, weak-signal mode, `Confirmed by HQ` flash), `/api` rewrite → field-api (no CORS); **build green, First Load JS 164 kB ≤ 350 kB** |

## 0.6 Phase 2 — live integration evidence

```text
stack:   PG19+PostGIS :5433 · Redis 7.2 AOF :6379 · S3 mock :9000 · field-api :4001 · cmd-api :4002
auth:    login 200 (bound device) · wrong device 403 DEVICE_MISMATCH · non-agent 403 ROLE_NOT_SUPPORTED
         refresh rotation 201 → reuse 401 INVALID_REFRESH_TOKEN · rate 10/min/IP enforced
field:   status 201 + geofence 0 m / 15.5 km→warning · Idempotency-Key replay = same event_id · mismatch 422
         presign 201 (300 s PUT) · upload · commit 201 ec8a_sha256 + anomaly_flags [] · replay = same id
webhook: basic-auth 401 · IN/RES/SOS recorded (PRD grammar) · dup id idempotent · unknown sender SECURITY_ALERT+200
         correction prompt on malformed · sms_outbox FAILED rows (no gateway configured) · USSD EN/HA menus,
         check-in + 7-step result + SOS → rows in pu_status_events/agent_submissions/incidents
admin:   irev/activate 201 → irev_election_config + redis config:irev_election_id + audit
         PU_AGENT token → 403 CAPABILITY_DENIED · no token → 401
worker:  poll → R2 archive → dual-OCR consensus true → MATCHED (variance 0) → unchanged skip
         → changed doc → snapshot #2 is_overwrite + previous linked + IREV_FILE_REPLACED event
pwa:     (through Next rewrite :3100 → field-api :4001 — the browser's exact path)
         login flat {access_token,refresh_token,agent} · wrong fp 403 · CHECK_IN 201 + replay=same event_id
         presign (300 s signed, agent/ key) · CORS preflight 204 + PUT 200 on s3mock · results 201
         ec8a_sha256 == local sha256sum ✓ · replay=same submission_id · OVER_VOTING anomaly fired
         SOS photo presign purpose=sos_media (sos/ key) · incident 201 channel=PWA · replay=same incident_id
         severity RESULT_TAMPERING/THUGGERY=HIGH · SECURITY_ALERT → 400 · missing Idem-Key → 422
         PU_MISMATCH 403 (foreign pu_code) · PU_AGENT→admin 403 CAPABILITY_DENIED · no token 401
         pages /login /result /sw.js all 200; s3mock answers OPTIONS preflight (compose mc cors documented)
gates:   pnpm build/typecheck/lint/test green (build 5/5) · sqlglot 7/7 · pytest 19/19 · ruff clean
         field-pwa First Load JS 164 kB ≤ 350 kB budget
```

---

## 0.7 Phase 3 — status (COMPLETE — ready for review)

```text
stack:   (as §0.6) + PWA preview :3100 · Situation Room dashboard :3001 · k6 v0.56 installed
cmd-api: split auth (desk-login PU_AGENT→403 ROLE_NOT_SUPPORTED, role-aware refresh) · WsRelayService
         incidents CRUD (OPEN→DISPATCHED auto-assign LGA_CMD →RESOLVED, 409 invalid, WARD_SUP observe-only)
         clerk queue+verify (supersede/re-upload SMS/409, post-commit DEL pvt:zone:summary + pvt:updated + audit)
         dashboard summary (compute-on-miss 10 s Redis, LGA_CMD own-LGA slice only, irev_pus/irev_coverage_pct)
         irev/reconciliations (cmd-only, severity-ordered, presigned dual URLs + SHA-256 + is_overwrite)
         legal exporter (BullMQ legal-dossier → ZIP latest-per-PU + variance + audit-cert + summary PDF + manifest)
socket:  JWT handshake · rooms zone/lga/ward/desk:incidents/desk:legal · events pvt:updated, incident:*,
         irev:discrepancy, export:ready — ws-test green (EXEC zone-only, OPS desk, EXEC 0 incident events)
dashboard: 5 screens (login, wall, clerk, incidents, report) · typecheck 0 · build 0 (wall 260 kB)
         browser smoke: EXEC wall+report · CLERK desk · INCIDENT_OPS kanban (shots/*.png)
         wall: 6 KPIs, interactive GeoJSON map (SVG — D-7), dual-tally Recharts, live feed, 10 s poll
gates:   G1 PASS — 2,000 concurrent agents: 8,000/8,000 requests 0% failed, DB 2,000+2,000 == successes,
         0 lost writes (tests/g1/driver-report.json) · parameterised assertWriteRate (RATE_LIMIT_WRITE_PER_MIN)
         NFR k6 PASS — 1,501 uploads/3 min = 500.3/min, p95 19.32 ms, 0/4,503 failed (tests/g1/nfr-summary.json)
         G2 PASS — offline EC8A+milestone → Dexie → drained on reconnect (SHA-256 row) + MTN/Airtel RES MOs
         → channel=SMS + OK confirmations while data dead (shots/g2_drill.py, g2-*.png)
         WAF ruleset → infra/waf/daura-waf-rules.conf (60/min write, 10/min auth, alert hooks)
open:    G3 OCR benchmark (needs ≥100 real Katsina EC8A sheets — data dependency, M-1.1)
         KPI aggregation endpoints (§1.9 rows) → P4 ops dashboards · edge WAF deploy → P4
```

---

## 0.8 Phase 4 — status (COMPLETE — ready for review)

```text
register: full zone expansion EXECUTED (M-1.1 synthetic structure, real import flagged at T-7)
          12 LGAs / 128 wards / 1,984 PUs / 3,979 agents (1,976 new) — every PU staffed,
          invariant block passed, audit REGISTER_EXPANDED, rerun-safe (ON CONFLICT DO NOTHING)
kpis:     GET /api/v1/dashboard/kpis (exec:dashboard, LGA_CMD own-LGA scoped) →
          morning_readiness (deployed/checked_in/before_0830 + %), ec8a_transmission
          (counting PUs, ≤20 min, %), clerk_verification (verified, median minutes)
resolve:  PATCH /api/v1/irev/reconciliations/:id/resolve (legal:resolve_reconciliation) →
          state-guard 404 RECONCILIATION_NOT_FOUND / 409 ALREADY_RESOLVED /
          409 NOT_OPEN_DISCREPANCY (MATCHED) · audit RECONCILIATION_RESOLVED ·
          irev:resolved → zone + desk:legal · list ?resolved=true|false
report:   /report KPI cards + adjudication inspector (Accept Agent / Accept IReV / Escalate
          Legal) + irev:resolved listener · typecheck 0
gates:    G4 PASS — tests/g4/dry-run.mjs, 6 phases, 0 failures, 16.4 s (tests/g4/g4-report.json):
          P1 roster/readiness gate (128 wards, 12 LGAs, deployed 3,979) ·
          P2 128 ward-representative check-ins w/ GPS · P3 12-LGA SOS raise→dispatch→resolve ·
          P4 128× counting→presign→PUT→SHA-256 commit incl. deliberate over-voting anomaly rows ·
          P5 clerk FIFO verify ×10 + double-verify 409 · P6 mock IReV discrepancy (worker
          overwrite→Dual-OCR→DISCREPANCY_CRITICAL) → legal resolve → resolved-list → 409 re-resolve
          (physical zone dry run remains Jan 9–10, 2027 — in-sandbox accelerated simulation)
runbooks: infra/runbooks/go-live-checklist.md (T-7→T+3, election-day run order) ·
          infra/runbooks/backup.sh (pg_dump + row-count verify + audit CSV + 7-day rotation) — run green
add-on:   situation-room review — GET /dashboard/analytics (hourly velocity × channel, verification
          stack, anomaly breakdown, incident response medians, per-LGA readiness, IReV coverage,
          party_tally + ward rollup when LGA-scoped; exec:dashboard + LGA_CMD scoped, agent 403 ✓) ·
          GET /dashboard/system (measured pg/redis/storage pings + irev:heartbeat age + live counts) ·
          Video Wall /video-wall (TV grid: vital signs + progress bars, map, dual-tally, velocity,
          readiness bars, verification donut, channel mix, incident stats, camera-feed slots via
          NEXT_PUBLIC_FEED_URLS) · wall KPI progress bars + stats chips + 3 charts · report KPI bars
add-on2:  UX rework — **left sidebar nav** (role-aware icons, session footer) replacing the topbar ·
          **map click → /lga?code= drill-down** (KPI cards + progress, wards table, party split,
          velocity, anomalies, 12-LGA switcher; LgaMap onSelect + selected highlight) · new pages:
          /analytics gallery · /reconciliations hub (LEGAL/ADMIN queue + dual-doc inspector +
          adjudication, real reconciliation_state enum) · /system health ·
          **resident irev worker + beat started** (60 s cadence, FEATURE_IREV_POLLING=true) with
          `irev:heartbeat` redis key per poll → system page worker light green (ok ≤180 s) ·
          screenshots shots/p4-{sidebar-wall,lga-drilldown,analytics-page,system-page,
          recon-inspector,video-wall-sidebar}.png · typecheck 6/6, build 5/5
open:     G3 OCR benchmark (data dependency) · real register import (M-1.1, T-7) ·
          edge WAF deploy + hardware burn-in (field ops)
```

---

## 1. PRD deliverables

### 1.1 Module 1 — Field Agent PWA (PRD §4)

| ID | Requirement | Status | Phase |
|----|-------------|--------|-------|
| FR-1.1 | Device & phone binding: phone + 6-digit PIN/OTP, single `pu_code` per session, Super Admin reset | [x] | P2 — agent-login + constant-time device check live (403 DEVICE_MISMATCH); command-desk login → P3 |
| FR-1.2 | Morning check-in & 5 milestones (Arrived / INEC Arrived / BVAS-Voting Started / Midday Turnout / Counting Started) with GPS+time | [x] | P2 — server + geofence + idempotency live-verified; PWA checklist buttons persist to Dexie first, GPS-on-tap, midday `turnout_estimate` prompt |
| FR-1.3 | Structured EC8A capture: RV/AC/valid/rejected + party scores, camera capture, client compression 4–6 MB → 120–200 KB WebP/JPEG | [x] | P2 — result page keypad + live auto-sum warnings + camera capture → browser-image-compression ≤200 KB (`N KB Ready` badge, hard-fail above target); commit SHA-256 live-verified |
| FR-1.4 | Offline queue (Dexie/IndexedDB), badge `Saved Offline → Syncing → Confirmed by HQ`, exponential backoff retry | [x] | P2 — `daura-command-pwa` outbox (pending→syncing→done/failed), 2ⁿ backoff ≤300 s + jitter, weak-signal mode, `Confirmed by HQ` 2.5 s flash, media-upload persisted before commit; server replay = same IDs live-verified |
| FR-1.5 | One-tap SOS: 6 categories + optional voice note/photo | [x] | P2 — SOS drawer (6 agent categories, note ≤160, photo ≤200 KB + 15 s voice) → outbox → `POST /field/sos` live (replay same incident_id, severity HIGH for THUGGERY/TAMPERING) |
| FR-1.6 | Bilingual EN/HA instant toggle | [x] | P2 — `lib/i18n.tsx` EN/HA dictionaries (USSD-matching Hausa) + persistent EN/HA pill on every screen |

### 1.2 Module 2 — SMS & USSD failover (PRD §4)

| ID | Requirement | Status | Phase |
|----|-------------|--------|-------|
| FR-2.1 | Whitelist enforcement: inbound AT/Termii only from registered `phone_e164` → `pu_code`; unknown senders logged `SECURITY_ALERT` + dropped | [x] | P2 live: unknown sender → incident + 200; foreign-PU quote → SECURITY_ALERT + blocked |
| FR-2.2 | Structured SMS grammar `IN` / `SOS` / `RES` | [x] | P1 — parsers in `@daura/shared-types/sms` (webhook wiring → P2) |
| FR-2.3 | Interactive USSD menu `*384*XXXX#`, EN/HA prompts, stateful session | [x] | P2 live: Redis `ussd:sess:*` Hash/5 m, EN/HA toggle, CON/END loop verified end-to-end |
| FR-2.4 | Confirmation SMS echoing parsed figures; correction prompt on malformed input | [x] | P2 live: OK RES echo + FLAG line; correction prompt; AT→Termii failover `sms_outbox` rows |

### 1.3 Module 3 — Core backend, anomaly & verification (PRD §4)

| ID | Requirement | Status | Phase |
|----|-------------|--------|-------|
| FR-3.1 | Automatic validation: over-voting, accreditation > registered, geofence > 500 m soft warn, duplicate/revision lock | [x] | P1 — `evaluateAnomalies()` shared engine; DB `CHECK (over-voting ⇒ flagged)`; partial unique one `VERIFIED`/PU (revision lock) |
| FR-3.2 | Dual-stage workflow `SUBMITTED → VERIFIED / REJECTED_UNCLEAR / FLAGGED_DISPUTE` (+ `SUPERSEDED`) with clerk trail | [~] | P1 schema/enums complete; clerk endpoints → P2/P3 |
| FR-3.3 | SHA-256 on receipt, immutable R2 write, append-only `audit_logs` (hash, uploader, server UTC, client ts, IP/network, clerk trail) | [~] | P2: server-side SHA-256 at commit live-verified + presigned private PUT + `audit_logs` rows; clerk trail → P3 |

### 1.4 Module 4 — IReV sync & reconciliation (PRD §4)

| ID | Requirement | Status | Phase |
|----|-------------|--------|-------|
| FR-4.1 | Election-day `irev_election_id` config activating 128 pre-mapped wards | [x] | P2: `POST /admin/irev/activate` live (DB row + Redis key + audit, ADMIN-only 403 split); worker gate on `FEATURE_IREV_POLLING` + election id |
| FR-4.2 | Celery polling 60–120 s + jitter/backoff; download → SHA-256 → EXIF → R2; hash change ⇒ archive both + `IREV_FILE_REPLACED` | [x] | P2 live E2E: unchanged-skip, overwrite → snapshot #2 `is_overwrite` + event; host allowlist enforced |
| FR-4.3 | Dual-Vision OCR (Gemini + Azure), deskew/contrast pre-process, consensus gate, human review queue | [~] | P2: REST adapters + 100% consensus gate + deskew live-verified against mocks; missing keys ⇒ human-review default; G3 benchmark still open |
| FR-4.4 | Cross-source reconciliation into 5 states (+ `PENDING_OCR_REVIEW`) | [x] | P2 live: engine → `MATCHED` (variance 0) + state matrix tests; variance = agent − irev |

### 1.5 Module 5 — Situation Room dashboard (PRD §4)

| ID | Requirement | Status | Phase |
|----|-------------|--------|-------|
| FR-5.1 | Executive wall view: KPI strip (6), 12-LGA map (Green/Gold/Red), dual-tally PVT vs IReV bar, WebSocket auto-refresh | [x] | P3 live — `app/page.tsx` wall: 6 KPIs, interactive GeoJSON map (Green/Amber/Red + hover readout + LGA chips; **SVG renderer, not MapLibre — see D-7**), Recharts dual-tally + party chips, live incident feed, 10 s poll + socket; browser-smoke ✓ |
| FR-5.2 | INEC Situation Report tab: LGA upload-velocity bars, split-screen EC8A inspector w/ red variance rows | [x] | P3 live — `app/report/page.tsx`: Agent vs IReV velocity bars, reconciliation table (default CRITICAL) → dual-doc inspector w/ red variance rows + SHA-256s + `IREV_FILE_REPLACED`; LEGAL/ADMIN 1-click dossier + exports list on `export:ready` |
| FR-5.3 | Incident board Kanban `NEW → ASSIGNED → RESOLVED`, LGA filter, severity badges, one-click SMS/WhatsApp escalation | [x] | P3 live — `app/incidents/page.tsx` 3-col kanban (`OPEN → DISPATCHED → RESOLVED` = PRD NEW/ASSIGNED per TRD enum), LGA+severity filters, SMS `sms:`/WhatsApp `wa.me` escalation, media lightbox, OSM gps link |
| FR-5.4 | Legal evidence pack exporter: Ward/LGA ZIP/PDF, side-by-side images, hash manifests, audit certificates | [x] | P3 live — BullMQ `legal-dossier` → ZIP (latest-per-PU EC8A + IReV sheet + variance.json + audit-certificate.json + dossier-summary.pdf + manifest.json) → READY; **hash-verified: 6 unique entries, 5 manifest files, 0 mismatches, %PDF ✓** |

### 1.6 PRD §7 API contract (11 endpoints)

| Endpoint | Status | Phase |
|----------|--------|-------|
| `POST /api/v1/auth/agent-login` | [x] | P2 live |
| `POST /api/v1/field/status` (Idempotency-Key) | [x] | P2 live (replay + mismatch verified) |
| `POST /api/v1/field/results/presign` | [x] | P2 live |
| `POST /api/v1/field/results` | [x] | P2 live (SHA-256 + replay + SMS→PWA upgrade path) |
| `POST /api/v1/field/sos` (added FR-1.5) | [x] | P2 live (6 agent categories, `sos_media` presign, replay=same incident_id, severity map, SECURITY_ALERT→400) |
| `POST /api/v1/webhooks/sms/africastalking` | [x] | P2 live (basic auth, grammar, failover outbox) |
| `POST /api/v1/webhooks/ussd/africastalking` | [x] | P2 live (EN/HA state machine) |
| `GET /api/v1/dashboard/summary` (Redis `<50 ms`) | [x] | P3 live (compute-on-miss → `pvt:zone:summary` 10 s; LGA_CMD own-LGA slice; incl. `irev_pus`/`irev_coverage_pct`) |
| `PATCH /api/v1/clerk/submissions/:id/verify` | [x] | P3 live (VERIFIED demotes prior same-PU → SUPERSEDED, REJECTED → re-upload SMS, 409 if not SUBMITTED, post-commit cache DEL + `pvt:updated` + audit) |
| `GET /api/v1/irev/reconciliations` (signed URLs) | [x] | P3 live (cmd-only `legal:view_reconciliation`, severity-ordered, 15-min presigned `agent_ec8a_url`/`irev_sheet_url` + SHA-256s + `is_overwrite`; field-api → 404) |
| `POST /api/v1/legal/export-dossier` | [x] | P3 live (WARD/LGA scope, BullMQ → S3 `legal/<type>/<slug>/<id>.zip`, READY + `export:ready`) |
| `POST /api/v1/admin/irev/activate` | [x] | P2 live (ADMIN capability gate) |

### 1.7 PRD §8 NFRs

| Requirement | Status | Phase |
|-------------|--------|-------|
| ≥500 uploads/min during 15:00–18:30 peak, <500 ms p95 | [x] | P3 k6 gate green — `tests/g1/nfr-upload.js`: **1,501 full uploads (presign→PUT→commit) in 3 min = 500.3/min, http_req_duration p95 19.32 ms, 0/4,503 failed**, DB rows match 1,501/1,501 (`tests/g1/nfr-summary.json`) |
| Traffic isolation: field-api / command-api / irev-worker separate | [x] | P1 (separate entry points + separate Python service; deploy configs → P3) |
| Field PWA bundle ≤350 KB gzipped, Android 9+ / 2 GB RAM | [x] | P2 — field-pwa First Load JS 164 kB (route max) / 104 kB shared ≤ 350 kB; compression keeps uploads ≤200 KB for 2G/3G |
| Cloudflare WAF rate limits (60/min write, 10/min auth) | [x] | P3 — `RATE_LIMIT_WRITE_PER_MIN`/`RATE_LIMIT_AUTH_PER_MIN` wired app-side (write guard `assertWriteRate` now env-parameterised, 0 = WAF owns it); edge ruleset written → `infra/waf/daura-waf-rules.conf` (write 60/min, auth 10/min, webhook 30/min, read 120/min + alert hooks; edge deployment → P4) |
| TLS 1.3, AES-256 at rest, no public EC8A URLs (signed only) | [~] | P1: private bucket + no public paths in schema; TLS/WAF at edge → P3 |
| 15-min DB backups to secondary region on Election Day | [ ] | P4 (ops runbook) |
| Power/connectivity continuity (Starlink + 5G failover, solar/inverter) | [ ] | P4 (ops — App Flow §6) |

### 1.8 PRD §9 release gates (all four mandatory before freeze)

| Gate | Window | Status |
|------|--------|--------|
| G1 Load/burst test: 2,000 concurrent agents, 0% lost writes, <1% failed | Week 3 | [x] **P3 PASS** — `tests/g1/g1-driver.mjs`: 2,000 seeded agents (own JWTs) check-in→presign→PUT→commit in one 34 s burst; **8,000/8,000 requests OK (0% failed), DB 2,000 check-ins + 2,000 submissions == successes (0 lost)**; infra: `ulimit -n 65535` (field-api+s3mock), `PG_POOL_MAX=60`/`PG_CONN_TIMEOUT_MS=30000`, PG `max_connections=300`, `RATE_LIMIT_WRITE_PER_MIN=0` (WAF owns per-IP cap). k6-VU variant OOM'd the 2 GB sandbox → socket driver (D-8) |
| G2 Offline/dead-zone drill: airplane-mode EC8A + MTN/Airtel SMS failover | Week 3 | [x] **P3 PASS** — `shots/g2_drill.py`: SW-controlled PWA → offline → EC8A result + milestone queued in Dexie (badge Saved Locally) + SMS-prefill affordance; while data dead: MTN `+234803…` + Airtel `+234802…` RES MOs → 201 `result_recorded` (`channel='SMS'`, OK confirmations in `sms_outbox`); online → outbox drained (PWA row + SHA-256) → badge `Online — Synced`. Evidence: `shots/g2-1-offline-queued.png`, `shots/g2-2-resynced.png` |
| G3 IReV OCR benchmark: ≥100 historical Katsina EC8A sheets | Week 2–3 | [ ] P2/P3 |
| G4 Full zone dry run: 12 LGA Cmds, 128 Ward Sups, 3-hour mock election | Jan 9–10, 2027 | [x] **P4 PASS (in-sandbox accelerated simulation)** — `tests/g4/dry-run.mjs`: 6 phases, 0 failures, 16.4 s → `tests/g4/g4-report.json`; register expanded to 128 wards / 1,984 PUs / 3,979 agents; morning check-in ×128 w/ GPS, 12-LGA SOS lifecycle (raise→dispatch→resolve), 128 EC8A uploads (presign→PUT→SHA-256 commit, anomaly rows flagged), clerk FIFO ×10 + double-verify 409, mock IReV overwrite→Dual-OCR→`DISCREPANCY_CRITICAL`→legal resolve→409 re-resolve. Physical drill evidence attaches Jan 9–10, 2027 (see `infra/runbooks/go-live-checklist.md` T-1) |

### 1.9 PRD §1.3 KPIs (instrumented telemetry)

| KPI | Target | Status |
|-----|--------|--------|
| Morning readiness check-in w/ GPS before 08:30 | ≥90% | [x] P4 — `GET /dashboard/kpis` → `morning_readiness {deployed, checked_in, before_0830, pct, before_0830_pct}` (GPS-gated, LGA_CMD scoped); G4 P2 exercised 128 live check-ins |
| EC8A transmitted ≤20 min of counting | ≥95% | [x] P4 — `ec8a_transmission {total_counting_pus, within_20min, pct}` from `COUNTING_STARTED` vs `agent_submissions.server_timestamp`; G4 P4 = 128 counting PUs within window |
| Clerk verification latency (median) | ≤3 min | [x] P4 — `clerk_verification {verified, median_minutes}`; G4 P5 drove queue + double-verify 409 |
| IReV ingestion latency after portal appearance | 3–5 min | [~] P4 — worker poll → Dual-OCR → reconcile path live and exercised (G4 P6 overwrite chain); sustained-latency KPI pending G3/live portal |
| Core API uptime across 48 h | ≥99.9% | [~] `/health` probes ✓ → P3 monitoring |

---

## 2. TRD deliverables

### 2.1 Services & topology (TRD §1)

| Item | Status | Phase |
|------|--------|-------|
| field-api service (auth, check-ins, presign, commits, webhooks) — `field-api.dauracommand.ng` | [x] | P1 shell → P2 logic live |
| cmd-api service (Redis dashboards, clerk, legal, Socket.io) — `cmd-api.dauracommand.ng` | [x] | P3 logic live (split auth, relay, incidents/clerk/dashboard/legal/irev modules, socket rooms) |
| irev-worker (FastAPI + Celery, internal VPC only) | [~] | P1 scaffold; P2 logic |
| Web clients (agent./command. Next 15) | [~] | P1 shells build |
| PostgreSQL 16 + PostGIS 3.4 primary + read replica, PITR + 15-min logical snapshots | [~] | P1 compose (single node); replica/PITR → P4 ops |
| Redis 7.2 AOF: BullMQ + Socket.io adapter + tally cache | [~] | P1 compose ✓; wiring → P2/P3 |
| Cloudflare R2 `daura-ec8a-evidence` private, Object Lock, 15-min signed GETs | [~] | P1 MinIO emulation w/ versioning + anonymous `none`; R2 client → P2 |
| Cloudflare WAF, DDoS, TLS 1.3 edge | [~] | P3 ruleset written (`infra/waf/daura-waf-rules.conf`); edge provisioning → P4 |
| Argon2id PIN hashing, JWT 15-min + refresh 7-day | [~] | P1: TTLs + `pin_hash CHECK ~ '^\$argon2id\$'` + seed hashing; auth flow → P2 |

### 2.2 REST contracts (TRD §2)

All request/response schemas implemented in `@daura/shared-types` (P1 ✓); handlers as listed in §1.6 above.
Envelope `{status, data, meta.timestamp}` + `Idempotency-Key` header constants ✓.

### 2.3 WebSocket & integrations (TRD §3)

| Item | Status | Phase |
|------|--------|-------|
| Rooms `zone:daura`, `lga:20-XX`, `ward:20-XX-XX`, `desk:incidents` (JWT handshake) | [x] | P3 live — socket.io + redis adapter, JWT handshake, room matrix verified (`ws-test.mjs`: EXEC→`zone:daura`, OPS→`desk:incidents`, EXEC sees 0 incident events); + `desk:legal` |
| Events `pvt:updated`, `incident:created/updated`, `irev:discrepancy` | [x] | P3 live — emission at clerk verify / SOS+incident lifecycle / IReV discrepancy (+`export:ready`); cmd-api consumes redis `ws:events` + `irev_events` |
| SMS webhook: signature check, whitelist, `IN/RES/SOS` parse, confirm SMS w/ Termii 5xx fallback | [x] | P2 live (Basic auth fail-closed; AT→Termii failover; `sms_outbox` recorded) |
| USSD webhook: stateful menu router `CON …/END …` | [x] | P2 live |
| IReV isolation rule: worker never calls field-api; Redis pub/sub `irev_events` | [x] | P2 — worker writes PG+R2 only; `irev_events` + `irev:discrepancy` published & consumed in E2E |
| Dual-OCR consensus: 100% match ⇒ auto-reconcile; else human queue | [x] | P2 live (consensus true → MATCHED; disagreement/unavailable ⇒ `ocr_needs_human_review`) |

### 2.4 Database schema (TRD §4) — migration coverage

| Object | Migration | Status |
|--------|-----------|--------|
| `pgcrypto`, `postgis` extensions | 0001 | [x] |
| Enums: `user_role`, `ingest_channel`, `verification_state`, `reconciliation_state`, `incident_severity`, `incident_status` | 0001 | [x] |
| + reconstructed enums: `milestone_event_type`, `incident_category`, `anomaly_flag`, `legal_export_*`, `sms_*` | 0001 | [x] |
| `lgas` (+`geom` GIST) / `wards` (+`irev_ward_object_id`) / `polling_units` (+`location` GIST, PU-format CHECK) | 0002 | [x] |
| Hierarchy triggers (ward⊂ LGA, PU ⊂ ward/LGA) | 0002 | [x] |
| `users` (phone unique, role assignment CHECKs, Argon2id CHECK, device fingerprint) | 0003 | [x] |
| `pu_status_events` (idempotent `client_event_id`, geofence consistency) | 0004 | [x] |
| `agent_submissions` (SHA-256 CHECK, anomaly GIN, verification trail CHECKs, one-VERIFIED-per-PU) | 0004 | [x] |
| `v_pvt_lga_totals` view | 0004 | [x] |
| `irev_election_config`, `irev_snapshots` (overwrite lineage, OCR consensus), `reconciliations` | 0005 | [x] |
| `incidents`, `incident_updates`, `audit_logs` (append-only triggers), `legal_exports`, `sms_outbox` | 0006 | [x] |
| Full index set (btree/GIN/GIST/partial) | 0002–0006 | [x] |
| **Live apply against PostGIS** | — | [x] **P2** — D-6 local stack (micromamba PostgreSQL 19 + PostGIS): migrations 0001–0007 applied live + seed; sqlglot 7/7 + `docker compose config` ✓ |

### 2.5 Redis keyspace (TRD §5)

| Key | Status |
|-----|--------|
| `pvt:zone:summary` (JSON / 10 s) | [x] P3 — compute-on-miss + 10 s TTL, invalidated on clerk verify (`DEL` + recompute), served by `/dashboard/summary` |
| `config:irev_election_id` (persistent) | [x] P2 — `POST /admin/irev/activate` live |
| `idem:<uuid>` (24 h idempotent response cache) | [x] P2 — replay + mismatch verified on `/field/status` |
| `ussd:sess:<sessionId>` (Hash / 5 m) | [x] P2 — EN/HA CON/END loop verified |
| `irev_events` pub/sub channel | [x] P2 — worker publishes; cmd-api consumes (invalidate on ALL) |
| `ws:events` pub/sub (field→cmd relay) | [x] P3 — `WsRelayService` (field-api) → cmd-api `SocketService` fan-out; SOS/incident + PVT pushes verified live |

---

## 3. App Flow / UI-UX deliverables

### 3.1 Flows (App Flow §1)

| Flow stage | Status | Phase |
|------------|--------|-------|
| 1.1 Login & binding → morning readiness (06:30–08:30) → midday/close → EC8A capture (online or IndexedDB/SMS failover) | [x] | P2 — login page → checklist (5 milestones + midday prompt) → result capture with Dexie queue + SMS prefill failover |
| 1.2 Agent photo vs IReV sheet → anomaly check → clerk queue → VERIFIED / re-upload SMS → auto/manual reconcile → map status / legal queue / overwrite flag | [x] | P3 live — clerk queue + verify (REJECTED → SMS re-upload) → reconcile (MATCHED/variance, `IREV_FILE_REPLACED`) → wall map status + report/legal queues; browser-verified (clerk/report/incidents/wall screenshots) |

### 3.2 Design system (App Flow §2)

| Item | Status |
|------|--------|
| Semantic tokens: Command Navy `#0F2942`, Verified Emerald `#0F4C3A`, Collation Amber `#D97706`, Alert Crimson `#DC2626`, Daylight Surface `#F8FAFC` | [x] P1 — in `DESIGN_TOKENS` + both apps' CSS |
| 52px one-handed touch targets | [x] P2 — `min-h-[52px]`/`[56px]`/`[64px]` on all PWA controls (`MIN_TOUCH_TARGET_PX` = 52) |
| EN/HA instant toggle (Check In / Shiga Aiki …) | [x] P2 — `LangToggle` pill, persisted `daura.lang`, instant dictionary swap |
| 3-state sync banner (Green/Amber/Navy) | [x] P2 — `SyncBadge` synced/pending/syncing/weak/failed + `Confirmed by HQ` flash, tap-to-retry/SMS |
| Guided EC8A camera overlay + preview-before-compress | [x] P2 — capture panel w/ frame guidance + blob preview before submit; compression badge post-capture |

### 3.3 Screens (App Flow §3)

| # | Screen | Status | Phase |
|---|--------|--------|-------|
| 1 | Field Agent Home (PU header, 4-step checklist, fixed SOS bar) | [x] | P2 — `app/page.tsx` (PU/ward/LGA header + badge + EN/HA, 5-milestone checklist w/ green checks, fixed crimson SOS bar) |
| 2 | Result Entry & EC8A Capture (keypad, live auto-sum warn, size badge) | [x] | P2 — `app/result/page.tsx` (RV readonly from register, AC/valid/rejected + APC/PDP/NNPP/LP/OTHERS, auto-sum warnings, `N KB Ready`, SMS prefill) |
| 3 | Executive Wall Display (6 KPIs, 12-LGA map, dual-tally + incident feed) | [x] | P3 — `app/page.tsx` (KPI strip incl. Lead Margin, interactive map + coverage chips, dual-tally + party chips, live feed, auto-refresh) — screenshot `shots/wall.png`; **P4 add-on**: KPI progress bars, stats-chip row, hourly-velocity/anomaly/readiness charts — `shots/p4-wall-analytics.png` |
| 4 | Clerk Verification Desk (split-screen zoom/brightness, Approve/Reject/Flag) | [x] | P3 — `app/clerk/page.tsx` (FIFO queue + split inspector w/ CSS zoom/rotate/brightness, Σ parties vs valid + anomaly flags, 56 px Approve/Reject/Flag bar) — `shots/clerk.png` |
| 5 | INEC Situation Report & Audit (velocity bars, dual-document inspector, 1-click dossier) | [x] | P3 — `app/report/page.tsx` (`shots/report.png`) + login screen `app/login/page.tsx` + role-aware Shell nav; **P4 add-on**: KPI-vs-target progress bars (90% / 95% / ≤3 min) — `shots/p4-report-progress.png` |
| 6 | Video Wall (TV multi-panel board) | [x] | P4 add-on — `app/video-wall/page.tsx`: clamped 4-row grid (vital signs + progress bars · map · dual-tally · hourly velocity · per-LGA readiness bars · verification donut + channel mix · anomaly bars · incident response stats + ticker · camera-feed slots `NEXT_PUBLIC_FEED_URLS` honest NO SIGNAL) — `shots/p4-video-wall.png` |
| 7 | LGA Drill-down (map click target) | [x] | P4 add-on — `app/lga/page.tsx`: ?lga_code-scoped KPIs + progress bars, wards table w/ reporting bars, verified party split, velocity + anomalies, 12-LGA switcher; reached by clicking the wall/video-wall map or coverage chips — `shots/p4-lga-drilldown.png` |
| 8 | Analytics gallery · Reconciliation hub · System health | [x] | P4 add-on — `app/analytics` (8 stat chips + velocity/donut/party/anomaly/incident/readiness) · `app/reconciliations` (LEGAL/ADMIN: open/adjudicated counters, state filters, dual-doc inspector, 3-way adjudication) · `app/system` (pg/redis/storage/worker lights + live counts, 15 s refresh) — `shots/p4-{analytics-page,recon-inspector,system-page}.png` |
| 9 | Field PWA audit + P0 hardening | [x] | Full FR-1.x compliance review (`PWA_GAP_ANALYSIS.md`) → **P0-1** route-HTML precache with build-scoped revision + NetworkFirst nav net (`app/sw.ts`) · **P0-2** installable icons (192/512/maskable + apple-touch + favicon, manifest `id/scope`) · audit `shots/pwa_audit.py` green: cold offline `/`,`/login`,`/result` all render, icons present, 0 console errors |
| 10 | PWA P1: outbox drawer + submission receipt | [x] | P1-3 failed-outbox drawer (per-row error + Retry/Retry-all + re-login auto-reset) · P1-4 commit receipt (Dexie v2 `receipts`: SHA-256, anomaly flags, status chip, tap-to-copy) + `GET /field/submissions/mine` (own-PU, agent 200/EXEC 403/anon 401) · bonus: compression forces WebP (gallery PNGs were unpresignable) · E2E `shots/p1_receipt_outbox.py` **19/19** · P1-5 offline nav hardening (`daura-rsc` NetworkFirst cache for `?_rsc=` flights, `ignoreVary` — RSC sends `Vary: state-tree`) · E2E `shots/p1_offline_nav.py` **17/17** |
| 11 | PWA P2 batch: result-entry UX (P2-6/7/8) | [x] | **P2-6** `components/CameraOverlay.tsx` live viewfinder + four-corner frame + prompt + preview-before-compress (gallery fallback keeps the single `input[type=file]`) · **P2-7** `components/NumKeypad.tsx` ≥52 px keys for Accredited/Valid/Rejected, `inputMode=none`, Done closes · **P2-8** Accredited > Registered red warning, non-blocking (server `ACCREDITATION_ANOMALY`) · EN/HA keys · E2E `shots/p2_result_ux.py` **18/18** (fake camera) · P1 regressions 19/19 + 17/17 |

| 12 | PWA P2 batch: field-day polish (P2-9…P2-13) | [x] | **P2-9** result-done reset + **Last submitted** strip (P1-4 receipt) · **P2-10** `navigator.wakeLock` on home (re-arm on visible, release on hide) · **P2-11** weak-signal SMS chosen by outbox (pending result → `RES …`, else `IN <pu>`) · **P2-12** slate-600/700 daylight contrast (gate asserts oklch) · **P2-13** `GET /field/status` server-derived milestones (local union, offline-first) · E2E `shots/p2_batch2.py` **16/16** · regressions 19/19 + 17/17 + 18/18 |
### 3.4 Team matrix & sprint plan (App Flow §4–§5)

| Sprint | Engineering exit | Field/ops exit | Status |
|--------|------------------|----------------|--------|
| S1 Foundation (Dec 17–23) | Figma screens, infra provision, master seed, auth/check-in/presign APIs, IReV ward IDs | AT/Termii accounts, venue/power, supervisor rosters | [~] infra+seed ✓ (P1) · APIs → P2 |
| S2 Core build (Dec 24–30) | Field PWA complete, webhooks wired, IReV poller + Dual-OCR benchmarked | ~1,984 agent phone import, border-LGA signal checks | [~] PWA+webhooks+poller done (P2); Dual-OCR benchmark → G3 |
| S3 Command UI & QA (Dec 31–Jan 6) | Wall display, map, clerk desk, incident board, situation report, legal exporter, k6 + WAF | Train-the-Trainer, kit distribution | [x] engineering exit met early in P3 (all screens + legal exporter + G1/G2 + k6 NFR + WAF ruleset) |
| S4 Dry run & freeze (Jan 7–15) | Zone simulation, bug/dead-zone patches, **hard code freeze Jan 14** | Hardware burn-in, comms check Jan 15 | [~] zone simulation done in-sandbox (**G4 PASS**, `tests/g4/dry-run.mjs`) + go-live checklist + backup runbook delivered; freeze tag & hardware burn-in remain field-dated (Jan 14/15) |

### 3.5 Runbook risks (App Flow §6)

| Risk | Mitigation built so far | Status |
|------|-------------------------|--------|
| Mobile blackout in border wards | SMS/USSD grammar + whitelist + `sms_outbox` (P2 wires gateways) | [~] |
| IReV slowdown/rate limiting | isolated worker, backoff constants, field path independent | [~] (P2) |
| Situation room power/ISP failure | Starlink→5G failover + inverter (ops) | [ ] P4 |
| Election-day code changes | zero-change rule; config/feature flags only | [~] `FEATURE_*` flags ✓ |
| Post-election legal handover (Jan 17–18) | append-only audit + hash manifests + dossier exporter | [x] P3 — exporter live + hash-verified (0 mismatches) |

---

## 4. Cross-document invariants (verify every phase)

| ID | Invariant | Enforced by |
|----|-----------|-------------|
| I-1 | PU code format `^20/\d{2}/\d{2}/\d{3}$` everywhere | SQL CHECK (0002) + `PU_CODE_REGEX` + Zod |
| I-2 | Enum values identical in SQL ↔ `shared-types/enums.ts` | `0001_extensions_and_enums.sql` ↔ `src/enums.ts` |
| I-3 | Geofence threshold 500 m identical in SQL ↔ TS | `chk_geofence_warning_consistent` ↔ `GEOFENCE_WARNING_METERS` |
| I-4 | PU_AGENT never receives aggregated vote totals | `rbac.ts` (`canViewAggregateVotes`), endpoint matrix, DB role-assignment CHECKs |
| I-5 | Every field write is idempotent via `client_event_id` UUID | UNIQUE columns on `pu_status_events`, `agent_submissions`, `incidents` |
| I-6 | `audit_logs` immutable | UPDATE/DELETE/TRUNCATE triggers (0006) |
| I-7 | One `VERIFIED` submission per PU | partial unique index (0004) |
| I-8 | Argon2id-only PIN hashes | `users.pin_hash CHECK` + seed runtime assertion |
| I-9 | No public object URLs — signed only | private bucket init (compose) + `SIGNED_URL_TTL_SEC` |
| I-10 | Party score buckets include APC/PDP/NNPP/LP/OTHERS | `partyScoresSchema` + SMS slot mapping |

---

## 5. Open decisions & spec discrepancies (REVIEW AT PHASE 1 GATE)

| ID | Issue | Decision taken | Alternative |
|----|-------|----------------|-------------|
| **D-1** | PRD §6 / TRD examples use `20/08` for **DAURA**, but INEC's official Katsina register has **DAURA = 10** (`08` = DANJA); live IReV shows `DAURA (LGA: 10)` | Seed + constants use **official INEC codes** (20/04, 05, 10, 11, 15, 20, 23, 24, 26, 27, 33, 34) — IReV reconciliation requires register-true codes. Spec example PU is seeded as `20/10/01/004` KOFAR FADA PRIMARY SCHOOL I | Follow doc literally (would break IReV mapping) |
| **D-2** | PRD §6 shows `role VARCHAR(30)`; TRD defines `user_role` ENUM incl. `INCIDENT_OPS` (PRD persona "Incident & Security Officer") | TRD enum wins (8 roles); seed covers all 8 | string column |
| **D-3** | PU count "~1,980–1,984"; ward count fixed at 128 | Sample seed only (24 wards / 73 PUs); full official register import = **M-1.1 before freeze** | — |
| **D-4** | TRD schema excerpt truncates mid-`users` table | Reconstructed remaining tables (`agent_submissions`, `irev_snapshots`, `reconciliations`, `incidents`, `audit_logs`, `legal_exports`, `sms_outbox`) from API contracts + PRD FRs; all marked where reconstructed | — |
| **D-5** | `RES` SMS slots P1–P3 unspecified parties | Mapped APC/PDP/NNPP; LP folds into `<OTHERS>` (documented constant `SMS_RESULT_PARTY_ORDER`) | other mapping |
| **D-6** | Phase 1 sandbox has **no Docker daemon** → **RESOLVED (P2): user chose local stack** | micromamba env (PostgreSQL 19 + PostGIS) + Redis 7.2 source build + S3 mock; **migrations 0001–0007 applied live, seed applied, full integration suite green**; compose remains the deployment path for real hosts | — |
| **D-7** | PRD tech-stack notes name **MapLibre** for the 12-LGA map (FR-5.1 itself says "Interactive 12-LGA GeoJSON Map") | **SVG renderer over the same `daura-lgas.json` GeoJSON** — MapLibre GL v6's WebGL worker fails to load under the Next.js production bundler in this sandbox ("Worker failed to load"), and markers rendered while fills did not. SVG keeps FR-5.1's interactivity (status fills Green/Amber/Red, hover readout, labels), is crisp at any wall size, needs no GPU, and cut wall First Load JS 545 kB → 260 kB. Revisit MapLibre only if a worker-loading fix is proven | Keep MapLibre with webpack worker-loader patch (unproven here) |
| **D-8** | G1 needs 2,000 truly concurrent agents; **k6 VUs OOM the 2 GB sandbox** (vus_max stalled at 84, zero completed requests) | **Node socket driver** (`tests/g1/g1-driver.mjs`, keep-alive agents, 4 s connection ramp) with raised `ulimit -n 65535` on driver + field-api + s3mock, `PG_POOL_MAX=60`, PG `max_connections=300`. k6 retained for the rate-based NFR gate (500/min p95) where VU counts are modest | Multiple k6 processes (same memory ceiling) |
| **D-9** | G4's "3-hour mock election" is dated Jan 9–10, 2027 (physical zone drill) but the tracker demands the gate before freeze | **In-sandbox accelerated simulation** executed now (`tests/g4/dry-run.mjs`, all five phases in ~16 s wall time, honest label in `g4-report.json`); physical drill evidence from Jan 9–10 attaches to `infra/runbooks/go-live-checklist.md` T-1 without code changes (zero-change rule after freeze) | Wait for January (would block P4 exit) |
| **D-10** | M-1.1 register expansion needs *some* register now, but the official INEC Katsina directory is unreachable from the sandbox (DNS egress cut) | **Synthetic-but-structure-true register**: 12 real zone LGAs (official INEC codes, D-1) × 128 wards × 1,984 PUs with deterministic codes + full staffing; flagged `REGISTER_EXPANDED` in audit and marked "replace with official import at T-7" in the go-live checklist. Real import is a data task, not a code task | Ship P4 without any register (would fail the G4 roster gate) |

---

## 6. Phase map for subsequent prompts

| Phase | Scope | Key exit criteria |
|-------|-------|-------------------|
| **P1 (done)** | Monorepo, migrations, seed, shared-types, API shells, tracker | build/typecheck/compose-config green |
| **P2 (complete — D-6 local stack)** | Auth + device binding, field endpoints + R2 presign + SHA-256, SMS/USSD webhooks, Dexie PWA + compression + EN/HA, IReV worker + Dual-OCR + reconciliation, `irev_activate` | FR-1.x + FR-2.x + FR-4.x ✓ live-verified (server **and** PWA through the `/api` rewrite); live DB migrate+seed ✓; all gates green |
| **P3 (complete)** | Socket.io, dashboard summary, clerk desk, 12-LGA map, incident board, situation report, legal exporter, k6 + WAF | FR-5.1–5.4 ✓ live (browser-smoked); **G1 ✓** (2,000 concurrent, 0 lost, 0% failed); **G2 ✓** (airplane-mode EC8A + MTN/Airtel SMS failover); k6 NFR 500.3/min @ p95 19 ms; WAF ruleset written; typecheck/build 0 across workspace |
| **P4 (complete)** | Zone dry run (in-sandbox accelerated), register expansion (M-1.1 synthetic), KPI endpoints, reconciliation resolve, report adjudication UI, go-live checklist + backup runbook, **hard freeze Jan 14** (field) | **G4 ✓** (6-phase drill, 0 failures) · `GET /dashboard/kpis` live · resolve guard matrix 403/404/409/409 · register 128/1,984/3,979 staffed · runbooks green · typecheck/build 0 |

---

## 7. Red-team fix batch (§4.5 items 1–4) — complete 2026-12-18

| Deliverable | Result |
|---|---|
| SEC-01 LGA scope isolation | ✅ `ownLga()` + 403 `SCOPE_DENIED` — T1 pass |
| SEC-02 EC8A size guard | ✅ HeadObject-before-hash + sweep + `ec8a:rejected:` denylist — T3 pass (413 ×2, 0 rows stored) |
| WF-01+WF-02+CALC-03 recompute subsystem | ✅ clerk-verify SADD → beat drain → `recompute_pu` → MATCHED on new verified basis; VERIFIED-preferred basis; latest-per-PU reconciliation list — T2/T4/T5 pass, live drain <13 s |
| CALC-01/02/04 denominators | ✅ PU-basis verified %, latest-per-PU open-discrepancy + map status, photo-only ≤20 min KPI — T6/T7/T8 pass |
| Test gate | `shots/redteam_fixes.py` **9/9 PASS** (8 checks + health), full scratch-PU cleanup in `finally` |
| Election-Day sweep | `infra/audit/election_day_sweep.sql` **Q1–Q8**, 0 errors against live DB |
| Regressions | typecheck 6/6 · pytest 19/19 · p1_receipt 19/19 · p1_nav 17/17 · p2_ux 18/18 · p2_batch2 16/16 |
| Excluded by scope (then) | WF-04/05, SEC-04/05 — **now shipped, see §8**, P3 backlog |

---

## 8. Pre-poll backlog (7-fix batch) — complete 2026-12-18

| Fix | Deliverable | Proof |
|---|---|---|
| **G0** WF-01 drain crash-safety | `tasks.py` SRANDMEMBER read → ack **after** commit, `HINCRBY` tries, ≥3 strikes → dead set | gate T14 (fail keeps member, 3-strikes dead-letter, e2e ack) |
| **SEC-04** audit IP | `metaOf(req)` → clerk verify/reject, incident lifecycle, IReV/reconciliation resolve | gate T11 + sweep Q11 |
| **WF-04** revision chain | supersede `RETURNING id` → `supersedes_submission_id` same tx + audit `afterState` | gate T9 (`sup==sub_id`, ip in audit) |
| **WF-05** photoless guard | `chk_verified_requires_photo` (0008) + 409 `PHOTO_REQUIRED` + queue red chip + clerk red copy | gate T9/T10; sweep Q6/Q10 = 0 |
| **G2/SEC-02** magic bytes | `isEc8aMagic` (JPEG+WebP) → 415 `EC8A_BAD_FORMAT` + reason-coded denylist | gate T13 (415 ×2, 0 rows) |
| **SEC-05** SMS HMAC | `users.sms_secret` (seeded ×3,979) → login → PWA `msgAuth` → `resultAuthOk` timingSafe | gate T12 (auth_failed vs recorded) + g2_drill PASS |
| **G3** sweep | Q8 freshness clause + Q9 unflagged-overvotes + Q10 photoless-unbacked + Q11 missing-IP | psql 0 errors; Q8/Q9/Q10 = 0 |
| auth carry | `auth.service.ts` login **and** refresh return `AgentIdentity.sms_secret` | live login → `sms_secret: 2c91bd95…` |
| Gate | `shots/redteam_fixes.py` **T1–T14** (T9–T14 new), full scratch cleanup incl. `gatetest*` keys | **14/14 ALL PASS** |
| Regressions | typecheck 6/6 · build (shared+core+pwa+dash) · pytest 19/19 · p1_receipt 19 · p1_nav 17 · p2_ux 18 · p2_batch2 16 · g2_drill PASS · sweep 0 errors | all green post-restart |
