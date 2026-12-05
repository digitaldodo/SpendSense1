import type { Pool } from 'pg';
import { v7 as uuidv7 } from 'uuid';
import type { BankSimConfig } from '../../config/index.js';
import { withTransaction } from '../../database/pool.js';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../../shared/errors.js';
import {
  decryptSubscriptionSecret,
  encryptSubscriptionSecret,
  generateWebhookSigningSecret,
} from './webhook.crypto.js';
import {
  getRequiredScopeForWebhookEvent,
  normalizeWebhookEventTypes,
  type WebhookEventType,
} from './webhook.events.js';
import { validateWebhookCallbackUrl } from './webhook.ssrf.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type WebhookSubscriptionStatus = 'ACTIVE' | 'PAUSED' | 'REVOKED';
export type WebhookDeliveryStatus =
  | 'PENDING'
  | 'PROCESSING'
  | 'RETRY_SCHEDULED'
  | 'DELIVERED'
  | 'DEAD_LETTER'
  | 'CANCELLED';

export interface WebhookSubscriptionDTO {
  id: string;
  client_id: string;
  consent_id: string;
  callback_url: string;
  event_types: WebhookEventType[];
  secret_hint: string;
  description: string | null;
  status: WebhookSubscriptionStatus;
  revoked_at: string | null;
  revocation_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface WebhookDeliverySummaryDTO {
  id: string;
  event_id: string;
  event_type: WebhookEventType;
  event_sequence: string;
  account_id: string | null;
  consent_id: string | null;
  subscription_id: string;
  status: WebhookDeliveryStatus;
  attempt_count: number;
  max_attempts: number;
  next_attempt_at: string;
  lease_owner: string | null;
  lease_expires_at: string | null;
  last_attempt_at: string | null;
  last_http_status: number | null;
  last_error_code: string | null;
  last_error_message: string | null;
  delivered_at: string | null;
  dead_lettered_at: string | null;
  replay_count: number;
  last_replayed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface WebhookAttemptDTO {
  id: string;
  delivery_id: string;
  attempt_number: number;
  worker_id: string;
  outcome: string;
  http_status: number | null;
  response_snippet: string | null;
  error_code: string | null;
  error_message: string | null;
  duration_ms: number;
  request_timestamp_epoch: string;
  attempted_at: string;
}

export class BankWebhookService {
  private readonly masterKeyMaterial: string;

  constructor(
    private readonly pool: Pool,
    private readonly config: BankSimConfig,
  ) {
    const rawKey =
      config.webhookSigningSecret ||
      config.jwtSecret ||
      'banksim-sandbox-dev-webhook-master-key-do-not-use-in-prod';
    if (config.env === 'production' && (!config.webhookSigningSecret || config.webhookSigningSecret.length < 32)) {
      throw new Error('BANKSIM_WEBHOOK_SIGNING_SECRET (>= 32 chars) is required in production.');
    }
    this.masterKeyMaterial = rawKey;
  }

  decryptSecret(encrypted: string): string {
    return decryptSubscriptionSecret(encrypted, this.masterKeyMaterial);
  }

  private mapSubscriptionRow(row: Record<string, unknown>): WebhookSubscriptionDTO {
    return {
      id: String(row.id),
      client_id: String(row.client_id),
      consent_id: String(row.consent_id),
      callback_url: String(row.callback_url),
      event_types: Array.isArray(row.event_types) ? (row.event_types as WebhookEventType[]) : [],
      secret_hint: String(row.secret_hint),
      description: row.description ? String(row.description) : null,
      status: String(row.status) as WebhookSubscriptionStatus,
      revoked_at: row.revoked_at ? new Date(String(row.revoked_at)).toISOString() : null,
      revocation_reason: row.revocation_reason ? String(row.revocation_reason) : null,
      created_at: new Date(String(row.created_at)).toISOString(),
      updated_at: new Date(String(row.updated_at)).toISOString(),
    };
  }

  private mapDeliveryRow(row: Record<string, unknown>): WebhookDeliverySummaryDTO {
    return {
      id: String(row.id),
      event_id: String(row.event_id),
      event_type: String(row.event_type) as WebhookEventType,
      event_sequence: String(row.event_sequence),
      account_id: row.account_id ? String(row.account_id) : null,
      consent_id: row.consent_id ? String(row.consent_id) : null,
      subscription_id: String(row.subscription_id),
      status: String(row.status) as WebhookDeliveryStatus,
      attempt_count: Number(row.attempt_count),
      max_attempts: Number(row.max_attempts),
      next_attempt_at: new Date(String(row.next_attempt_at)).toISOString(),
      lease_owner: row.lease_owner ? String(row.lease_owner) : null,
      lease_expires_at: row.lease_expires_at ? new Date(String(row.lease_expires_at)).toISOString() : null,
      last_attempt_at: row.last_attempt_at ? new Date(String(row.last_attempt_at)).toISOString() : null,
      last_http_status: row.last_http_status === null || row.last_http_status === undefined
        ? null
        : Number(row.last_http_status),
      last_error_code: row.last_error_code ? String(row.last_error_code) : null,
      last_error_message: row.last_error_message ? String(row.last_error_message) : null,
      delivered_at: row.delivered_at ? new Date(String(row.delivered_at)).toISOString() : null,
      dead_lettered_at: row.dead_lettered_at ? new Date(String(row.dead_lettered_at)).toISOString() : null,
      replay_count: Number(row.replay_count),
      last_replayed_at: row.last_replayed_at ? new Date(String(row.last_replayed_at)).toISOString() : null,
      created_at: new Date(String(row.created_at)).toISOString(),
      updated_at: new Date(String(row.updated_at)).toISOString(),
    };
  }

  private async validateConsentBinding(
    queryable: { query: Pool['query'] },
    clientId: string,
    consentId: string,
    eventTypes: readonly WebhookEventType[],
  ): Promise<void> {
    const consentRes = await queryable.query<{
      id: string;
      client_id: string;
      scopes: string[];
      status: string;
      expires_at: string;
      revoked_at: string | null;
    }>(
      `SELECT id, client_id, scopes, status, expires_at, revoked_at
       FROM public.consents WHERE id = $1`,
      [consentId],
    );

    const consent = consentRes.rows[0];
    if (!consent) {
      throw new NotFoundError(`Consent ${consentId} not found.`);
    }
    if (consent.client_id !== clientId) {
      throw new ForbiddenError(
        'Consent does not belong to the authenticated client.',
        'CLIENT_CONSENT_MISMATCH',
      );
    }
    if (consent.status === 'REVOKED' || consent.revoked_at !== null) {
      throw new ForbiddenError('Cannot bind webhook subscription to a revoked consent.', 'CONSENT_REVOKED');
    }
    if (consent.status === 'EXPIRED' || new Date(consent.expires_at).getTime() <= Date.now()) {
      throw new ForbiddenError('Cannot bind webhook subscription to an expired consent.', 'CONSENT_EXPIRED');
    }
    if (consent.status !== 'ACTIVE') {
      throw new ForbiddenError(
        `Consent is ${consent.status}; customer approval is required before subscribing.`,
        'CONSENT_NOT_ACTIVE',
      );
    }

    for (const evt of eventTypes) {
      const reqScope = getRequiredScopeForWebhookEvent(evt);
      if (reqScope && !consent.scopes.includes(reqScope)) {
        throw new ForbiddenError(
          `Consent ${consentId} lacks required scope "${reqScope}" for webhook event "${evt}".`,
          'INSUFFICIENT_SCOPE',
        );
      }
    }
  }

  async createSubscription(
    clientId: string,
    rawBody: unknown,
  ): Promise<{ subscription: WebhookSubscriptionDTO; signing_secret: string }> {
    if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
      throw new ValidationError('Request body must be a JSON object.');
    }
    const body = rawBody as Record<string, unknown>;

    const consentId = typeof body.consent_id === 'string' ? body.consent_id.trim() : '';
    if (!UUID_REGEX.test(consentId)) {
      throw new ValidationError('consent_id must be a valid UUID.');
    }

    const callbackUrl = validateWebhookCallbackUrl(body.callback_url, {
      env: this.config.env,
      allowlist: this.config.webhookAllowlist,
    });
    const eventTypes = normalizeWebhookEventTypes(body.event_types);

    const description =
      typeof body.description === 'string' && body.description.trim()
        ? body.description.trim().slice(0, 240)
        : null;

    let signingSecret: string;
    if (body.signing_secret !== undefined) {
      if (typeof body.signing_secret !== 'string' || body.signing_secret.length < 32) {
        throw new ValidationError('Custom signing_secret must be at least 32 characters long.');
      }
      signingSecret = body.signing_secret;
    } else {
      signingSecret = generateWebhookSigningSecret();
    }

    const encryptedSecret = encryptSubscriptionSecret(signingSecret, this.masterKeyMaterial);
    const secretHint = `...${signingSecret.slice(-4)}`;
    const subId = uuidv7();

    const row = await withTransaction(this.pool, async (client) => {
      await this.validateConsentBinding(client, clientId, consentId, eventTypes);

      const res = await client.query<Record<string, unknown>>(
        `INSERT INTO public.webhook_subscriptions (
           id, client_id, consent_id, callback_url, event_types,
           signing_secret_enc, secret_hint, description, status, max_attempts
         ) VALUES ($1, $2, $3, $4, $5::text[], $6, $7, $8, 'ACTIVE', $9)
         RETURNING *`,
        [
          subId,
          clientId,
          consentId,
          callbackUrl,
          eventTypes,
          encryptedSecret,
          secretHint,
          description,
          this.config.webhookMaxAttempts,
        ],
      );
      return res.rows[0];
    });

    return {
      subscription: this.mapSubscriptionRow(row),
      signing_secret: signingSecret,
    };
  }

  async listSubscriptions(
    clientId: string,
    consentId?: string,
  ): Promise<WebhookSubscriptionDTO[]> {
    if (consentId !== undefined && !UUID_REGEX.test(consentId)) {
      throw new ValidationError('consent_id filter must be a valid UUID.');
    }

    const res = await this.pool.query<Record<string, unknown>>(
      consentId
        ? `SELECT * FROM public.webhook_subscriptions
           WHERE client_id = $1 AND consent_id = $2
           ORDER BY created_at DESC`
        : `SELECT * FROM public.webhook_subscriptions
           WHERE client_id = $1
           ORDER BY created_at DESC`,
      consentId ? [clientId, consentId] : [clientId],
    );

    return res.rows.map((r) => this.mapSubscriptionRow(r));
  }

  async getSubscription(
    clientId: string,
    subscriptionId: string,
  ): Promise<{
    subscription: WebhookSubscriptionDTO;
    delivery_stats: Record<WebhookDeliveryStatus, number>;
  }> {
    if (!UUID_REGEX.test(subscriptionId)) {
      throw new ValidationError('subscriptionId must be a valid UUID.');
    }

    const res = await this.pool.query<Record<string, unknown>>(
      'SELECT * FROM public.webhook_subscriptions WHERE id = $1',
      [subscriptionId],
    );
    if (res.rowCount === 0) {
      throw new NotFoundError(`Webhook subscription ${subscriptionId} not found.`);
    }
    const row = res.rows[0];
    if (String(row.client_id) !== clientId) {
      throw new ForbiddenError('Webhook subscription belongs to a different client.');
    }

    const statsRes = await this.pool.query<{ status: WebhookDeliveryStatus; cnt: string }>(
      `SELECT status, count(*)::text AS cnt
       FROM public.webhook_deliveries
       WHERE subscription_id = $1
       GROUP BY status`,
      [subscriptionId],
    );
    const stats: Record<WebhookDeliveryStatus, number> = {
      PENDING: 0,
      PROCESSING: 0,
      RETRY_SCHEDULED: 0,
      DELIVERED: 0,
      DEAD_LETTER: 0,
      CANCELLED: 0,
    };
    for (const s of statsRes.rows) {
      stats[s.status] = Number(s.cnt);
    }

    return {
      subscription: this.mapSubscriptionRow(row),
      delivery_stats: stats,
    };
  }

  async updateSubscription(
    clientId: string,
    subscriptionId: string,
    rawBody: unknown,
  ): Promise<{ subscription: WebhookSubscriptionDTO; signing_secret?: string }> {
    if (!UUID_REGEX.test(subscriptionId)) {
      throw new ValidationError('subscriptionId must be a valid UUID.');
    }
    if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
      throw new ValidationError('Request body must be a JSON object.');
    }
    const body = rawBody as Record<string, unknown>;

    return withTransaction(this.pool, async (client) => {
      const existingRes = await client.query<Record<string, unknown>>(
        'SELECT * FROM public.webhook_subscriptions WHERE id = $1 FOR UPDATE',
        [subscriptionId],
      );
      if (existingRes.rowCount === 0) {
        throw new NotFoundError(`Webhook subscription ${subscriptionId} not found.`);
      }
      const existing = existingRes.rows[0];
      if (String(existing.client_id) !== clientId) {
        throw new ForbiddenError('Webhook subscription belongs to a different client.');
      }
      if (String(existing.status) === 'REVOKED') {
        throw new ConflictError('Revoked webhook subscriptions cannot be modified.');
      }

      const nextCallbackUrl =
        body.callback_url !== undefined
          ? validateWebhookCallbackUrl(body.callback_url, {
              env: this.config.env,
              allowlist: this.config.webhookAllowlist,
            })
          : String(existing.callback_url);

      const nextEventTypes =
        body.event_types !== undefined
          ? normalizeWebhookEventTypes(body.event_types)
          : (existing.event_types as WebhookEventType[]);

      let nextStatus = String(existing.status) as WebhookSubscriptionStatus;
      if (body.status !== undefined) {
        if (body.status !== 'ACTIVE' && body.status !== 'PAUSED') {
          throw new ValidationError('status update must be ACTIVE or PAUSED (use DELETE to revoke).');
        }
        nextStatus = body.status;
      }

      const nextDescription =
        body.description === undefined
          ? (existing.description ? String(existing.description) : null)
          : body.description === null
            ? null
            : String(body.description).trim().slice(0, 240);

      if (nextStatus === 'ACTIVE' || body.event_types !== undefined) {
        await this.validateConsentBinding(client, clientId, String(existing.consent_id), nextEventTypes);
      }

      let rotatedSecretPlain: string | undefined;
      let nextSecretEnc = String(existing.signing_secret_enc);
      let nextSecretHint = String(existing.secret_hint);

      if (body.rotate_secret === true) {
        rotatedSecretPlain = generateWebhookSigningSecret();
        nextSecretEnc = encryptSubscriptionSecret(rotatedSecretPlain, this.masterKeyMaterial);
        nextSecretHint = `...${rotatedSecretPlain.slice(-4)}`;
      }

      const updated = await client.query<Record<string, unknown>>(
        `UPDATE public.webhook_subscriptions
         SET callback_url = $2,
             event_types = $3::text[],
             status = $4,
             description = $5,
             signing_secret_enc = $6,
             secret_hint = $7
         WHERE id = $1
         RETURNING *`,
        [
          subscriptionId,
          nextCallbackUrl,
          nextEventTypes,
          nextStatus,
          nextDescription,
          nextSecretEnc,
          nextSecretHint,
        ],
      );

      return {
        subscription: this.mapSubscriptionRow(updated.rows[0]),
        ...(rotatedSecretPlain ? { signing_secret: rotatedSecretPlain } : {}),
      };
    });
  }

