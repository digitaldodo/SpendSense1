import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';

process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:54321';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'test-anon-key';
process.env.INTERNAL_API_URL = 'http://127.0.0.1:3001';

import {
  GET as handleGetGoals,
  POST as handlePostGoal,
} from '../src/app/api/backend/planning/goals/route.js';
import {
  GET as handleGetGoalDetail,
  PATCH as handlePatchGoal,
  DELETE as handleDeleteGoal,
} from '../src/app/api/backend/planning/goals/[id]/route.js';
import {
  GET as handleGetContributions,
  POST as handlePostContribution,
} from '../src/app/api/backend/planning/goals/[id]/contributions/route.js';
import { POST as handlePostPurchaseSimulate } from '../src/app/api/backend/planning/purchase-simulate/route.js';

function setMockSessionCookie() {
  (globalThis as unknown as { __mockCookies?: { name: string; value: string }[] }).__mockCookies = [
    {
      name: 'sb-127-auth-token',
      value: JSON.stringify({
        access_token: 'valid.planning.jwt',
        refresh_token: 'mock-refresh',
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        user: {
          id: '00000000-0000-7000-8000-000000000001',
          email: 'planner@example.com',
        },
      }),
    },
  ];
}

function clearMockSessionCookie() {
  (globalThis as unknown as { __mockCookies?: { name: string; value: string }[] }).__mockCookies = undefined;
}

