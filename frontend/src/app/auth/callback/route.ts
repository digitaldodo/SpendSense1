import { NextResponse } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import { createClient } from '@/lib/supabase/server';
import {
  getAppOrigin,
  sanitizeRedirectPath,
} from '@/lib/auth-config';
import {
  DELETE_PROOF_COOKIE,
  DELETE_REAUTH_PENDING_COOKIE,
  signDeletionCookiePayload,
  verifyDeletionCookiePayload,
  type PendingGoogleReauthCookiePayload,
} from '@/lib/account-deletion/cookies';
import {
  VERIFIED_PROOF_TTL_MS,
  verifyGoogleReauthCallbackChallenge,
} from '@/lib/account-deletion/service';
import {
  createSupabaseAccountDeletionDeps,
  getDeletionCookieSecret,
} from '@/lib/account-deletion/supabase-context';
import type { SupabaseUserLike } from '@/lib/account-deletion/types';

export const dynamic = 'force-dynamic';

function parseIncomingCookies(request: Request): { name: string; value: string }[] {
  const cookieHeader = request.headers.get('cookie');
  if (!cookieHeader) return [];
  return cookieHeader.split(';').map((pair) => {
    const [name, ...rest] = pair.trim().split('=');
    return { name, value: rest.join('=') };
  });
}

/**
 * Handles the OAuth PKCE callback from Supabase Auth.
 * Exchanges the temporary authorization code for an authoritative session in HTTP-only cookies.
 * Redirects the user to the intended destination without leaving authorization codes in the URL.
 */
