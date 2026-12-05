import type { Pool } from 'pg';
import { v7 as uuidv7 } from 'uuid';
import type { BankSimConfig } from '../../config/index.js';
import { withTransaction } from '../../database/pool.js';
import {
  signWebhookPayload,
  WEBHOOK_HEADERS,
  WEBHOOK_SIGNATURE_VERSION,
} from './webhook.crypto.js';
import {
  getRequiredScopeForWebhookEvent,
  type WebhookEventEnvelope,
  type WebhookEventType,
} from './webhook.events.js';
import type { BankWebhookService } from './webhook.service.js';
import { assertWebhookDispatchSafe } from './webhook.ssrf.js';

interface ClaimedDeliveryJob {
  delivery_id: string;
  subscription_id: string;
  client_id: string;
  consent_id: string;
  callback_url: string;
  signing_secret_enc: string;
  attempt_count: number;
  max_attempts: number;
  attempt_number: number;
  event_id: string;
  event_type: WebhookEventType;
  schema_version: '1.0';
  sequence: string;
  account_id: string | null;
  event_consent_id: string | null;
  value_date: string | null;
  metadata: Record<string, unknown>;
  occurred_at: string;
}

export interface WebhookWorkerOptions {
  workerId?: string;
  fetchImpl?: typeof fetch;
  beforeAckHook?: (
    deliveryId: string,
    outcome: 'SUCCEEDED' | 'RETRY_SCHEDULED' | 'DEAD_LETTER',
  ) => Promise<void> | void;
  jitterFn?: (baseDelayMs: number) => number;
  maxBackoffMs?: number;
}

export interface CycleStats {
  expiredConsents: number;
  claimedCount: number;
  deliveredCount: number;
  retriedCount: number;
  deadLetteredCount: number;
  cancelledCount: number;
  crashHookAbortedCount: number;
}

function defaultJitter(baseDelayMs: number): number {
  // +/-25% full jitter bounded at >= 10ms
  const delta = baseDelayMs * 0.25 * (Math.random() * 2 - 1);
  return Math.max(10, Math.round(baseDelayMs + delta));
}

export class WebhookDeliveryWorker {
  public readonly workerId: string;
  private readonly fetchImpl: typeof fetch;
  private readonly beforeAckHook?: WebhookWorkerOptions['beforeAckHook'];
  private readonly jitterFn: (baseDelayMs: number) => number;
  private readonly maxBackoffMs: number;

  private running = false;
  private timer: NodeJS.Timeout | null = null;
  private inFlightPromise: Promise<CycleStats> | null = null;

  constructor(
    private readonly pool: Pool,
    private readonly config: BankSimConfig,
    private readonly webhookService: BankWebhookService,
    options: WebhookWorkerOptions = {},
  ) {
    this.workerId = options.workerId ?? `banksim-wh-${uuidv7().slice(-12)}`;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.beforeAckHook = options.beforeAckHook;
    this.jitterFn = options.jitterFn ?? defaultJitter;
    this.maxBackoffMs = options.maxBackoffMs ?? 60_000;
  }

  start(): void {
    if (this.running) {
      return;
    }
    this.running = true;
    this.scheduleNext(10);
  }

