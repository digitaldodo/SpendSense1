import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const DELETE_REAUTH_PENDING_COOKIE = 'spendsense_delete_reauth_pending';
export const DELETE_PROOF_COOKIE = 'spendsense_delete_proof';

export interface PendingGoogleReauthCookiePayload {
  challengeId: string;
  userId: string;
  oauthState: string;
  exp: number;
}

export interface VerifiedDeletionProofCookiePayload {
  challengeId: string;
  userId: string;
  proofToken: string;
  exp: number;
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function timingSafeHexEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  try {
    return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

function deriveSigningKey(secret: string): Buffer {
  return createHash('sha256')
    .update(`spendsense:account-deletion:${secret}`, 'utf8')
    .digest();
}

export function signDeletionCookiePayload(payload: object, secret: string): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', deriveSigningKey(secret))
    .update(encoded, 'utf8')
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyDeletionCookiePayload<T extends { exp?: unknown }>(
  cookieValue: string | undefined | null,
  secret: string,
  nowMs = Date.now(),
): T | null {
  if (!cookieValue || typeof cookieValue !== 'string' || !secret) return null;
  const parts = cookieValue.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expectedSig = createHmac('sha256', deriveSigningKey(secret))
    .update(encoded, 'utf8')
    .digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as T;
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.exp !== 'number' || parsed.exp <= nowMs) return null;
    return parsed;
  } catch {
    return null;
  }
}
