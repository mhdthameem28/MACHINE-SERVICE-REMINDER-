import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';

/**
 * Node.js fallback data exporter using DATABASE_URL.
 * Note: For complete schema + indexes + constraints + data, prefer scripts/backup-pg.sh (pg_dump).
 * This script exports row data for all 12 tables in dependency order plus sequence resets.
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
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'NULL';
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? 'NULL' : `'${value.toISOString()}'::timestamptz`;
  }
  if (Buffer.isBuffer(value)) {
    return `'\\\\x${value.toString('hex')}'::bytea`;
  }

  const rawString = typeof value === 'object' ? JSON.stringify(value) : String(value);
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

async function main() {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is not set. Configure .env or export DATABASE_URL first.');
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const defaultOut = path.join('backups', `forgeflow-data-${timestamp}.sql`);
  const outputArg = process.argv[2]?.trim() || defaultOut;
  const outputPath = path.resolve(process.cwd(), outputArg);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });

  const disableSsl = /localhost|127\.0\.0\.1|sslmode=disable/i.test(databaseUrl);
  const client = new Client({
    connectionString: databaseUrl,
    ssl: disableSsl ? false : { rejectUnauthorized: true },
    connectionTimeoutMillis: 15000,
  });

  console.log('Connecting to PostgreSQL via DATABASE_URL...');
  await client.connect();

  try {
    const lines: string[] = [
      '-- ============================================================================',
      '-- ForgeFlow PostgreSQL Data Export (Node.js fallback)',
      `-- Exported at: ${new Date().toISOString()}`,
      '-- Pair with Drizzle migrations (npx drizzle-kit migrate) before importing.',
      '-- ============================================================================',
      '',
      'BEGIN;',
      '',
    ];

    let totalRows = 0;

    for (const table of TABLES_IN_ORDER) {
      const existsRes = await client.query<{ exists: boolean }>(
        `SELECT EXISTS (
          SELECT 1 FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name = $1
        ) AS exists`,
        [table.name]
      );

      if (!existsRes.rows[0]?.exists) {
        console.log(`- Skipping missing table "${table.name}"`);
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
      if (columnNames.length === 0) continue;

      const selectSql = `SELECT ${columnNames.map(quoteIdent).join(', ')} FROM ${quoteIdent(table.name)} ORDER BY ${table.orderBy}`;
      const result = await client.query<Record<string, unknown>>(selectSql);

      lines.push(`-- Table: ${table.name} (${result.rows.length} row(s))`);
      if (result.rows.length > 0) {
        const quotedCols = columnNames.map(quoteIdent).join(', ');
        const tableIdent = quoteIdent(table.name);
        for (const row of result.rows) {
          const valuesSql = columnNames.map((col) => formatSqlValue(row[col])).join(', ');
          lines.push(`INSERT INTO ${tableIdent} (${quotedCols}) VALUES (${valuesSql}) ON CONFLICT DO NOTHING;`);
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

    lines.push('COMMIT;', '');
    fs.writeFileSync(outputPath, lines.join('\n'), 'utf8');
    console.log(`Export complete: wrote ${totalRows} rows to ${outputPath}`);
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error('Database backup failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