  async revokeSubscription(
    clientId: string,
    subscriptionId: string,
    reason?: string,
  ): Promise<WebhookSubscriptionDTO> {
    if (!UUID_REGEX.test(subscriptionId)) {
      throw new ValidationError('subscriptionId must be a valid UUID.');
    }
    const cleanReason = reason?.trim() || 'Revoked by registered client';

    return withTransaction(this.pool, async (client) => {
      const existingRes = await client.query<Record<string, unknown>>(
        'SELECT * FROM public.webhook_subscriptions WHERE id = $1 FOR UPDATE',
        [subscriptionId],
      );
      if (existingRes.rowCount === 0) {
        throw new NotFoundError(`Webhook subscription ${subscriptionId} not found.`);
      }
      if (String(existingRes.rows[0].client_id) !== clientId) {
        throw new ForbiddenError('Webhook subscription belongs to a different client.');
      }

      const updated = await client.query<Record<string, unknown>>(
        `UPDATE public.webhook_subscriptions
         SET status = 'REVOKED',
             revoked_at = COALESCE(revoked_at, now()),
             revocation_reason = COALESCE(revocation_reason, $2)
         WHERE id = $1
         RETURNING *`,
        [subscriptionId, cleanReason],
      );

      await client.query(
        `UPDATE public.webhook_deliveries
         SET status = 'CANCELLED',
             last_error_code = COALESCE(last_error_code, 'SUBSCRIPTION_REVOKED'),
             last_error_message = COALESCE(last_error_message, 'Webhook subscription was revoked.'),
             lease_owner = NULL,
             lease_expires_at = NULL
         WHERE subscription_id = $1
           AND status IN ('PENDING', 'RETRY_SCHEDULED')`,
        [subscriptionId],
      );

      return this.mapSubscriptionRow(updated.rows[0]);
    });
  }