describe('Frontend Module D Planning BFF Proxy Handlers', () => {
  const goalId = '01930000-0000-7000-8000-000000000001';

  test('returns 401 Unauthorized across all planning BFF handlers without session', async () => {
    clearMockSessionCookie();

    const checks: Array<() => Promise<Response>> = [
      () => handleGetGoals(new NextRequest('http://localhost:3000/api/backend/planning/goals')),
      () =>
        handlePostGoal(
          new NextRequest('http://localhost:3000/api/backend/planning/goals', {
            method: 'POST',
            body: JSON.stringify({ name: 'Trip' }),
          }),
        ),
      () =>
        handleGetGoalDetail(
          new NextRequest(`http://localhost:3000/api/backend/planning/goals/${goalId}`),
          { params: Promise.resolve({ id: goalId }) },
        ),
      () =>
        handlePatchGoal(
          new NextRequest(`http://localhost:3000/api/backend/planning/goals/${goalId}`, {
            method: 'PATCH',
            body: JSON.stringify({ name: 'Updated' }),
          }),
          { params: Promise.resolve({ id: goalId }) },
        ),
      () =>
        handleDeleteGoal(
          new NextRequest(`http://localhost:3000/api/backend/planning/goals/${goalId}`, {
            method: 'DELETE',
          }),
          { params: Promise.resolve({ id: goalId }) },
        ),
      () =>
        handleGetContributions(
          new NextRequest(
            `http://localhost:3000/api/backend/planning/goals/${goalId}/contributions`,
          ),
          { params: Promise.resolve({ id: goalId }) },
        ),
      () =>
        handlePostContribution(
          new NextRequest(
            `http://localhost:3000/api/backend/planning/goals/${goalId}/contributions`,
            {
              method: 'POST',
              body: JSON.stringify({ amountPaise: '50000' }),
            },
          ),
          { params: Promise.resolve({ id: goalId }) },
        ),
      () =>
        handlePostPurchaseSimulate(
          new NextRequest('http://localhost:3000/api/backend/planning/purchase-simulate', {
            method: 'POST',
            body: JSON.stringify({ purchaseName: 'Bike' }),
          }),
        ),
    ];

    for (const runCheck of checks) {
      const res = await runCheck();
      assert.equal(res.status, 401);
      const body = await res.json();
      assert.equal(body.error, 'Unauthorized');
    }
  });

  test('allowlists GET /goals query params and forwards Authorization header cleanly', async () => {
    const originalFetch = globalThis.fetch;
    let forwardedUrl = '';
    let forwardedAuth = '';

    try {
      setMockSessionCookie();
      globalThis.fetch = async (url: RequestInfo | URL, opts?: RequestInit) => {
        const urlStr = url.toString();
        if (urlStr.includes('/auth/v1/user')) {
          return new Response(
            JSON.stringify({
              id: '00000000-0000-7000-8000-000000000001',
              email: 'planner@example.com',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (urlStr.includes('/api/v1/planning/goals')) {
          forwardedUrl = urlStr;
          const hdrs = (opts?.headers ?? {}) as Record<string, string>;
          forwardedAuth = hdrs.Authorization || '';
          return new Response(
            JSON.stringify({ goals: [], allocations: [], commitments: {}, summary: {} }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return originalFetch(url, opts);
      };

      const req = new NextRequest(
        'http://localhost:3000/api/backend/planning/goals?includeDeleted=false&availableMonthlySavingsPaise=250000&asOfDate=2026-12-01&user_id=spoofed&evil=1',
      );
      const res = await handleGetGoals(req);
      assert.equal(res.status, 200);
      assert.equal(forwardedAuth, 'Bearer valid.planning.jwt');

      const parsed = new URL(forwardedUrl);
      assert.equal(parsed.pathname, '/api/v1/planning/goals');
      assert.equal(parsed.searchParams.get('include_deleted'), 'false');
      assert.equal(parsed.searchParams.get('available_monthly_savings_paise'), '250000');
      assert.equal(parsed.searchParams.get('as_of_date'), '2026-12-01');
      assert.equal(parsed.searchParams.get('user_id'), null);
      assert.equal(parsed.searchParams.get('evil'), null);
    } finally {
      globalThis.fetch = originalFetch;
      clearMockSessionCookie();
    }
  });

  test('forwards Idempotency-Key header and preserves 409 conflict & 200/201 replay statuses on contributions', async () => {
    const originalFetch = globalThis.fetch;
    let forwardedIdempotencyKey = '';
    let forwardedAuth = '';
    let mockStatus = 201;
    let mockPayload: Record<string, unknown> = { replayed: false };

    try {
      setMockSessionCookie();
      globalThis.fetch = async (url: RequestInfo | URL, opts?: RequestInit) => {
        const urlStr = url.toString();
        if (urlStr.includes('/auth/v1/user')) {
          return new Response(
            JSON.stringify({
              id: '00000000-0000-7000-8000-000000000001',
              email: 'planner@example.com',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (urlStr.includes(`/api/v1/planning/goals/${goalId}/contributions`)) {
          const hdrs = (opts?.headers ?? {}) as Record<string, string>;
          forwardedAuth = hdrs.Authorization || '';
          forwardedIdempotencyKey = hdrs['Idempotency-Key'] || '';
          return new Response(JSON.stringify(mockPayload), {
            status: mockStatus,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return originalFetch(url, opts);
      };

      const res201 = await handlePostContribution(
        new NextRequest(
          `http://localhost:3000/api/backend/planning/goals/${goalId}/contributions`,
          {
            method: 'POST',
            headers: { 'Idempotency-Key': 'idem-key-123' },
            body: JSON.stringify({ amountPaise: '100000' }),
          },
        ),
        { params: Promise.resolve({ id: goalId }) },
      );
      assert.equal(res201.status, 201);
      assert.equal(forwardedAuth, 'Bearer valid.planning.jwt');
      assert.equal(forwardedIdempotencyKey, 'idem-key-123');

      mockStatus = 409;
      mockPayload = {
        statusCode: 409,
        error: 'Conflict',
        message: 'Idempotency key already used with different contribution attributes',
      };
      const res409 = await handlePostContribution(
        new NextRequest(
          `http://localhost:3000/api/backend/planning/goals/${goalId}/contributions`,
          {
            method: 'POST',
            headers: { 'Idempotency-Key': 'idem-key-123' },
            body: JSON.stringify({ amountPaise: '200000' }),
          },
        ),
        { params: Promise.resolve({ id: goalId }) },
      );
      assert.equal(res409.status, 409);
      const conflictBody = await res409.json();
      assert.equal(conflictBody.error, 'Conflict');
      assert.match(conflictBody.message, /Idempotency key already used/);
    } finally {
      globalThis.fetch = originalFetch;
      clearMockSessionCookie();
    }
  });

  test('preserves 422 unavailable response on purchase-simulate and sanitizes network errors as 502', async () => {
    const originalFetch = globalThis.fetch;
    let simulateFailure = false;

    try {
      setMockSessionCookie();
      globalThis.fetch = async (url: RequestInfo | URL, opts?: RequestInit) => {
        const urlStr = url.toString();
        if (urlStr.includes('/auth/v1/user')) {
          return new Response(
            JSON.stringify({
              id: '00000000-0000-7000-8000-000000000001',
              email: 'planner@example.com',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (urlStr.includes('/api/v1/planning/purchase-simulate')) {
          if (simulateFailure) {
            throw new Error('connect ECONNREFUSED 127.0.0.1:3001');
          }
          return new Response(
            JSON.stringify({
              statusCode: 422,
              error: 'Unprocessable Entity',
              status: 'unavailable',
              reason: 'cash_flow_baseline_unavailable',
              message: 'Live cash-flow baseline (Module B) is unavailable; provide manualBaseline to simulate',
            }),
            { status: 422, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return originalFetch(url, opts);
      };

      const res422 = await handlePostPurchaseSimulate(
        new NextRequest('http://localhost:3000/api/backend/planning/purchase-simulate', {
          method: 'POST',
          body: JSON.stringify({
            purchaseName: 'Laptop',
            purchaseAmountPaise: '5000000',
            paymentMode: 'cash',
            targetGoalIds: [],
            proposedDate: '2026-12-15',
          }),
        }),
      );
      assert.equal(res422.status, 422);
      const body422 = await res422.json();
      assert.equal(body422.status, 'unavailable');
      assert.equal(body422.reason, 'cash_flow_baseline_unavailable');

      simulateFailure = true;
      const res502 = await handlePostPurchaseSimulate(
        new NextRequest('http://localhost:3000/api/backend/planning/purchase-simulate', {
          method: 'POST',
          body: JSON.stringify({ purchaseName: 'Laptop' }),
        }),
      );
      assert.equal(res502.status, 502);
      const body502 = await res502.json();
      assert.equal(body502.error, 'Bad Gateway');
      assert.ok(!String(body502.message).includes('127.0.0.1'));
      assert.ok(!String(body502.message).includes('ECONNREFUSED'));
    } finally {
      globalThis.fetch = originalFetch;
      clearMockSessionCookie();
    }
  });
});
