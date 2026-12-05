import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

export const WEBHOOK_SIGNATURE_VERSION = 'v1' as const;

export const WEBHOOK_HEADERS = {
  EVENT_ID: 'x-banksim-event-id',
  DELIVERY_ID: 'x-banksim-delivery-id',
  EVENT_TYPE: 'x-banksim-event-type',
  DELIVERY_ATTEMPT: 'x-banksim-delivery-attempt',
  TIMESTAMP: 'x-banksim-timestamp',
  SIGNATURE_VERSION: 'x-banksim-signature-version',
  SIGNATURE: 'x-banksim-signature',
} as const;

export function generateWebhookSigningSecret(): string {
  return `whsec_${randomBytes(32).toString('base64url')}`;
}

export function deriveMasterEncryptionKey(masterSecret: string): Buffer {
  return createHash('sha256').update(`banksim-webhook-key-v1:${masterSecret}`, 'utf8').digest();
}

export function encryptSubscriptionSecret(plainSecret: string, masterSecret: string): string {
  const key = deriveMasterEncryptionKey(masterSecret);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plainSecret, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('hex')}:${tag.toString('hex')}:${ciphertext.toString('hex')}`;
}

export function decryptSubscriptionSecret(storedValue: string, masterSecret: string): string {
  const parts = storedValue.split(':');
  if (parts.length !== 5 || parts[0] !== 'enc' || parts[1] !== 'v1') {
    throw new Error('Malformed encrypted webhook subscription secret format.');
  }
  const [, , ivHex, tagHex, ctHex] = parts;
  const key = deriveMasterEncryptionKey(masterSecret);
  const iv = Buffer.from(ivHex, 'hex');
  const tag = Buffer.from(tagHex, 'hex');
  const ciphertext = Buffer.from(ctHex, 'hex');

  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

export function buildCanonicalWebhookSigningString(params: {
  timestampSeconds: number | string;
  eventId: string;
  eventType: string;
  rawBody: string | Buffer;
}): string {
  const bodyStr = Buffer.isBuffer(params.rawBody) ? params.rawBody.toString('utf8') : params.rawBody;
  return `${String(params.timestampSeconds)}.${params.eventId}.${params.eventType}.${bodyStr}`;
}

export function computeWebhookHmacHex(params: {
  secret: string;
  timestampSeconds: number | string;
  eventId: string;
  eventType: string;
  rawBody: string | Buffer;
}): string {
  const canonical = buildCanonicalWebhookSigningString(params);
  return createHmac('sha256', params.secret).update(canonical, 'utf8').digest('hex');
}

export function signWebhookPayload(params: {
  secret: string;
  timestampSeconds: number;
  eventId: string;
  eventType: string;
  rawBody: string | Buffer;
}): { digestHex: string; signatureHeader: string } {
  const digestHex = computeWebhookHmacHex(params);
  return {
    digestHex,
    signatureHeader: `t=${params.timestampSeconds},v1=${digestHex}`,
  };
}

export interface SeenWebhookEventStore {
  hasSeen(eventId: string, nowMs: number): boolean;
  markSeen(eventId: string, expiresAtMs: number, nowMs: number): void;
}

export class InMemorySeenWebhookStore implements SeenWebhookEventStore {
  private readonly seen = new Map<string, number>();

  constructor(private readonly maxEntries: number = 10_000) {}

  hasSeen(eventId: string, nowMs: number = Date.now()): boolean {
    const exp = this.seen.get(eventId);
    if (exp === undefined) {
      return false;
    }
    if (exp <= nowMs) {
      this.seen.delete(eventId);
      return false;
    }
    return true;
  }

  markSeen(eventId: string, expiresAtMs: number, nowMs: number = Date.now()): void {
    if (this.seen.size >= this.maxEntries) {
      for (const [key, exp] of this.seen.entries()) {
        if (exp <= nowMs || this.seen.size >= this.maxEntries) {
          this.seen.delete(key);
        }
        if (this.seen.size < this.maxEntries) {
          break;
        }
      }
    }
    this.seen.set(eventId, expiresAtMs);
  }
}

export interface VerifyWebhookSignatureInput {
  secret: string;
  headers: Record<string, string | string[] | undefined>;
  rawBody: string | Buffer;
  nowMs?: number;
  maxAgeSeconds?: number;
  maxFutureSkewSeconds?: number;
  seenEventStore?: SeenWebhookEventStore;
}

export type VerifyWebhookSignatureResult =
  | {
      valid: true;
      eventId: string;
      eventType: string;
      timestampSeconds: number;
    }
  | {
      valid: false;
      code:
        | 'MISSING_HEADERS'
        | 'UNSUPPORTED_VERSION'
        | 'INVALID_TIMESTAMP'
        | 'TIMESTAMP_OUT_OF_RANGE'
        | 'MALFORMED_SIGNATURE'
        | 'SIGNATURE_MISMATCH'
        | 'REPLAY_DETECTED';
      reason: string;
    };

function readHeader(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === name.toLowerCase()) {
      return Array.isArray(v) ? v[0] : v;
    }
  }
  return undefined;
}

function parseSignatureHeader(rawHeader: string): { timestamp?: string; v1Hex?: string } {
  const result: { timestamp?: string; v1Hex?: string } = {};
  for (const part of rawHeader.split(',')) {
    const idx = part.indexOf('=');
    if (idx <= 0) {
      continue;
    }
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key === 't') {
      result.timestamp = val;
    } else if (key === 'v1') {
      result.v1Hex = val.toLowerCase();
    }
  }
  return result;
}

/**
 * Verifies signed BankSim webhook headers and payload using constant-time HMAC-SHA256,
 * timestamp freshness checks, and optional replay protection.
 */
export function verifyWebhookSignature(
  input: VerifyWebhookSignatureInput,
): VerifyWebhookSignatureResult {
  const eventId = readHeader(input.headers, WEBHOOK_HEADERS.EVENT_ID)?.trim();
  const eventType = readHeader(input.headers, WEBHOOK_HEADERS.EVENT_TYPE)?.trim();
  const timestampHeader = readHeader(input.headers, WEBHOOK_HEADERS.TIMESTAMP)?.trim();
  const versionHeader = readHeader(input.headers, WEBHOOK_HEADERS.SIGNATURE_VERSION)?.trim();
  const signatureHeader = readHeader(input.headers, WEBHOOK_HEADERS.SIGNATURE)?.trim();

  if (!eventId || !eventType || !timestampHeader || !versionHeader || !signatureHeader) {
    return {
      valid: false,
      code: 'MISSING_HEADERS',
      reason: 'Missing one or more required BankSim webhook signature headers.',
    };
  }

  if (versionHeader !== WEBHOOK_SIGNATURE_VERSION) {
    return {
      valid: false,
      code: 'UNSUPPORTED_VERSION',
      reason: `Unsupported webhook signature version "${versionHeader}".`,
    };
  }

  if (!/^\d+$/.test(timestampHeader)) {
    return {
      valid: false,
      code: 'INVALID_TIMESTAMP',
      reason: 'X-BankSim-Timestamp must be a Unix epoch seconds integer.',
    };
  }

  const parsedSig = parseSignatureHeader(signatureHeader);
  if (
    !parsedSig.timestamp ||
    !parsedSig.v1Hex ||
    !/^[0-9a-f]{64}$/.test(parsedSig.v1Hex) ||
    parsedSig.timestamp !== timestampHeader
  ) {
    return {
      valid: false,
      code: 'MALFORMED_SIGNATURE',
      reason: 'X-BankSim-Signature must contain matching t=<epoch> and 64-hex v1=<hmac>.',
    };
  }

  const timestampSeconds = Number.parseInt(timestampHeader, 10);
  const nowMs = input.nowMs ?? Date.now();
  const nowSeconds = Math.floor(nowMs / 1000);
  const maxAgeSeconds = input.maxAgeSeconds ?? 300;
  const maxFutureSkewSeconds = input.maxFutureSkewSeconds ?? 60;

  if (nowSeconds - timestampSeconds > maxAgeSeconds) {
    return {
      valid: false,
      code: 'TIMESTAMP_OUT_OF_RANGE',
      reason: `Webhook timestamp is older than allowed ${maxAgeSeconds}s tolerance.`,
    };
  }
  if (timestampSeconds - nowSeconds > maxFutureSkewSeconds) {
    return {
      valid: false,
      code: 'TIMESTAMP_OUT_OF_RANGE',
      reason: `Webhook timestamp is further ahead than ${maxFutureSkewSeconds}s skew tolerance.`,
    };
  }

  const expectedHex = computeWebhookHmacHex({
    secret: input.secret,
    timestampSeconds,
    eventId,
    eventType,
    rawBody: input.rawBody,
  });

  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const receivedBuf = Buffer.from(parsedSig.v1Hex, 'hex');
  if (expectedBuf.length !== receivedBuf.length || !timingSafeEqual(expectedBuf, receivedBuf)) {
    return {
      valid: false,
      code: 'SIGNATURE_MISMATCH',
      reason: 'Webhook HMAC-SHA256 signature verification failed.',
    };
  }

  if (input.seenEventStore) {
    if (input.seenEventStore.hasSeen(eventId, nowMs)) {
      return {
        valid: false,
        code: 'REPLAY_DETECTED',
        reason: `Webhook event ${eventId} has already been processed inside replay window.`,
      };
    }
    input.seenEventStore.markSeen(
      eventId,
      nowMs + (maxAgeSeconds + maxFutureSkewSeconds) * 1000,
      nowMs,
    );
  }

  return {
    valid: true,
    eventId,
    eventType,
    timestampSeconds,
  };
}
