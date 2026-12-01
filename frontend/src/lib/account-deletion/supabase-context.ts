import { createClient as createSupabaseClient, type SupabaseClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { getAppOrigin, getAuthCallbackUrl } from '@/lib/auth-config';
import type {
  AccountDeletionChallengeRecord,
  AccountDeletionDependencies,
  AccountDeletionJobRecord,
} from './service';
import type { DeletionVerificationMethod, SupabaseUserLike } from './types';

const PRIVATE_DOCUMENTS_BUCKET = 'arth-private-documents';

export function getDeletionServiceRoleKey(): string | undefined {
  return (
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    process.env.SUPABASE_SERVICE_KEY?.trim() ||
    process.env.SUPABASE_SECRET_KEY?.trim()
  );
}

export function getDeletionCookieSecret(): string | null {
  const serviceKey = getDeletionServiceRoleKey();
  if (serviceKey) return serviceKey;
  if (process.env.NODE_ENV !== 'production') {
    const fallback = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
    return fallback ? `dev-only:${fallback}` : null;
  }
  return null;
}

export function createEphemeralAuthClient(): SupabaseClient {
  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !anonKey) {
    throw new Error('Supabase configuration missing.');
  }
  return createSupabaseClient(supabaseUrl, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

export function createAdminServiceClient(): SupabaseClient {
  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = getDeletionServiceRoleKey();
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('Account deletion verification requires server configuration.');
  }
  return createSupabaseClient(supabaseUrl, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

export function isSameOriginDeletionRequest(request: Request): boolean {
  const origin = request.headers.get('origin');
  const configuredOrigin = getAppOrigin(request.headers);
  if (!origin) return false;
  return origin === new URL(request.url).origin || origin === configuredOrigin;
}

async function listBucketPathsRecursive(
  admin: SupabaseClient,
  prefix: string,
  depth = 0,
): Promise<{ paths: string[]; error?: string }> {
  if (depth > 4) return { paths: [] };
  const collected: string[] = [];
  let offset = 0;
  const limit = 100;

  while (true) {
    const { data, error } = await admin.storage
      .from(PRIVATE_DOCUMENTS_BUCKET)
      .list(prefix, { limit, offset });

    if (error) {
      // Bucket may not exist in minimal test deployments; ignore bucket-not-found if DB had no docs
      if (/not found/i.test(error.message)) {
        return { paths: collected };
      }
      return { paths: collected, error: error.message };
    }

    if (!data || data.length === 0) break;

    for (const item of data) {
      const fullPath = `${prefix}/${item.name}`;
      if (item.id) {
        collected.push(fullPath);
      } else {
        const nested = await listBucketPathsRecursive(admin, fullPath, depth + 1);
        if (nested.error) return nested;
        collected.push(...nested.paths);
      }
    }

    if (data.length < limit) break;
    offset += limit;
  }

  return { paths: collected };
}

export function createSupabaseAccountDeletionDeps(options?: {
  sessionClient?: Awaited<ReturnType<typeof createClient>>;
  adminClient?: SupabaseClient;
  ephemeralClient?: SupabaseClient;
}): AccountDeletionDependencies {
  const admin = options?.adminClient ?? createAdminServiceClient();
  const ephemeral = options?.ephemeralClient ?? createEphemeralAuthClient();

  return {
    async createChallenge(input) {
      const { data, error } = await admin
        .from('account_deletion_challenges')
        .insert(input)
        .select('*')
        .single();
      if (error || !data) {
        throw new Error('Unable to create deletion verification challenge.');
      }
      return data as AccountDeletionChallengeRecord;
    },

    async listRecentChallenges(userId: string, method: DeletionVerificationMethod, sinceIso: string) {
      const { data, error } = await admin
        .from('account_deletion_challenges')
        .select('*')
        .eq('user_id', userId)
        .eq('method', method)
        .gte('created_at', sinceIso)
        .order('created_at', { ascending: false });
      if (error) {
        throw new Error('Unable to check verification rate limits.');
      }
      return (data || []) as AccountDeletionChallengeRecord[];
    },

    async supersedeOpenChallenges(userId: string, method: DeletionVerificationMethod, reason: string) {
      await admin
        .from('account_deletion_challenges')
        .update({ invalidated_reason: reason })
        .eq('user_id', userId)
        .eq('method', method)
        .is('consumed_at', null)
        .is('invalidated_reason', null);
    },

    async getChallengeByIdForUser(challengeId: string, userId: string) {
      const { data, error } = await admin
        .from('account_deletion_challenges')
        .select('*')
        .eq('id', challengeId)
        .eq('user_id', userId)
        .maybeSingle();
      if (error || !data) return null;
      return data as AccountDeletionChallengeRecord;
    },

    async incrementChallengeAttempt(challengeId: string, userId: string, expectedCurrentAttempts: number) {
      const { data, error } = await admin
        .from('account_deletion_challenges')
        .update({ attempt_count: expectedCurrentAttempts + 1 })
        .eq('id', challengeId)
        .eq('user_id', userId)
        .eq('attempt_count', expectedCurrentAttempts)
        .is('consumed_at', null)
        .is('invalidated_reason', null)
        .select('*')
        .maybeSingle();
      if (error || !data) return null;
      return data as AccountDeletionChallengeRecord;
    },

    async invalidateChallenge(challengeId: string, userId: string, reason: string) {
      await admin
        .from('account_deletion_challenges')
        .update({ invalidated_reason: reason })
        .eq('id', challengeId)
        .eq('user_id', userId)
        .is('consumed_at', null);
    },

    async markChallengeVerified({ challengeId, userId, verifiedAtIso, proofHash, expiresAtIso }) {
      const { data, error } = await admin
        .from('account_deletion_challenges')
        .update({
          verified_at: verifiedAtIso,
          verified_proof_hash: proofHash,
          expires_at: expiresAtIso,
        })
        .eq('id', challengeId)
        .eq('user_id', userId)
        .is('verified_at', null)
        .is('consumed_at', null)
        .is('invalidated_reason', null)
        .select('*')
        .maybeSingle();
      if (error || !data) return null;
      return data as AccountDeletionChallengeRecord;
    },

    async consumeVerifiedChallenge({ challengeId, userId, consumedAtIso, nowIso }) {
      const { data, error } = await admin
        .from('account_deletion_challenges')
        .update({ consumed_at: consumedAtIso })
        .eq('id', challengeId)
        .eq('user_id', userId)
        .not('verified_at', 'is', null)
        .is('consumed_at', null)
        .is('invalidated_reason', null)
        .gt('expires_at', nowIso)
        .select('*')
        .maybeSingle();
      if (error || !data) return null;
      return data as AccountDeletionChallengeRecord;
    },

    async createDeletionJob(userId: string, challengeId: string) {
      const { data, error } = await admin
        .from('account_deletion_jobs')
        .insert({
          user_id: userId,
          challenge_id: challengeId,
          status: 'in_progress',
        })
        .select('*')
        .single();
      if (error || !data) {
        throw new Error('Unable to initialize account deletion job.');
      }
      return data as AccountDeletionJobRecord;
    },

    async updateDeletionJob(jobId: string, patch) {
      await admin
        .from('account_deletion_jobs')
        .update({
          ...patch,
          updated_at: new Date().toISOString(),
        })
        .eq('id', jobId);
    },

    async initiateGoogleReauthOAuth(origin: string) {
      const sessionClient = options?.sessionClient ?? (await createClient());
      const callbackUrl = getAuthCallbackUrl(origin);
      const { data, error } = await sessionClient.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: callbackUrl,
          queryParams: {
            prompt: 'select_account',
          },
        },
      });
      if (error || !data.url) {
        return { error: error?.message || 'Failed to initiate Google reauthentication.' };
      }
      return { url: data.url };
    },

    async sendSupabaseEmailOtp(email: string) {
      const { error } = await ephemeral.auth.signInWithOtp({
        email,
        options: {
          shouldCreateUser: false,
        },
      });
      if (error) {
        return { error: error.message || 'Unable to send verification code.' };
      }
      return {};
    },

    async verifySupabaseEmailOtp(email: string, code: string) {
      const { data, error } = await ephemeral.auth.verifyOtp({
        email,
        token: code,
        type: 'email',
      });
      if (error || !data.user) {
        return { error: error?.message || 'Verification failed.' };
      }
      return { user: data.user as unknown as SupabaseUserLike };
    },

    async verifySupabasePassword(email: string, password: string) {
      const { data, error } = await ephemeral.auth.signInWithPassword({
        email,
        password,
      });
      if (error || !data.user) {
        return { error: error?.message || 'Incorrect password.' };
      }
      return { user: data.user as unknown as SupabaseUserLike };
    },

    async purgePrivateStorageObjects(userId: string) {
      const pathSet = new Set<string>();

      const { data: docRows, error: docQueryError } = await admin
        .from('financial_documents')
        .select('storage_path')
        .eq('user_id', userId);
      if (docQueryError && !/relation.*does not exist/i.test(docQueryError.message)) {
        return { deletedCount: 0, error: docQueryError.message };
      }
      for (const row of docRows || []) {
        if (typeof row.storage_path === 'string' && row.storage_path.trim()) {
          pathSet.add(row.storage_path.trim());
        }
      }

      const listed = await listBucketPathsRecursive(admin, userId);
      if (listed.error) {
        return { deletedCount: 0, error: listed.error };
      }
      for (const p of listed.paths) {
        pathSet.add(p);
      }

      const paths = Array.from(pathSet);
      if (paths.length === 0) {
        return { deletedCount: 0 };
      }

      for (let i = 0; i < paths.length; i += 100) {
        const batch = paths.slice(i, i + 100);
        const { error: removeError } = await admin.storage
          .from(PRIVATE_DOCUMENTS_BUCKET)
          .remove(batch);
        if (removeError) {
          return { deletedCount: i, error: removeError.message };
        }
      }

      return { deletedCount: paths.length };
    },

    async purgeDatabaseRecords(userId: string) {
      const { error } = await admin.rpc('fn_delete_user_account_by_id', {
        p_user_id: userId,
      });
      if (error) {
        return { error: error.message };
      }
      return {};
    },

    async revokeAndDeleteAuthUser(userId: string, accessToken?: string | null) {
      if (accessToken) {
        try {
          await admin.auth.admin.signOut(accessToken, 'global');
        } catch {
          // Proceed directly to deleteUser, which also removes refresh tokens/sessions.
        }
      }
      const { error } = await admin.auth.admin.deleteUser(userId);
      if (error) {
        return { error: error.message };
      }
      return {};
    },

    async sendDeletionNotificationEmail(email: string) {
      const resendApiKey = process.env.RESEND_API_KEY?.trim();
      const fromAddress = (process.env.EMAIL_FROM || process.env.ADMIN_EMAIL_FROM)?.trim();
      if (!resendApiKey || !fromAddress) return;

      await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: fromAddress,
          to: [email],
          subject: 'SpendSense — Account Permanently Deleted',
          text: [
            'Your SpendSense account and all associated financial records, categories, people balances, uploaded documents, and sync connections have been permanently deleted.',
            '',
            'If you did not initiate this request, contact SpendSense support immediately.',
          ].join('\n'),
        }),
      });
    },
  };
}
