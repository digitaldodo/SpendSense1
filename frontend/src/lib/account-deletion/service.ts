import { randomBytes } from 'node:crypto';
import {
  extractGoogleIdentitySubject,
  inspectDeletionCapabilities,
  type DeletionVerificationMethod,
  type SupabaseUserLike,
} from './types';
import { sha256Hex, timingSafeHexEqual } from './cookies';

export const OTP_CHALLENGE_TTL_MS = 10 * 60 * 1000;
export const GOOGLE_CHALLENGE_TTL_MS = 10 * 60 * 1000;
export const VERIFIED_PROOF_TTL_MS = 5 * 60 * 1000;
export const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
export const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
export const MAX_CHALLENGES_PER_WINDOW = 5;
export const MAX_OTP_ATTEMPTS = 5;

export interface AccountDeletionChallengeRecord {
  id: string;
  user_id: string;
  method: DeletionVerificationMethod;
  target_email: string;
  expected_provider_uid: string | null;
  oauth_state_hash: string | null;
  attempt_count: number;
  max_attempts: number;
  resend_count: number;
  last_sent_at: string | null;
  verified_at: string | null;
  verified_proof_hash: string | null;
  consumed_at: string | null;
  invalidated_reason: string | null;
  expires_at: string;
  created_at: string;
}

export interface AccountDeletionJobRecord {
  id: string;
  user_id: string;
  challenge_id: string | null;
  status: 'in_progress' | 'storage_purged' | 'db_purged' | 'auth_revoked' | 'completed' | 'failed';
  step_details: Record<string, unknown>;
  last_error: string | null;
  started_at: string;
  completed_at: string | null;
  updated_at: string;
}

export interface AccountDeletionDependencies {
  now?: () => number;
  createChallenge(input: {
    user_id: string;
    method: DeletionVerificationMethod;
    target_email: string;
    expected_provider_uid: string | null;
    oauth_state_hash: string | null;
    max_attempts: number;
    last_sent_at: string | null;
    expires_at: string;
  }): Promise<AccountDeletionChallengeRecord>;
  listRecentChallenges(userId: string, method: DeletionVerificationMethod, sinceIso: string): Promise<AccountDeletionChallengeRecord[]>;
  supersedeOpenChallenges(userId: string, method: DeletionVerificationMethod, reason: string): Promise<void>;
  getChallengeByIdForUser(challengeId: string, userId: string): Promise<AccountDeletionChallengeRecord | null>;
  incrementChallengeAttempt(challengeId: string, userId: string, expectedCurrentAttempts: number): Promise<AccountDeletionChallengeRecord | null>;
  invalidateChallenge(challengeId: string, userId: string, reason: string): Promise<void>;
  markChallengeVerified(input: {
    challengeId: string;
    userId: string;
    verifiedAtIso: string;
    proofHash: string;
    expiresAtIso: string;
  }): Promise<AccountDeletionChallengeRecord | null>;
  consumeVerifiedChallenge(input: {
    challengeId: string;
    userId: string;
    consumedAtIso: string;
    nowIso: string;
  }): Promise<AccountDeletionChallengeRecord | null>;
  createDeletionJob(userId: string, challengeId: string): Promise<AccountDeletionJobRecord>;
  updateDeletionJob(jobId: string, patch: {
    status: AccountDeletionJobRecord['status'];
    step_details?: Record<string, unknown>;
    last_error?: string | null;
    completed_at?: string | null;
  }): Promise<void>;
  initiateGoogleReauthOAuth(origin: string): Promise<{ url?: string; error?: string }>;
  sendSupabaseEmailOtp(email: string): Promise<{ error?: string }>;
  verifySupabaseEmailOtp(email: string, code: string): Promise<{ user?: SupabaseUserLike | null; error?: string }>;
  verifySupabasePassword(email: string, password: string): Promise<{ user?: SupabaseUserLike | null; error?: string }>;
  purgePrivateStorageObjects(userId: string): Promise<{ deletedCount: number; error?: string }>;
  purgeDatabaseRecords(userId: string): Promise<{ error?: string }>;
  revokeAndDeleteAuthUser(userId: string, accessToken?: string | null): Promise<{ error?: string }>;
  sendDeletionNotificationEmail?(email: string): Promise<void>;
}

