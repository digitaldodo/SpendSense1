import { NextResponse, type NextRequest } from 'next/server';
import {
  getAuthenticatedSession,
  getBackendBaseUrl,
  safeBackendErrorResponse,
} from '@/lib/server-config';

/**
 * BFF proxy GET /api/backend/planning/spending-forecast -> Fastify GET /api/v1/planning/spending-forecast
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
    const targetUrl = `${getBackendBaseUrl()}/api/v1/planning/spending-forecast${search ? `?${search}` : ''}`;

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
    return safeBackendErrorResponse(err, 'GET /api/backend/planning/spending-forecast');
  }
}
