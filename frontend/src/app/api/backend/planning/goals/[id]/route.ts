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
 * BFF proxy GET /api/backend/planning/goals/[id] -> Fastify GET /api/v1/planning/goals/:id
 */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { accessToken, errorResponse } = await getAuthenticatedSession();
    if (errorResponse || !accessToken) {
      return errorResponse || unauthorizedResponse();
    }

    const { id } = await params;
    const backendBaseUrl = getBackendBaseUrl();

    const backendRes = await fetch(
      `${backendBaseUrl}/api/v1/planning/goals/${encodeURIComponent(id)}`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
        },
        cache: 'no-store',
      },
    );

    const data = await backendRes.json().catch(() => null);
    if (data === null) {
      return safeBackendErrorResponse(
        new Error(`Unexpected non-JSON response (${backendRes.status})`),
        'GET /api/backend/planning/goals/[id]',
      );
    }

    return NextResponse.json(data, {
      status: backendRes.status,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err: unknown) {
    return safeBackendErrorResponse(err, 'GET /api/backend/planning/goals/[id]');
  }
}

/**
 * BFF proxy PATCH /api/backend/planning/goals/[id] -> Fastify PATCH /api/v1/planning/goals/:id
 */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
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

    const { id } = await params;
    const backendBaseUrl = getBackendBaseUrl();

    const backendRes = await fetch(
      `${backendBaseUrl}/api/v1/planning/goals/${encodeURIComponent(id)}`,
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

    const data = await backendRes.json().catch(() => null);
    if (data === null) {
      return safeBackendErrorResponse(
        new Error(`Unexpected non-JSON response (${backendRes.status})`),
        'PATCH /api/backend/planning/goals/[id]',
      );
    }

    return NextResponse.json(data, {
      status: backendRes.status,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err: unknown) {
    return safeBackendErrorResponse(err, 'PATCH /api/backend/planning/goals/[id]');
  }
}

/**
 * BFF proxy DELETE /api/backend/planning/goals/[id] -> Fastify DELETE /api/v1/planning/goals/:id
 */
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { accessToken, errorResponse } = await getAuthenticatedSession();
    if (errorResponse || !accessToken) {
      return errorResponse || unauthorizedResponse();
    }

    const { id } = await params;
    const backendBaseUrl = getBackendBaseUrl();

    const backendRes = await fetch(
      `${backendBaseUrl}/api/v1/planning/goals/${encodeURIComponent(id)}`,
      {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
        },
        cache: 'no-store',
      },
    );

    const data = await backendRes.json().catch(() => null);
    if (data === null) {
      return safeBackendErrorResponse(
        new Error(`Unexpected non-JSON response (${backendRes.status})`),
        'DELETE /api/backend/planning/goals/[id]',
      );
    }

    return NextResponse.json(data, {
      status: backendRes.status,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err: unknown) {
    return safeBackendErrorResponse(err, 'DELETE /api/backend/planning/goals/[id]');
  }
}