export interface ServiceResult<T = Record<string, never>> {
  ok: boolean;
  status: number;
  error?: string;
  retryAfterSeconds?: number;
  remainingAttempts?: number;
  data?: T;
}

export async function startAccountDeletionChallenge(
  deps: AccountDeletionDependencies,
  params: {
    user: SupabaseUserLike;
    method: DeletionVerificationMethod;
    origin: string;
  },
): Promise<ServiceResult<{
  challengeId: string;
  method: DeletionVerificationMethod;
  maskedEmail: string | null;
  expiresAt: string;
  resendAvailableAt?: string;
  authorizeUrl?: string;
  pendingOAuthState?: string;
}>> {
  const nowMs = (deps.now ?? Date.now)();
  const nowIso = new Date(nowMs).toISOString();
  const capabilities = inspectDeletionCapabilities(params.user);

  if (!capabilities.hasVerifiedMethod) {
    return {
      ok: false,
      status: 403,
      error: capabilities.recoveryMessage || 'Verified authentication method required before deleting account.',
    };
  }

  if (!capabilities.supportedMethods.includes(params.method)) {
    return {
      ok: false,
      status: 400,
      error:
        params.method === 'password'
          ? 'This account does not use password authentication. Choose Google or email verification instead.'
          : 'Selected verification method is not available for this account.',
    };
  }

  const windowSinceIso = new Date(nowMs - RATE_LIMIT_WINDOW_MS).toISOString();
  const recent = await deps.listRecentChallenges(params.user.id, params.method, windowSinceIso);

  if (recent.length >= MAX_CHALLENGES_PER_WINDOW) {
    const oldestInWindow = recent[recent.length - 1];
    const oldestMs = oldestInWindow ? Date.parse(oldestInWindow.created_at) : nowMs;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldestMs + RATE_LIMIT_WINDOW_MS - nowMs) / 1000));
    return {
      ok: false,
      status: 429,
      retryAfterSeconds,
      error: 'Too many verification attempts. Please wait 15 minutes before trying again.',
    };
  }

  if (params.method === 'email_otp') {
    const latestWithSend = recent.find((item) => Boolean(item.last_sent_at));
    if (latestWithSend?.last_sent_at) {
      const elapsed = nowMs - Date.parse(latestWithSend.last_sent_at);
      if (elapsed >= 0 && elapsed < OTP_RESEND_COOLDOWN_MS) {
        const retryAfterSeconds = Math.max(1, Math.ceil((OTP_RESEND_COOLDOWN_MS - elapsed) / 1000));
        return {
          ok: false,
          status: 429,
          retryAfterSeconds,
          error: `Please wait ${retryAfterSeconds}s before requesting another verification code.`,
        };
      }
    }
  }

  await deps.supersedeOpenChallenges(params.user.id, params.method, 'superseded');

  if (params.method === 'google_oauth') {
    const oauthState = randomBytes(24).toString('base64url');
    const expiresAt = new Date(nowMs + GOOGLE_CHALLENGE_TTL_MS).toISOString();
    const challenge = await deps.createChallenge({
      user_id: params.user.id,
      method: 'google_oauth',
      target_email: capabilities.email || '',
      expected_provider_uid: capabilities.googleSubject,
      oauth_state_hash: sha256Hex(oauthState),
      max_attempts: MAX_OTP_ATTEMPTS,
      last_sent_at: null,
      expires_at: expiresAt,
    });

    const oauthInit = await deps.initiateGoogleReauthOAuth(params.origin);
    if (oauthInit.error || !oauthInit.url) {
      await deps.invalidateChallenge(challenge.id, params.user.id, 'oauth_init_failed');
      return {
        ok: false,
        status: 502,
        error: oauthInit.error || 'Unable to initiate Google reauthentication. Try again or use Email OTP.',
      };
    }

    return {
      ok: true,
      status: 200,
      data: {
        challengeId: challenge.id,
        method: 'google_oauth',
        maskedEmail: capabilities.maskedEmail,
        expiresAt,
        authorizeUrl: oauthInit.url,
        pendingOAuthState: oauthState,
      },
    };
  }

  if (params.method === 'email_otp') {
    if (!capabilities.email || !capabilities.hasVerifiedEmail) {
      return {
        ok: false,
        status: 400,
        error: 'A verified email address on this account is required for OTP verification.',
      };
    }

    const expiresAt = new Date(nowMs + OTP_CHALLENGE_TTL_MS).toISOString();
    const challenge = await deps.createChallenge({
      user_id: params.user.id,
      method: 'email_otp',
      target_email: capabilities.email,
      expected_provider_uid: null,
      oauth_state_hash: null,
      max_attempts: MAX_OTP_ATTEMPTS,
      last_sent_at: nowIso,
      expires_at: expiresAt,
    });

    const sendResult = await deps.sendSupabaseEmailOtp(capabilities.email);
    if (sendResult.error) {
      await deps.invalidateChallenge(challenge.id, params.user.id, 'otp_dispatch_failed');
      const isRateLimited = /rate|too many|429|wait/i.test(sendResult.error);
      return {
        ok: false,
        status: isRateLimited ? 429 : 502,
        error: isRateLimited
          ? 'Too many email requests. Wait a moment and request a new verification code.'
          : sendResult.error,
      };
    }

    return {
      ok: true,
      status: 200,
      data: {
        challengeId: challenge.id,
        method: 'email_otp',
        maskedEmail: capabilities.maskedEmail,
        expiresAt,
        resendAvailableAt: new Date(nowMs + OTP_RESEND_COOLDOWN_MS).toISOString(),
      },
    };
  }

  // Password challenge creation
  const expiresAt = new Date(nowMs + OTP_CHALLENGE_TTL_MS).toISOString();
  const challenge = await deps.createChallenge({
    user_id: params.user.id,
    method: 'password',
    target_email: capabilities.email || '',
    expected_provider_uid: null,
    oauth_state_hash: null,
    max_attempts: MAX_OTP_ATTEMPTS,
    last_sent_at: null,
    expires_at: expiresAt,
  });

  return {
    ok: true,
    status: 200,
    data: {
      challengeId: challenge.id,
      method: 'password',
      maskedEmail: capabilities.maskedEmail,
      expiresAt,
    },
  };
}

