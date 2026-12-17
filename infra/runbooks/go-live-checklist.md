# Daura Command — Go-Live Checklist (T-7 → Post-Election)

Owner: Principal Architect, Decidido Limited · Spec: PRD §9 release gates,
App Flow §4–§5 (S4 dry run & freeze), App Flow §6 runbook risks.
Every box must be checked before the corresponding deadline. **Hard code
freeze: 2027-01-14 23:59 WAT — after which only config/feature flags may change.**

Legend: `[x]` verified in sandbox · `[ ]` pending (field/ops action)

---

## T-7 · 2027-01-07 — Data, accounts, connectivity

- [ ] **M-1.1 real register import**: replace the synthetic zone register
      (`infra/seed/full_register.ts` — 12 LGAs / 128 wards / 1,984 PUs, every PU
      staffed) with INEC's official PU directory for Katsina North. Verify LGA
      codes against the INEC register (D-1: **Daura = 10**, not the PRD's `20/08`
      example). Re-run `pnpm --filter @daura/seed run register` (idempotent:
      ON CONFLICT DO NOTHING) and confirm the invariant block passes
      (wards=128, pus∈[1980,1984], cmds=12, sups=128).
- [ ] Roster import: supervisor/agent phone list matches `users.phone_e164`
      exactly (E.164, one phone per agent) — device binding rejects re-use.
- [ ] AfrisTalking (or Termii) shortcode + USSD code live; webhook basic-auth
      creds rotated (`AT_WEBHOOK_USERNAME`/`AT_WEBHOOK_PASSWORD`), webhook URL
      pointing at prod `:4001`, delivery confirmed with one test RES SMS.
- [ ] IReV polling: `IREV_API_BASE` + `IREV_ALLOWED_HOSTS` pointed at the real
      portal host (allowlist verified — docs host was hijacked Sep 2026),
      `IREV_POLL_INTERVAL_MIN` set (3–5 min KPI), `irev_activate` executed.
- [ ] DNS + TLS certificates issued; WAF host allowlist updated
      (`infra/waf/daura-waf-rules.conf`): auth 10/min/IP, writes 60/min,
      webhooks 30/min, reads 120/min, TLS 1.3 + HSTS, body ≤256 KB, geo-NG.
- [ ] Object store: private bucket `ec8a-private` (no public ACL), lifecycle
      rules, signed-URL TTL = `SIGNED_URL_TTL_SEC`; separate archive bucket for
      IReV snapshots (append-only).

## T-3 · 2027-01-11 — Hardware & kits

- [ ] Phone burn-in: 12 LGA + 128 ward devices provisioned, PWA installed,
      service worker registered, `device_fingerprint` captured on first login.
- [ ] Power: power banks charged, inverter/Starlink→5G failover tested at the
      situation room (App Flow §6 blackout risk).
- [ ] Dead-zone list confirmed per ward; each supervisor has the SMS fallback
      card (RES grammar: APC PDP NNPP, LP→OTHERS) printed.
- [ ] Field kits: tripods, printed PU codes, PIN cards (Argon2id-hashed at
      rest; TEST_PIN must **not** be used in prod seed).

## T-1 · 2027-01-13 — Rehearsal & freeze

- [ ] **Backup rehearsal**: run `infra/runbooks/backup.sh`, then restore the
      dump into a scratch database and row-count against source (the script
      exits non-zero if counts differ).
- [ ] Re-run the G4 drill on the frozen build:
      `node tests/g4/dry-run.mjs` → must print **G4 DRILL PASS** (6 phases,
      0 failures). Physical zone dry run evidence from Jan 9–10 attaches here.
- [ ] Re-run gates on freeze candidate: `pnpm typecheck` (6/6),
      `pnpm build` (5/5), `tests/g1/g1-driver.mjs`, `tests/g1/nfr-upload.js`,
      `shots/g2_drill.py`.
- [ ] **Restart every long-running server after any `pnpm build`** — field PWA
      `:3100`, dashboard `:3001`, core-api `:4001/:4002`. A build replaces
      `.next`/`dist` underneath a running process and silently breaks it
      (observed 2026-12-17: stale PWA server → static chunks 400 → React
      never hydrated → Sign-In dead with no console errors). Verify each
      service answers 200 **and** the PWA login hydrates after restart.
