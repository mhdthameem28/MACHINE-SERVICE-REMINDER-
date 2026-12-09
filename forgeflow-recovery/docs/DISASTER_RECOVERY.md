# ForgeFlow Disaster Recovery & External Dependency Guide

## 1. External Services Matrix & Replacements

| Component | Current Service | Required? | Independent Replacement |
| :--- | :--- | :--- | :--- |
| **App Hosting & Build** | Google AI Studio / Cloud Run | No | Any Linux/Windows VPS, Docker host, Railway, Render, Fly.io, or on-prem Node.js server (`npm install && npm run build && NODE_ENV=production npm start`). |
| **PostgreSQL Database** | Neon (`DATABASE_URL`) | **Yes** | Any PostgreSQL 15/16+ server (self-hosted Linux/Docker PostgreSQL, AWS RDS, Supabase, DigitalOcean Managed Postgres). Zero code changes needed—just update `DATABASE_URL`. |
| **Google OAuth** | Firebase Auth | Optional | Use built-in Email/Password auth (`SESSION_SECRET`) with zero external services, OR create your own Firebase project (`docs/AUTH_RECOVERY.md`). |
| **Email Alerts** | SMTP (`SMTP_*` env vars) | Optional | Any SMTP relay (Postmark, Mailgun, Amazon SES, Google Workspace SMTP, local Postfix). App works normally if `SMTP_HOST` is blank. |
| **Google Fonts** | `fonts.googleapis.com` in `index.html` | Optional | Falls back cleanly to system fonts if offline, or self-host Inter/JetBrains Mono. |
| **Gemini AI SDK** | Listed in earlier root `package.json` | **No** | Completely unused by ForgeFlow; already removed from the recovery `package.json`. |

---

## 2. All 12 PostgreSQL Tables Preserved in Schema & Backups

All 12 tables and their foreign-key relationships are defined in `src/db/schema.ts` and `drizzle/`:

1. `users` (auth accounts, roles, active status)
2. `materials` (raw material master & reorder thresholds)
3. `stages` (configurable production workflow stages)
4. `parts` (cut-piece / finished part master & reorder thresholds)
5. `email_recipients` (alert mailing list)
6. `batches` (production batches referencing `materials`, `stages`, `users`)
7. `batch_stage_history` (stage transitions & rejections referencing `batches`, `stages`, `users`)
8. `scrap_logs` (scrap quantities & reasons referencing `batches`, `materials`, `stages`, `users`)
9. `stock_movements` (immutable raw material ledger referencing `materials`, `batches`, `users`)
10. `part_stock_movements` (immutable part inventory ledger referencing `parts`, `batches`, `users`)
11. `notifications` (in-app & email dispatch records referencing `users`)
12. `audit_log` (security & operational audit trail referencing `users`)

---

## 3. How to Test Backup & Restoration Safely (Without Touching Production)

**NEVER run restoration tests against your production `DATABASE_URL`.** Always spin up a disposable local PostgreSQL test database first.

### Step 1: Start a Disposable Local PostgreSQL Test Instance (Docker)

```bash
docker run -d \
  --name forgeflow-restore-test \
  -e POSTGRES_USER=testuser \
  -e POSTGRES_PASSWORD=testpass \
  -e POSTGRES_DB=forgeflow_test \
  -p 127.0.0.1:55432:5432 \
  postgres:16-alpine
```

### Step 2: Capture a Fresh Live Backup From Production (Read-Only)

```bash
export DATABASE_URL="postgresql://YOUR_PROD_USER:YOUR_PROD_PASS@YOUR_PROD_HOST/neondb?sslmode=require"
./scripts/backup-pg.sh ./backups
```

### Step 3: Run Isolated Verification Against the Test Database

```bash
export TEST_DATABASE_URL="postgresql://testuser:testpass@127.0.0.1:55432/forgeflow_test?sslmode=disable"
./scripts/verify-restore-test.sh ./backups/forgeflow_<timestamp>.dump
```

`verify-restore-test.sh`:
- Refuses to proceed if `TEST_DATABASE_URL` equals `DATABASE_URL`.
- Restores the `.dump` (tables, rows, primary keys, unique constraints, foreign keys, indexes, and sequences).
- Checks that all **12 expected tables** report `OK` and prints per-table row counts and constraint counts.

### Step 4: Boot the App Against the Test Database

```bash
DATABASE_URL="$TEST_DATABASE_URL" \
SESSION_SECRET="$(openssl rand -hex 32)" \
NODE_ENV=production \
PORT=3100 \
npm start
```

Open `http://127.0.0.1:3100`, sign in with an admin email/password, and verify dashboard balances, batches, parts, and reports match production.

### Step 5: Clean Up Test Container

```bash
docker rm -f forgeflow-restore-test
```

---

## 4. Full Disaster Recovery Procedure (New Server From Scratch)

1. Provision a new Linux/Docker host with Node.js 20/22 LTS and PostgreSQL 16.
2. Extract `forgeflow-recovery.tar.gz` to `/opt/forgeflow`.
3. Create PostgreSQL database and user (`README.md` Section 3).
4. Configure `/opt/forgeflow/.env` with the new `DATABASE_URL` and a strong `SESSION_SECRET` (`openssl rand -hex 32`).
5. Restore your latest verified `.dump` backup:
   ```bash
   ./scripts/restore-pg.sh /path/to/forgeflow_<timestamp>.dump
   ```
6. Install dependencies and build:
   ```bash
   npm install
   npm run build
   ```
7. Start ForgeFlow behind HTTPS (`Caddy`/`Nginx`) with `NODE_ENV=production npm start`.
8. Optionally update Firebase Authorized Domains or configure a new Firebase project (`docs/AUTH_RECOVERY.md`) if Google Sign-In is needed.
