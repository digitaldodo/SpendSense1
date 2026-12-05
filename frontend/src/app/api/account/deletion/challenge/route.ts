import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getAppOrigin } from '@/lib/auth-config';
import {
  DELETE_REAUTH_PENDING_COOKIE,
  signDeletionCookiePayload,
} from '@/lib/account-deletion/cookies';
import {
  GOOGLE_CHALLENGE_TTL_MS,
  startAccountDeletionChallenge,
} from '@/lib/account-deletion/service';
import {
  createSupabaseAccountDeletionDeps,
  getDeletionCookieSecret,
  isSameOriginDeletionRequest,
} from '@/lib/account-deletion/supabase-context';
import type { DeletionVerificationMethod, SupabaseUserLike } from '@/lib/account-deletion/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: Request) {
  if (!isSameOriginDeletionRequest(request)) {
    return NextResponse.json(
      { error: 'Request origin could not be verified.' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  let body: { method?: unknown; origin?: unknown };
  try {
    body = (await request.json()) as { method?: unknown; origin?: unknown };
  } catch {
    return NextResponse.json(
      { error: 'Invalid request body.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const method = body.method;
  if (method !== 'google_oauth' && method !== 'email_otp' && method !== 'password') {
    return NextResponse.json(
      { error: 'Unsupported verification method.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const secret = getDeletionCookieSecret();
  if (!secret) {
    return NextResponse.json(
      { error: 'Account deletion verification is unavailable on this server.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  try {
    const cookieJar = NextResponse.next();
    const sessionClient = await createClient(cookieJar);
    const {
      data: { user },
      error: userError,
    } = await sessionClient.auth.getUser();

    if (userError || !user) {
      return NextResponse.json(
        { error: 'Active session required. Please sign in again.' },
        { status: 401, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const origin = getAppOrigin(
      request.headers,
      typeof body.origin === 'string' ? body.origin : undefined
    );
    const deps = createSupabaseAccountDeletionDeps({ sessionClient });

    const result = await startAccountDeletionChallenge(deps, {
      user: user as unknown as SupabaseUserLike,
      method: method as DeletionVerificationMethod,
      origin,
    });

    if (!result.ok || !result.data) {
      return NextResponse.json(
        {
          error: result.error || 'Unable to start verification challenge.',
          retryAfterSeconds: result.retryAfterSeconds,
        },
        { status: result.status, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const response = NextResponse.json(
      {
        challengeId: result.data.challengeId,
        method: result.data.method,
        maskedEmail: result.data.maskedEmail,
        expiresAt: result.data.expiresAt,
        resendAvailableAt: result.data.resendAvailableAt,
        authorizeUrl: result.data.authorizeUrl,
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );

    // Preserve any PKCE code-verifier cookies written during signInWithOAuth
    for (const cookie of cookieJar.cookies.getAll()) {
      response.cookies.set(cookie.name, cookie.value, {
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env.NODE_ENV === 'production',
        path: '/',
      });
    }

    if (result.data.method === 'google_oauth' && result.data.pendingOAuthState) {
      const signedPending = signDeletionCookiePayload(
        {
          challengeId: result.data.challengeId,
          userId: user.id,
          oauthState: result.data.pendingOAuthState,
          exp: Date.now() + GOOGLE_CHALLENGE_TTL_MS,
        },
        secret
      );
      response.cookies.set(DELETE_REAUTH_PENDING_COOKIE, signedPending, {
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env.NODE_ENV === 'production',
        path: '/',
        maxAge: Math.floor(GOOGLE_CHALLENGE_TTL_MS / 1000),
      });
    }

    return response;
  } catch (err) {
    const message =
      err instanceof Error && err.message.includes('server configuration')
        ? 'Account deletion verification requires server configuration.'
        : 'Unable to start verification challenge. Please try again.';
    return NextResponse.json(
      { error: message },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
