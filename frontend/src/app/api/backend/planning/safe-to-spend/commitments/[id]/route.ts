import { NextResponse, type NextRequest } from 'next/server';
import {
  getAuthenticatedSession,
  getBackendBaseUrl,
  safeBackendErrorResponse,
} from '@/lib/server-config';

/**
 * BFF proxy PATCH/DELETE /api/backend/planning/safe-to-spend/commitments/[id]
 */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { accessToken, errorResponse } = await getAuthenticatedSession();
    if (errorResponse || !accessToken) {
      return (
        errorResponse ||
        NextResponse.json(
          { statusCode: 401, error: 'Unauthorized', message: 'Active session required' },
          { status: 401 },
        )
      );
    }

    const { id } = await params;
    const body = await req.json();
    const backendRes = await fetch(
      `${getBackendBaseUrl()}/api/v1/planning/safe-to-spend/commitments/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(body),
        cache: 'no-store',
      },
    );

    const data = await backendRes.json();
    return NextResponse.json(data, {
      status: backendRes.status,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err: unknown) {
    return safeBackendErrorResponse(err, 'PATCH /api/backend/planning/safe-to-spend/commitments/[id]');
  }
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { accessToken, errorResponse } = await getAuthenticatedSession();
    if (errorResponse || !accessToken) {
      return (
        errorResponse ||
        NextResponse.json(
          { statusCode: 401, error: 'Unauthorized', message: 'Active session required' },
          { status: 401 },
        )
      );
    }

    const { id } = await params;
    const backendRes = await fetch(
      `${getBackendBaseUrl()}/api/v1/planning/safe-to-spend/commitments/${encodeURIComponent(id)}`,
      {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
        },
        cache: 'no-store',
      },
    );

    const data = await backendRes.json();
    return NextResponse.json(data, {
      status: backendRes.status,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err: unknown) {
    return safeBackendErrorResponse(err, 'DELETE /api/backend/planning/safe-to-spend/commitments/[id]');
  }
}
