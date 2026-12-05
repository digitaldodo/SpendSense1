import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';
import {
  BANKSIM_JWT_AUDIENCE,
  BANKSIM_JWT_ISSUER,
  computePkceS256Challenge,
  hashClientSecret,
  issueConsentAccessToken,
  verifyClientSecret,
  verifyConsentAccessToken,
  verifyPkceS256,
} from '../src/modules/consent/consent.crypto.js';
import { SlidingWindowRateLimiter } from '../src/shared/rate-limiter.js';

describe('BankSim Consent Crypto & Security Utilities', () => {
  test('scrypt client secret hashing validates matching secret and rejects tampering', () => {
    const hash = hashClientSecret('super-secret-client-value-001');
    assert.ok(hash.startsWith('scrypt:'));
    assert.equal(verifyClientSecret('super-secret-client-value-001', hash), true);
    assert.equal(verifyClientSecret('super-secret-client-value-002', hash), false);
    assert.equal(verifyClientSecret('super-secret-client-value-001', 'invalid-format'), false);
  });

  test('PKCE S256 verification validates RFC 7636 verifier length/charset and digests', () => {
    const verifier = 'aB12-._~cD34eF56gH78iJ90kL12mN34oP56qR78sT90uV12';
    const challenge = computePkceS256Challenge(verifier);

    assert.equal(verifyPkceS256(verifier, challenge), true);
    assert.equal(verifyPkceS256('wrong-verifier-with-sufficient-length-1234567890', challenge), false);
    assert.equal(verifyPkceS256('too-short-verifier', challenge), false);
    assert.equal(verifyPkceS256('invalid$char!'.repeat(5), challenge), false);
  });

  test('consent JWT issuance enforces issuer, audience, claims, and expiration', async () => {
    const secret = new TextEncoder().encode('unit-test-jwt-secret-key-at-least-32-bytes-long');
    const issued = await issueConsentAccessToken({
      jwtSecretBytes: secret,
      consentId: '01950000-0000-7000-8000-000000000001',
      customerId: '01950000-0000-7000-8000-000000000002',
      clientId: 'spendsense-local',
      scopes: ['accounts:read', 'transactions:read'],
      ttlSeconds: 300,
    });

    const verified = await verifyConsentAccessToken(issued.accessToken, secret);
    assert.equal(verified.consentId, '01950000-0000-7000-8000-000000000001');
    assert.equal(verified.customerId, '01950000-0000-7000-8000-000000000002');
    assert.equal(verified.clientId, 'spendsense-local');
    assert.deepEqual(verified.scopes, ['accounts:read', 'transactions:read']);

    await assert.rejects(
      () => verifyConsentAccessToken(issued.accessToken, new TextEncoder().encode('different-secret-value-at-least-32-bytes!')),
      (err: unknown) => (err as { code?: string }).code === 'INVALID_TOKEN',
    );

    const wrongAudienceToken = await new SignJWT({
      consent_id: 'c1',
      client_id: 'spendsense-local',
      scopes: ['accounts:read'],
      token_use: 'banksim_consent_access',
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(BANKSIM_JWT_ISSUER)
      .setAudience('wrong-audience')
      .setSubject('cust-1')
      .setJti('jti-1')
      .setExpirationTime('60s')
      .sign(secret);

    await assert.rejects(
      () => verifyConsentAccessToken(wrongAudienceToken, secret),
      (err: unknown) => (err as { code?: string }).code === 'INVALID_TOKEN',
    );

    const expiredToken = await new SignJWT({
      consent_id: 'c1',
      client_id: 'spendsense-local',
      scopes: ['accounts:read'],
      token_use: 'banksim_consent_access',
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(BANKSIM_JWT_ISSUER)
      .setAudience(BANKSIM_JWT_AUDIENCE)
      .setSubject('cust-1')
      .setJti('jti-2')
      .setIssuedAt(Math.floor(Date.now() / 1000) - 120)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 10)
      .sign(secret);

    await assert.rejects(
      () => verifyConsentAccessToken(expiredToken, secret),
      (err: unknown) => (err as { code?: string }).code === 'TOKEN_EXPIRED',
    );
  });

  test('SlidingWindowRateLimiter enforces request budget, Retry-After, and window recovery', () => {
    const limiter = new SlidingWindowRateLimiter(3, 10_000, 2);

    const r1 = limiter.consume('ip:127.0.0.1', 1000);
    const r2 = limiter.consume('ip:127.0.0.1', 2000);
    const r3 = limiter.consume('ip:127.0.0.1', 3000);
    const r4 = limiter.consume('ip:127.0.0.1', 4000);

    assert.equal(r1.allowed, true);
    assert.equal(r1.remaining, 2);
    assert.equal(r3.allowed, true);
    assert.equal(r3.remaining, 0);
    assert.equal(r4.allowed, false);
    assert.ok(r4.retryAfterSeconds >= 7);

    // After oldest event (t=1000) falls outside 10s window (t=11001), request succeeds again.
    const r5 = limiter.consume('ip:127.0.0.1', 11_001);
    assert.equal(r5.allowed, true);

    // Bounded key cache evicts oldest key cleanly when maxKeys=2 is reached.
    limiter.consume('ip:10.0.0.2', 11_002);
    limiter.consume('ip:10.0.0.3', 11_003);
    const r6 = limiter.consume('ip:127.0.0.1', 11_004);
    assert.equal(r6.allowed, true);
  });
});
