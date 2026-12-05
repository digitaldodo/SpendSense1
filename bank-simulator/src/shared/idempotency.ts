import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { withTransaction } from '../database/pool.js';
import { IdempotencyConflictError, ValidationError } from './errors.js';

function canonicalSerialize(value: unknown): string {
  if (value === null || value === undefined) {
    return 'null';
  }
  if (typeof value === 'bigint') {
    return JSON.stringify(value.toString(10));
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalSerialize(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalSerialize(v)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

export function hashCanonicalRequest(payload: unknown): string {
  return createHash('sha256').update(canonicalSerialize(payload)).digest('hex');
}

export function parseOptionalIdempotencyKey(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  if (typeof value !== 'string') {
    throw new ValidationError('idempotency_key must be a string.');
  }
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > 128) {
    throw new ValidationError('idempotency_key must be between 1 and 128 characters.');
  }
  return trimmed;
}

export interface IdempotentExecutionResult<T> {
  statusCode: number;
  body: T;
  idempotentReplay: boolean;
}

/**
 * Runs a PostgreSQL transaction protected by a transactional unique lock on idempotency_records.
 * Concurrent requests sharing the same (scope, key) wait for the first transaction's commit or rollback.
 */
export async function executeIdempotentTransaction<T extends Record<string, unknown>>(
  pool: Pool,
  scope: string,
  idempotencyKey: string | undefined,
  canonicalPayload: unknown,
  fn: (client: PoolClient) => Promise<{ statusCode: number; body: T }>,
): Promise<IdempotentExecutionResult<T>> {
  if (!idempotencyKey) {
    return withTransaction(pool, async (client) => {
      const result = await fn(client);
      return { ...result, idempotentReplay: false };
    });
  }

  const requestHash = hashCanonicalRequest(canonicalPayload);

  return withTransaction(pool, async (client) => {
    const claimed = await client.query<{ scope: string }>(
      `INSERT INTO public.idempotency_records (
         scope, idempotency_key, request_hash, status, response_status, response_body
       ) VALUES ($1, $2, $3, 'PROCESSING', 202, '{}'::jsonb)
       ON CONFLICT (scope, idempotency_key) DO NOTHING
       RETURNING scope`,
      [scope, idempotencyKey, requestHash],
    );

    if (claimed.rowCount === 0) {
      const existing = await client.query<{
        request_hash: string;
        status: string;
        response_status: number;
        response_body: T;
      }>(
        `SELECT request_hash, status, response_status, response_body
         FROM public.idempotency_records
         WHERE scope = $1 AND idempotency_key = $2
         FOR UPDATE`,
        [scope, idempotencyKey],
      );

      const record = existing.rows[0];
      if (!record) {
        throw new IdempotencyConflictError('Idempotency lock state was invalidated concurrently; retry safely.');
      }

      if (record.request_hash !== requestHash) {
        throw new IdempotencyConflictError();
      }

      return {
        statusCode: record.response_status,
        body: record.response_body,
        idempotentReplay: true,
      };
    }

    const result = await fn(client);

    await client.query(
      `UPDATE public.idempotency_records
       SET status = 'COMPLETED',
           response_status = $3,
           response_body = $4::jsonb
       WHERE scope = $1 AND idempotency_key = $2`,
      [scope, idempotencyKey, result.statusCode, JSON.stringify(result.body)],
    );

    return { ...result, idempotentReplay: false };
  });
}
