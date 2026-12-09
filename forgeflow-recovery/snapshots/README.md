# Snapshots Directory

## Important Distinction

* **`legacy-2026-12-03-backup.sql`**: This is a **static data-only snapshot exported on 2026-12-03** from the original pre-migration Cloud SQL PostgreSQL database (1,099 rows across 12 tables, including 542 parts).
* **It is NOT a live backup of your current Neon database.** Any production changes made after 2026-12-03 are **not** in this file.

## Taking a Live Neon Backup

Before storing this recovery package offline, run `scripts/backup-pg.sh` on a machine with PostgreSQL client tools (`pg_dump`) and your Neon `DATABASE_URL`:

```bash
export DATABASE_URL="postgresql://..."
./scripts/backup-pg.sh ./backups
```

That creates a complete, current `.dump` and `.sql` archive containing your live schema, constraints, indexes, sequences, and production records.