export async function verifyGoogleReauthCallbackChallenge(
  deps: AccountDeletionDependencies,
  params: {
    challengeId: string;
    expectedUserId: string;
    oauthState: string;
    reauthUser: SupabaseUserLike | null;
  },
): Promise<ServiceResult<{
  challengeId: string;
  proofToken: string;
  expiresAt: string;
}>> {
  const nowMs = (deps.now ?? Date.now)();
  const nowIso = new Date(nowMs).toISOString();

  const challenge = await deps.getChallengeByIdForUser(params.challengeId, params.expectedUserId);
  if (!challenge || challenge.method !== 'google_oauth') {
    return {
      ok: false,
      status: 404,
      error: 'Deletion verification session not found. Please restart verification.',
    };
  }

  if (challenge.consumed_at || challenge.invalidated_reason || challenge.verified_at) {
    return {
      ok: false,
      status: 409,
      error: 'This Google verification session has already been used or cancelled.',
    };
  }

  if (Date.parse(challenge.expires_at) <= nowMs) {
    await deps.invalidateChallenge(challenge.id, params.expectedUserId, 'expired');
    return {
      ok: false,
      status: 410,
      error: 'Google verification timed out. Please try verifying again.',
    };
  }

  if (!challenge.oauth_state_hash || !timingSafeHexEqual(sha256Hex(params.oauthState), challenge.oauth_state_hash)) {
    await deps.invalidateChallenge(challenge.id, params.expectedUserId, 'state_mismatch');
    return {
      ok: false,
      status: 403,
      error: 'Verification state mismatch. Existing session preserved.',
    };
  }

  const reauthUser = params.reauthUser;
  if (!reauthUser || reauthUser.id !== params.expectedUserId) {
    await deps.invalidateChallenge(challenge.id, params.expectedUserId, 'identity_mismatch');
    return {
      ok: false,
      status: 403,
      error: 'The selected Google account does not match your signed-in SpendSense account. Deletion aborted and your existing session has been preserved.',
    };
  }

  const returnedGoogleSub = extractGoogleIdentitySubject(reauthUser);
  if (!returnedGoogleSub) {
    await deps.invalidateChallenge(challenge.id, params.expectedUserId, 'missing_google_identity');
    return {
      ok: false,
      status: 403,
      error: 'No matching Google identity found during verification. Deletion aborted.',
    };
  }

  if (challenge.expected_provider_uid && returnedGoogleSub !== challenge.expected_provider_uid) {
    await deps.invalidateChallenge(challenge.id, params.expectedUserId, 'provider_uid_mismatch');
    return {
      ok: false,
      status: 403,
      error: 'The selected Google identity does not match the linked Google account. Deletion aborted and your existing session has been preserved.',
    };
  }

  const proofToken = randomBytes(32).toString('base64url');
  const expiresAt = new Date(nowMs + VERIFIED_PROOF_TTL_MS).toISOString();
  const updated = await deps.markChallengeVerified({
    challengeId: challenge.id,
    userId: params.expectedUserId,
    verifiedAtIso: nowIso,
    proofHash: sha256Hex(proofToken),
    expiresAtIso: expiresAt,
  });

  if (!updated) {
    return {
      ok: false,
      status: 409,
      error: 'This verification challenge was already completed or expired.',
    };
  }

  return {
    ok: true,
    status: 200,
    data: {
      challengeId: challenge.id,
      proofToken,
      expiresAt,
    },
  };
}

