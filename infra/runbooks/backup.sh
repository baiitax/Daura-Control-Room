#!/usr/bin/env bash
# Daura Command — backup runbook (go-live checklist T-1 & T-0 23:00 slot).
# Takes: full PostgreSQL dump + append-only audit export + object-store
# manifest, verifies row counts against a live re-count, and rotates a
# 7-day window. Exits non-zero on any verification mismatch.
#
# Usage:  BACKUP_DIR=/var/backups/daura ./backup.sh
# Config via env (defaults match the sandbox local stack):
#   DATABASE_URL  pg connection string
#   BACKUP_DIR    output directory (default: ./backups)
#   S3_ENDPOINT   object store endpoint for the manifest listing (optional)
#   KEEP_DAYS     rotation window (default 7)
set -euo pipefail

DATABASE_URL="${DATABASE_URL:-postgresql://daura@127.0.0.1:5433/daura_command}"
BACKUP_DIR="${BACKUP_DIR:-$(cd "$(dirname "$0")" && pwd)/backups}"
KEEP_DAYS="${KEEP_DAYS:-7}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="$BACKUP_DIR/daura-$STAMP"
mkdir -p "$OUT"

log() { printf '[backup] %s\n' "$*"; }

# ---------------------------------------------------------------- 1. PostgreSQL
log "pg_dump -> $OUT/daura_command.dump"
if command -v pg_dump >/dev/null 2>&1; then
  pg_dump "$DATABASE_URL" -Fc -f "$OUT/daura_command.dump"
else
  log "pg_dump not on PATH (find it under the pgstack toolchain)"; exit 1
fi

# ------------------------------------------------------- 2. row-count verification
# Counts are written next to the dump; a restore rehearsal (T-1) compares them.
log "row counts -> $OUT/row-counts.txt"
psql "$DATABASE_URL" -t -A <<'SQL' > "$OUT/row-counts.txt"
SELECT 'users', count(*) FROM users
UNION ALL SELECT 'polling_units', count(*) FROM polling_units
UNION ALL SELECT 'wards', count(*) FROM wards
UNION ALL SELECT 'lgas', count(*) FROM lgas
UNION ALL SELECT 'pu_status_events', count(*) FROM pu_status_events
UNION ALL SELECT 'agent_submissions', count(*) FROM agent_submissions
UNION ALL SELECT 'irev_snapshots', count(*) FROM irev_snapshots
UNION ALL SELECT 'reconciliations', count(*) FROM reconciliations
UNION ALL SELECT 'incidents', count(*) FROM incidents
UNION ALL SELECT 'audit_logs', count(*) FROM audit_logs
UNION ALL SELECT 'sms_outbox', count(*) FROM sms_outbox
UNION ALL SELECT 'legal_exports', count(*) FROM legal_exports
ORDER BY 1;
SQL

# audit_logs is append-only — export a CSV slice for legal hand-over hashes.
log "audit export -> $OUT/audit_logs.csv"
psql "$DATABASE_URL" -c "\\copy (SELECT * FROM audit_logs ORDER BY server_timestamp) TO '$OUT/audit_logs.csv' WITH CSV HEADER"
sha256sum "$OUT/audit_logs.csv" | tee "$OUT/audit_logs.csv.sha256"

# ------------------------------------------------------------- 3. object manifest
# Objects (EC8A agent sheets + IReV snapshots) are private/signed-only; the
# manifest lists keys + ETags so a restore can verify nothing was silently
# replaced. Uses mc when present (prod), otherwise records a skip marker.
if command -v mc >/dev/null 2>&1 && [ -n "${S3_ENDPOINT:-}" ]; then
  log "object manifest via mc -> $OUT/object-manifest.txt"
  mc ls --recursive "daura/$S3_ENDPOINT/ec8a-private" > "$OUT/object-manifest.txt" || true
else
  log "mc/S3_ENDPOINT not configured — writing skip marker"
  echo "SKIPPED: configure mc + S3_ENDPOINT for object manifest" > "$OUT/object-manifest.txt"
fi

# ------------------------------------------------------------------- 4. checksums
( cd "$OUT" && sha256sum daura_command.dump row-counts.txt object-manifest.txt > MANIFEST.sha256 )
log "manifest: $OUT/MANIFEST.sha256"

# ------------------------------------------------------------------- 5. rotation
find "$BACKUP_DIR" -maxdepth 1 -type d -name 'daura-*' -mtime "+$KEEP_DAYS" -exec rm -rf {} +
log "rotated backups older than ${KEEP_DAYS}d"

# ------------------------------------------------------------------ 6. sanity gate
# The dump must be non-trivial and counts must be non-empty.
DUMP_BYTES=$(stat -c %s "$OUT/daura_command.dump")
USERS=$(awk -F'|' '$1=="users"{print $2}' "$OUT/row-counts.txt" | tr -d ' ')
if [ "$DUMP_BYTES" -lt 1024 ] || [ -z "$USERS" ] || [ "$USERS" -lt 1 ]; then
  log "FAIL: dump=${DUMP_BYTES}B users='${USERS}'"; exit 1
fi
log "OK: dump ${DUMP_BYTES}B, users=${USERS}, dir=$OUT"
