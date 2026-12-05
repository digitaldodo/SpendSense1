import { createHmac, timingSafeEqual } from 'node:crypto';

export const BANKSIM_WEBHOOK_MAX_BODY_BYTES = 65_536;
export const BANKSIM_WEBHOOK_MAX_AGE_SECONDS = 300;
export const BANKSIM_WEBHOOK_MAX_FUTURE_SKEW_SECONDS = 60;

export const SUPPORTED_BANKSIM_WEBHOOK_EVENTS = new Set<string>([
  'transaction.booked',
  'transaction.updated',
  'transaction.failed',
  'transaction.reversed',
  'refund.booked',
  'balance.updated',
  'statement.available',
  'consent.expired',
  'consent.revoked',
]);

export const DEFAULT_BANKSIM_SUBSCRIPTION_EVENTS: string[] = [
  'transaction.booked',
  'transaction.updated',
  'transaction.failed',
  'transaction.reversed',
  'refund.booked',
  'balance.updated',
  'consent.expired',
  'consent.revoked',
];

export interface ParsedBankSimWebhookEnvelope {
  eventId: string;
  deliveryId: string | null;
  deliveryAttempt: number | null;
  eventType: string;
  schemaVersion: string;
  timestampSeconds: number;
  signatureV1Hex: string;
  consentId: string;
  externalAccountId: string | null;
  sequenceNo: string | null;
  occurredAtIso: string | null;
  ignoredPayloadUserId: boolean;
  sanitizedMetadata: Record<string, unknown>;
}

export class WebhookVerificationError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'WebhookVerificationError';
  }
}

function readHeader(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) {
      return Array.isArray(v) ? v[0] : v;
    }
  }
  return undefined;
}

function parseSignatureHeader(rawHeader: string): { timestamp?: string; v1Hex?: string } {
  const out: { timestamp?: string; v1Hex?: string } = {};
  for (const part of rawHeader.split(',')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (key === 't') out.timestamp = val;
    if (key === 'v1') out.v1Hex = val;
  }
  return out;
}

/**
 * Parses and validates BankSim webhook headers, replay timestamp bounds,
 * provider identity markers, and strict minimal JSON envelope WITHOUT executing
 * financial side effects or trusting any payload-supplied `user_id`.
 */
