-- ============================================================================
-- Daura Command — 0006: incidents, append-only audit trail, legal exports,
-- SMS outbox.
-- Spec: PRD FR-3.3 (cryptographic evidence logging / Section 84),
-- FR-5.3 (incident lifecycle), FR-5.4 (legal dossier exporter),
-- FR-2.4 (confirmation & failover SMS), TRD §2.4.
--
-- SECURITY RULE #3: audit_logs is APPEND-ONLY — triggers reject UPDATE,
-- DELETE and TRUNCATE for every role (including table owner). Every state
-- change on evidence rows lands here with hashes, actors and timestamps.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Incident tickets (SOS feed) + lifecycle notes
-- ---------------------------------------------------------------------------
CREATE TABLE incidents (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_event_id     UUID UNIQUE,          -- idempotent SOS from flaky links
    category            incident_category NOT NULL,
    severity            incident_severity NOT NULL DEFAULT 'MEDIUM',
    status              incident_status NOT NULL DEFAULT 'OPEN',
    channel             ingest_channel NOT NULL DEFAULT 'PWA',
    reporter_user_id    UUID REFERENCES users(id),
    pu_code             VARCHAR(20) REFERENCES polling_units(pu_code),
    ward_id             INT REFERENCES wards(id),
    lga_id              INT REFERENCES lgas(id),
    description         TEXT NOT NULL,
    gps_lat             DOUBLE PRECISION
                            CHECK (gps_lat IS NULL OR (gps_lat >= -90 AND gps_lat <= 90)),
    gps_lng             DOUBLE PRECISION
                            CHECK (gps_lng IS NULL OR (gps_lng >= -180 AND gps_lng <= 180)),
    -- Optional voice note / photo objects in the private R2 bucket
    media_file_keys      JSONB NOT NULL DEFAULT '[]',
    assigned_to         UUID REFERENCES users(id),
    opened_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    dispatched_at       TIMESTAMPTZ,
    resolved_at         TIMESTAMPTZ,
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT chk_gps_pair
        CHECK ((gps_lat IS NULL) = (gps_lng IS NULL)),
    CONSTRAINT chk_incident_dispatched
        CHECK (status <> 'DISPATCHED' OR dispatched_at IS NOT NULL),
    CONSTRAINT chk_incident_resolved
        CHECK (status <> 'RESOLVED' OR resolved_at IS NOT NULL),
    CONSTRAINT chk_media_keys_array
        CHECK (jsonb_typeof(media_file_keys) = 'array')
);

CREATE INDEX idx_incidents_status_sev
    ON incidents (status, severity, opened_at DESC);
CREATE INDEX idx_incidents_lga ON incidents (lga_id, opened_at DESC);
CREATE INDEX idx_incidents_ward ON incidents (ward_id, opened_at DESC);
CREATE INDEX idx_incidents_pu ON incidents (pu_code, opened_at DESC);
CREATE INDEX idx_incidents_category ON incidents (category, opened_at DESC);
CREATE INDEX idx_incidents_assigned ON incidents (assigned_to)
    WHERE assigned_to IS NOT NULL;

