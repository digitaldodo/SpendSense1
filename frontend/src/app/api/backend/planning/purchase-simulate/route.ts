import { NextResponse, type NextRequest } from 'next/server';
import {
  getAuthenticatedSession,
  getBackendBaseUrl,
  safeBackendErrorResponse,
} from '@/lib/server-config';

function unauthorizedResponse() {
  return NextResponse.json(
    {
      statusCode: 401,
      error: 'Unauthorized',
      message: 'Active session required',
    },
    { status: 401 },
  );
}

/**
 * BFF proxy POST /api/backend/planning/purchase-simulate ->
 *   Fastify POST /api/v1/planning/purchase-simulate
 */
export async function POST(req: NextRequest) {
  try {
    const { accessToken, errorResponse } = await getAuthenticatedSession();
    if (errorResponse || !accessToken) {
      return errorResponse || unauthorizedResponse();
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json(
        {
          statusCode: 400,
          error: 'Bad Request',
          message: 'Request body must be valid JSON',
        },
        { status: 400 },
      );
    }

    const backendBaseUrl = getBackendBaseUrl();
    const backendRes = await fetch(
      `${backendBaseUrl}/api/v1/planning/purchase-simulate`,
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

    const data = await backendRes.json().catch(() => null);
    if (data === null) {
      return safeBackendErrorResponse(
        new Error(`Unexpected non-JSON response (${backendRes.status})`),
        'POST /api/backend/planning/purchase-simulate',
      );
    }

    return NextResponse.json(data, {
      status: backendRes.status,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err: unknown) {
    return safeBackendErrorResponse(err, 'POST /api/backend/planning/purchase-simulate');
  }
}