export function parseAndValidateBankSimWebhookEnvelope(input: {
  headers: Record<string, string | string[] | undefined>;
  rawBody: Buffer;
  nowMs?: number;
  maxAgeSeconds?: number;
  maxFutureSkewSeconds?: number;
}): ParsedBankSimWebhookEnvelope {
  const {
    headers,
    rawBody,
    nowMs = Date.now(),
    maxAgeSeconds = BANKSIM_WEBHOOK_MAX_AGE_SECONDS,
    maxFutureSkewSeconds = BANKSIM_WEBHOOK_MAX_FUTURE_SKEW_SECONDS,
  } = input;

  if (!Buffer.isBuffer(rawBody) || rawBody.length === 0) {
    throw new WebhookVerificationError(400, 'EMPTY_WEBHOOK_BODY', 'Webhook request body is empty.');
  }
  if (rawBody.length > BANKSIM_WEBHOOK_MAX_BODY_BYTES) {
    throw new WebhookVerificationError(413, 'WEBHOOK_BODY_TOO_LARGE', 'Webhook payload exceeds 64 KiB limit.');
  }

  const headerEventId = readHeader(headers, 'x-banksim-event-id')?.trim();
  const headerEventType = readHeader(headers, 'x-banksim-event-type')?.trim();
  const headerTimestamp = readHeader(headers, 'x-banksim-timestamp')?.trim();
  const headerSigVersion = readHeader(headers, 'x-banksim-signature-version')?.trim();
  const headerSig = readHeader(headers, 'x-banksim-signature')?.trim();
  const deliveryId = readHeader(headers, 'x-banksim-delivery-id')?.trim() || null;
  const rawAttempt = readHeader(headers, 'x-banksim-delivery-attempt')?.trim();
  const simHeader = readHeader(headers, 'x-banksim-simulated-data')?.trim();
  const envHeader = readHeader(headers, 'x-banksim-environment')?.trim();

  if (!headerEventId || !headerEventType || !headerTimestamp || !headerSigVersion || !headerSig) {
    throw new WebhookVerificationError(
      401,
      'MISSING_WEBHOOK_HEADERS',
      'Required X-BankSim webhook security headers are missing.',
    );
  }

  if (headerSigVersion !== 'v1') {
    throw new WebhookVerificationError(
      401,
      'UNSUPPORTED_SIGNATURE_VERSION',
      `Unsupported webhook signature version "${headerSigVersion}".`,
    );
  }

  if (simHeader !== undefined && simHeader.toLowerCase() !== 'true') {
    throw new WebhookVerificationError(
      400,
      'INVALID_SIMULATED_HEADER',
      'BankSim webhooks must carry X-BankSim-Simulated-Data: true when present.',
    );
  }

  if (envHeader !== undefined && envHeader.toLowerCase() !== 'sandbox') {
    throw new WebhookVerificationError(
      400,
      'INVALID_ENVIRONMENT_HEADER',
      'BankSim webhooks are restricted to sandbox environment.',
    );
  }

  if (!/^\d+$/.test(headerTimestamp)) {
    throw new WebhookVerificationError(401, 'INVALID_WEBHOOK_TIMESTAMP', 'Malformed timestamp header.');
  }
  const tsSeconds = Number.parseInt(headerTimestamp, 10);
  const nowSeconds = Math.floor(nowMs / 1000);
  if (tsSeconds < nowSeconds - maxAgeSeconds || tsSeconds > nowSeconds + maxFutureSkewSeconds) {
    throw new WebhookVerificationError(
      401,
      'WEBHOOK_TIMESTAMP_OUT_OF_RANGE',
      'Webhook timestamp is outside the accepted replay window.',
    );
  }

  const parsedSig = parseSignatureHeader(headerSig);
  if (
    !parsedSig.timestamp ||
    !parsedSig.v1Hex ||
    parsedSig.timestamp !== headerTimestamp ||
    !/^[0-9a-f]{64}$/i.test(parsedSig.v1Hex)
  ) {
    throw new WebhookVerificationError(
      401,
      'MALFORMED_WEBHOOK_SIGNATURE',
      'Malformed X-BankSim-Signature header.',
    );
  }

  let body: Record<string, unknown>;
  try {
    const parsedJson = JSON.parse(rawBody.toString('utf8'));
    if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
      throw new Error('not object');
    }
    body = parsedJson as Record<string, unknown>;
  } catch {
    throw new WebhookVerificationError(400, 'INVALID_JSON_PAYLOAD', 'Webhook body must be a valid JSON object.');
  }

  if (body.simulated !== true) {
    throw new WebhookVerificationError(
      400,
      'SIMULATED_MARKER_REQUIRED',
      'BankSim webhook payload must explicitly declare simulated: true.',
    );
  }

  if (body.event_id !== headerEventId || body.event_type !== headerEventType) {
    throw new WebhookVerificationError(
      400,
      'WEBHOOK_HEADER_BODY_MISMATCH',
      'Webhook event_id or event_type does not match signed headers.',
    );
  }

  if (!SUPPORTED_BANKSIM_WEBHOOK_EVENTS.has(headerEventType)) {
    throw new WebhookVerificationError(
      400,
      'UNSUPPORTED_WEBHOOK_EVENT_TYPE',
      `Unsupported BankSim webhook event_type "${headerEventType}".`,
    );
  }

  const consentId = typeof body.consent_id === 'string' ? body.consent_id.trim() : '';
  if (!consentId || consentId.length > 160) {
    throw new WebhookVerificationError(
      400,
      'MISSING_CONSENT_ID',
      'Webhook payload must identify a valid consent_id.',
    );
  }

  const schemaVersion =
    typeof body.schema_version === 'string' && body.schema_version.trim()
      ? body.schema_version.trim().slice(0, 24)
      : '1.0';

  const externalAccountId =
    typeof body.account_id === 'string' && body.account_id.trim()
      ? body.account_id.trim().slice(0, 160)
      : null;

  let sequenceNo: string | null = null;
  if (body.sequence !== undefined && body.sequence !== null) {
    const seqStr = String(body.sequence).trim();
    if (!/^\d+$/.test(seqStr)) {
      throw new WebhookVerificationError(400, 'INVALID_EVENT_SEQUENCE', 'sequence must be an unsigned integer.');
    }
    sequenceNo = seqStr;
  }

  let occurredAtIso: string | null = null;
  if (typeof body.occurred_at === 'string' && body.occurred_at.trim()) {
    const parsedTime = Date.parse(body.occurred_at);
    if (Number.isNaN(parsedTime)) {
      throw new WebhookVerificationError(400, 'INVALID_OCCURRED_AT', 'occurred_at must be valid ISO timestamp.');
    }
    occurredAtIso = new Date(parsedTime).toISOString();
  }

  let deliveryAttempt: number | null = null;
  if (rawAttempt && /^\d+$/.test(rawAttempt)) {
    deliveryAttempt = Number.parseInt(rawAttempt, 10);
  }

  const ignoredPayloadUserId = Object.prototype.hasOwnProperty.call(body, 'user_id');

  // Preserve ONLY non-PII, non-financial coordination metadata in inbox rows
  const sanitizedMetadata: Record<string, unknown> = {
    schema_version: schemaVersion,
    ignored_payload_user_id: ignoredPayloadUserId,
  };
  if (body.metadata && typeof body.metadata === 'object' && !Array.isArray(body.metadata)) {
    const rawMeta = body.metadata as Record<string, unknown>;
    if (typeof rawMeta.status === 'string') sanitizedMetadata.provider_status = rawMeta.status.slice(0, 40);
    if (typeof rawMeta.direction === 'string') sanitizedMetadata.direction = rawMeta.direction.slice(0, 16);
    if (typeof rawMeta.operation_type === 'string') {
      sanitizedMetadata.operation_type = rawMeta.operation_type.slice(0, 48);
    }
    if (typeof rawMeta.value_date === 'string') sanitizedMetadata.value_date = rawMeta.value_date.slice(0, 20);
  }

  return {
    eventId: headerEventId,
    deliveryId,
    deliveryAttempt,
    eventType: headerEventType,
    schemaVersion,
    timestampSeconds: tsSeconds,
    signatureV1Hex: parsedSig.v1Hex.toLowerCase(),
    consentId,
    externalAccountId,
    sequenceNo,
    occurredAtIso,
    ignoredPayloadUserId,
    sanitizedMetadata,
  };
}