CREATE TRIGGER trg_incidents_updated_at
    BEFORE UPDATE ON incidents
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- OPEN → DISPATCHED → RESOLVED transition log with escalation notes (FR-5.3)
CREATE TABLE incident_updates (
    id              BIGSERIAL PRIMARY KEY,
    incident_id     UUID NOT NULL REFERENCES incidents(id),
    from_status     incident_status,
    to_status       incident_status NOT NULL,
    note            TEXT,
    actor_user_id   UUID REFERENCES users(id),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_incident_updates_thread
    ON incident_updates (incident_id, created_at);

-- ---------------------------------------------------------------------------
-- APPEND-ONLY audit log (PRD FR-3.3 — Section 84 readiness)
-- Records file hash, uploader id, server UTC timestamp, client timestamp,
-- IP/network metadata and the clerk verification trail.
-- ---------------------------------------------------------------------------
CREATE TABLE audit_logs (
    id                  BIGSERIAL PRIMARY KEY,
    actor_user_id       UUID REFERENCES users(id),
    actor_role          user_role,
    -- Free-form actor for system actors: 'SYSTEM', 'IREV_WORKER', 'WEBHOOK'
    actor_label         VARCHAR(64),
    action              TEXT NOT NULL,
    entity_type         TEXT NOT NULL,
    entity_id           TEXT,
    file_sha256         CHAR(64)
                            CHECK (file_sha256 IS NULL OR file_sha256 ~ '^[0-9a-f]{64}$'),
    before_state        JSONB,
    after_state         JSONB,
    request_id          UUID,
    idempotency_key     UUID,
    ip_address          INET,
    user_agent          TEXT,
    client_timestamp    TIMESTAMPTZ,
    server_timestamp    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    metadata            JSONB
);

CREATE INDEX idx_audit_time ON audit_logs (server_timestamp DESC);
CREATE INDEX idx_audit_entity ON audit_logs (entity_type, entity_id);
CREATE INDEX idx_audit_actor ON audit_logs (actor_user_id)
    WHERE actor_user_id IS NOT NULL;
CREATE INDEX idx_audit_action ON audit_logs (action, server_timestamp DESC);
-- Section 84 hash-trail lookups
CREATE INDEX idx_audit_sha256 ON audit_logs (file_sha256)
    WHERE file_sha256 IS NOT NULL;
CREATE INDEX idx_audit_idempotency ON audit_logs (idempotency_key)
    WHERE idempotency_key IS NOT NULL;

-- Append-only enforcement: rejects mutations for EVERY role, including the
-- table owner (superusers can only bypass by disabling triggers explicitly,
-- which itself is detectable in the OS/postgres log).
CREATE OR REPLACE FUNCTION reject_audit_mutation() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION
        'audit_logs is append-only (Section 84 evidence integrity): % denied',
        TG_OP
        USING ERRCODE = '42501';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_audit_logs_append_only_update
    BEFORE UPDATE ON audit_logs
    FOR EACH ROW EXECUTE FUNCTION reject_audit_mutation();

CREATE TRIGGER trg_audit_logs_append_only_delete
    BEFORE DELETE ON audit_logs
    FOR EACH ROW EXECUTE FUNCTION reject_audit_mutation();

CREATE TRIGGER trg_audit_logs_append_only_truncate
    BEFORE TRUNCATE ON audit_logs
    FOR EACH STATEMENT EXECUTE FUNCTION reject_audit_mutation();

-- ---------------------------------------------------------------------------
-- Legal evidence dossier export jobs (PRD FR-5.4 / TRD §2.4)
-- ---------------------------------------------------------------------------
CREATE TABLE legal_exports (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    requested_by    UUID NOT NULL REFERENCES users(id),
    scope_type      legal_export_scope NOT NULL,
    scope_code      VARCHAR(15) NOT NULL,
    state           legal_export_state NOT NULL DEFAULT 'QUEUED',
    bull_job_id     VARCHAR(64),
    file_key        VARCHAR(512),
    manifest        JSONB,
    error           TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at    TIMESTAMPTZ,

    CONSTRAINT chk_export_scope_code
        CHECK (
            (scope_type = 'WARD'
                AND scope_code ~ '^20/[0-9]{2}/[0-9]{2}$')
            OR
            (scope_type = 'LGA'
                AND scope_code ~ '^20/[0-9]{2}$')
        ),
    CONSTRAINT chk_export_completed
        CHECK (
            state NOT IN ('READY', 'FAILED')
            OR completed_at IS NOT NULL
        )
);

CREATE INDEX idx_exports_state ON legal_exports (state, created_at DESC);
CREATE INDEX idx_exports_requester ON legal_exports (requested_by);

-- ---------------------------------------------------------------------------
-- Durable SMS outbox — Africa's Talking primary, Termii on 5xx (FR-2.4)
-- ---------------------------------------------------------------------------
CREATE TABLE sms_outbox (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    to_e164             VARCHAR(20) NOT NULL
                            CHECK (to_e164 ~ '^\+234[789][01][0-9]{8}$'),
    body                TEXT NOT NULL CHECK (length(body) <= 1610),
    provider            sms_provider NOT NULL DEFAULT 'AFRICASTALKING',
    status              sms_outbox_state NOT NULL DEFAULT 'QUEUED',
    attempts            INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    last_error          TEXT,
    related_entity_type TEXT,
    related_entity_id   TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    sent_at             TIMESTAMPTZ
);

CREATE INDEX idx_sms_outbox_pending ON sms_outbox (created_at)
    WHERE status = 'QUEUED';
CREATE INDEX idx_sms_outbox_recipient ON sms_outbox (to_e164, created_at DESC);