export async function verifyAccountDeletionOtpOrPassword(
  deps: AccountDeletionDependencies,
  params: {
    user: SupabaseUserLike;
    method: 'email_otp' | 'password';
    challengeId?: string;
    code?: string;
    password?: string;
  },
): Promise<ServiceResult<{
  challengeId: string;
  method: 'email_otp' | 'password';
  proofToken: string;
  expiresAt: string;
}>> {
  const nowMs = (deps.now ?? Date.now)();
  const nowIso = new Date(nowMs).toISOString();
  const capabilities = inspectDeletionCapabilities(params.user);

  if (params.method === 'email_otp') {
    const cleanCode = (params.code || '').replace(/\s+/g, '');
    if (!/^\d{6,8}$/.test(cleanCode)) {
      return {
        ok: false,
        status: 400,
        error: 'Enter the numeric verification code sent to your email.',
      };
    }

    if (!params.challengeId) {
      return {
        ok: false,
        status: 400,
        error: 'Verification challenge ID is missing. Request a new verification code.',
      };
    }

    const challenge = await deps.getChallengeByIdForUser(params.challengeId, params.user.id);
    if (!challenge || challenge.method !== 'email_otp') {
      return {
        ok: false,
        status: 404,
        error: 'Verification challenge not found for this account.',
      };
    }

    if (challenge.consumed_at) {
      return {
        ok: false,
        status: 409,
        error: 'This verification code has already been used. Request a new code.',
      };
    }

    if (challenge.invalidated_reason) {
      return {
        ok: false,
        status: challenge.invalidated_reason === 'max_attempts_exceeded' ? 429 : 400,
        error:
          challenge.invalidated_reason === 'max_attempts_exceeded'
            ? 'Maximum verification attempts exceeded. Request a new code.'
            : 'This verification challenge is no longer valid. Request a new code.',
      };
    }

    if (Date.parse(challenge.expires_at) <= nowMs) {
      await deps.invalidateChallenge(challenge.id, params.user.id, 'expired');
      return {
        ok: false,
        status: 410,
        error: 'Verification code has expired. Request a new code.',
      };
    }

    if (challenge.attempt_count >= challenge.max_attempts) {
      await deps.invalidateChallenge(challenge.id, params.user.id, 'max_attempts_exceeded');
      return {
        ok: false,
        status: 429,
        error: 'Maximum verification attempts exceeded. Request a new code.',
      };
    }

    const incremented = await deps.incrementChallengeAttempt(
      challenge.id,
      params.user.id,
      challenge.attempt_count
    );
    if (!incremented) {
      return {
        ok: false,
        status: 429,
        error: 'Unable to verify code right now. Request a new verification code.',
      };
    }

    const verifyResult = await deps.verifySupabaseEmailOtp(challenge.target_email, cleanCode);
    const verifiedUser = verifyResult.user;
    const identityMatches = Boolean(
      !verifyResult.error &&
        verifiedUser &&
        verifiedUser.id === params.user.id &&
        verifiedUser.email &&
        verifiedUser.email.toLowerCase() === challenge.target_email.toLowerCase()
    );

    if (!identityMatches) {
      const remaining = Math.max(0, incremented.max_attempts - incremented.attempt_count);
      if (remaining === 0) {
        await deps.invalidateChallenge(challenge.id, params.user.id, 'max_attempts_exceeded');
        return {
          ok: false,
          status: 429,
          remainingAttempts: 0,
          error: 'Too many incorrect verification attempts. Request a new code.',
        };
      }
      return {
        ok: false,
        status: 400,
        remainingAttempts: remaining,
        error: `Invalid or expired verification code. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`,
      };
    }

    const proofToken = randomBytes(32).toString('base64url');
    const expiresAt = new Date(nowMs + VERIFIED_PROOF_TTL_MS).toISOString();
    const updated = await deps.markChallengeVerified({
      challengeId: challenge.id,
      userId: params.user.id,
      verifiedAtIso: nowIso,
      proofHash: sha256Hex(proofToken),
      expiresAtIso: expiresAt,
    });

    if (!updated) {
      return {
        ok: false,
        status: 409,
        error: 'This verification challenge was already used. Request a new code.',
      };
    }

    return {
      ok: true,
      status: 200,
      data: {
        challengeId: challenge.id,
        method: 'email_otp',
        proofToken,
        expiresAt,
      },
    };
  }

  // Password verification path
  if (!capabilities.hasPassword || !capabilities.email) {
    return {
      ok: false,
      status: 400,
      error: 'This account uses Google or email verification instead of a SpendSense password.',
    };
  }

  const password = params.password || '';
  if (!password) {
    return {
      ok: false,
      status: 400,
      error: 'Current password is required to verify your identity.',
    };
  }

  const started = await startAccountDeletionChallenge(deps, {
    user: params.user,
    method: 'password',
    origin: '',
  });
  if (!started.ok || !started.data) {
    return {
      ok: false,
      status: started.status,
      retryAfterSeconds: started.retryAfterSeconds,
      error: started.error,
    };
  }

  const challengeId = started.data.challengeId;
  const verifyPass = await deps.verifySupabasePassword(capabilities.email, password);
  if (verifyPass.error || !verifyPass.user || verifyPass.user.id !== params.user.id) {
    await deps.invalidateChallenge(challengeId, params.user.id, 'incorrect_password');
    return {
      ok: false,
      status: 401,
      error: 'Incorrect password. Account deletion verification failed.',
    };
  }

  const proofToken = randomBytes(32).toString('base64url');
  const expiresAt = new Date(nowMs + VERIFIED_PROOF_TTL_MS).toISOString();
  const updated = await deps.markChallengeVerified({
    challengeId,
    userId: params.user.id,
    verifiedAtIso: nowIso,
    proofHash: sha256Hex(proofToken),
    expiresAtIso: expiresAt,
  });

  if (!updated) {
    return {
      ok: false,
      status: 409,
      error: 'Verification challenge expired. Please try again.',
    };
  }

  return {
    ok: true,
    status: 200,
    data: {
      challengeId,
      method: 'password',
      proofToken,
      expiresAt,
    },
  };
}

