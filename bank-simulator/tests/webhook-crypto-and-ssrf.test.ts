import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decryptSubscriptionSecret,
  encryptSubscriptionSecret,
  generateWebhookSigningSecret,
  InMemorySeenWebhookStore,
  signWebhookPayload,
  verifyWebhookSignature,
  WEBHOOK_HEADERS,
  WEBHOOK_SIGNATURE_VERSION,
} from '../src/modules/webhooks/webhook.crypto.js';
import { validateWebhookCallbackUrl } from '../src/modules/webhooks/webhook.ssrf.js';

describe('BankSim Webhook Crypto, Replay & SSRF Protections', () => {
  test('encrypts/decrypts per-subscription signing secrets and signs/verifies payloads', () => {
    const master = 'banksim-test-master-webhook-key-at-least-32-chars';
    const subSecret = generateWebhookSigningSecret();
    assert.ok(subSecret.startsWith('whsec_'));

    const encrypted = encryptSubscriptionSecret(subSecret, master);
    assert.ok(encrypted.startsWith('enc:v1:'));
    assert.equal(encrypted.includes(subSecret), false);
    assert.equal(decryptSubscriptionSecret(encrypted, master), subSecret);

    const nowMs = 1_796_445_000_000;
    const ts = Math.floor(nowMs / 1000);
    const eventId = '01950000-0000-7000-8000-000000000101';
    const eventType = 'transaction.booked';
    const rawBody = JSON.stringify({ event_id: eventId, event_type: eventType, simulated: true });

    const signed = signWebhookPayload({
      secret: subSecret,
      timestampSeconds: ts,
      eventId,
      eventType,
      rawBody,
    });

    const seenStore = new InMemorySeenWebhookStore(100);
    const headers = {
      [WEBHOOK_HEADERS.EVENT_ID]: eventId,
      [WEBHOOK_HEADERS.EVENT_TYPE]: eventType,
      [WEBHOOK_HEADERS.TIMESTAMP]: String(ts),
      [WEBHOOK_HEADERS.SIGNATURE_VERSION]: WEBHOOK_SIGNATURE_VERSION,
      [WEBHOOK_HEADERS.SIGNATURE]: signed.signatureHeader,
    };

    // First verification passes
    const valid = verifyWebhookSignature({
      secret: subSecret,
      headers,
      rawBody,
      nowMs,
      seenEventStore: seenStore,
    });
    assert.equal(valid.valid, true);

    // Duplicate delivery inside replay window is rejected by seenEventStore
    const replay = verifyWebhookSignature({
      secret: subSecret,
      headers,
      rawBody,
      nowMs: nowMs + 1000,
      seenEventStore: seenStore,
    });
    assert.equal(replay.valid, false);
    if (!replay.valid) {
      assert.equal(replay.code, 'REPLAY_DETECTED');
    }

    // Tampered body fails constant-time signature check
    const tampered = verifyWebhookSignature({
      secret: subSecret,
      headers,
      rawBody: `${rawBody} `,
      nowMs,
    });
    assert.equal(tampered.valid, false);
    if (!tampered.valid) {
      assert.equal(tampered.code, 'SIGNATURE_MISMATCH');
    }

    // Wrong secret fails signature check
    const wrongSecret = verifyWebhookSignature({
      secret: 'whsec_wrong_secret_000000000000000000000000000',
      headers,
      rawBody,
      nowMs,
    });
    assert.equal(wrongSecret.valid, false);

    // Expired timestamp fails freshness check
    const stale = verifyWebhookSignature({
      secret: subSecret,
      headers,
      rawBody,
      nowMs: nowMs + 400_000,
      maxAgeSeconds: 300,
    });
    assert.equal(stale.valid, false);
    if (!stale.valid) {
      assert.equal(stale.code, 'TIMESTAMP_OUT_OF_RANGE');
    }

    // Unsupported signature version rejected
    const badVer = verifyWebhookSignature({
      secret: subSecret,
      headers: { ...headers, [WEBHOOK_HEADERS.SIGNATURE_VERSION]: 'v2' },
      rawBody,
      nowMs,
    });
    assert.equal(badVer.valid, false);
    if (!badVer.valid) {
      assert.equal(badVer.code, 'UNSUPPORTED_VERSION');
    }
  });

  test('enforces webhook callback allowlist, HTTPS in production, and SSRF IP blocking', () => {
    // Allowed local sandbox receiver
    const okLocal = validateWebhookCallbackUrl('http://127.0.0.1:41234/hooks/banksim', {
      env: 'test',
      allowlist: ['http://127.0.0.1', 'https://hooks.spendsense.example'],
    });
    assert.equal(okLocal, 'http://127.0.0.1:41234/hooks/banksim');

    // Non-allowlisted external domain rejected
    assert.throws(
      () =>
        validateWebhookCallbackUrl('https://evil.example/webhook', {
          env: 'test',
          allowlist: ['http://127.0.0.1'],
        }),
      (err: unknown) => (err as { code?: string }).code === 'WEBHOOK_URL_NOT_ALLOWLISTED',
    );

    // Cloud metadata & private RFC1918 targets rejected even if mistakenly listed
    for (const blocked of [
      'http://169.254.169.254/latest/meta-data',
      'https://10.0.0.8/internal',
      'https://172.16.5.4/internal',
      'https://192.168.1.10/internal',
      'http://[::ffff:127.0.0.1]/hook',
    ]) {
      assert.throws(
        () =>
          validateWebhookCallbackUrl(blocked, {
            env: 'production',
            allowlist: ['https://hooks.spendsense.example'],
          }),
        Error,
      );
    }

    // Production blocks HTTP localhost even when allowlist exists
    assert.throws(
      () =>
        validateWebhookCallbackUrl('http://localhost:3005/hook', {
          env: 'production',
          allowlist: ['http://localhost'],
        }),
      /must use https:\/\//,
    );

    // Production permits explicit allowlisted HTTPS
    const okProd = validateWebhookCallbackUrl('https://hooks.spendsense.example/v1/banksim', {
      env: 'production',
      allowlist: ['https://hooks.spendsense.example'],
    });
    assert.equal(okProd, 'https://hooks.spendsense.example/v1/banksim');
  });
});
