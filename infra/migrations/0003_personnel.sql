-- ============================================================================
-- Daura Command — 0003: vetted personnel & device binding
-- Spec: TRD §4 §2 (users) + PRD FR-1.1 (device & phone binding) + TRD §1.1
-- (Argon2id PIN hashing).
--
-- STRICT RBAC ISOLATION (security rule #1): a PU_AGENT row must carry its
-- single assigned_pu_code and must never carry ward/LGA assignments — the DB
-- enforces what the API guard enforces.
-- ============================================================================

CREATE TABLE users (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    full_name           VARCHAR(150) NOT NULL,
    -- Whitelisted for App + SMS/USSD (FR-2.1): inbound gateway payloads are
    -- accepted only when `from` matches an active users.phone_e164.
    phone_e164          VARCHAR(20) UNIQUE NOT NULL
                            CHECK (phone_e164 ~ '^\+234[789][01][0-9]{8}$'),
    role                user_role NOT NULL,

    assigned_pu_code    VARCHAR(20) REFERENCES polling_units(pu_code),
    assigned_ward_id    INT REFERENCES wards(id),
    assigned_lga_id     INT REFERENCES lgas(id),

    -- Argon2id hash (TRD §1.1) — format pinned by CHECK so plaintext can
    -- never be stored in this column.
    pin_hash            TEXT NOT NULL CHECK (pin_hash ~ '^\$argon2id\$'),
    device_fingerprint  VARCHAR(128),
    is_active           BOOLEAN NOT NULL DEFAULT TRUE,
    last_login_at       TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    -- Role ↔ assignment constraints (least-privilege at schema level)
    CONSTRAINT chk_agent_bound_to_single_pu
        CHECK (role <> 'PU_AGENT' OR (
            assigned_pu_code IS NOT NULL
            AND assigned_ward_id IS NULL
            AND assigned_lga_id IS NULL
        )),
    CONSTRAINT chk_agent_device_bound
        CHECK (role <> 'PU_AGENT' OR (
            device_fingerprint IS NOT NULL AND length(device_fingerprint) >= 8
        )),
    CONSTRAINT chk_ward_sup_bound
        CHECK (role <> 'WARD_SUP' OR assigned_ward_id IS NOT NULL),
    CONSTRAINT chk_lga_cmd_bound
        CHECK (role <> 'LGA_CMD' OR assigned_lga_id IS NOT NULL),
    -- Situation-room roles carry no field assignment
    CONSTRAINT chk_situation_room_unbound
        CHECK (
            role IN ('PU_AGENT', 'WARD_SUP', 'LGA_CMD')
            OR (
                assigned_pu_code IS NULL
                AND assigned_ward_id IS NULL
                AND assigned_lga_id IS NULL
            )
        ),
    CONSTRAINT chk_device_fingerprint_shape
        CHECK (device_fingerprint IS NULL OR length(device_fingerprint) >= 8)
);

CREATE INDEX idx_users_role ON users (role) WHERE is_active;
CREATE INDEX idx_users_assigned_pu ON users (assigned_pu_code)
    WHERE assigned_pu_code IS NOT NULL;
CREATE INDEX idx_users_assigned_ward ON users (assigned_ward_id)
    WHERE assigned_ward_id IS NOT NULL;
CREATE INDEX idx_users_assigned_lga ON users (assigned_lga_id)
    WHERE assigned_lga_id IS NOT NULL;
CREATE INDEX idx_users_device_fp ON users (device_fingerprint)
    WHERE device_fingerprint IS NOT NULL;

CREATE TRIGGER trg_users_updated_at
    BEFORE UPDATE ON users
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
