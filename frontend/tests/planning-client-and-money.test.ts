import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_POSTGRES_BIGINT,
  paiseStringToInputDecimal,
  parseINRInputToPaiseString,
  parsePercentToBasisPoints,
} from '../src/features/goal-planner/money-input.js';
import {
  PlanningApiError,
  buildPlanningApiError,
  fetchGoals,
  recordGoalContribution,
  simulatePurchase,
} from '../src/lib/api-client/index.js';

describe('Module D Money Input Helpers & Frontend Planning API Client', () => {
  test('parseINRInputToPaiseString converts valid rupee decimals accurately using BigInt', () => {
    assert.equal(parseINRInputToPaiseString('50000'), '5000000');
    assert.equal(parseINRInputToPaiseString('50000.5'), '5000050');
    assert.equal(parseINRInputToPaiseString('50000.50'), '5000050');
    assert.equal(parseINRInputToPaiseString('0.50'), '50');
    assert.equal(parseINRInputToPaiseString('0.01'), '1');
    assert.equal(parseINRInputToPaiseString('  125.7  '), '12570');

    // Zero handling
    assert.throws(() => parseINRInputToPaiseString('0'), /greater than zero/i);
    assert.throws(() => parseINRInputToPaiseString('0.00'), /greater than zero/i);
    assert.equal(parseINRInputToPaiseString('0', { allowZero: true }), '0');
    assert.equal(parseINRInputToPaiseString('0.00', { allowZero: true }), '0');

    // Beyond Number.MAX_SAFE_INTEGER up to PostgreSQL BIGINT max
    assert.equal(
      parseINRInputToPaiseString('92233720368547758.07'),
      MAX_POSTGRES_BIGINT.toString(),
    );
    assert.throws(
      () => parseINRInputToPaiseString('92233720368547758.08'),
      /64-bit integer paise limit/i,
    );
  });

  test('parseINRInputToPaiseString rejects invalid decimals, commas, negatives, and malformed strings', () => {
    const invalidInputs = [
      '',
      '   ',
      '-500',
      '+500',
      '50,000',
      '50000.123',
      '.50',
      '00500',
      '12.3.4',
      'abc',
      '500 INR',
    ];

    for (const raw of invalidInputs) {
      assert.throws(() => parseINRInputToPaiseString(raw, { allowZero: true }));
    }

    assert.equal(paiseStringToInputDecimal('5000050'), '50000.50');
    assert.equal(paiseStringToInputDecimal('0'), '0.00');
  });

  test('parsePercentToBasisPoints converts percentages accurately without float drift', () => {
    assert.equal(parsePercentToBasisPoints('0'), 0);
    assert.equal(parsePercentToBasisPoints('0.00'), 0);
    assert.equal(parsePercentToBasisPoints('12'), 1200);
    assert.equal(parsePercentToBasisPoints('12.5'), 1250);
    // Floating-point 19.99 * 100 === 1998.9999999999998; parser must return exact 1999
    assert.equal(parsePercentToBasisPoints('19.99'), 1999);
    assert.equal(parsePercentToBasisPoints(10.25), 1025);
    assert.equal(parsePercentToBasisPoints('50'), 5000);

    for (const bad of ['', '-1', '50.01', '12.345', '12,5', 'abc', NaN, Infinity, -0.5, 51]) {
      assert.throws(() => parsePercentToBasisPoints(bad));
    }
  });

  test('buildPlanningApiError and PlanningApiError preserve statusCode, status, and reason', () => {
    const err422 = buildPlanningApiError(
      422,
      {
        statusCode: 422,
        error: 'Unprocessable Entity',
        status: 'unavailable',
        reason: 'emi_module_unavailable',
        message: 'EMI simulator (Module C) is currently unavailable',
      },
      'Fallback',
    );
    assert.ok(err422 instanceof PlanningApiError);
    assert.equal(err422.statusCode, 422);
    assert.equal(err422.status, 'unavailable');
    assert.equal(err422.reason, 'emi_module_unavailable');
    assert.equal(err422.message, 'EMI simulator (Module C) is currently unavailable');

    const fallbackErr = buildPlanningApiError(500, null, 'Failed request');
    assert.equal(fallbackErr.statusCode, 500);
    assert.equal(fallbackErr.message, 'Failed request (500)');
  });

  test('API client sends BFF URLs, Idempotency-Key header, handles 422, and signals 401 session expiry', async () => {
    const originalFetch = globalThis.fetch;
    let capturedUrl = '';
    let capturedMethod = '';
    let capturedHeaders: Record<string, string> = {};
    let sessionExpiredCalled = false;

    try {
      globalThis.fetch = async (url: RequestInfo | URL, init?: RequestInit) => {
        capturedUrl = url.toString();
        capturedMethod = init?.method || 'GET';
        capturedHeaders = (init?.headers ?? {}) as Record<string, string>;

        if (capturedUrl.includes('/contributions')) {
          return new Response(
            JSON.stringify({
              replayed: true,
              contribution: { id: 'c1', amountPaise: '10000' },
              goal: { id: 'g1', currentSavedPaise: '10000' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }

        if (capturedUrl.includes('/purchase-simulate')) {
          return new Response(
            JSON.stringify({
              statusCode: 422,
              error: 'Unprocessable Entity',
              status: 'unavailable',
              reason: 'cash_flow_baseline_unavailable',
              message: 'Live baseline unavailable',
            }),
            { status: 422, headers: { 'Content-Type': 'application/json' } },
          );
        }

        if (capturedUrl.includes('/goals')) {
          return new Response(
            JSON.stringify({
              statusCode: 401,
              error: 'Unauthorized',
              message: 'Active session required',
            }),
            { status: 401, headers: { 'Content-Type': 'application/json' } },
          );
        }

        throw new Error(`Unexpected URL ${capturedUrl}`);
      };

      const contribRes = await recordGoalContribution(
        'goal-123',
        { amountPaise: '10000', idempotencyKey: 'idem-abc' },
      );
      assert.equal(capturedUrl, '/api/backend/planning/goals/goal-123/contributions');
      assert.equal(capturedMethod, 'POST');
      assert.equal(capturedHeaders['Idempotency-Key'], 'idem-abc');
      assert.equal(contribRes.replayed, true);

      await assert.rejects(
        () =>
          simulatePurchase({
            purchaseName: 'Laptop',
            purchaseAmountPaise: '5000000',
            paymentMode: 'cash',
            targetGoalIds: [],
            proposedDate: '2026-12-15',
          }),
        (err: unknown) =>
          err instanceof PlanningApiError &&
          err.statusCode === 422 &&
          err.status === 'unavailable' &&
          err.reason === 'cash_flow_baseline_unavailable',
      );

      await assert.rejects(
        () =>
          fetchGoals(
            { include_deleted: true, as_of_date: '2026-12-01' },
            {
              onSessionExpired: () => {
                sessionExpiredCalled = true;
              },
            },
          ),
        (err: unknown) => err instanceof PlanningApiError && err.statusCode === 401,
      );
      assert.equal(sessionExpiredCalled, true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
