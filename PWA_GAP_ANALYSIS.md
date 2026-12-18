# Daura Command — Field Agent PWA Audit: Gaps & Upgrade Plan

**Date:** 2026-12-17 · **Scope:** `apps/field-pwa` (all 15 source files) vs PRD Module 1 (FR-1.x),
App Flow §1.1/§2.2/§3 screens 1–2, TRD §1/§2.2–2.3. **Method:** full source review + contract
check against `shared-types` schemas + live browser audit (`shots/pwa_audit.py`, EXEC-era seed
agent `+2348031234567`) + SW precache inspection.

---

## 1. What already complies (verified — do not rebuild)

| Requirement | Status | Evidence |
|---|---|---|
| FR-1.1 phone + 6-digit PIN + device binding | ✅ | `lib/session.ts` — canvas+UA+screen SHA-256 fp, cached in `daura.fp`; server binds `device_fingerprint` |
| TRD "15-min access + **7-day offline TTL** refresh" | ✅ | `JWT_ACCESS_TTL_SEC=900`, `JWT_REFRESH_TTL_SEC=604800` (7 d) |
| FR-1.2 one-tap milestones + auto GPS | ✅ | Home checklist: Check-In → INEC Arrived → Voting Started → Midday (estimate modal) → Counting Started; flat `gps_lat/lng`, 8 s timeout |
| FR-1.3 structured tally + live auto-sum | ✅ | Result form: Valid+Rejected>Accredited blocks submit; party-sum≠valid warns; registered-voters read-only card |
| FR-1.3 compression ≤200 KB | ✅ | `lib/compress.ts` hard ceiling `200*1024`, quality walk, **fails loudly** if it can't hit target; badge shows "148 KB Ready" |
| FR-1.4 Dexie outbox + exponential backoff | ✅ | `lib/sync.ts`: 2 s·2^n capped 5 min ±1 s jitter; oldest-first drain; 15 s safety sweep + online/visibility kicks |
| FR-1.4 badge states (Saved → Syncing → Confirmed by HQ) | ✅ | 5 modes incl. spec's three + Weak (Navy, tap→SMS `IN <pu>`) + Failed (Crimson) |
| FR-1.5 SOS: 6 categories + note ≤160 + photo + voice | ✅ | `SosDrawer`: BVAS/Late INEC/Thuggery/Vote Buying/Tampering/Intimidation; MediaRecorder ≤15 s `audio/webm`; silent enqueue |
| FR-1.6 instant EN/HA toggle | ✅ | Typed dictionary (compile-time key parity), persistent top-right pill |
| Idempotency invariant I-5 | ✅ | `client_event_id` UUID = `Idempotency-Key` on all three writes; SOS body carries it; result header-authoritative (matches server) |
| API contract fit | ✅ | Schemas checked: `purpose: ec8a\|sos_media`, `turnout_estimate` required for `TURNOUT_MIDDAY`, flat gps, mime enums — PWA payloads validate |
| Offline data path (G2) | ✅ | Offline writes → outbox → reconnect drain proven in G2 (fp-rebind, SW controller, SMS webhook 201) |
| Runtime health (today) | ✅ | After server restart: **0 console errors**, SW active+controlling, badge "Online — Synced", 6 checklist rows, 8 inputs |

---

## 2. P0 — will break Election Day

> **STATUS 2026-12-17 (evening): BOTH P0s FIXED AND VERIFIED.**
> P0-1: `app/sw.ts` now precaches `/`, `/login`, `/result` with a revision
> derived from the build manifest (HTML always matches the chunks of the same
> build) + a NetworkFirst navigation safety net; `navigationPreload` off (it
> fired a wasted parallel request per navigation). P0-2: emerald/white check
> icons generated (`public/icons/icon-{192,512,512-maskable}.png`,
> `app/icon.png`, `app/apple-icon.png`), manifest `icons` + `id`/`scope`
> populated, `appleWebApp` metadata added.
> **Evidence** (`shots/pwa_audit.py`, exit 0): precache contains
> `['/result','/login','/', …icons]` under one build tag; **cold offline
> navigation renders the correct page for all three routes**; manifest icons
> present → `beforeinstallprompt_likely: true`; 0 console errors.

### P0-1 · Cold offline start fails (no HTML in the service-worker precache)
**Evidence:** `sw.js` precache manifest = **21 entries, all `_next/static` + `manifest.webmanifest`
— zero route HTML. Live test: SW installed & controlling, then offline `goto /login` →
`net::ERR_INTERNET_DISCONNECTED`. Next's client router also fails offline on a deep route
(`Failed to fetch RSC payload … Falling back to browser navigation` → needs HTML → fails).