/**
 * Verifies the exact raw-body HMAC-SHA256 digest generated by BankSim:
 * canonical = `${timestampSeconds}.${eventId}.${eventType}.${rawBodyUtf8}`
 */
export function verifyBankSimWebhookHmac(input: {
  secret: string;
  envelope: ParsedBankSimWebhookEnvelope;
  rawBody: Buffer;
}): void {
  const canonical = `${input.envelope.timestampSeconds}.${input.envelope.eventId}.${input.envelope.eventType}.${input.rawBody.toString('utf8')}`;
  const expectedHex = createHmac('sha256', input.secret).update(canonical, 'utf8').digest('hex');

  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const actualBuf = Buffer.from(input.envelope.signatureV1Hex, 'hex');
  if (expectedBuf.length !== actualBuf.length || !timingSafeEqual(expectedBuf, actualBuf)) {
    throw new WebhookVerificationError(
      401,
      'INVALID_WEBHOOK_SIGNATURE',
      'Webhook HMAC-SHA256 signature verification failed.',
    );
  }
}

/**
 * Bounded sliding-window rate limiter for webhook ingress endpoints.
 */
export class WebhookSlidingWindowRateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly maxRequests: number = 120,
    private readonly windowMs: number = 60_000,
    private readonly maxKeys: number = 2_000,
  ) {}

  consume(key: string, nowMs: number = Date.now()): {
    allowed: boolean;
    remaining: number;
    retryAfterSeconds: number;
  } {
    const cutoff = nowMs - this.windowMs;
    let timestamps = this.hits.get(key) ?? [];
    timestamps = timestamps.filter((ts) => ts > cutoff);

    if (timestamps.length >= this.maxRequests) {
      this.hits.set(key, timestamps);
      const oldest = timestamps[0] ?? nowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - nowMs) / 1000));
      return { allowed: false, remaining: 0, retryAfterSeconds };
    }

    if (!this.hits.has(key) && this.hits.size >= this.maxKeys) {
      const firstKey = this.hits.keys().next().value;
      if (firstKey !== undefined) {
        this.hits.delete(firstKey);
      }
    }

    timestamps.push(nowMs);
    this.hits.set(key, timestamps);
    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - timestamps.length),
      retryAfterSeconds: 0,
    };
  }
}
