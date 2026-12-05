import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { v7 as uuidv7 } from 'uuid';
import { UnauthorizedError } from '../../shared/errors.js';

export const BANKSIM_JWT_ISSUER = 'spendsense-banksim-sandbox';
export const BANKSIM_JWT_AUDIENCE = 'banksim-external-v1';

const PKCE_VERIFIER_REGEX = /^[A-Za-z0-9\-._~]{43,128}$/;

export function sha256Hex(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

export function generateOpaqueToken(byteLength: number = 32): string {
  return randomBytes(byteLength).toString('base64url');
}

export function hashClientSecret(secret: string): string {
  const salt = randomBytes(16).toString('hex');
  const key = scryptSync(secret, salt, 64).toString('hex');
  return `scrypt:${salt}:${key}`;
}

export function verifyClientSecret(secret: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const [, salt, expectedHex] = parts;
  const derived = scryptSync(secret, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) {
    return false;
  }
  return timingSafeEqual(derived, expected);
}

export function computePkceS256Challenge(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

export function verifyPkceS256(codeVerifier: string, expectedChallenge: string): boolean {
  if (!PKCE_VERIFIER_REGEX.test(codeVerifier)) {
    return false;
  }
  const computed = computePkceS256Challenge(codeVerifier);
  const a = Buffer.from(computed, 'utf8');
  const b = Buffer.from(expectedChallenge, 'utf8');
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

export interface ConsentTokenClaims {
  consentId: string;
  customerId: string;
  clientId: string;
  scopes: readonly string[];
  jti: string;
  exp: number;
}

export async function issueConsentAccessToken(params: {
  jwtSecretBytes: Uint8Array;
  consentId: string;
  customerId: string;
  clientId: string;
  scopes: readonly string[];
  ttlSeconds: number;
}): Promise<{ accessToken: string; jti: string; expiresInSeconds: number }> {
  const jti = uuidv7();
  const token = await new SignJWT({
    consent_id: params.consentId,
    client_id: params.clientId,
    scope: params.scopes.join(' '),
    scopes: [...params.scopes],
    token_use: 'banksim_consent_access',
    simulated: true,
  })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setIssuer(BANKSIM_JWT_ISSUER)
    .setAudience(BANKSIM_JWT_AUDIENCE)
    .setSubject(params.customerId)
    .setJti(jti)
    .setIssuedAt()
    .setExpirationTime(`${params.ttlSeconds}s`)
    .sign(params.jwtSecretBytes);

  return {
    accessToken: token,
    jti,
    expiresInSeconds: params.ttlSeconds,
  };
}

export async function verifyConsentAccessToken(
  token: string,
  jwtSecretBytes: Uint8Array,
): Promise<ConsentTokenClaims> {
  try {
    const verified = await jwtVerify(token, jwtSecretBytes, {
      issuer: BANKSIM_JWT_ISSUER,
      audience: BANKSIM_JWT_AUDIENCE,
      algorithms: ['HS256'],
    });
    const payload = verified.payload;
    if (
      payload.token_use !== 'banksim_consent_access' ||
      typeof payload.sub !== 'string' ||
      typeof payload.consent_id !== 'string' ||
      typeof payload.client_id !== 'string' ||
      !Array.isArray(payload.scopes) ||
      typeof payload.jti !== 'string' ||
      typeof payload.exp !== 'number'
    ) {
      throw new UnauthorizedError('Invalid BankSim consent access token claims.', 'INVALID_TOKEN');
    }

    return {
      consentId: payload.consent_id,
      customerId: payload.sub,
      clientId: payload.client_id,
      scopes: payload.scopes.map(String),
      jti: payload.jti,
      exp: payload.exp,
    };
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      throw err;
    }
    const errObj = err as { code?: string };
    if (errObj?.code === 'ERR_JWT_EXPIRED') {
      throw new UnauthorizedError('Access token has expired.', 'TOKEN_EXPIRED');
    }
    throw new UnauthorizedError('Invalid or untrusted consent access token.', 'INVALID_TOKEN');
  }
}
