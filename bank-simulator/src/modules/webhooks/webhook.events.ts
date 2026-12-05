import type { PoolClient } from 'pg';
import { v7 as uuidv7 } from 'uuid';
import { ValidationError } from '../../shared/errors.js';

export const WEBHOOK_EVENT_TYPES = [
  'transaction.booked',
  'transaction.updated',
  'transaction.failed',
  'transaction.reversed',
  'refund.booked',
  'balance.updated',
  'statement.available',
  'consent.expired',
  'consent.revoked',
] as const;

export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];

export const WEBHOOK_EVENT_SCHEMA_VERSION = '1.0' as const;

const EVENT_TYPE_SET = new Set<string>(WEBHOOK_EVENT_TYPES);

export interface WebhookEventEnvelope {
  readonly event_id: string;
  readonly event_type: WebhookEventType;
  readonly schema_version: typeof WEBHOOK_EVENT_SCHEMA_VERSION;
  readonly sequence: string;
  readonly occurred_at: string;
  readonly account_id: string | null;
  readonly consent_id: string | null;
  readonly simulated: true;
  readonly metadata: Record<string, unknown>;
}

export function isSupportedWebhookEventType(value: string): value is WebhookEventType {
  return EVENT_TYPE_SET.has(value);
}

export function normalizeWebhookEventTypes(rawTypes: unknown): WebhookEventType[] {
  if (!Array.isArray(rawTypes) || rawTypes.length === 0) {
    throw new ValidationError('event_types must be a non-empty array of supported BankSim event types.');
  }

  const normalized: WebhookEventType[] = [];
  for (const item of rawTypes) {
    if (typeof item !== 'string') {
      throw new ValidationError('Every entry in event_types must be a string.');
    }
    const clean = item.trim();
    if (!isSupportedWebhookEventType(clean)) {
      throw new ValidationError(`Unsupported webhook event_type "${clean}".`);
    }
    if (!normalized.includes(clean)) {
      normalized.push(clean);
    }
  }
  return normalized;
}

export function getRequiredScopeForWebhookEvent(
  eventType: WebhookEventType,
): 'transactions:read' | 'balances:read' | 'statements:read' | null {
  switch (eventType) {
    case 'transaction.booked':
    case 'transaction.updated':
    case 'transaction.failed':
    case 'transaction.reversed':
    case 'refund.booked':
      return 'transactions:read';
    case 'balance.updated':
      return 'balances:read';
    case 'statement.available':
      return 'statements:read';
    case 'consent.expired':
    case 'consent.revoked':
      return null;
  }
}

export interface EmitDomainEventInput {
  eventType: WebhookEventType;
  accountId?: string | null;
  consentId?: string | null;
  customerId?: string | null;
  valueDate?: string | null;
  metadata?: Record<string, unknown>;
}

/**
 * Inserts a versioned domain event inside an open PostgreSQL transaction.
 * The migration 0006 AFTER INSERT trigger atomically fans it out to eligible subscriptions.
 */
export async function emitDomainEventInTx(
  client: PoolClient,
  input: EmitDomainEventInput,
): Promise<{ event_id: string; sequence: string; occurred_at: string }> {
  if (!input.accountId && !input.consentId) {
    throw new ValidationError('Domain event requires at least accountId or consentId.');
  }

  const eventId = uuidv7();
  const res = await client.query<{ event_id: string; sequence: string; occurred_at: string }>(
    `INSERT INTO public.webhook_domain_events (
       event_id, event_type, schema_version, account_id, consent_id, customer_id, value_date, metadata
     ) VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8::jsonb)
     RETURNING event_id, sequence::text AS sequence, occurred_at`,
    [
      eventId,
      input.eventType,
      WEBHOOK_EVENT_SCHEMA_VERSION,
      input.accountId ?? null,
      input.consentId ?? null,
      input.customerId ?? null,
      input.valueDate ?? null,
      JSON.stringify(input.metadata ?? {}),
    ],
  );

  return {
    event_id: res.rows[0].event_id,
    sequence: res.rows[0].sequence,
    occurred_at: new Date(String(res.rows[0].occurred_at)).toISOString(),
  };
}