export async function confirmAndExecuteAccountDeletion(
  deps: AccountDeletionDependencies,
  params: {
    user: SupabaseUserLike;
    confirmation: string;
    challengeId: string;
    proofToken: string;
    accessToken?: string | null;
  },
): Promise<ServiceResult<{
  jobId: string;
  redirectUrl: string;
  message: string;
  emailNotificationSent: boolean;
}>> {
  const nowMs = (deps.now ?? Date.now)();
  const nowIso = new Date(nowMs).toISOString();

  if (params.confirmation.trim() !== 'DELETE') {
    return {
      ok: false,
      status: 400,
      error: 'Type DELETE in capital letters to confirm permanent account deletion.',
    };
  }

  if (!params.challengeId || !params.proofToken) {
    return {
      ok: false,
      status: 403,
      error: 'Recent identity verification is required before deleting your account.',
    };
  }

  const existingChallenge = await deps.getChallengeByIdForUser(params.challengeId, params.user.id);
  if (!existingChallenge) {
    return {
      ok: false,
      status: 403,
      error: 'Verification proof does not belong to this authenticated account.',
    };
  }

  if (existingChallenge.consumed_at) {
    return {
      ok: false,
      status: 409,
      error: 'This deletion verification has already been used.',
    };
  }

  if (existingChallenge.invalidated_reason || !existingChallenge.verified_at || !existingChallenge.verified_proof_hash) {
    return {
      ok: false,
      status: 403,
      error: 'Account ownership has not been verified for this request.',
    };
  }

  if (Date.parse(existingChallenge.expires_at) <= nowMs) {
    await deps.invalidateChallenge(existingChallenge.id, params.user.id, 'proof_expired');
    return {
      ok: false,
      status: 410,
      error: 'Your verification window expired. Re-verify your identity before deleting your account.',
    };
  }

  if (!timingSafeHexEqual(sha256Hex(params.proofToken), existingChallenge.verified_proof_hash)) {
    return {
      ok: false,
      status: 403,
      error: 'Invalid deletion verification proof.',
    };
  }

  const consumed = await deps.consumeVerifiedChallenge({
    challengeId: existingChallenge.id,
    userId: params.user.id,
    consumedAtIso: nowIso,
    nowIso,
  });

  if (!consumed) {
    return {
      ok: false,
      status: 409,
      error: 'This deletion request was already processed or expired.',
    };
  }

  const job = await deps.createDeletionJob(params.user.id, consumed.id);
  const userEmail = typeof params.user.email === 'string' && params.user.email.trim()
    ? params.user.email.trim()
    : null;

  // Step 1: Purge private storage objects BEFORE touching database profile or auth.users
  const storageResult = await deps.purgePrivateStorageObjects(params.user.id);
  if (storageResult.error) {
    await deps.updateDeletionJob(job.id, {
      status: 'failed',
      last_error: storageResult.error,
      step_details: { storage: 'failed' },
    });
    return {
      ok: false,
      status: 500,
      error: 'Unable to delete uploaded financial documents right now. Your account has not been deleted; please retry.',
    };
  }

  await deps.updateDeletionJob(job.id, {
    status: 'storage_purged',
    step_details: { storage: 'completed', deletedObjects: storageResult.deletedCount },
  });

  // Step 2: Atomic reverse-dependency database purge BEFORE deleting auth user
  const dbResult = await deps.purgeDatabaseRecords(params.user.id);
  if (dbResult.error) {
    await deps.updateDeletionJob(job.id, {
      status: 'failed',
      last_error: dbResult.error,
      step_details: { storage: 'completed', database: 'failed' },
    });
    return {
      ok: false,
      status: 500,
      error: 'Unable to purge account database records cleanly. Your authentication identity remains active so you can retry.',
    };
  }

  await deps.updateDeletionJob(job.id, {
    status: 'db_purged',
    step_details: { storage: 'completed', database: 'completed' },
  });

  // Step 3: Revoke refresh sessions & delete Supabase Auth identity
  const authResult = await deps.revokeAndDeleteAuthUser(params.user.id, params.accessToken);
  if (authResult.error) {
    await deps.updateDeletionJob(job.id, {
      status: 'failed',
      last_error: authResult.error,
      step_details: { storage: 'completed', database: 'completed', auth: 'failed' },
    });
    return {
      ok: false,
      status: 500,
      error: 'Financial records were purged, but finalizing authentication removal failed. Please retry or contact support.',
    };
  }

  // Step 4: Best-effort deletion notification email (never fails completed deletion)
  let emailNotificationSent = false;
  if (userEmail && deps.sendDeletionNotificationEmail) {
    try {
      await deps.sendDeletionNotificationEmail(userEmail);
      emailNotificationSent = true;
    } catch {
      emailNotificationSent = false;
    }
  }

  await deps.updateDeletionJob(job.id, {
    status: 'completed',
    completed_at: new Date((deps.now ?? Date.now)()).toISOString(),
    step_details: {
      storage: 'completed',
      deletedObjects: storageResult.deletedCount,
      database: 'completed',
      auth: 'completed',
      emailNotificationSent,
    },
  });

  return {
    ok: true,
    status: 200,
    data: {
      jobId: job.id,
      redirectUrl: '/login?message=account_deleted',
      message: 'Your SpendSense account and all associated financial records have been permanently deleted.',
      emailNotificationSent,
    },
  };
}
