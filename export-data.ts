import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';

/**
 * Ordered from parent tables to child tables so foreign keys resolve cleanly
 * when importing backup.sql into a new PostgreSQL (Neon) database.
 */
const TABLES_IN_ORDER = [
  { name: 'users', hasSerialId: true, orderBy: '"id" ASC' },
  { name: 'materials', hasSerialId: true, orderBy: '"id" ASC' },
  { name: 'stages', hasSerialId: true, orderBy: '"id" ASC' },
  { name: 'parts', hasSerialId: true, orderBy: '"id" ASC' },
  { name: 'email_recipients', hasSerialId: true, orderBy: '"id" ASC' },
  { name: 'batches', hasSerialId: false, orderBy: '"created_at" ASC, "id" ASC' },
  { name: 'batch_stage_history', hasSerialId: true, orderBy: '"id" ASC' },
  { name: 'scrap_logs', hasSerialId: true, orderBy: '"id" ASC' },
  { name: 'stock_movements', hasSerialId: true, orderBy: '"id" ASC' },
  { name: 'part_stock_movements', hasSerialId: true, orderBy: '"id" ASC' },
  { name: 'notifications', hasSerialId: true, orderBy: '"id" ASC' },
  { name: 'audit_log', hasSerialId: true, orderBy: '"id" ASC' },
] as const;

function quoteIdent(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

function formatSqlValue(value: unknown): string {
  if (value === null || value === undefined) {
    return 'NULL';
  }

  if (typeof value === 'boolean') {
    return value ? 'TRUE' : 'FALSE';
  }

  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : 'NULL';
  }

  if (typeof value === 'bigint') {
    return value.toString();
  }

  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      return 'NULL';
    }
    return `'${value.toISOString()}'::timestamptz`;
  }

  if (Buffer.isBuffer(value)) {
    return `'\\\\x${value.toString('hex')}'::bytea`;
  }

  const rawString =
    typeof value === 'object' ? JSON.stringify(value) : String(value);

  const sanitized = rawString.replace(/\0/g, '');
  if (/[\\\r\n\t]/.test(sanitized)) {
    const escaped = sanitized
      .replace(/\\/g, '\\\\')
      .replace(/'/g, "''")
      .replace(/\r/g, '\\r')
      .replace(/\n/g, '\\n')
      .replace(/\t/g, '\\t');
    return `E'${escaped}'`;
  }

  return `'${sanitized.replace(/'/g, "''")}'`;
}

function getRequiredEnv(name: string): string {
  const val = process.env[name]?.trim();
  if (!val) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return val;
}

async function main() {
  const outputArg = process.argv[2]?.trim() || 'backup.sql';
  const outputPath = path.resolve(process.cwd(), outputArg);

  const sqlHost = getRequiredEnv('SQL_HOST');
  const sqlUser = getRequiredEnv('SQL_USER');
  const sqlPassword = getRequiredEnv('SQL_PASSWORD');
  const sqlDbName = getRequiredEnv('SQL_DB_NAME');

  const client = new Client({
    host: sqlHost,
    user: sqlUser,
    password: sqlPassword,
    database: sqlDbName,
    connectionTimeoutMillis: 15000,
  });

  console.log('Connecting to existing Cloud SQL PostgreSQL database...');
  await client.connect();

  try {
    const lines: string[] = [];
    const exportedAt = new Date().toISOString();

    lines.push('-- ============================================================================');
    lines.push('-- ForgeFlow / Abone Cut Pieces Tracking — PostgreSQL Data Export');
    lines.push(`-- Exported at: ${exportedAt}`);
    lines.push('-- Target: PostgreSQL (Neon) after schema creation');
    lines.push('-- ============================================================================');
    lines.push('');
    lines.push('BEGIN;');
    lines.push('');
    lines.push('-- Optional clean reset before import (uncomment ONLY if replacing existing target data):');
    lines.push(
      `-- TRUNCATE TABLE ${TABLES_IN_ORDER.slice()
        .reverse()
        .map((t) => quoteIdent(t.name))
        .join(', ')} RESTART IDENTITY CASCADE;`
    );
    lines.push('');

    let totalRows = 0;

    for (const table of TABLES_IN_ORDER) {
      const tableCheck = await client.query<{ exists: boolean }>(
        `SELECT EXISTS (
          SELECT 1
          FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name = $1
        ) AS exists`,
        [table.name]
      );

      if (!tableCheck.rows[0]?.exists) {
        console.log(`- Skipping missing table "${table.name}"`);
        lines.push(`-- Table "${table.name}" was not found in public schema.`);
        lines.push('');
        continue;
      }

      const colMeta = await client.query<{ column_name: string }>(
        `SELECT column_name
         FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = $1
         ORDER BY ordinal_position ASC`,
        [table.name]
      );
      const columnNames = colMeta.rows.map((r) => r.column_name);

      if (columnNames.length === 0) {
        continue;
      }

      const selectSql = `SELECT ${columnNames.map(quoteIdent).join(', ')} FROM ${quoteIdent(
        table.name
      )} ORDER BY ${table.orderBy}`;
      const result = await client.query<Record<string, unknown>>(selectSql);

      lines.push(`-- Table: ${table.name} (${result.rows.length} row(s))`);

      if (result.rows.length > 0) {
        const quotedCols = columnNames.map(quoteIdent).join(', ');
        const tableIdent = quoteIdent(table.name);

        for (const row of result.rows) {
          const valuesSql = columnNames.map((col) => formatSqlValue(row[col])).join(', ');
          lines.push(
            `INSERT INTO ${tableIdent} (${quotedCols}) VALUES (${valuesSql}) ON CONFLICT DO NOTHING;`
          );
        }

        if (table.hasSerialId) {
          lines.push(
            `SELECT setval(pg_get_serial_sequence('public.${tableIdent}', 'id'), COALESCE((SELECT MAX("id") FROM ${tableIdent}), 1), (SELECT COUNT(*) > 0 FROM ${tableIdent}));`
          );
        }
      }

      lines.push('');
      totalRows += result.rows.length;
      console.log(`- Exported ${result.rows.length} row(s) from "${table.name}"`);
    }

    lines.push('COMMIT;');
    lines.push('');

    fs.writeFileSync(outputPath, lines.join('\n'), 'utf8');

    console.log('');
    console.log(
      `Export complete! Successfully wrote ${totalRows} total row(s) across ${TABLES_IN_ORDER.length} tables to ${outputArg}.`
    );
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error('Database export failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
