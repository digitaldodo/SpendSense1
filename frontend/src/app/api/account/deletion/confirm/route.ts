import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { createClient } from '@/lib/supabase/server';
import {
  DELETE_PROOF_COOKIE,
  DELETE_REAUTH_PENDING_COOKIE,
  type VerifiedDeletionProofCookiePayload,
  verifyDeletionCookiePayload,
} from '@/lib/account-deletion/cookies';
import { confirmAndExecuteAccountDeletion } from '@/lib/account-deletion/service';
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

  let body: { confirmation?: unknown; challengeId?: unknown };
  try {
    body = (await request.json()) as { confirmation?: unknown; challengeId?: unknown };
  } catch {
    return NextResponse.json(
      { error: 'Invalid request body.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const secret = getDeletionCookieSecret();
  if (!secret) {
    return NextResponse.json(
      { error: 'Account deletion requires server configuration.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  try {
    const cookieStore = await cookies();
    const supabase = await createClient();
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();

    if (userError || !user) {
      return NextResponse.json(
        { error: 'Active session required to delete your account.' },
        { status: 401, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const rawProofCookie = cookieStore.get(DELETE_PROOF_COOKIE)?.value;
    const proofPayload = verifyDeletionCookiePayload<VerifiedDeletionProofCookiePayload>(
      rawProofCookie,
      secret
    );

    const requestedChallengeId =
      typeof body.challengeId === 'string' ? body.challengeId.trim() : '';

    if (
      !proofPayload ||
      proofPayload.userId !== user.id ||
      !requestedChallengeId ||
      proofPayload.challengeId !== requestedChallengeId
    ) {
      return NextResponse.json(
        { error: 'Valid recent identity verification proof is required before deleting your account.' },
        { status: 403, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const {
      data: { session },
    } = await supabase.auth.getSession();

    const deps = createSupabaseAccountDeletionDeps({ sessionClient: supabase });
    const result = await confirmAndExecuteAccountDeletion(deps, {
      user: user as unknown as SupabaseUserLike,
      confirmation: typeof body.confirmation === 'string' ? body.confirmation : '',
      challengeId: requestedChallengeId,
      proofToken: proofPayload.proofToken,
      accessToken: session?.access_token ?? null,
    });

    if (!result.ok || !result.data) {
      return NextResponse.json(
        { error: result.error || 'Failed to permanently delete account.' },
        { status: result.status, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const response = NextResponse.json(
      {
        success: true,
        jobId: result.data.jobId,
        message: result.data.message,
        redirectUrl: result.data.redirectUrl,
        emailNotificationSent: result.data.emailNotificationSent,
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );

    // Terminate local session & expire all auth and deletion cookies
    try {
      const signOutClient = await createClient(response);
      await signOutClient.auth.signOut();
    } catch {
      // Auth user is already deleted remotely; expire cookies below cleanly
    }

    const expiredCookieOptions = {
      path: '/',
      maxAge: 0,
      expires: new Date(0),
      httpOnly: true,
      sameSite: 'lax' as const,
      secure: process.env.NODE_ENV === 'production',
    };

    response.cookies.set(DELETE_PROOF_COOKIE, '', expiredCookieOptions);
    response.cookies.set(DELETE_REAUTH_PENDING_COOKIE, '', expiredCookieOptions);
    for (const cookie of cookieStore.getAll()) {
      if (
        cookie.name.startsWith('sb-') ||
        cookie.name.includes('auth') ||
        cookie.name.includes('token') ||
        cookie.name.includes('session') ||
        cookie.name.startsWith('spendsense_delete_')
      ) {
        response.cookies.set(cookie.name, '', expiredCookieOptions);
        try {
          cookieStore.set(cookie.name, '', expiredCookieOptions);
        } catch {
          // Ignore read-only cookie store
        }
      }
    }

    return response;
  } catch (err) {
    const message =
      err instanceof Error && err.message.includes('server configuration')
        ? 'Account deletion requires server configuration.'
        : 'An unexpected error occurred during account deletion. Your session remains intact so you can retry.';
    return NextResponse.json(
      { error: message },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
