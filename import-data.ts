import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';

function getRequiredEnv(name: string): string {
  const val = process.env[name]?.trim();
  if (!val) {
    throw new Error(
      `Missing required environment variable: ${name}. Add ${name} in AI Studio Secrets / Environment Variables (or .env) and restart the environment.`
    );
  }
  return val;
}

async function main() {
  const inputArg = process.argv[2]?.trim() || 'backup.sql';
  const inputPath = path.resolve(process.cwd(), inputArg);

  if (!fs.existsSync(inputPath)) {
    throw new Error(
      `Backup file not found at "${inputArg}". Run "npx tsx export-data.ts" first to generate backup.sql.`
    );
  }

  const databaseUrl = getRequiredEnv('DATABASE_URL');
  const sqlContent = fs.readFileSync(inputPath, 'utf8').trim();

  if (!sqlContent) {
    throw new Error(`Backup file "${inputArg}" is empty.`);
  }

  const isLocal = /localhost|127\.0\.0\.1|sslmode=disable/i.test(databaseUrl);

  const client = new Client({
    connectionString: databaseUrl,
    ssl: isLocal ? false : true,
    connectionTimeoutMillis: 15000,
  });

  console.log('Connecting to Neon PostgreSQL database...');
  await client.connect();

  try {
    const tableCheck = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count
       FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`
    );

    if ((tableCheck.rows[0]?.count ?? 0) === 0) {
      throw new Error(
        'Target Neon database has no tables in the "public" schema yet. Push your Drizzle schema to Neon first before importing data.'
      );
    }

    console.log(`Reading and executing ${inputArg}...`);
    await client.query(sqlContent);

    console.log('');
    console.log(`Import complete! Successfully populated Neon database from ${inputArg}.`);
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error('Database import failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
