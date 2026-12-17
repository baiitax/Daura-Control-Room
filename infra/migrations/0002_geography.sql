-- ============================================================================
-- Daura Command — 0002: electoral geography hierarchy
-- Spec: TRD §4 §1 (lgas / wards / polling_units) + PRD §6.
-- INEC State Code 20 (Katsina) — Daura Zone = 12 LGAs / 128 wards /
-- ~1,980–1,984 PUs indexed by the official 4-part PU code 20/XX/XX/XXX.
-- ============================================================================

CREATE TABLE lgas (
    id                    SERIAL PRIMARY KEY,
    code                  VARCHAR(10) UNIQUE NOT NULL
                                CHECK (code ~ '^20/[0-9]{2}$'),
    name                  VARCHAR(100) NOT NULL,
    federal_constituency  VARCHAR(120) NOT NULL,
    geom                  GEOMETRY(MultiPolygon, 4326)
);

COMMENT ON TABLE lgas IS
    'The 12 Daura Zone LGAs seeded from INEC''s official register (PRD §2)';
COMMENT ON COLUMN lgas.geom IS
    'Official LGA boundary — imported from INEC GeoJSON before Hard Code Freeze';

CREATE TABLE wards (
    id                    SERIAL PRIMARY KEY,
    lga_id                INT NOT NULL REFERENCES lgas(id) ON DELETE RESTRICT,
    code                  VARCHAR(15) UNIQUE NOT NULL
                                CHECK (code ~ '^20/[0-9]{2}/[0-9]{2}$'),
    name                  VARCHAR(120) NOT NULL,
    -- Pre-mapped INEC IReV Ward ID, required to activate polling (FR-4.1)
    irev_ward_object_id   VARCHAR(64)
);

CREATE INDEX idx_wards_lga ON wards (lga_id);
CREATE INDEX idx_wards_irev_object ON wards (irev_ward_object_id)
    WHERE irev_ward_object_id IS NOT NULL;

CREATE TABLE polling_units (
    pu_code             VARCHAR(20) PRIMARY KEY
                            CHECK (pu_code ~ '^20/[0-9]{2}/[0-9]{2}/[0-9]{3}$'),
    ward_id             INT NOT NULL REFERENCES wards(id) ON DELETE RESTRICT,
    lga_id              INT NOT NULL REFERENCES lgas(id) ON DELETE RESTRICT,
    name                VARCHAR(255) NOT NULL,
    registered_voters   INT NOT NULL DEFAULT 0 CHECK (registered_voters >= 0),
    irev_pu_object_id   VARCHAR(64),
    -- Surveyed PU point used for geofence drift checks (PRD FR-3.1, >500 m)
    location            GEOMETRY(Point, 4326)
);

CREATE INDEX idx_pu_ward ON polling_units (ward_id);
CREATE INDEX idx_pu_lga ON polling_units (lga_id);
CREATE INDEX idx_pu_irev_object ON polling_units (irev_pu_object_id)
    WHERE irev_pu_object_id IS NOT NULL;
CREATE INDEX idx_pu_location_gist ON polling_units USING GIST (location);
CREATE INDEX idx_lgas_geom_gist ON lgas USING GIST (geom)
    WHERE geom IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Hierarchy integrity: a ward must nest under its LGA, a PU under its ward
-- and LGA. Blocks any silent code mismatch between layers (no silent
-- overwrites / no misrouted evidence — PRD §4 Rule 5 spirit at schema level).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION chk_ward_hierarchy() RETURNS trigger AS $$
DECLARE
    parent_code VARCHAR(10);
BEGIN
    SELECT code INTO parent_code FROM lgas WHERE id = NEW.lga_id;
    IF parent_code IS NULL THEN
        RAISE EXCEPTION 'ward % references missing lga id %',
            NEW.code, NEW.lga_id USING ERRCODE = '23503';
    END IF;
    IF NEW.code NOT LIKE parent_code || '/%' THEN
        RAISE EXCEPTION 'ward code % does not nest under lga code %',
            NEW.code, parent_code USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_ward_hierarchy
    BEFORE INSERT OR UPDATE OF code, lga_id ON wards
    FOR EACH ROW EXECUTE FUNCTION chk_ward_hierarchy();

CREATE OR REPLACE FUNCTION chk_pu_hierarchy() RETURNS trigger AS $$
DECLARE
    ward_code  VARCHAR(15);
    lga_code   VARCHAR(10);
BEGIN
    SELECT code INTO ward_code FROM wards WHERE id = NEW.ward_id;
    SELECT code INTO lga_code  FROM lgas  WHERE id = NEW.lga_id;
    IF ward_code IS NULL OR lga_code IS NULL THEN
        RAISE EXCEPTION 'polling unit % references missing ward/lga (%/%)',
            NEW.pu_code, NEW.ward_id, NEW.lga_id USING ERRCODE = '23503';
    END IF;
    IF NEW.pu_code NOT LIKE ward_code || '/%' THEN
        RAISE EXCEPTION 'pu code % does not nest under ward code %',
            NEW.pu_code, ward_code USING ERRCODE = '23514';
    END IF;
    IF NEW.pu_code NOT LIKE lga_code || '/%' THEN
        RAISE EXCEPTION 'pu code % does not nest under lga code %',
            NEW.pu_code, lga_code USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_pu_hierarchy
    BEFORE INSERT OR UPDATE OF ward_id, lga_id, pu_code ON polling_units
    FOR EACH ROW EXECUTE FUNCTION chk_pu_hierarchy();
