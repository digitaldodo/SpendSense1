import { getPasswordStatus } from '@/lib/auth/password-status';

export type DeletionVerificationMethod = 'google_oauth' | 'email_otp' | 'password';

export interface SupabaseIdentityLike {
  id?: string;
  identity_id?: string;
  provider?: string;
  identity_data?: Record<string, unknown>;
}

export interface SupabaseUserLike {
  id: string;
  email?: string | null;
  email_confirmed_at?: string | null;
  confirmed_at?: string | null;
  app_metadata?: Record<string, unknown>;
  user_metadata?: Record<string, unknown>;
  identities?: SupabaseIdentityLike[];
}

export interface AccountDeletionCapabilities {
  email: string | null;
  maskedEmail: string | null;
  hasVerifiedEmail: boolean;
  linkedProviders: string[];
  hasGoogleIdentity: boolean;
  googleSubject: string | null;
  hasPassword: boolean;
  supportedMethods: DeletionVerificationMethod[];
  hasVerifiedMethod: boolean;
  recoveryMessage?: string;
}

/**
 * Partially masks an email address for confirmation UI without hiding domain context.
 */
export function maskEmailAddress(email?: string | null): string | null {
  if (!email || typeof email !== 'string') return null;
  const trimmed = email.trim();
  const atIndex = trimmed.indexOf('@');
  if (atIndex <= 0) return null;

  const local = trimmed.slice(0, atIndex);
  const domain = trimmed.slice(atIndex + 1);
  if (!domain) return null;

  if (local.length <= 1) {
    return `*@${domain}`;
  }
  if (local.length === 2) {
    return `${local[0]}*@${domain}`;
  }
  const hiddenCount = Math.min(Math.max(local.length - 2, 2), 6);
  return `${local[0]}${'*'.repeat(hiddenCount)}${local[local.length - 1]}@${domain}`;
}

export function extractGoogleIdentitySubject(user: SupabaseUserLike): string | null {
  const googleIdentity = (user.identities || []).find((identity) => identity.provider === 'google');
  if (!googleIdentity) return null;

  const sub = googleIdentity.identity_data?.sub;
  if (typeof sub === 'string' && sub.trim()) return sub.trim();
  if (typeof googleIdentity.identity_id === 'string' && googleIdentity.identity_id.trim()) {
    return googleIdentity.identity_id.trim();
  }
  if (typeof googleIdentity.id === 'string' && googleIdentity.id.trim()) {
    return googleIdentity.id.trim();
  }
  return null;
}

/**
 * Determines which authoritative verification methods exist on this SpendSense account.
 * Never assumes every account has a password and never bypasses verification.
 */
export function inspectDeletionCapabilities(user: SupabaseUserLike): AccountDeletionCapabilities {
  const email = typeof user.email === 'string' && user.email.trim() ? user.email.trim() : null;
  const identities = Array.isArray(user.identities) ? user.identities : [];

  const providerSet = new Set<string>();
  if (Array.isArray(user.app_metadata?.providers)) {
    for (const p of user.app_metadata.providers) {
      if (typeof p === 'string' && p.trim()) providerSet.add(p.trim());
    }
  }
  if (typeof user.app_metadata?.provider === 'string' && user.app_metadata.provider.trim()) {
    providerSet.add(user.app_metadata.provider.trim());
  }
  for (const identity of identities) {
    if (typeof identity.provider === 'string' && identity.provider.trim()) {
      providerSet.add(identity.provider.trim());
    }
  }

  const linkedProviders = Array.from(providerSet);
  const hasGoogleIdentity =
    identities.some((identity) => identity.provider === 'google') ||
    linkedProviders.includes('google');
  const googleSubject = extractGoogleIdentitySubject(user);

  const passwordStatus = getPasswordStatus(user.user_metadata);
  const hasEmailProvider =
    user.app_metadata?.provider === 'email' ||
    identities.some((identity) => identity.provider === 'email');
  const hasPassword =
    passwordStatus === 'configured' ||
    (passwordStatus !== 'not_configured' && hasEmailProvider);

  const hasVerifiedEmail = Boolean(
    email &&
      (Boolean(user.email_confirmed_at) ||
        Boolean(user.confirmed_at) ||
        hasGoogleIdentity)
  );

  const supportedMethods: DeletionVerificationMethod[] = [];
  if (hasPassword && email) {
    supportedMethods.push('password');
  }
  if (hasGoogleIdentity) {
    supportedMethods.push('google_oauth');
  }
  if (hasVerifiedEmail && email) {
    supportedMethods.push('email_otp');
  }

  const hasVerifiedMethod = supportedMethods.length > 0;
  return {
    email,
    maskedEmail: maskEmailAddress(email),
    hasVerifiedEmail,
    linkedProviders,
    hasGoogleIdentity,
    googleSubject,
    hasPassword,
    supportedMethods,
    hasVerifiedMethod,
    recoveryMessage: hasVerifiedMethod
      ? undefined
      : 'No verified authentication method is available on this account. Recover or verify your email via Sign In before requesting permanent account deletion.',
  };
}