**Impact:** The app only survives offline *within an already-open tab* (router cache + cached
chunks). The moment Android kills the tab — routine on 2 GB budget phones — the agent taps the
home-screen icon in a dead zone and gets a browser error instead of the checklist. This is the
single most likely Election-Day field failure.

**Fix:** precache the route HTML at SW install:
```ts
// app/sw.ts or withSerwistInit config
additionalPrecacheEntries: ['/', '/login', '/result'],
```
This also repairs the RSC fallback path (browser navigation is served from precache).
Verify with `shots/pwa_audit.py` → `offline_cold_nav.ok === true`.

### P0-2 · Not installable — `manifest.icons: []`
**Evidence:** live manifest has an empty icon array; no `apple-touch-icon`/favicon either.

**Impact:** Chrome/Android refuses `beforeinstallprompt` without ≥192 px + 512 px icons →
agents cannot "Add to Home screen" as an app, no splash, no tile. A PWA that isn't installable
is just a bookmark.

**Fix:** generate 192 / 512 / 512-maskable PNGs (+ 180 px apple-touch + 32 px favicon) from the
Daura emerald/navy mark, reference in `manifest.webmanifest` + `metadata.icons` in `layout.tsx`.

---

## 3. P1 — evidence & feedback gaps

> **STATUS 2026-12-17 (night): BOTH P1s FIXED AND VERIFIED — `shots/p1_receipt_outbox.py`
> 19/19 PASS.** (P1-5 also done — see its status block below;
> `shots/p1_offline_nav.py` 17/17.)
> **P1-3**: red badge now opens `components/OutboxDrawer.tsx` (kind · time · server
> error per row, per-row Retry + Retry-all → `failed→pending` with fresh backoff);
> fresh login auto-resets parked rows (`noteReauthenticated()` — a new session
> removes the expired-token cause). Snapshot gained `failedItems[]`.
> **P1-4**: commit response is persisted as a Dexie `receipts` row (v2 schema —
> submission_id, SHA-256, anomaly flags, verification state, figures) before the
> outbox row is deleted; home shows the receipt card (tap-to-copy hash, status
> chip, flag chips) refreshed on mount / sync-confirmation / 45 s; new backend
> `GET /api/v1/field/submissions/mine` (own `pu_code`, `field:submit_result` —
> agent 200, EXEC 403, anon 401) feeds the clerk-state loop.
> **Bonus fix**: `compress.ts` now forces `fileType: 'image/webp'` — a gallery
> PNG previously survived compression as `image/png` and the presign enum
> rejected it (400 → permanently parked row).
> **Known nit (P2, server):** `JwtAuthGuard` only checks the `role` claim is
> truthy — a hand-minted token with an unknown role reaches `can()` →
> `ROLE_CAPABILITIES[role].includes` → 500 instead of 401. Tokens are
> server-signed (HS256, login-issued) so this is not exploitable; harden by
> validating `role` against `USER_ROLES` in the guard. No client impact.

### P1-3 · Failed outbox items are a dead end
**Evidence:** `processOutbox()` selects `state='pending'` only. Rows parked as `failed`
(server 4xx: expired 7-day refresh after a long dead zone, validation, revoked device) are
counted in the red badge, but tapping the badge re-drains *pending* only. There is **no UI
anywhere that lists, explains, or retries failed items**.

**Impact:** Completed EC8A evidence can sit permanently on the device with no path back —
exactly the "missing or disorganized Form EC8A evidence" the PRD exists to prevent.

**Fix:** (a) outbox drawer from the badge — per-item kind / time / `lastError`; (b) "Retry"
resets `failed → pending`; (c) on successful re-login, auto-reset all `failed` rows (a fresh
session means the cause — expired token — is gone). No backend change.

### P1-4 · Server feedback is thrown away — no receipt, no anomaly visibility
**Evidence:** `execute()` discards the `POST /field/results` response
(`{submission_id, ec8a_sha256, anomaly_flags, verification_status}`). Home shows only a local
`daura.result.done=1` flag.

**Impact:** Agent never learns the HQ actually stored the tally, never sees
`GEOFENCE_DRIFT`/`OVER_VOTING` flags (PRD: evidence is stored *and* flagged — the human should
be told), and can't answer "did my result land?" when a supervisor asks.