  nudge(): void {
    if (!this.running) {
      return;
    }
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.inFlightPromise) {
      this.scheduleNext(5);
    }
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.inFlightPromise) {
      try {
        await this.inFlightPromise;
      } catch {
        // Shutdown ignores transient cycle errors cleanly
      }
    }
  }

  private scheduleNext(delayMs: number): void {
    if (!this.running) {
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      const p = this.processCycle()
        .catch(() => ({
          expiredConsents: 0,
          claimedCount: 0,
          deliveredCount: 0,
          retriedCount: 0,
          deadLetteredCount: 0,
          cancelledCount: 0,
          crashHookAbortedCount: 0,
        }))
        .finally(() => {
          if (this.inFlightPromise === p) {
            this.inFlightPromise = null;
          }
          if (this.running) {
            this.scheduleNext(this.config.webhookWorkerPollMs);
          }
        });
      this.inFlightPromise = p;
    }, delayMs);
    this.timer.unref();
  }

  async processCycle(): Promise<CycleStats> {
    const expiredConsents = await this.sweepExpiredConsents();
    const jobs = await this.claimBatch(this.config.webhookWorkerConcurrency);

    const stats: CycleStats = {
      expiredConsents,
      claimedCount: jobs.length,
      deliveredCount: 0,
      retriedCount: 0,
      deadLetteredCount: 0,
      cancelledCount: 0,
      crashHookAbortedCount: 0,
    };

    if (jobs.length === 0) {
      return stats;
    }

    const outcomes = await Promise.all(jobs.map((job) => this.executeClaimedJob(job)));
    for (const outcome of outcomes) {
      if (outcome === 'DELIVERED') stats.deliveredCount += 1;
      else if (outcome === 'RETRY_SCHEDULED') stats.retriedCount += 1;
      else if (outcome === 'DEAD_LETTER') stats.deadLetteredCount += 1;
      else if (outcome === 'CANCELLED') stats.cancelledCount += 1;
      else if (outcome === 'CRASH_ABORTED') stats.crashHookAbortedCount += 1;
    }

    return stats;
  }

  async sweepExpiredConsents(): Promise<number> {
    const res = await this.pool.query(
      `UPDATE public.consents
       SET status = 'EXPIRED'
       WHERE status = 'ACTIVE'
         AND expires_at <= now()`,
    );
    return res.rowCount ?? 0;
  }

  private async claimBatch(limit: number): Promise<ClaimedDeliveryJob[]> {
    return withTransaction(this.pool, async (client) => {
      const leaseMs = this.config.webhookLeaseDurationMs;
      const res = await client.query<Record<string, unknown>>(
        `WITH candidate AS (
           SELECT d.id, d.status AS prev_status
           FROM public.webhook_deliveries d
           WHERE (d.status IN ('PENDING', 'RETRY_SCHEDULED') AND d.next_attempt_at <= now())
              OR (d.status = 'PROCESSING' AND d.lease_expires_at <= now())
           ORDER BY d.next_attempt_at ASC, d.created_at ASC
           LIMIT $2
           FOR UPDATE OF d SKIP LOCKED
         ),
         updated AS (
           UPDATE public.webhook_deliveries d
           SET status = CASE
                 WHEN c.prev_status = 'PROCESSING' AND (d.attempt_count + 1) >= d.max_attempts THEN 'DEAD_LETTER'
                 ELSE 'PROCESSING'
               END,
               attempt_count = CASE
                 WHEN c.prev_status = 'PROCESSING' THEN d.attempt_count + 1
                 ELSE d.attempt_count
               END,
               dead_lettered_at = CASE
                 WHEN c.prev_status = 'PROCESSING' AND (d.attempt_count + 1) >= d.max_attempts THEN now()
                 ELSE d.dead_lettered_at
               END,
               last_error_code = CASE
                 WHEN c.prev_status = 'PROCESSING' AND (d.attempt_count + 1) >= d.max_attempts THEN 'LEASE_EXPIRED_MAX_ATTEMPTS'
                 ELSE d.last_error_code
               END,
               lease_owner = CASE
                 WHEN c.prev_status = 'PROCESSING' AND (d.attempt_count + 1) >= d.max_attempts THEN NULL
                 ELSE $1
               END,
               claimed_at = now(),
               lease_expires_at = CASE
                 WHEN c.prev_status = 'PROCESSING' AND (d.attempt_count + 1) >= d.max_attempts THEN NULL
                 ELSE now() + ($3::int * interval '1 millisecond')
               END
           FROM candidate c
           WHERE d.id = c.id
           RETURNING d.*
         )
         SELECT u.*,
                s.client_id,
                s.consent_id AS sub_consent_id,
                s.callback_url,
                s.signing_secret_enc,
                e.event_type,
                e.schema_version,
                e.sequence::text AS event_sequence,
                e.account_id,
                e.consent_id AS event_consent_id,
                e.value_date,
                e.metadata,
                e.occurred_at,
                (
                  SELECT COALESCE(MAX(a.attempt_number), u.attempt_count) + 1
                  FROM public.webhook_delivery_attempts a
                  WHERE a.delivery_id = u.id
                ) AS next_attempt_number
         FROM updated u
         JOIN public.webhook_subscriptions s ON s.id = u.subscription_id
         JOIN public.webhook_domain_events e ON e.event_id = u.event_id
         WHERE u.status = 'PROCESSING'`,
        [this.workerId, limit, leaseMs],
      );

      return res.rows.map((r) => ({
        delivery_id: String(r.id),
        subscription_id: String(r.subscription_id),
        client_id: String(r.client_id),
        consent_id: String(r.sub_consent_id),
        callback_url: String(r.callback_url),
        signing_secret_enc: String(r.signing_secret_enc),
        attempt_count: Number(r.attempt_count),
        max_attempts: Number(r.max_attempts),
        attempt_number: Math.max(Number(r.next_attempt_number), Number(r.attempt_count) + 1),
        event_id: String(r.event_id),
        event_type: String(r.event_type) as WebhookEventType,
        schema_version: '1.0',
        sequence: String(r.event_sequence),
        account_id: r.account_id ? String(r.account_id) : null,
        event_consent_id: r.event_consent_id ? String(r.event_consent_id) : null,
        value_date: r.value_date ? String(r.value_date).slice(0, 10) : null,
        metadata: (r.metadata ?? {}) as Record<string, unknown>,
        occurred_at: new Date(String(r.occurred_at)).toISOString(),
      }));
    });
  }

  private async verifyPreDispatchAuthorization(
    job: ClaimedDeliveryJob,
  ): Promise<{ authorized: true } | { authorized: false; outcome: 'CANCELLED_SUBSCRIPTION' | 'CANCELLED_CONSENT'; code: string; message: string }> {
    const res = await this.pool.query<{
      sub_status: string;
      consent_status: string;
      consent_revoked_at: string | null;
      consent_expires_at: string;
      consent_scopes: string[];
      account_linked: boolean;
    }>(
      `SELECT s.status AS sub_status,
              c.status AS consent_status,
              c.revoked_at AS consent_revoked_at,
              c.expires_at AS consent_expires_at,
              c.scopes AS consent_scopes,
              CASE
                WHEN $2::uuid IS NULL THEN TRUE
                ELSE EXISTS (
                  SELECT 1 FROM public.consent_accounts ca
                  WHERE ca.consent_id = c.id AND ca.account_id = $2::uuid
                )
              END AS account_linked
       FROM public.webhook_subscriptions s
       JOIN public.consents c ON c.id = s.consent_id
       WHERE s.id = $1`,
      [job.subscription_id, job.account_id],
    );

    const row = res.rows[0];
    if (!row || row.sub_status !== 'ACTIVE') {
      return {
        authorized: false,
        outcome: 'CANCELLED_SUBSCRIPTION',
        code: 'SUBSCRIPTION_INACTIVE',
        message: `Subscription is ${row?.sub_status ?? 'MISSING'}; delivery cancelled.`,
      };
    }

    const reqScope = getRequiredScopeForWebhookEvent(job.event_type);
    if (reqScope !== null) {
      if (row.consent_status === 'REVOKED' || row.consent_revoked_at !== null) {
        return {
          authorized: false,
          outcome: 'CANCELLED_CONSENT',
          code: 'CONSENT_REVOKED',
          message: 'Consent was revoked; blocking unauthorized financial event delivery.',
        };
      }
      if (
        row.consent_status === 'EXPIRED' ||
        new Date(row.consent_expires_at).getTime() <= Date.now()
      ) {
        return {
          authorized: false,
          outcome: 'CANCELLED_CONSENT',
          code: 'CONSENT_EXPIRED',
          message: 'Consent has expired; blocking unauthorized financial event delivery.',
        };
      }
      if (row.consent_status !== 'ACTIVE') {
        return {
          authorized: false,
          outcome: 'CANCELLED_CONSENT',
          code: 'CONSENT_NOT_ACTIVE',
          message: `Consent is ${row.consent_status}; blocking financial event delivery.`,
        };
      }
      if (!row.consent_scopes.includes(reqScope) || !row.account_linked) {
        return {
          authorized: false,
          outcome: 'CANCELLED_CONSENT',
          code: 'CONSENT_SCOPE_OR_ACCOUNT_REVOKED',
          message: 'Consent no longer authorizes this account or required scope.',
        };
      }
    }

    return { authorized: true };
  }

  private async cancelClaimedDelivery(
    job: ClaimedDeliveryJob,
    outcome: 'CANCELLED_SUBSCRIPTION' | 'CANCELLED_CONSENT',
    code: string,
    message: string,
  ): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      const upd = await client.query(
        `UPDATE public.webhook_deliveries
         SET status = 'CANCELLED',
             last_attempt_at = now(),
             last_error_code = $3,
             last_error_message = $4,
             lease_owner = NULL,
             lease_expires_at = NULL
         WHERE id = $1 AND status = 'PROCESSING' AND lease_owner = $2`,
        [job.delivery_id, this.workerId, code, message],
      );
      if ((upd.rowCount ?? 0) === 0) {
        return;
      }
      await client.query(
        `INSERT INTO public.webhook_delivery_attempts (
           delivery_id, attempt_number, worker_id, outcome, error_code, error_message, duration_ms, request_timestamp_epoch
         ) VALUES ($1, $2, $3, $4, $5, $6, 0, $7)`,
        [
          job.delivery_id,
          job.attempt_number,
          this.workerId,
          outcome,
          code,
          message,
          Math.floor(Date.now() / 1000),
        ],
      );
    });
  }

  private async executeClaimedJob(
    job: ClaimedDeliveryJob,
  ): Promise<'DELIVERED' | 'RETRY_SCHEDULED' | 'DEAD_LETTER' | 'CANCELLED' | 'CRASH_ABORTED'> {
    const authCheck = await this.verifyPreDispatchAuthorization(job);
    if (!authCheck.authorized) {
      await this.cancelClaimedDelivery(job, authCheck.outcome, authCheck.code, authCheck.message);
      return 'CANCELLED';
    }

    const startMs = Date.now();
    const timestampSeconds = Math.floor(startMs / 1000);

    try {
      await assertWebhookDispatchSafe(job.callback_url, {
        env: this.config.env,
        allowlist: this.config.webhookAllowlist,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'SSRF dispatch check failed.';
      const code = (err as { code?: string }).code ?? 'WEBHOOK_SSRF_BLOCKED';
      await this.recordFailureAndTransition(job, {
        outcome: 'BLOCKED_SSRF',
        httpStatus: null,
        responseSnippet: null,
        errorCode: code,
        errorMessage: msg,
        durationMs: Date.now() - startMs,
        timestampSeconds,
        retryable: false,
      });
      return 'DEAD_LETTER';
    }

    const envelope: WebhookEventEnvelope = {
      event_id: job.event_id,
      event_type: job.event_type,
      schema_version: job.schema_version,
      sequence: job.sequence,
      occurred_at: job.occurred_at,
      account_id: job.account_id,
      consent_id: job.event_consent_id ?? job.consent_id,
      simulated: true,
      metadata: job.metadata,
    };

    const rawBody = JSON.stringify(envelope);
    const plainSecret = this.webhookService.decryptSecret(job.signing_secret_enc);
    const { signatureHeader } = signWebhookPayload({
      secret: plainSecret,
      timestampSeconds,
      eventId: job.event_id,
      eventType: job.event_type,
      rawBody,
    });

    let httpStatus: number | null = null;
    let responseSnippet: string | null = null;
    let failureCode: string | null = null;
    let failureMessage: string | null = null;
    let attemptOutcome: 'SUCCEEDED' | 'FAILED_HTTP' | 'TIMED_OUT' | 'NETWORK_ERROR' = 'NETWORK_ERROR';
    let retryable = true;

    try {
      const response = await this.fetchImpl(job.callback_url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'User-Agent': 'BankSim-Webhook-Worker/1.0',
          [WEBHOOK_HEADERS.EVENT_ID]: job.event_id,
          [WEBHOOK_HEADERS.DELIVERY_ID]: job.delivery_id,
          [WEBHOOK_HEADERS.EVENT_TYPE]: job.event_type,
          [WEBHOOK_HEADERS.DELIVERY_ATTEMPT]: String(job.attempt_number),
          [WEBHOOK_HEADERS.TIMESTAMP]: String(timestampSeconds),
          [WEBHOOK_HEADERS.SIGNATURE_VERSION]: WEBHOOK_SIGNATURE_VERSION,
          [WEBHOOK_HEADERS.SIGNATURE]: signatureHeader,
          'X-BankSim-Environment': 'sandbox',
          'X-BankSim-Simulated-Data': 'true',
        },
        body: rawBody,
        redirect: 'manual',
        signal: AbortSignal.timeout(this.config.webhookRequestTimeoutMs),
      });

      httpStatus = response.status;
      try {
        const text = await response.text();
        responseSnippet = text.slice(0, 512) || null;
      } catch {
        responseSnippet = null;
      }

      if (response.status >= 200 && response.status < 300) {
        attemptOutcome = 'SUCCEEDED';
      } else if (response.status >= 300 && response.status < 400) {
        attemptOutcome = 'FAILED_HTTP';
        failureCode = 'REDIRECT_BLOCKED';
        failureMessage = `HTTP redirect (${response.status}) rejected for SSRF safety.`;
        retryable = false;
      } else {
        attemptOutcome = 'FAILED_HTTP';
        failureCode = `HTTP_${response.status}`;
        failureMessage = `Webhook receiver responded with HTTP ${response.status}.`;
        retryable = response.status === 408 || response.status === 429 || response.status >= 500;
      }
    } catch (err) {
      const errName = (err as { name?: string }).name ?? '';
      const errMsg = err instanceof Error ? err.message : String(err);
      if (errName === 'TimeoutError' || errName === 'AbortError') {
        attemptOutcome = 'TIMED_OUT';
        failureCode = 'REQUEST_TIMEOUT';
        failureMessage = `Webhook delivery timed out after ${this.config.webhookRequestTimeoutMs}ms.`;
      } else {
        attemptOutcome = 'NETWORK_ERROR';
        failureCode = 'NETWORK_ERROR';
        failureMessage = errMsg.slice(0, 500);
      }
      retryable = true;
    }

    const durationMs = Date.now() - startMs;

    if (attemptOutcome === 'SUCCEEDED') {
      if (this.beforeAckHook) {
        try {
          await this.beforeAckHook(job.delivery_id, 'SUCCEEDED');
        } catch {
          // Simulates crash after receiver accepted delivery but before DB acknowledgment
          return 'CRASH_ABORTED';
        }
      }

      await withTransaction(this.pool, async (client) => {
        const upd = await client.query(
          `UPDATE public.webhook_deliveries
           SET status = 'DELIVERED',
               attempt_count = attempt_count + 1,
               last_attempt_at = now(),
               last_http_status = $3,
               last_error_code = NULL,
               last_error_message = NULL,
               delivered_at = now(),
               lease_owner = NULL,
               lease_expires_at = NULL
           WHERE id = $1 AND status = 'PROCESSING' AND lease_owner = $2`,
          [job.delivery_id, this.workerId, httpStatus],
        );
        if ((upd.rowCount ?? 0) === 0) {
          return;
        }
        await client.query(
          `INSERT INTO public.webhook_delivery_attempts (
             delivery_id, attempt_number, worker_id, outcome, http_status,
             response_snippet, duration_ms, request_timestamp_epoch
           ) VALUES ($1, $2, $3, 'SUCCEEDED', $4, $5, $6, $7)`,
          [
            job.delivery_id,
            job.attempt_number,
            this.workerId,
            httpStatus,
            responseSnippet,
            durationMs,
            timestampSeconds,
          ],
        );
      });

      return 'DELIVERED';
    }

    const nextCount = job.attempt_count + 1;
    const willDeadLetter = !retryable || nextCount >= job.max_attempts;

    if (this.beforeAckHook) {
      try {
        await this.beforeAckHook(job.delivery_id, willDeadLetter ? 'DEAD_LETTER' : 'RETRY_SCHEDULED');
      } catch {
        return 'CRASH_ABORTED';
      }
    }

    return this.recordFailureAndTransition(job, {
      outcome: attemptOutcome,
      httpStatus,
      responseSnippet,
      errorCode: failureCode ?? 'DELIVERY_FAILED',
      errorMessage: failureMessage ?? 'Webhook delivery failed.',
      durationMs,
      timestampSeconds,
      retryable,
    });
  }

  private async recordFailureAndTransition(
    job: ClaimedDeliveryJob,
    details: {
      outcome: 'FAILED_HTTP' | 'TIMED_OUT' | 'NETWORK_ERROR' | 'BLOCKED_SSRF';
      httpStatus: number | null;
      responseSnippet: string | null;
      errorCode: string;
      errorMessage: string;
      durationMs: number;
      timestampSeconds: number;
      retryable: boolean;
    },
  ): Promise<'RETRY_SCHEDULED' | 'DEAD_LETTER'> {
    const nextAttemptCount = job.attempt_count + 1;
    const exhausted = !details.retryable || nextAttemptCount >= job.max_attempts;

    const exponent = Math.max(0, nextAttemptCount - 1);
    const rawDelay = Math.min(this.maxBackoffMs, this.config.webhookBaseBackoffMs * 2 ** exponent);
    const delayMs = exhausted ? 0 : this.jitterFn(rawDelay);

    await withTransaction(this.pool, async (client) => {
      const upd = await client.query(
        `UPDATE public.webhook_deliveries
         SET status = CASE WHEN $3 THEN 'DEAD_LETTER' ELSE 'RETRY_SCHEDULED' END,
             attempt_count = attempt_count + 1,
             next_attempt_at = CASE
               WHEN $3 THEN next_attempt_at
               ELSE now() + ($4::int * interval '1 millisecond')
             END,
             last_attempt_at = now(),
             last_http_status = $5,
             last_error_code = $6,
             last_error_message = $7,
             dead_lettered_at = CASE WHEN $3 THEN now() ELSE dead_lettered_at END,
             lease_owner = NULL,
             lease_expires_at = NULL
         WHERE id = $1 AND status = 'PROCESSING' AND lease_owner = $2`,
        [
          job.delivery_id,
          this.workerId,
          exhausted,
          delayMs,
          details.httpStatus,
          details.errorCode,
          details.errorMessage,
        ],
      );
      if ((upd.rowCount ?? 0) === 0) {
        return;
      }

      await client.query(
        `INSERT INTO public.webhook_delivery_attempts (
           delivery_id, attempt_number, worker_id, outcome, http_status,
           response_snippet, error_code, error_message, duration_ms, request_timestamp_epoch
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          job.delivery_id,
          job.attempt_number,
          this.workerId,
          details.outcome,
          details.httpStatus,
          details.responseSnippet,
          details.errorCode,
          details.errorMessage,
          details.durationMs,
          details.timestampSeconds,
        ],
      );
    });

    return exhausted ? 'DEAD_LETTER' : 'RETRY_SCHEDULED';
  }
}
