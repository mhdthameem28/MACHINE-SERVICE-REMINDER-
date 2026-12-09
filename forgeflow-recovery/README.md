# ForgeFlow — Independent Recovery & Deployment Package

This package contains the complete source code, database schema, PostgreSQL SQL migrations, backup/restore scripts, and documentation needed to run **ForgeFlow (Abone Cut Pieces Tracking)** completely independently of Google AI Studio, Neon, or any specific hosting provider.

> **Important:** No live credentials, `DATABASE_URL`, `SESSION_SECRET`, API keys, or live Neon database dumps are included in this archive. See `snapshots/README.md` regarding `snapshots/legacy-2026-12-03-backup.sql` and run `scripts/backup-pg.sh` locally to pull a live `pg_dump` from your Neon database.

---

## Package Contents

- `server.ts`, `src/`, `public/`, `index.html`, `vite.config.ts`, `tsconfig.json`, `package.json`: Complete full-stack application (React + Vite frontend, Express + Drizzle ORM backend).
- `src/db/schema.ts` & `src/db/drizzle.config.ts`: Authoritative schema for all **12 PostgreSQL tables**.
- `drizzle/`: Generated PostgreSQL SQL migration files (`CREATE TABLE`, primary keys, unique constraints, foreign keys, `serial` sequences).
- `scripts/backup-pg.sh`: Full PostgreSQL backup via `pg_dump` (`.dump`, `.sql`, and `.schema.sql`).
- `scripts/restore-pg.sh`: Safe PostgreSQL restoration via `pg_restore` / `psql` with non-empty database protection.
- `scripts/verify-restore-test.sh`: Isolated test-database restoration & verification script.
- `scripts/backup-data.ts` & `scripts/import-data.ts`: Node.js `pg` fallback data export/import scripts using `DATABASE_URL`.
- `snapshots/legacy-2026-12-03-backup.sql`: Older pre-migration Cloud SQL data snapshot from 2026-12-03 (**not** a live Neon dump).
- `docs/AUTH_RECOVERY.md`: Standalone Email/Password & independent Firebase Google OAuth setup.
- `docs/DISASTER_RECOVERY.md`: Full disaster recovery runbook and external dependency replacement guide.

---

## 1. Prerequisites (Self-Hosted or Cloud VPS)

- **Node.js**: `v20.x` or `v22.x` LTS (`node -v`)
- **PostgreSQL**: `15+` or `16+` (self-hosted local/Docker PostgreSQL, AWS RDS, Supabase, Neon, etc.)
- **PostgreSQL Client Tools**: `pg_dump` and `psql` (`postgresql-client` package) for full backups and restores
- **OpenSSL**: For generating a cryptographically strong `SESSION_SECRET`

---

## 2. Step 1 — Take a Live Backup of Your Current Neon Database (Recommended First Step)

On your local computer or server where `postgresql-client` (`pg_dump`) is installed:

```bash
export DATABASE_URL="postgresql://YOUR_NEON_USER:YOUR_PASSWORD@YOUR_NEON_HOST/neondb?sslmode=require"
./scripts/backup-pg.sh ./backups
```

This generates three timestamped files inside `./backups/`:
- `forgeflow_<timestamp>.dump` (compressed custom archive for `pg_restore`, preserves all 12 tables, rows, constraints, indexes, and sequences)
- `forgeflow_<timestamp>.sql` (plain SQL script)
- `forgeflow_<timestamp>.schema.sql` (schema-only DDL)

---

## 3. Step 2 — Set Up PostgreSQL (Self-Hosted Example)

If hosting PostgreSQL on your own Linux server (Ubuntu/Debian):

```bash
sudo apt-get update
sudo apt-get install -y postgresql postgresql-contrib postgresql-client
sudo -u postgres psql -c "CREATE USER forgeflow_user WITH PASSWORD 'STRONG_DB_PASSWORD';"
sudo -u postgres psql -c "CREATE DATABASE forgeflow OWNER forgeflow_user;"
```

Or via Docker:

```bash
docker run -d \
  --name forgeflow-postgres \
  -e POSTGRES_USER=forgeflow_user \
  -e POSTGRES_PASSWORD=STRONG_DB_PASSWORD \
  -e POSTGRES_DB=forgeflow \
  -p 127.0.0.1:5432:5432 \
  -v forgeflow_pgdata:/var/lib/postgresql/data \
  --restart unless-stopped \
  postgres:16-alpine
```

---

## 4. Step 3 — Configure Environment Variables

Copy `.env.example` to `.env` and fill in your values:

```bash
cp .env.example .env
```

Generate a strong `SESSION_SECRET`:

```bash
openssl rand -hex 32
```

Minimum required `.env` values for independent operation:

```dotenv
NODE_ENV="production"
PORT="3000"
DATABASE_URL="postgresql://forgeflow_user:STRONG_DB_PASSWORD@127.0.0.1:5432/forgeflow?sslmode=disable"
SESSION_SECRET="<paste-64-char-hex-output-from-openssl>"
```

- For remote/cloud PostgreSQL with TLS, use `?sslmode=require` instead of `sslmode=disable`.
- Google OAuth (`FIREBASE_PROJECT_ID` / `VITE_FIREBASE_*`) and `SMTP_*` email alerts are **optional**—see `docs/AUTH_RECOVERY.md`.

---

## 5. Step 4 — Install Dependencies & Build

```bash
npm install
npm run lint
npm run build
```

- `npm run build` compiles the React + Vite frontend into `./dist`.
- In production (`NODE_ENV=production`), `server.ts` serves both the API (`/api/*`) and the built frontend (`./dist/index.html`) on `0.0.0.0:$PORT`.

---

## 6. Step 5 — Restore Database Schema & Data

### Option A: Restore from a complete `pg_dump` archive (Recommended)

```bash
./scripts/restore-pg.sh ./backups/forgeflow_<timestamp>.dump
```

### Option B: Fresh database using Drizzle migrations + SQL data snapshot

```bash
npm run db:migrate
npm run db:restore -- ./snapshots/legacy-2026-12-03-backup.sql
```

*(Replace the path above with a newer `backup-data.ts` SQL export if applicable.)*

---

## 7. Step 6 — Run in Production

Start directly:

```bash
NODE_ENV=production npm start
```

### Recommended Linux `systemd` Service (`/etc/systemd/system/forgeflow.service`)

```ini
[Unit]
Description=ForgeFlow Production Tracker
After=network.target postgresql.service

[Service]
Type=simple
User=www-data
WorkingDirectory=/opt/forgeflow
EnvironmentFile=/opt/forgeflow/.env
ExecStart=/usr/bin/npm start
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

### Reverse Proxy (HTTPS)

Place **Caddy** or **Nginx + Certbot** in front of `http://127.0.0.1:3000` so users access ForgeFlow over `https://` (required for `Strict-Transport-Security`, secure auth flows, and Google OAuth).

---

## 8. Automated Daily Backups (`cron`)

Add a daily cron job (`crontab -e`) to snapshot your PostgreSQL database automatically:

```cron
0 2 * * * cd /opt/forgeflow && /opt/forgeflow/scripts/backup-pg.sh /var/backups/forgeflow >> /var/log/forgeflow-backup.log 2>&1
```

Replicate `/var/backups/forgeflow` to off-server storage (S3, Backblaze B2, rsync, or encrypted offline drive).
