/**
 * Daura Command — cross-cutting constants (thresholds, TTLs, Redis keyspace,
 * WebSocket rooms/events, design tokens).
 *
 * Values marked with a TRD/PRD citation are normative; changing them requires
 * updating the corresponding BUILD_TRACKER.md line.
 */

import { KATSINA_STATE_CODE } from './geo';

// ---------------------------------------------------------------------------
// Anomaly thresholds (PRD FR-3.1)
// ---------------------------------------------------------------------------

/** GPS distance beyond which a submission gets a soft geofence warning. */
export const GEOFENCE_WARNING_METERS = 500;

// ---------------------------------------------------------------------------
// Image compression targets (PRD FR-1.3)
// ---------------------------------------------------------------------------

export const EC8A_COMPRESSION_MIN_KB = 120;
export const EC8A_COMPRESSION_MAX_KB = 200;
export const EC8A_TARGET_WIDTH_PX = 1600;

// ---------------------------------------------------------------------------
// Security TTLs (TRD §1.1)
// ---------------------------------------------------------------------------

export const JWT_ACCESS_TTL_SEC = 900; // 15 minutes
export const JWT_REFRESH_TTL_SEC = 604800; // 7-day offline refresh (field PWA)
export const R2_PRESIGN_TTL_SEC = 300; // 5-minute presigned PUT (TRD §2.3)
export const SIGNED_URL_TTL_SEC = 900; // 15-minute presigned GET (TRD §1.1)
export const IDEMPOTENCY_TTL_SEC = 86400; // idem:<uuid> Redis TTL (TRD §5)

// ---------------------------------------------------------------------------
// Idempotency & rate limits (TRD §2 / §1.1)
// ---------------------------------------------------------------------------

/** Header name every Field PWA write must carry (TRD §2). */
export const IDEMPOTENCY_KEY_HEADER = 'Idempotency-Key';
export const RATE_LIMIT_WRITE_PER_MIN = 60; // Cloudflare WAF, write routes
export const RATE_LIMIT_AUTH_PER_MIN = 10; // Cloudflare WAF, auth routes

// ---------------------------------------------------------------------------
// Redis keyspace (TRD §5)
// ---------------------------------------------------------------------------

export const redisKeys = {
  pvtZoneSummary: () => 'pvt:zone:summary',
  configIrevElectionId: () => 'config:irev_election_id',
  idempotency: (uuid: string) => `idem:${uuid}`,
  ussdSession: (sessionId: string) => `ussd:sess:${sessionId}`,
  lgaTally: (lgaCode: string) => `pvt:lga:${lgaCode.replace('/', '-')}`,
  /** Dirty-set of PUs whose reconciliation must recompute (WF-01): core-api
   *  SADDs on verify/commit, irev-worker beat drains via SPOP. */
  irevRecompute: () => 'irev:recompute',
} as const;

/** Pub/Sub channel published by the Python IReV worker (TRD §3.3). */
export const IREV_EVENTS_CHANNEL = 'irev_events';

/**
 * Cross-process WebSocket relay (TRD §3.1): field-api publishes here when a
 * write on its side must reach Situation Room screens served by cmd-api
 * (e.g. a PWA/SMS SOS creating an incident). Payload:
 * `{ event: WsEventName, payload: unknown, scope?: { lga_code?, ward_code? } }`.
 */
export const WS_RELAY_CHANNEL = 'ws:events';

// ---------------------------------------------------------------------------
// WebSocket contract (TRD §3.1)
// ---------------------------------------------------------------------------

export const WS_EVENTS = {
  PVT_UPDATED: 'pvt:updated',
  INCIDENT_CREATED: 'incident:created',
  INCIDENT_UPDATED: 'incident:updated',
  IREV_DISCREPANCY: 'irev:discrepancy',
  /** TRD §2.4: legal export finished — download URL is ready. */
  EXPORT_READY: 'export:ready',
  /** PRD G4: reconciliation discrepancy adjudicated by Legal/Admin. */
  IREV_RESOLVED: 'irev:resolved',
} as const;
export type WsEventName = (typeof WS_EVENTS)[keyof typeof WS_EVENTS];

export const WS_ROOMS = {
  ZONE: 'zone:daura',
  DESK_INCIDENTS: 'desk:incidents',
  DESK_LEGAL: 'desk:legal',
} as const;

/**
 * Server-enforced socket room membership (TRD §3.1 + PRD §3 RBAC):
 * which roles may join which room on handshake. Incidents additionally
 * fan out to `lga:<code>` / `ward:<code>` rooms for scoped viewers.
 */
export const WS_ROOM_ROLES: Readonly<Record<string, readonly string[]>> = {
  [WS_ROOMS.ZONE]: ['EXEC', 'ADMIN', 'LEGAL'],
  [WS_ROOMS.DESK_INCIDENTS]: ['INCIDENT_OPS', 'ADMIN'],
  [WS_ROOMS.DESK_LEGAL]: ['LEGAL', 'ADMIN'],
};

// ---------------------------------------------------------------------------
// Operational windows (PRD §2 / App Flow §1)
// ---------------------------------------------------------------------------

/** Accreditation & voting window: 08:30–14:30 WAT (voters queued by 14:30). */
export const POLLING_OPENS_LOCAL = '08:30';
export const POLLING_CLOSES_LOCAL = '14:30';
/** Morning readiness check-in window starts 06:30 (App Flow §1.1). */
export const MORNING_READINESS_STARTS_LOCAL = '06:30';
/** Midday turnout estimate due at 12:00 (PRD FR-1.2). */
export const MIDDAY_TURNOUT_LOCAL = '12:00';
/** IReV polling cadence 60–120s with jitter (PRD FR-4.2). */
export const IREV_POLL_INTERVAL_MIN_SEC = 60;
export const IREV_POLL_INTERVAL_MAX_SEC = 120;

// ---------------------------------------------------------------------------
// Design tokens (App Flow §2.1 — semantic colour palette)
// ---------------------------------------------------------------------------

export const DESIGN_TOKENS = {
  commandNavy: '#0F2942',
  verifiedEmerald: '#0F4C3A',
  collationAmber: '#D97706',
  alertCrimson: '#DC2626',
  daylightSurface: '#F8FAFC',
  daylightText: '#0F172A',
} as const;

/** Minimum one-handed touch target height for field buttons (App Flow §2.2). */
export const MIN_TOUCH_TARGET_PX = 52;

// ---------------------------------------------------------------------------
// Misc
// ---------------------------------------------------------------------------

export const ZONE_ID = 'daura';
export const INEC_STATE_CODE = KATSINA_STATE_CODE;
/** Election Day per the PRD/TRD/App-Flow documents. */
export const ELECTION_DAY = '2027-01-16';
export const HARD_CODE_FREEZE = '2027-01-14';
