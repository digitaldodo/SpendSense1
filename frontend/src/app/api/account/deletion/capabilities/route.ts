import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { inspectDeletionCapabilities, type SupabaseUserLike } from '@/lib/account-deletion/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  try {
    const supabase = await createClient();
    const {
      data: { user },
      error,
    } = await supabase.auth.getUser();

    if (error || !user) {
      return NextResponse.json(
        { error: 'Active session required.' },
        { status: 401, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const capabilities = inspectDeletionCapabilities(user as unknown as SupabaseUserLike);
    return NextResponse.json(
      { capabilities },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch {
    return NextResponse.json(
      { error: 'Unable to verify authentication session.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
