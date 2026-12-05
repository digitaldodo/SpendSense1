import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';
import { withTransaction } from './pool.js';

const CURRENT_DIR = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_MIGRATIONS_DIR = resolve(CURRENT_DIR, '../../migrations');
const MIGRATION_LOCK_KEY = 724001;

/**
 * Lists append-only SQL migration files in lexicographical order.
 */
export function listMigrationFiles(migrationsDir: string = DEFAULT_MIGRATIONS_DIR): string[] {
  return readdirSync(migrationsDir)
    .filter((entry) => /^\d{4}_.+\.sql$/.test(entry))
    .sort((a, b) => a.localeCompare(b));
}

/**
 * Applies all unapplied BankSim migrations in order inside advisory-locked PostgreSQL transactions.
 * Returns filenames applied during this invocation.
 */
export async function runMigrations(
  pool: Pool,
  migrationsDir: string = DEFAULT_MIGRATIONS_DIR,
): Promise<string[]> {
  const files = listMigrationFiles(migrationsDir);
  const newlyApplied: string[] = [];

  await withTransaction(pool, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK_KEY]);

    // Bootstrap version table on clean database before checking applied versions.
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.banksim_schema_migrations (
        version     TEXT PRIMARY KEY,
        applied_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);

    const appliedRows = await client.query<{ version: string }>(
      'SELECT version FROM public.banksim_schema_migrations',
    );
    const applied = new Set(appliedRows.rows.map((r) => r.version));

    for (const file of files) {
      if (applied.has(file)) {
        continue;
      }
      const sql = readFileSync(join(migrationsDir, file), 'utf8');
      await client.query(sql);
      await client.query(
        'INSERT INTO public.banksim_schema_migrations (version) VALUES ($1) ON CONFLICT DO NOTHING',
        [file],
      );
      newlyApplied.push(file);
    }
  });

  return newlyApplied;
}
