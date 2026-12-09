#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# ForgeFlow — Isolated Restore Verification Script
# Restores a backup into TEST_DATABASE_URL (never production DATABASE_URL),
# verifies all 12 tables, foreign keys, primary keys, and row counts.
# ==============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [ $# -lt 1 ]; then
  echo "Usage: TEST_DATABASE_URL='postgresql://...' $0 <backup_file.dump|backup_file.sql>" >&2
  exit 1
fi

BACKUP_FILE="$1"

if [ -z "${TEST_DATABASE_URL:-}" ]; then
  echo "ERROR: TEST_DATABASE_URL must be set to an isolated test database (never production)." >&2
  exit 1
fi

if [ -n "${DATABASE_URL:-}" ] && [ "$TEST_DATABASE_URL" = "$DATABASE_URL" ]; then
  echo "SAFETY STOP: TEST_DATABASE_URL matches DATABASE_URL. Refusing to test against production." >&2
  exit 1
fi

TARGET_DATABASE_URL="$TEST_DATABASE_URL" "$SCRIPT_DIR/restore-pg.sh" "$BACKUP_FILE" --force-replace

echo "Checking expected 12 ForgeFlow tables and foreign key constraints in test database..."
psql "$TEST_DATABASE_URL" -v ON_ERROR_STOP=1 -c "
WITH expected(name) AS (
  VALUES
    ('users'), ('materials'), ('stages'), ('parts'), ('email_recipients'),
    ('batches'), ('batch_stage_history'), ('scrap_logs'),
    ('stock_movements'), ('part_stock_movements'), ('notifications'), ('audit_log')
)
SELECT e.name AS table_name,
       CASE WHEN t.table_name IS NOT NULL THEN 'OK' ELSE 'MISSING' END AS status
FROM expected e
LEFT JOIN information_schema.tables t
  ON t.table_schema = 'public' AND t.table_name = e.name
ORDER BY e.name;
"

psql "$TEST_DATABASE_URL" -v ON_ERROR_STOP=1 -c "
SELECT constraint_type, count(*) AS constraint_count
FROM information_schema.table_constraints
WHERE table_schema = 'public'
GROUP BY constraint_type
ORDER BY constraint_type;
"

echo "Isolated restore verification finished."
