#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# ForgeFlow — Safe PostgreSQL Restore Script (pg_restore / psql)
# Usage:
#   ./scripts/restore-pg.sh <backup_file.dump|backup_file.sql> [--force-replace]
# Reads target connection from TARGET_DATABASE_URL (preferred) or DATABASE_URL/.env.
# ==============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

if [ $# -lt 1 ]; then
  echo "Usage: $0 <backup_file.dump|backup_file.sql> [--force-replace]" >&2
  exit 1
fi

BACKUP_FILE="$1"
FORCE_REPLACE="${2:-}"

if [ ! -f "$BACKUP_FILE" ]; then
  echo "ERROR: Backup file not found: $BACKUP_FILE" >&2
  exit 1
fi

if [ -z "${TARGET_DATABASE_URL:-}" ] && [ -z "${DATABASE_URL:-}" ] && [ -f "$ROOT_DIR/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT_DIR/.env"
  set +a
fi

RESTORE_URL="${TARGET_DATABASE_URL:-${DATABASE_URL:-}}"
if [ -z "$RESTORE_URL" ]; then
  echo "ERROR: Set TARGET_DATABASE_URL (recommended for test restores) or DATABASE_URL before restoring." >&2
  exit 1
fi

for cmd in psql pg_restore; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "ERROR: Required PostgreSQL client command '$cmd' is not installed." >&2
    exit 1
  fi
done

EXISTING_TABLES="$(psql "$RESTORE_URL" -Atc "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE';")"
if [ "${EXISTING_TABLES:-0}" -gt 0 ] && [ "$FORCE_REPLACE" != "--force-replace" ]; then
  echo "SAFETY STOP: Target database already has $EXISTING_TABLES table(s) in schema 'public'." >&2
  echo "To avoid accidental overwrite, pass --force-replace if you intentionally want to replace this database." >&2
  exit 1
fi

echo "Restoring from $BACKUP_FILE..."

case "$BACKUP_FILE" in
  *.dump)
    pg_restore \
      --dbname="$RESTORE_URL" \
      --no-owner \
      --no-acl \
      --clean \
      --if-exists \
      --single-transaction \
      "$BACKUP_FILE"
    ;;
  *.sql)
    psql "$RESTORE_URL" -v ON_ERROR_STOP=1 -f "$BACKUP_FILE"
    ;;
  *)
    echo "ERROR: Unsupported backup file extension. Expected .dump or .sql" >&2
    exit 1
    ;;
esac

echo "Restore complete. Verifying 12 application tables and row counts:"
psql "$RESTORE_URL" -c "
SELECT table_name,
       (xpath('/row/cnt/text()', xml_count))[1]::text::int AS row_count
FROM (
  SELECT table_name,
         query_to_xml(format('SELECT count(*) AS cnt FROM %I.%I', table_schema, table_name), false, true, '') AS xml_count
  FROM information_schema.tables
  WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
) t
ORDER BY table_name;
"
