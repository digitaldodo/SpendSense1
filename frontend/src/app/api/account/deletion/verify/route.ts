import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import {
  DELETE_PROOF_COOKIE,
  signDeletionCookiePayload,
} from '@/lib/account-deletion/cookies';
import {
  VERIFIED_PROOF_TTL_MS,
  verifyAccountDeletionOtpOrPassword,
} from '@/lib/account-deletion/service';
import {
  createSupabaseAccountDeletionDeps,
  getDeletionCookieSecret,
  isSameOriginDeletionRequest,
} from '@/lib/account-deletion/supabase-context';
import type { SupabaseUserLike } from '@/lib/account-deletion/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: Request) {
  if (!isSameOriginDeletionRequest(request)) {
    return NextResponse.json(
      { error: 'Request origin could not be verified.' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  let body: {
    method?: unknown;
    challengeId?: unknown;
    code?: unknown;
    password?: unknown;
  };
  try {
    body = (await request.json()) as {
      method?: unknown;
      challengeId?: unknown;
      code?: unknown;
      password?: unknown;
    };
  } catch {
    return NextResponse.json(
      { error: 'Invalid request body.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  if (body.method !== 'email_otp' && body.method !== 'password') {
    return NextResponse.json(
      { error: 'Invalid verification method.' },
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
    const supabase = await createClient();
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();

    if (userError || !user) {
      return NextResponse.json(
        { error: 'Active session required. Please sign in again.' },
        { status: 401, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const deps = createSupabaseAccountDeletionDeps({ sessionClient: supabase });
    const result = await verifyAccountDeletionOtpOrPassword(deps, {
      user: user as unknown as SupabaseUserLike,
      method: body.method,
      challengeId: typeof body.challengeId === 'string' ? body.challengeId : undefined,
      code: typeof body.code === 'string' ? body.code : undefined,
      password: typeof body.password === 'string' ? body.password : undefined,
    });

    if (!result.ok || !result.data) {
      return NextResponse.json(
        {
          error: result.error || 'Verification failed.',
          remainingAttempts: result.remainingAttempts,
          retryAfterSeconds: result.retryAfterSeconds,
        },
        { status: result.status, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const response = NextResponse.json(
      {
        verified: true,
        challengeId: result.data.challengeId,
        method: result.data.method,
        expiresAt: result.data.expiresAt,
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );

    const signedProof = signDeletionCookiePayload(
      {
        challengeId: result.data.challengeId,
        userId: user.id,
        proofToken: result.data.proofToken,
        exp: Date.now() + VERIFIED_PROOF_TTL_MS,
      },
      secret
    );

    response.cookies.set(DELETE_PROOF_COOKIE, signedProof, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: Math.floor(VERIFIED_PROOF_TTL_MS / 1000),
    });

    return response;
  } catch (err) {
    const message =
      err instanceof Error && err.message.includes('server configuration')
        ? 'Account deletion verification requires server configuration.'
        : 'Unable to verify identity right now. Please try again.';
    return NextResponse.json(
      { error: message },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
