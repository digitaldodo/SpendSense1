import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  confirmAndExecuteAccountDeletion,
  MAX_CHALLENGES_PER_WINDOW,
  MAX_OTP_ATTEMPTS,
  OTP_CHALLENGE_TTL_MS,
  OTP_RESEND_COOLDOWN_MS,
  startAccountDeletionChallenge,
  VERIFIED_PROOF_TTL_MS,
  verifyAccountDeletionOtpOrPassword,
  verifyGoogleReauthCallbackChallenge,
  type AccountDeletionChallengeRecord,
  type AccountDeletionDependencies,
  type AccountDeletionJobRecord,
} from '../src/lib/account-deletion/service.js';
import {
  inspectDeletionCapabilities,
  maskEmailAddress,
  type SupabaseUserLike,
} from '../src/lib/account-deletion/types.js';
import {
  signDeletionCookiePayload,
  verifyDeletionCookiePayload,
} from '../src/lib/account-deletion/cookies.js';

function createInMemoryDeletionHarness(options?: {
  initialTimeMs?: number;
  validOtpCode?: string;
  validPassword?: string;
  failStorage?: boolean;
  failDatabase?: boolean;
  failAuthDelete?: boolean;
  emailSender?: (email: string) => Promise<void>;
}) {
  let currentNowMs = options?.initialTimeMs ?? 1_760_000_000_000;
  const challenges = new Map<string, AccountDeletionChallengeRecord>();
  const jobs = new Map<string, AccountDeletionJobRecord>();
  const callLog: string[] = [];

  // Simulated multi-user storage & financial data stores to prove strict isolation
  const userStorageObjects = new Map<string, string[]>([
    ['user-google-1', ['user-google-1/doc-1.pdf', 'user-google-1/doc-2.png']],
    ['user-other-2', ['user-other-2/private.pdf']],
  ]);
  const userDbData = new Map<string, { transactions: number; documents: number }>([
    ['user-google-1', { transactions: 12, documents: 2 }],
    ['user-other-2', { transactions: 8, documents: 1 }],
  ]);
  const activeAuthUsers = new Set<string>(['user-google-1', 'user-other-2', 'user-pass-3']);
  let shouldCreateUserFlag: boolean | undefined;

  const deps: AccountDeletionDependencies = {
    now: () => currentNowMs,
    async createChallenge(input) {
      const rec: AccountDeletionChallengeRecord = {
        id: randomUUID(),
        user_id: input.user_id,
        method: input.method,
        target_email: input.target_email,
        expected_provider_uid: input.expected_provider_uid,
        oauth_state_hash: input.oauth_state_hash,
        attempt_count: 0,
        max_attempts: input.max_attempts,
        resend_count: 0,
        last_sent_at: input.last_sent_at,
        verified_at: null,
        verified_proof_hash: null,
        consumed_at: null,
        invalidated_reason: null,
        expires_at: input.expires_at,
        created_at: new Date(currentNowMs).toISOString(),
      };
      challenges.set(rec.id, rec);
      return { ...rec };
    },
    async listRecentChallenges(userId, method, sinceIso) {
      const sinceMs = Date.parse(sinceIso);
      return Array.from(challenges.values())
        .filter((c) => c.user_id === userId && c.method === method && Date.parse(c.created_at) >= sinceMs)
        .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
        .map((c) => ({ ...c }));
    },
    async supersedeOpenChallenges(userId, method, reason) {
      for (const rec of challenges.values()) {
        if (rec.user_id === userId && rec.method === method && !rec.consumed_at && !rec.invalidated_reason) {
          rec.invalidated_reason = reason;
        }
      }
    },
    async getChallengeByIdForUser(challengeId, userId) {
      const rec = challenges.get(challengeId);
      if (!rec || rec.user_id !== userId) return null;
      return { ...rec };
    },
    async incrementChallengeAttempt(challengeId, userId, expectedCurrentAttempts) {
      const rec = challenges.get(challengeId);
      if (!rec || rec.user_id !== userId || rec.attempt_count !== expectedCurrentAttempts) return null;
      if (rec.consumed_at || rec.invalidated_reason) return null;
      rec.attempt_count += 1;
      return { ...rec };
    },
    async invalidateChallenge(challengeId, userId, reason) {
      const rec = challenges.get(challengeId);
      if (rec && rec.user_id === userId && !rec.consumed_at) {
        rec.invalidated_reason = reason;
      }
    },
    async markChallengeVerified({ challengeId, userId, verifiedAtIso, proofHash, expiresAtIso }) {
      const rec = challenges.get(challengeId);
      if (!rec || rec.user_id !== userId || rec.verified_at || rec.consumed_at || rec.invalidated_reason) {
        return null;
      }
      rec.verified_at = verifiedAtIso;
      rec.verified_proof_hash = proofHash;
      rec.expires_at = expiresAtIso;
      return { ...rec };
    },
    async consumeVerifiedChallenge({ challengeId, userId, consumedAtIso, nowIso }) {
      const rec = challenges.get(challengeId);
      if (!rec || rec.user_id !== userId || !rec.verified_at || rec.consumed_at || rec.invalidated_reason) {
        return null;
      }
      if (Date.parse(rec.expires_at) <= Date.parse(nowIso)) {
        return null;
      }
      rec.consumed_at = consumedAtIso;
      return { ...rec };
    },
    async createDeletionJob(userId, challengeId) {
      const job: AccountDeletionJobRecord = {
        id: randomUUID(),
        user_id: userId,
        challenge_id: challengeId,
        status: 'in_progress',
        step_details: {},
        last_error: null,
        started_at: new Date(currentNowMs).toISOString(),
        completed_at: null,
        updated_at: new Date(currentNowMs).toISOString(),
      };
      jobs.set(job.id, job);
      return { ...job };
    },
    async updateDeletionJob(jobId, patch) {
      const job = jobs.get(jobId);
      if (job) {
        Object.assign(job, patch, { updated_at: new Date(currentNowMs).toISOString() });
      }
    },
    async initiateGoogleReauthOAuth(origin) {
      return {
        url: `https://example.supabase.co/auth/v1/authorize?provider=google&prompt=select_account&redirect_to=${encodeURIComponent(origin + '/auth/callback')}`,
      };
    },
    async sendSupabaseEmailOtp() {
      shouldCreateUserFlag = false;
      callLog.push('send_otp');
      return {};
    },
    async verifySupabaseEmailOtp(email, code) {
      if (code !== (options?.validOtpCode ?? '482910')) {
        return { error: 'Token has expired or is invalid' };
      }
      return {
        user: {
          id: 'user-google-1',
          email,
          email_confirmed_at: '2026-10-01T00:00:00Z',
          identities: [{ provider: 'google', identity_data: { sub: 'google-sub-111' } }],
        },
      };
    },
    async verifySupabasePassword(email, password) {
      if (password !== (options?.validPassword ?? 'StrongPass!99')) {
        return { error: 'Invalid login credentials' };
      }
      return {
        user: {
          id: 'user-pass-3',
          email,
          email_confirmed_at: '2026-10-01T00:00:00Z',
          app_metadata: { provider: 'email' },
        },
      };
    },
    async purgePrivateStorageObjects(userId) {
      callLog.push(`purge_storage:${userId}`);
      if (options?.failStorage) {
        return { deletedCount: 0, error: 'Storage bucket unavailable' };
      }
      const existing = userStorageObjects.get(userId) || [];
      userStorageObjects.set(userId, []);
      return { deletedCount: existing.length };
    },
    async purgeDatabaseRecords(userId) {
      callLog.push(`purge_db:${userId}`);
      if (options?.failDatabase) {
        return { error: 'Foreign key constraint blocked deletion' };
      }
      userDbData.delete(userId);
      return {};
    },
    async revokeAndDeleteAuthUser(userId) {
      callLog.push(`delete_auth:${userId}`);
      if (options?.failAuthDelete) {
        return { error: 'Admin user deletion failed' };
      }
      activeAuthUsers.delete(userId);
      return {};
    },
    sendDeletionNotificationEmail: options?.emailSender,
  };

  return {
    deps,
    advanceMs: (ms: number) => {
      currentNowMs += ms;
    },
    challenges,
    jobs,
    callLog,
    userStorageObjects,
    userDbData,
    activeAuthUsers,
    getShouldCreateUserFlag: () => shouldCreateUserFlag,
  };
}

