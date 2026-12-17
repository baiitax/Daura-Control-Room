-- ============================================================================
-- Daura Command — 0001: extensions & custom enum types
-- Spec: TRD §4 (Production Database Schema) — PostgreSQL 16 + PostGIS 3.4.
-- Enum values must stay in sync with packages/shared-types/src/enums.ts
-- (tracked as invariant I-2 in BUILD_TRACKER.md).
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "postgis";

-- Personnel roles (TRD §4 user_role / PRD §3 RBAC table)
CREATE TYPE user_role AS ENUM (
    'PU_AGENT', 'WARD_SUP', 'LGA_CMD', 'CLERK', 'INCIDENT_OPS',
    'LEGAL', 'EXEC', 'ADMIN'
);

-- Ingest channel (TRD §4 ingest_channel)
CREATE TYPE ingest_channel AS ENUM ('PWA', 'SMS', 'USSD');

-- Dual-stage verification workflow (TRD §4 verification_state / PRD FR-3.2)
CREATE TYPE verification_state AS ENUM (
    'SUBMITTED', 'VERIFIED', 'REJECTED_UNCLEAR', 'FLAGGED_DISPUTE', 'SUPERSEDED'
);

-- Cross-source reconciliation (TRD §4 reconciliation_state / PRD FR-4.4)
CREATE TYPE reconciliation_state AS ENUM (
    'MATCHED', 'AGENT_AHEAD', 'IREV_AHEAD', 'DISCREPANCY_CRITICAL',
    'IREV_UNREADABLE', 'PENDING_OCR_REVIEW'
);

-- Incident board (TRD §4)
CREATE TYPE incident_severity AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL');
CREATE TYPE incident_status AS ENUM ('OPEN', 'DISPATCHED', 'RESOLVED');

-- Election-day milestones (PRD FR-1.2 / TRD §2.2)
CREATE TYPE milestone_event_type AS ENUM (
    'CHECK_IN', 'INEC_ARRIVED', 'VOTING_STARTED', 'TURNOUT_MIDDAY',
    'COUNTING_STARTED'
);

-- Incident categories (PRD FR-1.5 quick-report set + TRD system alerts)
CREATE TYPE incident_category AS ENUM (
    'BVAS_FAILURE', 'LATE_INEC_ARRIVAL', 'THUGGERY_DISRUPTION', 'VOTE_BUYING',
    'RESULT_TAMPERING', 'AGENT_INTIMIDATION', 'IREV_FILE_REPLACED',
    'SECURITY_ALERT'
);

-- Automatic anomaly flags (PRD FR-3.1)
CREATE TYPE anomaly_flag AS ENUM (
    'OVER_VOTING', 'ACCREDITATION_ANOMALY', 'GEOFENCE_DRIFT',
    'PARTY_SUM_MISMATCH', 'DUPLICATE_CLIENT_EVENT'
);

-- Legal evidence pack exports (PRD FR-5.4)
CREATE TYPE legal_export_scope AS ENUM ('WARD', 'LGA');
CREATE TYPE legal_export_state AS ENUM ('QUEUED', 'PROCESSING', 'READY', 'FAILED');

-- SMS outbox failover (PRD FR-2.4: Africa's Talking primary, Termii backup)
CREATE TYPE sms_provider AS ENUM ('AFRICASTALKING', 'TERMII');
CREATE TYPE sms_outbox_state AS ENUM ('QUEUED', 'SENT', 'FAILED');

-- Generic updated_at maintenance trigger
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
