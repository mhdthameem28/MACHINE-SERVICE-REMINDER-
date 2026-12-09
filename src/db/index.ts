import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

function getRequiredDatabaseUrl(): string {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error(
      'FATAL: DATABASE_URL environment variable is not set. Refusing to start or fall back to another database.'
    );
  }
  return databaseUrl;
}

export const createPool = () => {
  if (!global._postgresPool) {
    const databaseUrl = getRequiredDatabaseUrl();
    const disableSsl = /localhost|127\.0\.0\.1|sslmode=disable/i.test(databaseUrl);

    global._postgresPool = new Pool({
      connectionString: databaseUrl,
      ssl: disableSsl ? false : { rejectUnauthorized: true },
      max: 15,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 15000,
      keepAlive: true,
    });

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err);
    });
  }
  return global._postgresPool;
};

const pool = createPool();

export const db = drizzle(pool, { schema });