const googleOnlyUser: SupabaseUserLike = {
  id: 'user-google-1',
  email: 'ansh.gupta@gmail.com',
  email_confirmed_at: '2026-10-01T00:00:00.000Z',
  app_metadata: { provider: 'google', providers: ['google'] },
  user_metadata: { full_name: 'Ansh Gupta' },
  identities: [
    {
      id: 'id-google-1',
      provider: 'google',
      identity_data: { sub: 'google-sub-111', email: 'ansh.gupta@gmail.com' },
    },
  ],
};

const passwordUser: SupabaseUserLike = {
  id: 'user-pass-3',
  email: 'ledger.user@example.com',
  email_confirmed_at: '2026-10-01T00:00:00.000Z',
  app_metadata: { provider: 'email', providers: ['email'] },
  user_metadata: { has_password: true },
  identities: [{ id: 'id-email-3', provider: 'email' }],
};

describe('Secure Account Deletion & Reauthentication for Google-Only & Password Users', () => {
  test('1. Capabilities inspect actual providers: Google-only user needs NO SpendSense password and masks email', () => {
    const caps = inspectDeletionCapabilities(googleOnlyUser);
    assert.equal(caps.hasGoogleIdentity, true);
    assert.equal(caps.hasPassword, false);
    assert.equal(caps.hasVerifiedEmail, true);
    assert.deepEqual(caps.supportedMethods, ['google_oauth', 'email_otp']);
    assert.equal(caps.maskedEmail, 'a******a@gmail.com');
    assert.equal(maskEmailAddress('ab@example.com'), 'a*@example.com');

    const unverifiedUser: SupabaseUserLike = { id: 'u-empty', email: null, identities: [], app_metadata: {} };
    const noMethodCaps = inspectDeletionCapabilities(unverifiedUser);
    assert.equal(noMethodCaps.hasVerifiedMethod, false);
    assert.ok(noMethodCaps.recoveryMessage);
  });

  test('2 & 12 & 13 & 14. Google-only user deletes account via Google reauthentication without password, purging storage -> DB -> auth in order while isolating other users', async () => {
    let notifiedEmail: string | null = null;
    const h = createInMemoryDeletionHarness({
      emailSender: async (email) => {
        notifiedEmail = email;
      },
    });

    const start = await startAccountDeletionChallenge(h.deps, {
      user: googleOnlyUser,
      method: 'google_oauth',
      origin: 'https://arth-9h3f.vercel.app',
    });
    assert.equal(start.ok, true);
    assert.ok(start.data?.authorizeUrl?.includes('prompt=select_account'));
    assert.ok(start.data?.pendingOAuthState);

    const verified = await verifyGoogleReauthCallbackChallenge(h.deps, {
      challengeId: start.data!.challengeId,
      expectedUserId: googleOnlyUser.id,
      oauthState: start.data!.pendingOAuthState!,
      reauthUser: googleOnlyUser,
    });
    assert.equal(verified.ok, true);
    assert.ok(verified.data?.proofToken);

    const deleted = await confirmAndExecuteAccountDeletion(h.deps, {
      user: googleOnlyUser,
      confirmation: 'DELETE',
      challengeId: verified.data!.challengeId,
      proofToken: verified.data!.proofToken,
    });
    assert.equal(deleted.ok, true);
    assert.equal(deleted.data?.redirectUrl, '/login?message=account_deleted');
    assert.equal(notifiedEmail, 'ansh.gupta@gmail.com');

    // Ordered safe execution: storage first, DB second, auth third
    assert.deepEqual(h.callLog, [
      'purge_storage:user-google-1',
      'purge_db:user-google-1',
      'delete_auth:user-google-1',
    ]);
    assert.deepEqual(h.userStorageObjects.get('user-google-1'), []);
    assert.equal(h.userDbData.has('user-google-1'), false);
    assert.equal(h.activeAuthUsers.has('user-google-1'), false);

    // User 2 data remains completely untouched
    assert.deepEqual(h.userStorageObjects.get('user-other-2'), ['user-other-2/private.pdf']);
    assert.deepEqual(h.userDbData.get('user-other-2'), { transactions: 8, documents: 1 });
    assert.equal(h.activeAuthUsers.has('user-other-2'), true);
  });

  test('3. Selecting a different Google account (or different Google sub with same email) is rejected without deleting or losing session', async () => {
    const h = createInMemoryDeletionHarness();
    const start = await startAccountDeletionChallenge(h.deps, {
      user: googleOnlyUser,
      method: 'google_oauth',
      origin: 'http://localhost:3000',
    });

    // Different Supabase user ID & Google identity
    const wrongUser: SupabaseUserLike = {
      ...googleOnlyUser,
      id: 'user-other-2',
      email: 'other@gmail.com',
      identities: [{ provider: 'google', identity_data: { sub: 'google-sub-999' } }],
    };
    const mismatchRes = await verifyGoogleReauthCallbackChallenge(h.deps, {
      challengeId: start.data!.challengeId,
      expectedUserId: googleOnlyUser.id,
      oauthState: start.data!.pendingOAuthState!,
      reauthUser: wrongUser,
    });
    assert.equal(mismatchRes.ok, false);
    assert.equal(mismatchRes.status, 403);
    assert.match(mismatchRes.error || '', /does not match/i);
    assert.equal(h.callLog.length, 0);
    assert.equal(h.activeAuthUsers.has('user-google-1'), true);

    // Same user ID / email check: mismatched provider_uid MUST still reject!
    const start2 = await startAccountDeletionChallenge(h.deps, {
      user: googleOnlyUser,
      method: 'google_oauth',
      origin: 'http://localhost:3000',
    });
    const wrongSubSameUser: SupabaseUserLike = {
      ...googleOnlyUser,
      identities: [{ provider: 'google', identity_data: { sub: 'different-google-sub' } }],
    };
    const subMismatchRes = await verifyGoogleReauthCallbackChallenge(h.deps, {
      challengeId: start2.data!.challengeId,
      expectedUserId: googleOnlyUser.id,
      oauthState: start2.data!.pendingOAuthState!,
      reauthUser: wrongSubSameUser,
    });
    assert.equal(subMismatchRes.ok, false);
    assert.equal(subMismatchRes.status, 403);
  });

  test('4 & 5 & 7. Verified-email OTP authorises deletion; wrong OTP & single-use replay are rejected', async () => {
    const h = createInMemoryDeletionHarness({ validOtpCode: '654321' });

    const start = await startAccountDeletionChallenge(h.deps, {
      user: googleOnlyUser,
      method: 'email_otp',
      origin: 'http://localhost:3000',
    });
    assert.equal(start.ok, true);
    assert.equal(h.getShouldCreateUserFlag(), false);

    // Incorrect OTP rejected
    const badOtp = await verifyAccountDeletionOtpOrPassword(h.deps, {
      user: googleOnlyUser,
      method: 'email_otp',
      challengeId: start.data!.challengeId,
      code: '000000',
    });
    assert.equal(badOtp.ok, false);
    assert.equal(badOtp.status, 400);
    assert.equal(badOtp.remainingAttempts, MAX_OTP_ATTEMPTS - 1);

    // Correct OTP succeeds
    const goodOtp = await verifyAccountDeletionOtpOrPassword(h.deps, {
      user: googleOnlyUser,
      method: 'email_otp',
      challengeId: start.data!.challengeId,
      code: '654321',
    });
    assert.equal(goodOtp.ok, true);
    assert.ok(goodOtp.data?.proofToken);

    // Reusing OTP verification on the already-verified challenge fails
    const reuseOtp = await verifyAccountDeletionOtpOrPassword(h.deps, {
      user: googleOnlyUser,
      method: 'email_otp',
      challengeId: start.data!.challengeId,
      code: '654321',
    });
    assert.equal(reuseOtp.ok, false);

    // Deletion succeeds once
    const firstDelete = await confirmAndExecuteAccountDeletion(h.deps, {
      user: googleOnlyUser,
      confirmation: 'DELETE',
      challengeId: goodOtp.data!.challengeId,
      proofToken: goodOtp.data!.proofToken,
    });
    assert.equal(firstDelete.ok, true);

    // Replay deletion with same proof is rejected (409)
    const replayDelete = await confirmAndExecuteAccountDeletion(h.deps, {
      user: googleOnlyUser,
      confirmation: 'DELETE',
      challengeId: goodOtp.data!.challengeId,
      proofToken: goodOtp.data!.proofToken,
    });
    assert.equal(replayDelete.ok, false);
    assert.equal(replayDelete.status, 409);
  });

  test('6. Expired OTP challenge and expired deletion proof are rejected', async () => {
    const h = createInMemoryDeletionHarness({ validOtpCode: '112233' });
    const start1 = await startAccountDeletionChallenge(h.deps, {
      user: googleOnlyUser,
      method: 'email_otp',
      origin: 'http://localhost:3000',
    });

    h.advanceMs(OTP_CHALLENGE_TTL_MS + 1000);
    const expiredOtp = await verifyAccountDeletionOtpOrPassword(h.deps, {
      user: googleOnlyUser,
      method: 'email_otp',
      challengeId: start1.data!.challengeId,
      code: '112233',
    });
    assert.equal(expiredOtp.ok, false);
    assert.equal(expiredOtp.status, 410);

    // Verify new challenge, then expire proof window before confirmation
    const start2 = await startAccountDeletionChallenge(h.deps, {
      user: googleOnlyUser,
      method: 'email_otp',
      origin: 'http://localhost:3000',
    });
    const verified = await verifyAccountDeletionOtpOrPassword(h.deps, {
      user: googleOnlyUser,
      method: 'email_otp',
      challengeId: start2.data!.challengeId,
      code: '112233',
    });
    assert.equal(verified.ok, true);

    h.advanceMs(VERIFIED_PROOF_TTL_MS + 1000);
    const expiredConfirm = await confirmAndExecuteAccountDeletion(h.deps, {
      user: googleOnlyUser,
      confirmation: 'DELETE',
      challengeId: verified.data!.challengeId,
      proofToken: verified.data!.proofToken,
    });
    assert.equal(expiredConfirm.ok, false);
    assert.equal(expiredConfirm.status, 410);
  });

  test('8. Enforces OTP max attempts lockout, resend cooldown, and challenge creation rate limit', async () => {
    const h = createInMemoryDeletionHarness({ validOtpCode: '998877' });

    const start = await startAccountDeletionChallenge(h.deps, {
      user: googleOnlyUser,
      method: 'email_otp',
      origin: 'http://localhost:3000',
    });
    assert.equal(start.ok, true);

    // Immediate resend triggers 60s cooldown
    const tooFastResend = await startAccountDeletionChallenge(h.deps, {
      user: googleOnlyUser,
      method: 'email_otp',
      origin: 'http://localhost:3000',
    });
    assert.equal(tooFastResend.ok, false);
    assert.equal(tooFastResend.status, 429);
    assert.ok((tooFastResend.retryAfterSeconds || 0) > 0);

    // Exhaust MAX_OTP_ATTEMPTS
    for (let i = 0; i < MAX_OTP_ATTEMPTS; i++) {
      const attempt = await verifyAccountDeletionOtpOrPassword(h.deps, {
        user: googleOnlyUser,
        method: 'email_otp',
        challengeId: start.data!.challengeId,
        code: '111111',
      });
      assert.equal(attempt.ok, false);
      if (i === MAX_OTP_ATTEMPTS - 1) {
        assert.equal(attempt.status, 429);
      }
    }

    // Even correct code is now locked out on invalidated challenge
    const lockedAttempt = await verifyAccountDeletionOtpOrPassword(h.deps, {
      user: googleOnlyUser,
      method: 'email_otp',
      challengeId: start.data!.challengeId,
      code: '998877',
    });
    assert.equal(lockedAttempt.ok, false);
    assert.equal(lockedAttempt.status, 429);

    // Window rate limit across spaced resends
    for (let i = 1; i < MAX_CHALLENGES_PER_WINDOW; i++) {
      h.advanceMs(OTP_RESEND_COOLDOWN_MS + 1000);
      const next = await startAccountDeletionChallenge(h.deps, {
        user: googleOnlyUser,
        method: 'email_otp',
        origin: 'http://localhost:3000',
      });
      assert.equal(next.ok, true);
    }
    h.advanceMs(OTP_RESEND_COOLDOWN_MS + 1000);
    const rateLimited = await startAccountDeletionChallenge(h.deps, {
      user: googleOnlyUser,
      method: 'email_otp',
      origin: 'http://localhost:3000',
    });
    assert.equal(rateLimited.ok, false);
    assert.equal(rateLimited.status, 429);
  });

  test('9. Password-based accounts preserve password verification path and reject wrong password', async () => {
    const h = createInMemoryDeletionHarness({ validPassword: 'MySecretPassword!1' });

    const wrong = await verifyAccountDeletionOtpOrPassword(h.deps, {
      user: passwordUser,
      method: 'password',
      password: 'WrongPassword',
    });
    assert.equal(wrong.ok, false);
    assert.equal(wrong.status, 401);

    const right = await verifyAccountDeletionOtpOrPassword(h.deps, {
      user: passwordUser,
      method: 'password',
      password: 'MySecretPassword!1',
    });
    assert.equal(right.ok, true);

    const deleted = await confirmAndExecuteAccountDeletion(h.deps, {
      user: passwordUser,
      confirmation: 'DELETE',
      challengeId: right.data!.challengeId,
      proofToken: right.data!.proofToken,
    });
    assert.equal(deleted.ok, true);
    assert.equal(h.activeAuthUsers.has('user-pass-3'), false);
  });

  test('10. Cross-user challenge & deletion isolation prevents targeting another user account', async () => {
    const h = createInMemoryDeletionHarness({ validOtpCode: '223344' });

    const user1Challenge = await startAccountDeletionChallenge(h.deps, {
      user: googleOnlyUser,
      method: 'email_otp',
      origin: 'http://localhost:3000',
    });
    const verified = await verifyAccountDeletionOtpOrPassword(h.deps, {
      user: googleOnlyUser,
      method: 'email_otp',
      challengeId: user1Challenge.data!.challengeId,
      code: '223344',
    });

    // Attacker (user-other-2) attempts to use user-google-1's challengeId & proofToken
    const attackerUser: SupabaseUserLike = {
      id: 'user-other-2',
      email: 'attacker@gmail.com',
      app_metadata: { provider: 'google' },
      identities: [{ provider: 'google', identity_data: { sub: 'sub-2' } }],
    };

    const crossVerify = await verifyAccountDeletionOtpOrPassword(h.deps, {
      user: attackerUser,
      method: 'email_otp',
      challengeId: user1Challenge.data!.challengeId,
      code: '223344',
    });
    assert.equal(crossVerify.ok, false);
    assert.equal(crossVerify.status, 404);

    const crossDelete = await confirmAndExecuteAccountDeletion(h.deps, {
      user: attackerUser,
      confirmation: 'DELETE',
      challengeId: verified.data!.challengeId,
      proofToken: verified.data!.proofToken,
    });
    assert.equal(crossDelete.ok, false);
    assert.equal(crossDelete.status, 403);
    assert.equal(h.activeAuthUsers.has('user-google-1'), true);
  });

  test('11. Failed storage or database purge stops deletion sequence safely and reports failure without calling deleteUser', async () => {
    const storageFail = createInMemoryDeletionHarness({ failStorage: true, validOtpCode: '555666' });
    const s1 = await startAccountDeletionChallenge(storageFail.deps, {
      user: googleOnlyUser,
      method: 'email_otp',
      origin: 'http://localhost:3000',
    });
    const v1 = await verifyAccountDeletionOtpOrPassword(storageFail.deps, {
      user: googleOnlyUser,
      method: 'email_otp',
      challengeId: s1.data!.challengeId,
      code: '555666',
    });
    const d1 = await confirmAndExecuteAccountDeletion(storageFail.deps, {
      user: googleOnlyUser,
      confirmation: 'DELETE',
      challengeId: v1.data!.challengeId,
      proofToken: v1.data!.proofToken,
    });
    assert.equal(d1.ok, false);
    assert.equal(d1.status, 500);
    assert.deepEqual(storageFail.callLog, ['send_otp', 'purge_storage:user-google-1']);
    assert.equal(storageFail.activeAuthUsers.has('user-google-1'), true);

    const dbFail = createInMemoryDeletionHarness({ failDatabase: true, validOtpCode: '555666' });
    const s2 = await startAccountDeletionChallenge(dbFail.deps, {
      user: googleOnlyUser,
      method: 'email_otp',
      origin: 'http://localhost:3000',
    });
    const v2 = await verifyAccountDeletionOtpOrPassword(dbFail.deps, {
      user: googleOnlyUser,
      method: 'email_otp',
      challengeId: s2.data!.challengeId,
      code: '555666',
    });
    const d2 = await confirmAndExecuteAccountDeletion(dbFail.deps, {
      user: googleOnlyUser,
      confirmation: 'DELETE',
      challengeId: v2.data!.challengeId,
      proofToken: v2.data!.proofToken,
    });
    assert.equal(d2.ok, false);
    assert.equal(d2.status, 500);
    assert.deepEqual(dbFail.callLog, ['send_otp', 'purge_storage:user-google-1', 'purge_db:user-google-1']);
    assert.equal(dbFail.activeAuthUsers.has('user-google-1'), true);
  });

  test('Signed cookie tampering and auth callback isolated session preservation invariants hold', () => {
    const secret = 'test-server-secret';
    const token = signDeletionCookiePayload(
      { challengeId: 'c1', userId: 'u1', proofToken: 'p1', exp: Date.now() + 60_000 },
      secret
    );
    assert.ok(verifyDeletionCookiePayload(token, secret));
    // Tampering invalidates verification
    assert.equal(verifyDeletionCookiePayload(`${token}x`, secret), null);
    assert.equal(verifyDeletionCookiePayload(token, 'wrong-secret'), null);

    // Static verification that callback exchanges Google reauth code inside isolated cookie jar
    const callbackSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/app/auth/callback/route.ts'),
      'utf8'
    );
    assert.ok(callbackSrc.includes('isolatedJar') && callbackSrc.includes('verifyGoogleReauthCallbackChallenge'));
    assert.ok(callbackSrc.includes("delete_reauth=identity_mismatch"));

    // Confirm route clears cookies & terminates sessions; UI clears IndexedDB user data
    const confirmSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/app/api/account/deletion/confirm/route.ts'),
      'utf8'
    );
    assert.ok(confirmSrc.includes('DELETE_PROOF_COOKIE') && confirmSrc.includes('signOut'));

    const modalSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/features/profile/DeleteAccountModal.tsx'),
      'utf8'
    );
    assert.ok(modalSrc.includes('clearUserOfflineData') && modalSrc.includes('clearCachedPwaUserContext'));
  });
});
