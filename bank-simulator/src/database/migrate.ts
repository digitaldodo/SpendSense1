import { readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const CURRENT_DIR = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_MIGRATIONS_DIR = resolve(CURRENT_DIR, '../../migrations');

/**
 * Lists append-only SQL migration files in lexicographical order.
 * Full transactional migration execution is scheduled in Task 02.
 */
export function listMigrationFiles(migrationsDir: string = DEFAULT_MIGRATIONS_DIR): string[] {
  return readdirSync(migrationsDir)
    .filter((entry) => /^\d{4}_.+\.sql$/.test(entry))
    .sort((a, b) => a.localeCompare(b));
}
