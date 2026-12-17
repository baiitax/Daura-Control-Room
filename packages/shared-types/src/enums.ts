/**
 * Daura Command — canonical enumerations.
 *
 * These mirror the custom enum types in the TRD §4 PostgreSQL DDL exactly
 * (`user_role`, `ingest_channel`, `verification_state`, `reconciliation_state`,
 * `incident_severity`, `incident_status`) plus the milestone/anomaly/incident
 * vocabularies defined in PRD §3–§4. Keep this file and the SQL migrations in
 * `infra/migrations/0001_extensions_and_enums.sql` byte-for-byte in sync —
 * BUILD_TRACKER.md tracks that invariant.
 */

// ---------------------------------------------------------------------------
// RBAC (TRD §4: user_role)
// ---------------------------------------------------------------------------

export const USER_ROLES = [
  'PU_AGENT',
  'WARD_SUP',
  'LGA_CMD',
  'CLERK',
  'INCIDENT_OPS',
  'LEGAL',
  'EXEC',
  'ADMIN',
] as const;
export type UserRole = (typeof USER_ROLES)[number];

// PRD §3 role descriptions, kept as documentation constants.
export const ROLE_LABELS: Record<UserRole, string> = {
  PU_AGENT: 'Polling Unit Agent',
  WARD_SUP: 'Ward Supervisor',
  LGA_CMD: 'LGA Commander',
  CLERK: 'Verification Desk Clerk',
  INCIDENT_OPS: 'Incident & Security Officer',
  LEGAL: 'Legal & Audit Officer',
  EXEC: 'Executive / Candidate',
  ADMIN: 'Super Admin (Decidido)',
};

// ---------------------------------------------------------------------------
// Ingest channel (TRD §4: ingest_channel)
// ---------------------------------------------------------------------------

export const INGEST_CHANNELS = ['PWA', 'SMS', 'USSD'] as const;
export type IngestChannel = (typeof INGEST_CHANNELS)[number];

// ---------------------------------------------------------------------------
// Verification workflow (TRD §4: verification_state / PRD FR-3.2)
// ---------------------------------------------------------------------------

export const VERIFICATION_STATES = [
  'SUBMITTED',
  'VERIFIED',
  'REJECTED_UNCLEAR',
  'FLAGGED_DISPUTE',
  'SUPERSEDED',
] as const;
export type VerificationState = (typeof VERIFICATION_STATES)[number];

/** Decisions a desk clerk may issue (PRD FR-3.2, TRD §2.4). */
export const CLERK_DECISIONS = [
  'VERIFIED',
  'REJECTED_UNCLEAR',
  'FLAGGED_DISPUTE',
] as const;
export type ClerkDecision = (typeof CLERK_DECISIONS)[number];

// ---------------------------------------------------------------------------
// Cross-source reconciliation (TRD §4: reconciliation_state / PRD FR-4.4)
// ---------------------------------------------------------------------------

export const RECONCILIATION_STATES = [
  'MATCHED',
  'AGENT_AHEAD',
  'IREV_AHEAD',
  'DISCREPANCY_CRITICAL',
  'IREV_UNREADABLE',
  'PENDING_OCR_REVIEW',
] as const;
export type ReconciliationState = (typeof RECONCILIATION_STATES)[number];

// ---------------------------------------------------------------------------
// Incidents (TRD §4: incident_severity / incident_status)
// ---------------------------------------------------------------------------

export const INCIDENT_SEVERITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;
export type IncidentSeverity = (typeof INCIDENT_SEVERITIES)[number];

export const INCIDENT_STATUSES = ['OPEN', 'DISPATCHED', 'RESOLVED'] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];

/** PRD FR-1.5 quick-report categories + TRD-specified system alerts. */
export const INCIDENT_CATEGORIES = [
  'BVAS_FAILURE',
  'LATE_INEC_ARRIVAL',
  'THUGGERY_DISRUPTION',
  'VOTE_BUYING',
  'RESULT_TAMPERING',
  'AGENT_INTIMIDATION',
  'IREV_FILE_REPLACED',
  'SECURITY_ALERT',
] as const;
export type IncidentCategory = (typeof INCIDENT_CATEGORIES)[number];

// ---------------------------------------------------------------------------
// Election-day milestones (PRD FR-1.2 / TRD §2.2)
// ---------------------------------------------------------------------------

export const MILESTONE_EVENT_TYPES = [
  'CHECK_IN',
  'INEC_ARRIVED',
  'VOTING_STARTED',
  'TURNOUT_MIDDAY',
  'COUNTING_STARTED',
] as const;
export type MilestoneEventType = (typeof MILESTONE_EVENT_TYPES)[number];

// ---------------------------------------------------------------------------
// Anomaly flags (PRD FR-3.1) — written to agent_submissions.anomaly_flags
// ---------------------------------------------------------------------------

export const ANOMALY_FLAGS = [
  'OVER_VOTING',
  'ACCREDITATION_ANOMALY',
  'GEOFENCE_DRIFT',
  'PARTY_SUM_MISMATCH',
  'DUPLICATE_CLIENT_EVENT',
] as const;
export type AnomalyFlag = (typeof ANOMALY_FLAGS)[number];

// ---------------------------------------------------------------------------
// Legal evidence exports (PRD FR-5.4)
// ---------------------------------------------------------------------------

export const LEGAL_EXPORT_SCOPES = ['WARD', 'LGA'] as const;
export type LegalExportScope = (typeof LEGAL_EXPORT_SCOPES)[number];

export const LEGAL_EXPORT_STATES = [
  'QUEUED',
  'PROCESSING',
  'READY',
  'FAILED',
] as const;
export type LegalExportState = (typeof LEGAL_EXPORT_STATES)[number];

// ---------------------------------------------------------------------------
// SMS outbox (FR-2.4 confirmation / re-upload messaging)
// ---------------------------------------------------------------------------

export const SMS_PROVIDERS = ['AFRICASTALKING', 'TERMII'] as const;
export type SmsProvider = (typeof SMS_PROVIDERS)[number];

export const SMS_OUTBOX_STATES = ['QUEUED', 'SENT', 'FAILED'] as const;
export type SmsOutboxState = (typeof SMS_OUTBOX_STATES)[number];

// ---------------------------------------------------------------------------
// Map status colours for the 12-LGA GeoJSON dashboard (App Flow §5.1)
// ---------------------------------------------------------------------------

export const MAP_STATUS_COLORS = ['GREEN', 'AMBER', 'RED'] as const;
export type MapStatusColor = (typeof MAP_STATUS_COLORS)[number];
