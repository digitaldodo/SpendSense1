import { NextResponse, type NextRequest } from 'next/server';
import {
  getAuthenticatedSession,
  getBackendBaseUrl,
  safeBackendErrorResponse,
} from '@/lib/server-config';

/**
 * BFF proxy GET/POST /api/backend/planning/safe-to-spend/commitments
 */
export async function GET(req: NextRequest) {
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

    const search = req.nextUrl.searchParams.toString();
    const targetUrl = `${getBackendBaseUrl()}/api/v1/planning/safe-to-spend/commitments${search ? `?${search}` : ''}`;

    const backendRes = await fetch(targetUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
      cache: 'no-store',
    });

    const data = await backendRes.json();
    return NextResponse.json(data, {
      status: backendRes.status,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err: unknown) {
    return safeBackendErrorResponse(err, 'GET /api/backend/planning/safe-to-spend/commitments');
  }
}

export async function POST(req: NextRequest) {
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

    const body = await req.json();
    const backendRes = await fetch(
      `${getBackendBaseUrl()}/api/v1/planning/safe-to-spend/commitments`,
      {
        method: 'POST',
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
    return safeBackendErrorResponse(err, 'POST /api/backend/planning/safe-to-spend/commitments');
  }
}
