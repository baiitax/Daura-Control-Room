#!/usr/bin/env bash
# ============================================================================
# Daura Command — migration runner.
# Applies infra/migrations/*.sql in lexical order inside a single transaction
# per file, tracking applied files in schema_migrations (idempotent re-runs).
#
# Usage:
#   DATABASE_URL=postgresql://user:pass@localhost:5432/daura_command \
#     bash infra/migrations/run.sh
# ============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
: "${DATABASE_URL:?DATABASE_URL must be set, e.g. postgresql://daura:pass@localhost:5432/daura_command}"

PSQL_BIN="${PSQL_BIN:-psql}"

if ! command -v "$PSQL_BIN" >/dev/null 2>&1; then
  echo "error: psql not found (set PSQL_BIN to its path)" >&2
  exit 1
fi

"$PSQL_BIN" "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -c \
  "CREATE TABLE IF NOT EXISTS schema_migrations (
     filename    TEXT PRIMARY KEY,
     applied_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
   );"

shopt -s nullglob
for file in "$SCRIPT_DIR"/*.sql; do
  name="$(basename "$file")"
  applied="$("$PSQL_BIN" "$DATABASE_URL" -tAc \
    "SELECT 1 FROM schema_migrations WHERE filename = '$name'")"
  if [ "$applied" = "1" ]; then
    echo "skip     $name"
    continue
  fi
  echo "apply    $name"
  "$PSQL_BIN" "$DATABASE_URL" -v ON_ERROR_STOP=1 --single-transaction -f "$file"
  "$PSQL_BIN" "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -c \
    "INSERT INTO schema_migrations (filename) VALUES ('$name') ON CONFLICT DO NOTHING;"
done

echo "migrations up to date."
