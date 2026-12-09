import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';

async function main() {
  const inputArg = process.argv[2]?.trim();
  if (!inputArg) {
    throw new Error(
      'Usage: npx tsx scripts/import-data.ts <path-to-backup.sql>'
    );
  }

  const inputPath = path.resolve(process.cwd(), inputArg);
  if (!fs.existsSync(inputPath)) {
    throw new Error(`Backup SQL file not found: ${inputArg}`);
  }

  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is not set. Configure .env or export DATABASE_URL first.');
  }

  const sqlContent = fs.readFileSync(inputPath, 'utf8').trim();
  if (!sqlContent) {
    throw new Error(`Backup SQL file "${inputArg}" is empty.`);
  }

  const disableSsl = /localhost|127\.0\.0\.1|sslmode=disable/i.test(databaseUrl);
  const client = new Client({
    connectionString: databaseUrl,
    ssl: disableSsl ? false : { rejectUnauthorized: true },
    connectionTimeoutMillis: 15000,
  });

  console.log('Connecting to PostgreSQL via DATABASE_URL...');
  await client.connect();

  try {
    const tableCheck = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count
       FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`
    );

    if ((tableCheck.rows[0]?.count ?? 0) === 0) {
      throw new Error(
        'Target database has no tables in the "public" schema yet. Run "npm run db:migrate" (or "npm run db:push") first.'
      );
    }

    console.log(`Executing ${inputArg}...`);
    await client.query(sqlContent);

    console.log('Import complete! Verifying table row counts:');
    const tables = [
      'users',
      'materials',
      'stages',
      'parts',
      'email_recipients',
      'batches',
      'batch_stage_history',
      'scrap_logs',
      'stock_movements',
      'part_stock_movements',
      'notifications',
      'audit_log',
    ];
    for (const table of tables) {
      const res = await client.query<{ count: number }>(`SELECT count(*)::int AS count FROM "${table}"`);
      console.log(`  - ${table}: ${res.rows[0]?.count ?? 0}`);
    }
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error('Database import failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