- [ ] **After any root `pnpm build` (even a FAILED one) verify
      `.next/BUILD_ID` exists for `field-pwa` and `command-dashboard`.**
      A turbo OOM/cancel kills sibling `next build`s mid-flight and leaves a
      partial `.next` (observed 2026-12-17: core-api typecheck OOM 137 →
      field-pwa + dashboard builds killed → BUILD_ID missing → all static
      chunks 400). Rebuild the victims standalone, then restart their
      servers (kill the pid-file process **and** the `:port` listener pid).
- [ ] **Code freeze**: tag the repo `freeze-2027-01-14`; CI/review blocks
      merges after the tag except `FEATURE_*`/env config (zero-change rule,
      App Flow §6).
- [ ] On-call roster + comms tree published (architect → LGA cmds → ward sups);
      break-glass: EXEC JWT + `geo-NG` WAF exception procedure documented.
- [ ] Monitoring: `/health` probes every 60 s (field `:4001`, cmd `:4002`),
      disk/DB-connections alerts, Redis AOF persistence on.

## T-0 · 2027-01-16 — Election Day run order (WAT)

| Time | Action | Evidence/owner |
|------|--------|----------------|
| 05:30 | Stack up: PG, Redis, S3, field-api, cmd-api, worker, PWA, dashboard; smoke `GET /health` ×2 | duty engineer |
| 06:30 | Ward sups confirm arrival; agents log in (device fingerprint enforced) | ward sup |
| 08:30 | **Morning readiness KPI** (`GET /dashboard/kpis` → `before_0830_pct`, target ≥90%); chase missing wards via SMS | situation room |
| 08:30–12:30 | Polling: check-ins, accreditation milestones, SOS channel open | field agents |
| 12:30 | Midday turnout KPI + incident board triage (`desk:incidents` room) | INCIDENT_OPS |
| 14:00+ | Counting: `COUNTING_STARTED` → EC8A upload ≤20 min (KPI ≥95%), SHA-256 at presign-commit | agents |
| 16:00+ | Clerk verification FIFO (dual-stage SUBMITTED→VERIFIED, anomaly auto-flags) | clerks |
| 18:00+ | IReV poll active; discrepancies → `irev:discrepancy` event → legal desk adjudicates (`PATCH …/resolve`, append-only audit) | LEGAL |
| 21:00 | Situation report KPIs + legal dossier export smoke | EXEC/LEGAL |
| 23:00 | End-of-day backup run (backup.sh), incident log hand-over | duty engineer |

- [ ] SMS failover verified live once during the day (send a real RES, confirm
      201 `result_recorded` + `sms_outbox` row).
- [ ] No deploys, no schema migrations, no dependency bumps after freeze tag.

## T+1..T+3 · Post-election

- [ ] Full `backup.sh` + offsite copy; legal dossier ZIP (hash manifest,
      0 mismatches) handed to counsel — App Flow §6 legal handover Jan 17–18.
- [ ] Audit export: `audit_logs` append-only proof (trigger + row counts).
- [ ] Incident/retrospective notes folded into tracker §3.5.

---

## Sandbox evidence already banked (Phase 4)

- G4 in-sandbox accelerated drill: `tests/g4/dry-run.mjs` → **G4 DRILL PASS**
  (128 check-ins, 12-LGA SOS lifecycle, 128 EC8A uploads incl. anomaly rows,
  clerk FIFO + double-verify 409, mock IReV discrepancy → legal resolve →
  409 on re-resolve); report `tests/g4/g4-report.json`.
- Register expansion: 128 wards / 1,984 PUs / 3,979 agents, audit
  `REGISTER_EXPANDED`, rerun-safe.
- KPI endpoint `GET /api/v1/dashboard/kpis` live (readiness, EC8A ≤20 min,
  clerk median), LGA_CMD scoped; resolve guard matrix verified
  (403/404/409/409).
- G1 8,000/8,000 0% lost · G2 offline drill · k6 NFR p95 19 ms · WAF ruleset.
