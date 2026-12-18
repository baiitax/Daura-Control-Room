/**
 * Daura Command — TypeScript response contracts (compile-time DTOs).
 *
 * These interfaces mirror the runtime Zod schemas in ./schemas.ts and the
 * payloads documented in TRD §2. Clients type against these; the services
 * validate with the schemas — keep both in lockstep (BUILD_TRACKER invariant).
 */

import type {
  AnomalyFlag,
  IngestChannel,
  IncidentCategory,
  IncidentSeverity,
  IncidentStatus,
  LegalExportScope,
  LegalExportState,
  MapStatusColor,
  MilestoneEventType,
  ReconciliationState,
  UserRole,
  VerificationState,
} from './enums';

/** Standard envelope every REST endpoint returns (TRD §2). */
export interface ApiEnvelope<T> {
  status: 'ok' | 'error';
  data: T;
  meta: { timestamp: string };
}

export interface ApiErrorPayload {
  code: string;
  message: string;
  details?: unknown;
}

// ---------------------------------------------------------------------------
// Auth (TRD §2.1)
// ---------------------------------------------------------------------------

export interface AssignedPu {
  pu_code: string;
  pu_name: string;
  ward_name: string;
  lga_name: string;
  registered_voters: number;
}

export interface AgentIdentity {
  id: string;
  full_name: string;
  role: UserRole;
  assigned_pu: AssignedPu;
  /** SEC-05: per-agent HMAC key (32 hex) for the RES SMS msgAuth suffix. */
  sms_secret?: string | null;
}

export interface AgentLoginResponse {
  access_token: string;
  refresh_token: string;
  agent: AgentIdentity;
}

/** Command-desk login (P3): no device binding, no PU — role-scoped session. */
export interface DeskIdentity {
  id: string;
  full_name: string;
  role: UserRole;
}

export interface DeskLoginResponse {
  access_token: string;
  refresh_token: string;
  user: DeskIdentity;
}

// ---------------------------------------------------------------------------
// Field writes (TRD §2.2 / §2.3)
// ---------------------------------------------------------------------------

export interface FieldStatusResponse {
  event_id: string;
  /** Null when no GPS was supplied (e.g. SMS check-ins). */
  geofence_distance_m: number | null;
  geofence_warning: boolean;
  server_timestamp: string;
}

export interface PresignResponse {
  upload_url: string;
  file_key: string;
  expires_in_sec: 300;
}

export interface ResultCommitResponse {
  submission_id: string;
  ec8a_sha256: string;
  anomaly_flags: AnomalyFlag[];
  verification_status: VerificationState;
}

/** POST /api/v1/field/sos — one-tap PWA incident alert (FR-1.5). */
export interface SosResponse {
  incident_id: string;
  status: 'OPEN';
  server_timestamp: string;
}

// ---------------------------------------------------------------------------
// Clerk verification queue (TRD §2.4)
// ---------------------------------------------------------------------------

export interface ClerkQueueItem {
  submission_id: string;
  pu_code: string;
  pu_name: string;
  ward_name: string;
  lga_name: string;
  agent_name: string;
  channel: IngestChannel;
  accredited_voters: number;
  valid_votes: number;
  rejected_votes: number;
  party_scores: Record<string, number>;
  anomaly_flags: AnomalyFlag[];
  /** Null for photoless (SMS/USSD) rows — WF-05. */
  ec8a_sha256: string | null;
  /** 15-minute presigned GET URL for visual inspection (TRD §2.4). */
  ec8a_url: string | null;
  /** WF-05: true when the row carries no EC8A photo (voice call-back chip). */
  photo_missing: boolean;
  client_timestamp: string | null;
  server_timestamp: string;
}

// ---------------------------------------------------------------------------
// Dashboard summary (TRD §2.4 / App Flow screen 3)
// ---------------------------------------------------------------------------

export interface LgaMapState {
  lga_code: string;
  lga_name: string;
  /** Green = full coverage / matched, Amber = pending, Red = discrepancy. */
  status: MapStatusColor;
  pUs_total: number;
  pUs_reporting: number;
  coverage_pct: number;
  /** PUs with an IReV snapshot — drives the FR-5.2 velocity bars. */
  irev_pus: number;
  irev_coverage_pct: number;
  pvt_verified_votes: number;
  irev_votes: number;
  variance: number;
}

export interface ZonePartyTally {
  party: string;
  votes: number;
}

export interface DashboardSummary {
  generated_at: string;
  zone: {
    pUs_total: number;
    pUs_reporting: number;
    agents_active: number;
    ec8a_verified: number;
    irev_synced: number;
    active_incidents: number;
    /** Top-two margin across verified PVT totals (lead display). */
    lead_margin: number;
  };
  party_tally: ZonePartyTally[];
  pvt_vs_irev: {
    pvt_total: number;
    irev_total: number;
    variance: number;
  };
  lgas: LgaMapState[];
  incidents: {
    open: number;
    dispatched: number;
    resolved: number;
    critical: number;
  };
}

// ---------------------------------------------------------------------------
// IReV reconciliation (TRD §2.4)
// ---------------------------------------------------------------------------

export interface ReconciliationDto {
  id: string;
  pu_code: string;
  ward_code: string;
  lga_code: string;
  state: ReconciliationState;
  agent_submission_id: string | null;
  irev_snapshot_id: string;
  /** Signed URLs valid for 15 minutes — never public (TRD §1.1). */
  agent_ec8a_url: string | null;
  irev_sheet_url: string;
  agent_sha256: string | null;
  irev_sha256: string;
  vote_variance: number | null;
  party_variance: Record<string, number> | null;
  is_overwrite: boolean;
  computed_at: string;
  /** PRD G4 adjudication — null while the discrepancy is still open. */
  resolved_at: string | null;
  resolution: { decision: string; notes: string | null } | null;
}