**Fix (client-only):** persist the commit response on the outbox row before deleting it →
receipt card on home: `✓ Submitted 14:03 · SHA-256 …f3a2 · flagged: GEOFENCE_DRIFT`.
**Fix (small backend):** `GET /api/v1/field/submissions/mine` (own `pu_code` only, RBAC-checked)
to surface the clerk's `VERIFIED / REJECTED_UNCLEAR` state — closes the PRD's "Confirmed by HQ"
loop beyond mere delivery.

### P1-5 · Offline navigation is brittle beyond the home route
> **STATUS 2026-12-17 (night): FIXED & VERIFIED — `shots/p1_offline_nav.py` 17/17 PASS.**
> `app/sw.ts` now runtime-caches App Router flight payloads (`?_rsc=` GETs /
> `RSC: 1`) in a `daura-rsc` NetworkFirst cache (`networkTimeoutSeconds: 4`,
> **`matchOptions: {ignoreVary: true}`** — RSC responses carry
> `Vary: rsc, next-router-state-tree, …`, which would otherwise make most
> back/forward cache lookups miss the warmed entry). `_rsc` values are stable
> per route within a build (measured), so URL-keyed caching is safe.
> **Before:** an offline client nav failed its flight fetch and Next fell back
> to a full document navigation — works only while every route is precached,
> and it discards all client state (form inputs, scroll, router cache).
> **Evidence:** with the server killed AND the context offline, a forward
> client nav serves the flight from the SW cache (200, `fromServiceWorker`),
> keeps `window.__spa` state, and issues **zero document requests**; offline
> back after a reload lands through the SW document fallback (P0 contract);
> `daura-rsc` holds both warmed flights; online recovery `/mine` 200; zero
> page errors. The gate stops/starts the PWA itself.

---

## 4. P2 — spec'd UX that isn't there yet

