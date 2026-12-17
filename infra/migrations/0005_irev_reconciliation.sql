-- ============================================================================
-- Daura Command — 0005: INEC IReV sync & cross-source reconciliation
-- Spec: TRD §3.3 (polling & hashing flow, dual-OCR consensus) + PRD FR-4.1–4.4
-- + security rule #5 (no silent overwrites: changed hash ⇒ archive both
-- versions, fire IREV_FILE_REPLACED).
-- ============================================================================

-- Durable record of the active IReV election id (mirrored to Redis key
-- config:irev_election_id by command-api; the DB row survives restarts).
CREATE TABLE irev_election_config (
    id              SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    election_id     VARCHAR(64) NOT NULL UNIQUE,
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    activated_by    UUID REFERENCES users(id),
    activated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_irev_config_updated_at
    BEFORE UPDATE ON irev_election_config
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- Immutable IReV document snapshots (one row per discovered file version)
-- ---------------------------------------------------------------------------
CREATE TABLE irev_snapshots (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    pu_code                 VARCHAR(20) NOT NULL REFERENCES polling_units(pu_code),
    ward_id                 INT NOT NULL REFERENCES wards(id),
    lga_id                  INT NOT NULL REFERENCES lgas(id),
    irev_election_id        VARCHAR(64) NOT NULL,

    -- Source as served by INEC + archived private R2 object (FR-4.2)
    source_document_url     TEXT,
    file_key                VARCHAR(512) NOT NULL,
    file_sha256             CHAR(64) NOT NULL
                                CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
    file_bytes              INT CHECK (file_bytes IS NULL OR file_bytes >= 0),
    content_type            VARCHAR(100),
    exif                    JSONB,
    discovered_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    -- Overwrite detector (FR-4.2 / rule #5): when INEC serves a different
    -- hash for the same pu_code, both versions are retained and linked.
    previous_snapshot_id    UUID REFERENCES irev_snapshots(id),
    is_overwrite            BOOLEAN NOT NULL DEFAULT FALSE,
    archived_version        INT NOT NULL DEFAULT 1 CHECK (archived_version >= 1),

    -- Dual-model vision OCR (FR-4.3)
    ocr_engine_a            JSONB,          -- Gemini Vision structured output
    ocr_engine_b            JSONB,          -- Azure Document Intelligence
    ocr_consensus           BOOLEAN,        -- TRUE only on 100% agreement
    ocr_accredited_voters   INT CHECK (ocr_accredited_voters IS NULL OR ocr_accredited_voters >= 0),
    ocr_party_scores        JSONB,
    ocr_needs_human_review  BOOLEAN NOT NULL DEFAULT TRUE,
    ocr_reviewed_by         UUID REFERENCES users(id),
    ocr_reviewed_at         TIMESTAMPTZ,

    -- Same PU + same hash = unchanged file; worker skips re-download (FR-4.2)
    CONSTRAINT uq_irev_pu_hash UNIQUE (pu_code, file_sha256),
    CONSTRAINT chk_ocr_consensus_payload
        CHECK (
            ocr_consensus IS DISTINCT FROM TRUE
            OR (ocr_accredited_voters IS NOT NULL AND ocr_party_scores IS NOT NULL)
        )
);

CREATE INDEX idx_irev_pu_discovered ON irev_snapshots (pu_code, discovered_at DESC);
CREATE INDEX idx_irev_ward ON irev_snapshots (ward_id);
CREATE INDEX idx_irev_lga ON irev_snapshots (lga_id);
CREATE INDEX idx_irev_sha256 ON irev_snapshots (file_sha256);
CREATE INDEX idx_irev_pending_review ON irev_snapshots (discovered_at)
    WHERE ocr_needs_human_review AND ocr_consensus IS DISTINCT FROM TRUE;
CREATE INDEX idx_irev_overwrites ON irev_snapshots (pu_code, discovered_at DESC)
    WHERE is_overwrite;

-- ---------------------------------------------------------------------------
-- Cross-source reconciliation (PRD FR-4.4 five states + PENDING_OCR_REVIEW)
-- ---------------------------------------------------------------------------
CREATE TABLE reconciliations (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    pu_code                 VARCHAR(20) NOT NULL REFERENCES polling_units(pu_code),
    agent_submission_id     UUID REFERENCES agent_submissions(id),
    irev_snapshot_id        UUID NOT NULL REFERENCES irev_snapshots(id),
    state                   reconciliation_state NOT NULL,
    -- party_variance: { "APC": -12, "PDP": +5, ... } agent − irev
    vote_variance           INT,
    party_variance          JSONB,
    computed_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_by             UUID REFERENCES users(id),
    resolved_at             TIMESTAMPTZ,
    notes                   TEXT,

    -- States that exist without an agent submission on record
    CONSTRAINT chk_reconciliation_agent_required
        CHECK (
            agent_submission_id IS NOT NULL
            OR state IN ('IREV_AHEAD', 'IREV_UNREADABLE', 'PENDING_OCR_REVIEW')
        ),
    CONSTRAINT chk_variance_pair
        CHECK ((vote_variance IS NULL) = (party_variance IS NULL))
);

-- At most one current reconciliation per snapshot per submission
CREATE UNIQUE INDEX uq_reconcile_pair
    ON reconciliations (irev_snapshot_id, agent_submission_id)
    WHERE agent_submission_id IS NOT NULL;
CREATE UNIQUE INDEX uq_reconcile_snapshot_agentless
    ON reconciliations (irev_snapshot_id)
    WHERE agent_submission_id IS NULL;

CREATE INDEX idx_reconcile_state ON reconciliations (state, computed_at DESC);
CREATE INDEX idx_reconcile_pu ON reconciliations (pu_code, computed_at DESC);
CREATE INDEX idx_reconcile_submission ON reconciliations (agent_submission_id)
    WHERE agent_submission_id IS NOT NULL;