// ---------------------------------------------------------------------------
// Instrumented KPIs (PRD §1.3 — P4 endpoints)
// ---------------------------------------------------------------------------

export interface DashboardKpis {
  morning_readiness: {
    deployed: number;
    checked_in: number;
    before_0830: number;
    /** checked-in with GPS today ÷ deployed. */
    pct: number;
    /** checked-in with GPS at/before 08:30 ÷ deployed. */
    before_0830_pct: number;
  };
  ec8a_transmission: {
    /** PUs with COUNTING_STARTED + at least one EC8A. */
    total_counting_pus: number;
    within_20min: number;
    pct: number;
  };
  clerk_verification: {
    verified: number;
    /** Median minutes from submission receipt to clerk decision. */
    median_minutes: number | null;
  };
  generated_at: string;
}

// ---------------------------------------------------------------------------
// Zone analytics (situation-room charts, P4 review add-on)
// ---------------------------------------------------------------------------

export interface DashboardAnalytics {
  generated_at: string;
  submissions: {
    total: number;
    by_channel: { channel: string; count: number }[];
    /** Today's submissions bucketed by hour (server local HH24). */
    by_hour: { hour: string; pwa: number; sms: number; ussd: number; total: number }[];
    verification: { status: string; count: number }[];
    /** VERIFIED ÷ total submissions. */
    verified_pct: number;
    /** Submissions whose EC8A sits beyond the 500 m geofence. */
    geofence_warnings: number;
    /** Distinct PUs with ≥1 submission ÷ total PUs (reporting coverage). */
    reporting_pct: number;
  };
  anomalies: { flag: string; count: number }[];
  incidents: {
    by_category: { category: string; count: number }[];
    by_status: { status: string; count: number }[];
    open: number;
    critical_open: number;
    /** Median minutes opened→dispatched (dispatched rows only). */
    median_dispatch_min: number | null;
    /** Median minutes opened→resolved (resolved rows only). */
    median_resolve_min: number | null;
  };
  /** Morning readiness (GPS check-in ≤08:30) per LGA — progress bars. */
  readiness_by_lga: {
    lga_code: string;
    lga_name: string;
    deployed: number;
    checked_in: number;
    pct: number;
  }[];
  irev_coverage: { synced: number; total: number; pct: number };
  /** Verified PVT party split (same semantics as summary.party_tally). */
  party_tally: { party: string; votes: number }[];
  /**
   * Ward-level rollup — populated only when the request is LGA-scoped
   * (`?lga_code=`); zone-wide requests return [].
   */
  wards: {
    ward_code: string;
    ward_name: string;
    pus_total: number;
    pus_reporting: number;
    verified: number;
  }[];
}

// ---------------------------------------------------------------------------
// System health (situation-room /system page)
// ---------------------------------------------------------------------------

export interface DashboardSystem {
  generated_at: string;
  /** cmd-api process uptime in seconds. */
  uptime_s: number;
  checks: {
    postgres: { ok: boolean; latency_ms: number | null };
    redis: { ok: boolean; latency_ms: number | null };
    storage: { ok: boolean; latency_ms: number | null };
  };
  /**
   * Worker liveness: age of the newest `irev:heartbeat` key written by each
   * poll dispatch (ok ≤180 s), plus snapshot age for context.
   */
  irev_worker: {
    ok: boolean;
    last_poll_age_s: number | null;
    last_snapshot_age_s: number | null;
  };
  counts: {
    users: number;
    agents: number;
    polling_units: number;
    submissions_today: number;
    incidents_open: number;
    open_discrepancies: number;
    snapshots: number;
    audit_rows: number;
  };
}

// ---------------------------------------------------------------------------
// Incidents (PRD FR-5.3)
// ---------------------------------------------------------------------------

export interface IncidentDto {
  id: string;
  category: IncidentCategory;
  severity: IncidentSeverity;
  status: IncidentStatus;
  pu_code: string | null;
  ward_code: string | null;
  lga_code: string | null;
  reporter_name: string;
  channel: IngestChannel;
  description: string;
  gps_lat: number | null;
  gps_lng: number | null;
  media_keys: string[];
  /** 15-minute signed preview URLs (FR-5.3 media preview — never public). */
  media_urls: string[];
  assigned_to_name: string | null;
  /** For one-click SMS/WhatsApp escalation to the assigned commander (FR-5.3). */
  assigned_to_phone: string | null;
  opened_at: string;
  dispatched_at: string | null;
  resolved_at: string | null;
}

export interface IncidentUpdateItem {
  from_status: IncidentStatus | null;
  to_status: IncidentStatus;
  note: string | null;
  actor_name: string;
  created_at: string;
}

// ---------------------------------------------------------------------------
// Legal exports (PRD FR-5.4)
// ---------------------------------------------------------------------------

export interface LegalExportDto {
  id: string;
  scope_type: LegalExportScope;
  scope_code: string;
  state: LegalExportState;
  /** Time-limited signed URL once state === 'READY'. */
  download_url: string | null;
  manifest: {
    files: Array<{ key: string; sha256: string; bytes: number }>;
    generated_at: string;
  } | null;
  created_at: string;
  completed_at: string | null;
}