export async function GET(request: Request) {
  const requestUrl = new URL(request.url);
  const code = requestUrl.searchParams.get('code');
  const next = requestUrl.searchParams.get('next');
  const errorParam = requestUrl.searchParams.get('error');
  const errorDescription = requestUrl.searchParams.get('error_description');

  const origin = getAppOrigin(request.headers);
  const safeNext = sanitizeRedirectPath(next, '/');
  const incomingCookies = parseIncomingCookies(request);
  const deletionSecret = getDeletionCookieSecret();
  const rawDeletePending = incomingCookies.find(
    (c) => c.name === DELETE_REAUTH_PENDING_COOKIE
  )?.value;
  const decodedPendingValue = rawDeletePending
    ? (() => {
        try {
          return decodeURIComponent(rawDeletePending);
        } catch {
          return rawDeletePending;
        }
      })()
    : null;
  const deletePendingPayload = deletionSecret
    ? verifyDeletionCookiePayload<PendingGoogleReauthCookiePayload>(
        decodedPendingValue,
        deletionSecret
      )
    : null;

  const expiredPendingCookieOptions = {
    path: '/',
    maxAge: 0,
    expires: new Date(0),
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: process.env.NODE_ENV === 'production',
  };

  // Dedicated Delete Account Google Reauthentication Flow:
  // Always exchange PKCE code inside an isolated memory cookie jar first so selecting
  // a different Google account NEVER overwrites the caller's existing valid session.
  if (deletePendingPayload && deletionSecret) {
    const returnRedirect = (query: string) => {
      const target = new URL(`/${query}`, origin);
      const res = NextResponse.redirect(target);
      res.cookies.set(DELETE_REAUTH_PENDING_COOKIE, '', expiredPendingCookieOptions);
      return res;
    };

    try {
      const deps = createSupabaseAccountDeletionDeps();
      if (errorParam || !code) {
        await deps.invalidateChallenge(
          deletePendingPayload.challengeId,
          deletePendingPayload.userId,
          errorParam === 'access_denied' ? 'cancelled' : 'oauth_error'
        );
        return returnRedirect('?delete_reauth=cancelled');
      }

      const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
      const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
      if (!supabaseUrl || !supabaseAnonKey) {
        return returnRedirect('?delete_reauth=error');
      }

      // Isolated cookie store: reads request cookies (PKCE verifier), captures any new cookies
      // strictly in memory without touching the browser unless user identity matches.
      const isolatedJar = [...incomingCookies];
      const capturedSetCookies: Array<{
        name: string;
        value: string;
        options?: Record<string, unknown>;
      }> = [];

      const isolatedClient = createServerClient(supabaseUrl, supabaseAnonKey, {
        cookies: {
          getAll() {
            return isolatedJar;
          },
          setAll(cookiesToSet) {
            cookiesToSet.forEach((entry) => {
              const existingIdx = isolatedJar.findIndex((c) => c.name === entry.name);
              if (existingIdx >= 0) {
                isolatedJar[existingIdx].value = entry.value;
              } else {
                isolatedJar.push({ name: entry.name, value: entry.value });
              }
              capturedSetCookies.push(entry);
            });
          },
        },
      });

      const { data: exchangeData, error: exchangeError } =
        await isolatedClient.auth.exchangeCodeForSession(code);

      if (exchangeError || !exchangeData?.user) {
        await deps.invalidateChallenge(
          deletePendingPayload.challengeId,
          deletePendingPayload.userId,
          'exchange_failed'
        );
        return returnRedirect('?delete_reauth=error');
      }

      const verifyResult = await verifyGoogleReauthCallbackChallenge(deps, {
        challengeId: deletePendingPayload.challengeId,
        expectedUserId: deletePendingPayload.userId,
        oauthState: deletePendingPayload.oauthState,
        reauthUser: exchangeData.user as unknown as SupabaseUserLike,
      });

      if (!verifyResult.ok || !verifyResult.data) {
        return returnRedirect('?delete_reauth=identity_mismatch');
      }

      const res = returnRedirect(
        `?delete_reauth=verified&challengeId=${encodeURIComponent(verifyResult.data.challengeId)}`
      );

      // Identity verified as exact same account: propagate refreshed session cookies
      for (const entry of capturedSetCookies) {
        res.cookies.set(entry.name, entry.value, {
          ...(entry.options as object),
          httpOnly: true,
          sameSite: 'lax',
          secure: process.env.NODE_ENV === 'production',
          path: '/',
        });
      }

      const signedProof = signDeletionCookiePayload(
        {
          challengeId: verifyResult.data.challengeId,
          userId: deletePendingPayload.userId,
          proofToken: verifyResult.data.proofToken,
          exp: Date.now() + VERIFIED_PROOF_TTL_MS,
        },
        deletionSecret
      );

      res.cookies.set(DELETE_PROOF_COOKIE, signedProof, {
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env.NODE_ENV === 'production',
        path: '/',
        maxAge: Math.floor(VERIFIED_PROOF_TTL_MS / 1000),
      });

      return res;
    } catch {
      return returnRedirect('?delete_reauth=error');
    }
  }

  // Handle OAuth provider error response (e.g. user cancelled or access denied)
  if (errorParam) {
    const redirectUrl = new URL('/login', origin);
    redirectUrl.searchParams.set('error', errorParam);
    if (errorDescription) {
      redirectUrl.searchParams.set('error_description', errorDescription);
    }
    return NextResponse.redirect(redirectUrl);
  }

  // Handle missing code
  if (!code) {
    return NextResponse.redirect(
      new URL('/login?error=missing_authorization_code', origin)
    );
  }

  try {
    const redirectTarget = new URL(safeNext, origin);
    const response = NextResponse.redirect(redirectTarget);
    const supabase = await createClient(response, incomingCookies);
    const { error } = await supabase.auth.exchangeCodeForSession(code);

    if (error) {
      const redirectUrl = new URL('/login', origin);
      redirectUrl.searchParams.set('error', 'auth_exchange_failed');
      redirectUrl.searchParams.set('error_description', error.message);
      return NextResponse.redirect(redirectUrl);
    }

    // Successful exchange: session is saved in HTTP-only cookies directly on response.
    // Redirect to safe internal destination without exposing authorization code.
    return response;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'auth_exchange_failed';
    const redirectUrl = new URL('/login', origin);
    redirectUrl.searchParams.set('error', 'auth_exchange_failed');
    redirectUrl.searchParams.set('error_description', message);
    return NextResponse.redirect(redirectUrl);
  }
}
