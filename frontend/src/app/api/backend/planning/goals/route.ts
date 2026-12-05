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
 * BFF proxy GET /api/backend/planning/goals -> Fastify GET /api/v1/planning/goals
 */
export async function GET(req: NextRequest) {
  try {
    const { accessToken, errorResponse } = await getAuthenticatedSession();
    if (errorResponse || !accessToken) {
      return errorResponse || unauthorizedResponse();
    }

    const searchParams = req.nextUrl.searchParams;
    const permittedParams = new URLSearchParams();

    const includeDeleted =
      searchParams.get('include_deleted') ?? searchParams.get('includeDeleted');
    if (includeDeleted !== null && includeDeleted !== '') {
      permittedParams.set('include_deleted', includeDeleted);
    }

    const availableSavings =
      searchParams.get('available_monthly_savings_paise') ??
      searchParams.get('availableMonthlySavingsPaise');
    if (availableSavings !== null && availableSavings !== '') {
      permittedParams.set('available_monthly_savings_paise', availableSavings);
    }

    const asOfDate = searchParams.get('as_of_date') ?? searchParams.get('asOfDate');
    if (asOfDate !== null && asOfDate !== '') {
      permittedParams.set('as_of_date', asOfDate);
    }

    const backendBaseUrl = getBackendBaseUrl();
    const qs = permittedParams.toString();
    const targetUrl = qs
      ? `${backendBaseUrl}/api/v1/planning/goals?${qs}`
      : `${backendBaseUrl}/api/v1/planning/goals`;

    const backendRes = await fetch(targetUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
      cache: 'no-store',
    });

    const data = await backendRes.json().catch(() => null);
    if (data === null) {
      return safeBackendErrorResponse(
        new Error(`Unexpected non-JSON response (${backendRes.status})`),
        'GET /api/backend/planning/goals',
      );
    }

    return NextResponse.json(data, {
      status: backendRes.status,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err: unknown) {
    return safeBackendErrorResponse(err, 'GET /api/backend/planning/goals');
  }
}

/**
 * BFF proxy POST /api/backend/planning/goals -> Fastify POST /api/v1/planning/goals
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
    const backendRes = await fetch(`${backendBaseUrl}/api/v1/planning/goals`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
      cache: 'no-store',
    });

    const data = await backendRes.json().catch(() => null);
    if (data === null) {
      return safeBackendErrorResponse(
        new Error(`Unexpected non-JSON response (${backendRes.status})`),
        'POST /api/backend/planning/goals',
      );
    }

    return NextResponse.json(data, {
      status: backendRes.status,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err: unknown) {
    return safeBackendErrorResponse(err, 'POST /api/backend/planning/goals');
  }
}
