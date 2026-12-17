-- ============================================================================
-- Daura Command — 0004: field operations (milestones & result submissions)
-- Spec: TRD §2.2/§2.3 + PRD FR-1.2/FR-1.3/FR-3.1/FR-3.2/FR-3.3.
--
-- Idempotency (security rule #2): every write carries a client_event_id UUID
-- with a UNIQUE constraint so 2G/3G retries never duplicate rows.
-- Evidence integrity (rule #3): ec8a_sha256 is format-pinned; over-voting can
-- only be stored when explicitly flagged (evidence is never dropped, but it is
-- never silently unflagged either).
-- ============================================================================

CREATE TABLE pu_status_events (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_event_id       UUID NOT NULL UNIQUE,
    pu_code               VARCHAR(20) NOT NULL REFERENCES polling_units(pu_code),
    user_id               UUID NOT NULL REFERENCES users(id),
    event_type            milestone_event_type NOT NULL,
    channel               ingest_channel NOT NULL DEFAULT 'PWA',
    turnout_estimate      INT CHECK (turnout_estimate IS NULL OR turnout_estimate >= 0),
    gps_lat               DOUBLE PRECISION
                            CHECK (gps_lat IS NULL OR (gps_lat >= -90 AND gps_lat <= 90)),
    gps_lng               DOUBLE PRECISION
                            CHECK (gps_lng IS NULL OR (gps_lng >= -180 AND gps_lng <= 180)),
    geofence_distance_m   DOUBLE PRECISION
                            CHECK (geofence_distance_m IS NULL OR geofence_distance_m >= 0),
    geofence_warning      BOOLEAN NOT NULL DEFAULT FALSE,
    client_timestamp      TIMESTAMPTZ,
    server_timestamp      TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT chk_milestone_turnout_required
        CHECK (event_type <> 'TURNOUT_MIDDAY' OR turnout_estimate IS NOT NULL),
    -- PRD FR-3.1: soft geofence warning at > 500 m (mirrors
    -- GEOFENCE_WARNING_METERS in @daura/shared-types — invariant I-3)
    CONSTRAINT chk_geofence_warning_consistent
        CHECK (
            (geofence_distance_m IS NULL AND NOT geofence_warning)
            OR
            (geofence_distance_m IS NOT NULL
                AND geofence_warning = (geofence_distance_m > 500))
        ),
    CONSTRAINT chk_gps_pair
        CHECK ((gps_lat IS NULL) = (gps_lng IS NULL))
);

CREATE INDEX idx_pse_pu_time ON pu_status_events (pu_code, server_timestamp DESC);
CREATE INDEX idx_pse_user ON pu_status_events (user_id);
CREATE INDEX idx_pse_type ON pu_status_events (event_type, server_timestamp DESC);

-- ---------------------------------------------------------------------------
-- Agent Form EC8A result submissions (dual-stage verification)
-- ---------------------------------------------------------------------------
CREATE TABLE agent_submissions (
    id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_event_id           UUID NOT NULL UNIQUE,
    pu_code                   VARCHAR(20) NOT NULL
                                REFERENCES polling_units(pu_code),
    -- Denormalised for clerk-queue / dashboard filters (written from the PU
    -- row at ingestion; hierarchy triggers keep the source tables coherent)
    ward_id                   INT NOT NULL REFERENCES wards(id),
    lga_id                    INT NOT NULL REFERENCES lgas(id),
    agent_user_id             UUID NOT NULL REFERENCES users(id),
    channel                   ingest_channel NOT NULL DEFAULT 'PWA',

    accredited_voters         INT NOT NULL CHECK (accredited_voters >= 0),
    valid_votes               INT NOT NULL CHECK (valid_votes >= 0),
    rejected_votes            INT NOT NULL CHECK (rejected_votes >= 0),
    party_scores              JSONB NOT NULL,

    -- Section 84 evidence (PRD FR-3.3): private R2 object + SHA-256
    ec8a_file_key             VARCHAR(512) NOT NULL,
    ec8a_sha256               CHAR(64) NOT NULL
                                CHECK (ec8a_sha256 ~ '^[0-9a-f]{64}$'),

    gps_lat                   DOUBLE PRECISION
                                CHECK (gps_lat IS NULL OR (gps_lat >= -90 AND gps_lat <= 90)),
    gps_lng                   DOUBLE PRECISION
                                CHECK (gps_lng IS NULL OR (gps_lng >= -180 AND gps_lng <= 180)),
    geofence_distance_m       DOUBLE PRECISION
                                CHECK (geofence_distance_m IS NULL OR geofence_distance_m >= 0),
    geofence_warning          BOOLEAN NOT NULL DEFAULT FALSE,

    anomaly_flags             anomaly_flag[] NOT NULL DEFAULT '{}',

    verification_status       verification_state NOT NULL DEFAULT 'SUBMITTED',
    clerk_user_id             UUID REFERENCES users(id),
    clerk_notes               TEXT,
    verified_at               TIMESTAMPTZ,
    rejected_at               TIMESTAMPTZ,
    -- Approved revision chain (FR-3.1 revision lock: post-verify edits need
    -- Senior Supervisor approval; old row → SUPERSEDED, new row → VERIFIED)
    supersedes_submission_id  UUID REFERENCES agent_submissions(id),

    client_timestamp          TIMESTAMPTZ,
    server_timestamp          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at                TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    -- FR-3.1: over-voting may be stored ONLY with its anomaly flag —
    -- evidence is preserved, never silently normalised.
    CONSTRAINT chk_overvoting_flagged
        CHECK (
            valid_votes + rejected_votes <= accredited_voters
            OR 'OVER_VOTING' = ANY (anomaly_flags)
        ),
    CONSTRAINT chk_geofence_warning_consistent
        CHECK (
            (geofence_distance_m IS NULL AND NOT geofence_warning)
            OR
            (geofence_distance_m IS NOT NULL
                AND geofence_warning = (geofence_distance_m > 500))
        ),
    CONSTRAINT chk_gps_pair
        CHECK ((gps_lat IS NULL) = (gps_lng IS NULL)),
    -- Verification trail integrity (FR-3.2)
    CONSTRAINT chk_verified_requires_clerk
        CHECK (
            verification_status <> 'VERIFIED'
            OR (clerk_user_id IS NOT NULL AND verified_at IS NOT NULL)
        ),
    CONSTRAINT chk_rejected_requires_clerk
        CHECK (
            verification_status NOT IN ('REJECTED_UNCLEAR', 'FLAGGED_DISPUTE')
            OR clerk_user_id IS NOT NULL
        )
);

-- One VERIFIED result per PU at a time (revision = SUPERSEDE then re-verify)
CREATE UNIQUE INDEX uq_submissions_verified_per_pu
    ON agent_submissions (pu_code)
    WHERE verification_status = 'VERIFIED';

CREATE INDEX idx_submissions_status ON agent_submissions (verification_status);
CREATE INDEX idx_submissions_pu_time
    ON agent_submissions (pu_code, server_timestamp DESC);
CREATE INDEX idx_submissions_ward ON agent_submissions (ward_id);
CREATE INDEX idx_submissions_lga ON agent_submissions (lga_id);
CREATE INDEX idx_submissions_agent ON agent_submissions (agent_user_id);
CREATE INDEX idx_submissions_clerk ON agent_submissions (clerk_user_id)
    WHERE clerk_user_id IS NOT NULL;
CREATE INDEX idx_submissions_sha256 ON agent_submissions (ec8a_sha256);
CREATE INDEX idx_submissions_anomalies
    ON agent_submissions USING GIN (anomaly_flags)
    WHERE anomaly_flags <> '{}';
CREATE INDEX idx_submissions_supersedes ON agent_submissions
    (supersedes_submission_id)
    WHERE supersedes_submission_id IS NOT NULL;

CREATE TRIGGER trg_submissions_updated_at
    BEFORE UPDATE ON agent_submissions
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- Pre-aggregated verified PVT totals per LGA (input for Redis pvt:zone:summary)
-- Only VERIFIED submissions count toward Parallel Vote Tabulation totals.
-- ---------------------------------------------------------------------------
CREATE VIEW v_pvt_lga_totals AS
SELECT s.lga_id,
       l.code  AS lga_code,
       l.name  AS lga_name,
       COUNT(*)                       AS verified_pus,
       SUM(s.accredited_voters)       AS accredited_total,
       SUM(s.valid_votes)             AS valid_total,
       SUM(s.rejected_votes)          AS rejected_total,
       MAX(s.verified_at)             AS last_verified_at
FROM agent_submissions s
JOIN lgas l ON l.id = s.lga_id
WHERE s.verification_status = 'VERIFIED'
GROUP BY s.lga_id, l.code, l.name;