  async listDeliveries(
    clientId: string,
    subscriptionId: string,
    filters: { status?: string; limit?: number } = {},
  ): Promise<WebhookDeliverySummaryDTO[]> {
    await this.getSubscription(clientId, subscriptionId);

    const limit = filters.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new ValidationError('limit must be an integer between 1 and 100.');
    }

    const params: unknown[] = [subscriptionId];
    let statusClause = '';
    if (filters.status) {
      const cleanStatus = filters.status.trim().toUpperCase();
      if (
        !['PENDING', 'PROCESSING', 'RETRY_SCHEDULED', 'DELIVERED', 'DEAD_LETTER', 'CANCELLED'].includes(
          cleanStatus,
        )
      ) {
        throw new ValidationError(`Invalid delivery status filter "${filters.status}".`);
      }
      params.push(cleanStatus);
      statusClause = `AND d.status = $${params.length}`;
    }

    params.push(limit);
    const res = await this.pool.query<Record<string, unknown>>(
      `SELECT d.*,
              e.event_type,
              e.sequence::text AS event_sequence,
              e.account_id,
              e.consent_id
       FROM public.webhook_deliveries d
       JOIN public.webhook_domain_events e ON e.event_id = d.event_id
       WHERE d.subscription_id = $1
       ${statusClause}
       ORDER BY e.sequence DESC, d.created_at DESC
       LIMIT $${params.length}`,
      params,
    );

