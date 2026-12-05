import pg, { Pool, type PoolClient } from 'pg';

// Keep PostgreSQL DATE (OID 1082) as raw YYYY-MM-DD strings without local-TZ Date conversion.
pg.types.setTypeParser(1082, (value: string) => value);

export interface DatabaseCheckResult {
  status: 'ok' | 'unconfigured' | 'error';
  latencyMs?: number;
  detail?: string;
}

export type ReadinessChecker = () => Promise<DatabaseCheckResult>;

/**
 * Instantiates an isolated PostgreSQL connection pool for BankSim.
 */
export function createDatabasePool(connectionString: string): Pool {
  return new Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 3_000,
  });
}

/**
 * Executes a callback inside an explicit ACID PostgreSQL transaction (`BEGIN` ... `COMMIT`/`ROLLBACK`).
 */
export async function withTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Ignore secondary rollback errors so the original root cause propagates.
    }
    throw err;
  } finally {
    client.release();
  }
}

function sanitizeDbError(err: unknown): string {
  if (!(err instanceof Error)) {
    return 'PostgreSQL readiness check failed';
  }
  // Never reflect credentials or full connection URIs in health/readiness output.
  return err.message.replace(/postgres(?:ql)?:\/\/[^\s]+/gi, '[REDACTED_POSTGRES_URI]');
}

/**
 * Executes an honest PostgreSQL readiness query (`SELECT 1`).
 * Never returns ready when BANKSIM_DATABASE_URL is absent or unreachable.
 */
export async function checkDatabaseReadiness(pool: Pool | null): Promise<DatabaseCheckResult> {
  if (!pool) {
    return {
      status: 'unconfigured',
      detail: 'BANKSIM_DATABASE_URL is not configured',
    };
  }

  const startedAt = performance.now();
  try {
    await pool.query('SELECT 1 AS ok');
    const latencyMs = Math.round((performance.now() - startedAt) * 100) / 100;
    return { status: 'ok', latencyMs };
  } catch (err) {
    return {
      status: 'error',
      detail: sanitizeDbError(err),
    };
  }
}