> **STATUS 2026-12-17 (night): P2-6, P2-7, P2-8 FIXED & VERIFIED — `shots/p2_result_ux.py`
> 18/18 PASS** (Chromium fake camera; P1 gates re-run green: 19/19 + 17/17; typecheck 6/6).
> **P2-6**: `components/CameraOverlay.tsx` — live `getUserMedia` viewfinder with the
> four-corner alignment frame + the spec prompt ("Place all four corners of Form EC8A
> inside the box"), explicit preview step BEFORE compression, then the existing ≤200 KB
> chip; camera denied/unavailable → message + auto-open of the gallery input (still the
> ONLY `input[type=file]` in the DOM — the p1 gate depends on it).
> **P2-7**: `components/NumKeypad.tsx` — ≥52 px keys for Accredited/Valid/Rejected with
> `inputMode="none"` (OEM soft keyboard suppressed), party scores keep native inputs,
> panel header shows the figure being edited, Done closes.
> **P2-8**: third live warning **Accredited > Registered** (red, `aria-live`) — deliberately
> NON-blocking: the server flags `ACCREDITATION_ANOMALY` at ingestion and the clerk
> adjudicates (a stale register must not stop an election-day submission).
> Screenshots: `shots/p2-{keypad-full,warning,camera}.png`.

> **STATUS 2026-12-17 (late night): P2-9 … P2-13 ALL FIXED & VERIFIED — `shots/p2_batch2.py`
> 16/16 PASS** (regressions green: P1-3/4 19/19, P1-5 17/17, P2-6/7/8 18/18; typecheck 6/6).
> **P2-9**: opening the result form clears `daura.result.done` (fresh entry session) and
> renders the **Last submitted** strip from the P1-4 receipt (figures · time); the home
> checklist flips back to "Awaiting upload" while the new submission sits in the outbox.
> **P2-10**: `navigator.wakeLock` requested while the home screen has a session (re-armed
> on `visibilitychange` → visible, released on hide/unmount); headless denies it
> (`NotAllowedError` → `data-wake-lock="denied"`), real devices hold the screen awake.
> **P2-11**: the weak-signal tap reads the outbox — a pending `result` row pre-fills the
> RES body from its own figures (`RES <acc> <p1 p2 p3> <lp+others> <rej>`), otherwise the
> classic `IN <pu>`; observable at `document.documentElement.dataset.weakSms`.
> **P2-12**: secondary labels bumped to slate-600/700 (the gate asserts Tailwind v4's
> oklch values on home + result); only the pending `○` dot stays lighter on purpose.
> **P2-13**: `GET /api/v1/field/status` (capability `field:check_in`) returns one earliest
> row per `pu_status_event_type`; the checklist unions server rows with local ticks —
> local preferred, so offline and device-rebind both keep working.
> Screenshots: `shots/p2-{daylight-home,last-submitted}.png`.

| # | Gap (spec source) | Upgrade |
|---|---|---|
| P2-6 | **Guided camera overlay is text-only** — App Flow §2.2 wants a rectangular alignment frame in the viewfinder + preview step | Draw the four-corner frame over a `getUserMedia` preview (or at minimum over the captured preview), prompt already exists |
| P2-7 | **"Large numeric keypad inputs"** (App Flow §3 screen 2) — native `type=number` is small and varies by OEM | Custom 52 px+ keypad component for Accredited/Valid/Rejected (party fields can stay native) |
| P2-8 | Client never warns **Accredited > Registered** (server flags `ACCREDITATION_ANOMALY`) | Add the third live check beside the two existing ones |
| P2-9 | `daura.result.done` never resets; no "what I last submitted" view | Reset on new submission; show last receipt (ties into P1-4) |
| P2-10 | No screen wake lock during the operational day | `navigator.wakeLock` request on home while session valid; release on hide |
| P2-11 | Weak-signal tap always sends `IN <pu_code>` even when the pending item is a result | Choose SMS by outbox contents: pending `result` → prefill `RES …`, else `IN` |
| P2-12 | Secondary labels `text-slate-500` on white ≈ 4.8:1 — thin for direct sunlight (Daylight mode spec: dark slate `#0F172A`) | Bump secondary text to `slate-600/700`; consider a high-contrast daylight theme toggle |
| P2-13 | Milestone completion lives only in `localStorage` (resets on device rebind, invisible to supervisors) | Derive display from server `pu_status_events` on connect (local remains source while offline) |

---

## 5. P3 — platform roadmap (tracked, not urgent)

- **P3-14 · Android APK** — PRD title promises "PWA **+ Direct Android APK**"; TRD marks Capacitor
  optional. Needed for sideload to agents without Play/install prompts.
- **P3-15 · Background Sync** — today queued items drain only while the app is open (15 s sweep /
  reconnect / visibility). SW `sync` event could drain after the tab closes, but requires moving
  session tokens from `localStorage` (SW can't read it) into IndexedDB + a shared drain module.
- **P3-16 · Install & update UX** — `beforeinstallprompt` banner, "new version ready" toast
  (Serwist already `skipWaiting`+`clientsClaim`, just no UI).

---

## 6. Operational finding (found & fixed during this audit)

**Stale-server hydration blackout:** `next start` on :3100 had been up since ~09:00 while root
`pnpm build` replaced `.next` at 14:12 → two referenced chunks returned **400** → React never
hydrated → Sign-In button permanently disabled with **zero page errors** (silent failure; the
login screen looked fine). Fixed by restarting the server; audit now shows 0 console errors.

**Runbook rule:** after *any* root build, restart every long-running `next start` /
`nest start` consumer (field-pwa :3100, dashboard :3001, PWA-preview services) — same class as
the earlier dashboard EADDRINUSE incident. Add to `infra/runbooks/go-live-checklist.md`.

---

## 7. Recommended sequence

1. ~~**P0-1 + P0-2**~~ ✅ done 2026-12-17 — audit green (see §2 status block).
2. ~~**P1-3 + P1-4 client half**~~ ✅ done 2026-12-17 (19/19 E2E).
3. ~~**P1-4 server half**~~ ✅ done 2026-12-17 (`GET /field/submissions/mine`, RBAC 200/403/401).
4. ~~**P1-5 offline nav hardening**~~ ✅ done 2026-12-17 (`daura-rsc` flight cache, 17/17 E2E).
5. ~~**P2 batch (6, 7, 8 — highest field value)**~~ ✅ done 2026-12-17 (`shots/p2_result_ux.py` 18/18); P2-9…P2-13 remain as capacity allows.
6. ~~**P2-9 … P2-13 (field-day polish)**~~ ✅ done 2026-12-17 (`shots/p2_batch2.py` 16/16).
6. P3 items on the roadmap; add the restart rule to the go-live checklist now.

**Audit artifacts:** `shots/pwa_audit.py` (re-runnable), `shots/pwa-audit-{login,home,result,offline}.png`,
`shots/p1_receipt_outbox.py` (P1-3/4), `shots/p1_offline_nav.py` (P1-5).