    return res.rows.map((r) => this.mapDeliveryRow(r));
  }

  async getDeliveryDetail(
    clientId: string,
    deliveryId: string,
  ): Promise<{
    delivery: WebhookDeliverySummaryDTO;
    event: Record<string, unknown>;
    attempts: WebhookAttemptDTO[];
  }> {
    if (!UUID_REGEX.test(deliveryId)) {
      throw new ValidationError('deliveryId must be a valid UUID.');
    }

    const res = await this.pool.query<Record<string, unknown>>(
      `SELECT d.*,
              s.client_id AS owner_client_id,
              e.event_type,
              e.schema_version,
              e.sequence::text AS event_sequence,
              e.account_id,
              e.consent_id,
              e.metadata,
              e.occurred_at
       FROM public.webhook_deliveries d
       JOIN public.webhook_subscriptions s ON s.id = d.subscription_id
       JOIN public.webhook_domain_events e ON e.event_id = d.event_id
       WHERE d.id = $1`,
      [deliveryId],
    );

    if (res.rowCount === 0) {
      throw new NotFoundError(`Webhook delivery ${deliveryId} not found.`);
    }
    const row = res.rows[0];
    if (String(row.owner_client_id) !== clientId) {
      throw new ForbiddenError('Webhook delivery belongs to a different client.');
    }

    const attemptsRes = await this.pool.query<Record<string, unknown>>(
      `SELECT * FROM public.webhook_delivery_attempts
       WHERE delivery_id = $1
       ORDER BY attempt_number ASC`,
      [deliveryId],
    );

    return {
      delivery: this.mapDeliveryRow(row),
      event: {
        event_id: String(row.event_id),
        event_type: String(row.event_type),
        schema_version: String(row.schema_version),
        sequence: String(row.event_sequence),
        account_id: row.account_id ? String(row.account_id) : null,
        consent_id: row.consent_id ? String(row.consent_id) : null,
        occurred_at: new Date(String(row.occurred_at)).toISOString(),
        simulated: true,
        metadata: row.metadata,
      },
      attempts: attemptsRes.rows.map((a) => ({
        id: String(a.id),
        delivery_id: String(a.delivery_id),
        attempt_number: Number(a.attempt_number),
        worker_id: String(a.worker_id),
        outcome: String(a.outcome),
        http_status: a.http_status === null || a.http_status === undefined ? null : Number(a.http_status),
        response_snippet: a.response_snippet ? String(a.response_snippet) : null,
        error_code: a.error_code ? String(a.error_code) : null,
        error_message: a.error_message ? String(a.error_message) : null,
        duration_ms: Number(a.duration_ms),
        request_timestamp_epoch: String(a.request_timestamp_epoch),
        attempted_at: new Date(String(a.attempted_at)).toISOString(),
      })),
    };
  }

  async replayDelivery(
    clientId: string,
    deliveryId: string,
  ): Promise<WebhookDeliverySummaryDTO> {
    if (!UUID_REGEX.test(deliveryId)) {
      throw new ValidationError('deliveryId must be a valid UUID.');
    }

    return withTransaction(this.pool, async (client) => {
      const res = await client.query<Record<string, unknown>>(
        `SELECT d.*,
                s.client_id AS owner_client_id,
                s.status AS sub_status,
                s.consent_id AS sub_consent_id,
                e.event_type,
                e.sequence::text AS event_sequence,
                e.account_id,
                e.consent_id
         FROM public.webhook_deliveries d
         JOIN public.webhook_subscriptions s ON s.id = d.subscription_id
         JOIN public.webhook_domain_events e ON e.event_id = d.event_id
         WHERE d.id = $1
         FOR UPDATE OF d`,
        [deliveryId],
      );

      if (res.rowCount === 0) {
        throw new NotFoundError(`Webhook delivery ${deliveryId} not found.`);
      }
      const row = res.rows[0];
      if (String(row.owner_client_id) !== clientId) {
        throw new ForbiddenError('Webhook delivery belongs to a different client.');
      }
      if (String(row.sub_status) !== 'ACTIVE') {
        throw new ConflictError(
          `Cannot replay delivery when subscription status is ${String(row.sub_status)}.`,
          'SUBSCRIPTION_NOT_ACTIVE',
        );
      }

      const eventType = String(row.event_type) as WebhookEventType;
      if (getRequiredScopeForWebhookEvent(eventType) !== null) {
        await this.validateConsentBinding(client, clientId, String(row.sub_consent_id), [eventType]);
      }

      const status = String(row.status) as WebhookDeliveryStatus;
      if (status === 'PROCESSING') {
        throw new ConflictError('Delivery is currently being processed by a worker.');
      }
      if (status !== 'DEAD_LETTER' && status !== 'RETRY_SCHEDULED' && status !== 'CANCELLED') {
        throw new ConflictError(`Only DEAD_LETTER, RETRY_SCHEDULED, or CANCELLED deliveries can be replayed (current: ${status}).`);
      }

      const attemptCount = Number(row.attempt_count);
      const nextMax = Math.max(Number(row.max_attempts), attemptCount + this.config.webhookMaxAttempts);

      const upd = await client.query<Record<string, unknown>>(
        `UPDATE public.webhook_deliveries
         SET status = 'PENDING',
             max_attempts = $2,
             next_attempt_at = now(),
             lease_owner = NULL,
             claimed_at = NULL,
             lease_expires_at = NULL,
             dead_lettered_at = NULL,
             replay_count = replay_count + 1,
             last_replayed_at = now()
         WHERE id = $1
         RETURNING *`,
        [deliveryId, nextMax],
      );

      return this.mapDeliveryRow({
        ...upd.rows[0],
        event_type: row.event_type,
        event_sequence: row.event_sequence,
        account_id: row.account_id,
        consent_id: row.consent_id,
      });
    });
  }

  async replayDeadLettersForSubscription(
    clientId: string,
    subscriptionId: string,
  ): Promise<{ replayed_count: number; delivery_ids: string[] }> {
    const { subscription } = await this.getSubscription(clientId, subscriptionId);
    if (subscription.status !== 'ACTIVE') {
      throw new ConflictError(`Subscription status is ${subscription.status}; must be ACTIVE to replay.`);
    }

    const dlRes = await this.pool.query<{ id: string }>(
      `SELECT id FROM public.webhook_deliveries
       WHERE subscription_id = $1 AND status = 'DEAD_LETTER'
       ORDER BY created_at ASC`,
      [subscriptionId],
    );

    const replayedIds: string[] = [];
    for (const row of dlRes.rows) {
      await this.replayDelivery(clientId, row.id);
      replayedIds.push(row.id);
    }

    return {
      replayed_count: replayedIds.length,
      delivery_ids: replayedIds,
    };
  }
}
