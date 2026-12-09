#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# ForgeFlow — Complete PostgreSQL Backup Script (pg_dump)
# Preserves all 12 tables, records, foreign keys, indexes, sequences, & constraints.
# NEVER prints DATABASE_URL or credentials.
# ==============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
BACKUP_DIR="${1:-$ROOT_DIR/backups}"

if [ -z "${DATABASE_URL:-}" ] && [ -f "$ROOT_DIR/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT_DIR/.env"
  set +a
fi

if [ -z "${DATABASE_URL:-}" ]; then
  echo "ERROR: DATABASE_URL is not set. Export DATABASE_URL or configure $ROOT_DIR/.env first." >&2
  exit 1
fi

if ! command -v pg_dump >/dev/null 2>&1; then
  echo "ERROR: pg_dump is not installed. Install PostgreSQL client tools (postgresql-client), or run: npm run db:backup" >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
CUSTOM_FILE="$BACKUP_DIR/forgeflow_${TIMESTAMP}.dump"
PLAIN_FILE="$BACKUP_DIR/forgeflow_${TIMESTAMP}.sql"
SCHEMA_FILE="$BACKUP_DIR/forgeflow_${TIMESTAMP}.schema.sql"

echo "Starting complete PostgreSQL backup (schema + data + constraints + indexes + sequences)..."

# 1. Custom binary archive (recommended for pg_restore)
pg_dump "$DATABASE_URL" \
  --format=custom \
  --no-owner \
  --no-acl \
  --file="$CUSTOM_FILE"

# 2. Plain SQL dump (portable human-readable backup)
pg_dump "$DATABASE_URL" \
  --format=plain \
  --no-owner \
  --no-acl \
  --clean \
  --if-exists \
  --file="$PLAIN_FILE"

# 3. Schema-only DDL snapshot
pg_dump "$DATABASE_URL" \
  --schema-only \
  --no-owner \
  --no-acl \
  --file="$SCHEMA_FILE"

echo "Backup completed successfully:"
echo "  - Custom archive : $CUSTOM_FILE ($(du -h "$CUSTOM_FILE" | cut -f1))"
echo "  - Plain SQL dump : $PLAIN_FILE ($(du -h "$PLAIN_FILE" | cut -f1))"
echo "  - Schema DDL only: $SCHEMA_FILE ($(du -h "$SCHEMA_FILE" | cut -f1))"
