import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { v7 as uuidv7 } from 'uuid';
import type { FastifyInstance } from 'fastify';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { buildApp } from '../src/app.js';
import {
  InMemoryGoalPlannerService,
  SupabaseGoalPlannerService,
  createBigIntSafePostgrestFetch,
  mapSupabaseGoalRpcError,
  quoteUnsafePostgrestBigInts,
} from '../src/modules/goal-planner/goal-planner.service.js';
import {
  GoalConflictError,
  GoalNotFoundError,
  GoalValidationError,
  MAX_POSTGRES_BIGINT,
  parseStoredPaiseBigInt,
} from '../src/modules/goal-planner/goal-planner.validation.js';

describe('Backend Goal Planner & Commitments API', () => {
  let app: FastifyInstance;
  let goalService: InMemoryGoalPlannerService;

  const userA = {
    userId: '11111111-1111-7111-8111-111111111111',
    email: 'user-a@example.com',
    role: 'authenticated',
    exp: Math.floor(Date.now() / 1000) + 3600,
  };

  const userB = {
    userId: '22222222-2222-7222-8222-222222222222',
    email: 'user-b@example.com',
    role: 'authenticated',
    exp: Math.floor(Date.now() / 1000) + 3600,
  };

  before(async () => {
    goalService = new InMemoryGoalPlannerService();

    const mockVerifier = async (token: string) => {
      if (token === 'user-a-token') return userA;
      if (token === 'user-b-token') return userB;
      throw new Error('Invalid token');
    };

    app = await buildApp(
      { env: 'test' },
      mockVerifier,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      goalService,
    );
    await app.ready();
  });

  test('rejects unauthenticated requests to all goal endpoints with 401', async () => {
    const id = uuidv7();
    const endpoints: Array<{ method: 'GET' | 'POST' | 'PATCH' | 'DELETE'; url: string; payload?: object }> = [
      { method: 'GET', url: '/api/v1/planning/goals' },
      { method: 'POST', url: '/api/v1/planning/goals', payload: { name: 'Trip', targetAmountPaise: '100000', targetDate: '2027-06-30' } },
      { method: 'GET', url: `/api/v1/planning/goals/${id}` },
      { method: 'PATCH', url: `/api/v1/planning/goals/${id}`, payload: { name: 'Renamed' } },
      { method: 'DELETE', url: `/api/v1/planning/goals/${id}` },
      { method: 'POST', url: `/api/v1/planning/goals/${id}/contributions`, payload: { amountPaise: '10000' } },
      { method: 'GET', url: `/api/v1/planning/goals/${id}/contributions` },
    ];

    for (const ep of endpoints) {
      const res = await app.inject({
        method: ep.method,
        url: ep.url,
        payload: ep.payload,
      });
      assert.equal(res.statusCode, 401, `Expected 401 for ${ep.method} ${ep.url}`);
    }
  });

  test('validates UUID v7, dates, amounts, priorities, and unsafe integers cleanly', async () => {
    const badPayloads = [
      // UUID v4 instead of v7
      { id: '11111111-1111-4111-8111-111111111111', name: 'G', targetAmountPaise: '1000', targetDate: '2027-01-01' },
      // Empty name
      { name: '   ', targetAmountPaise: '1000', targetDate: '2027-01-01' },
      // Zero target
      { name: 'G', targetAmountPaise: '0', targetDate: '2027-01-01' },
      // Negative target
      { name: 'G', targetAmountPaise: '-500', targetDate: '2027-01-01' },
      // Unsafe JS integer
      { name: 'G', targetAmountPaise: Number.MAX_SAFE_INTEGER + 1, targetDate: '2027-01-01' },
      // Invalid calendar date
      { name: 'G', targetAmountPaise: '1000', targetDate: '2027-02-30' },
      // Invalid priority
      { name: 'G', targetAmountPaise: '1000', targetDate: '2027-01-01', priorityTier: 4 },
      // Exceeds BIGINT max
      { name: 'G', targetAmountPaise: '9223372036854775808', targetDate: '2027-01-01' },
      // Inactive goal with positive opening saved balance
      { name: 'G', targetAmountPaise: '1000', targetDate: '2027-01-01', isActive: false, initialSavedPaise: '100' },
    ];

    for (const payload of badPayloads) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/planning/goals',
        headers: { authorization: 'Bearer user-a-token' },
        payload,
      });
      assert.equal(res.statusCode, 400, `Expected 400 for payload: ${JSON.stringify(payload)}`);
    }
  });

  test('supports full goal CRUD, opening contribution atomicity, pause/reactivate, and soft deletion', async () => {
    const goalId = uuidv7();
    const openingContribId = uuidv7();

    // 1. Create with opening contribution (string paise beyond JS safe integer works via string!)
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/planning/goals',
      headers: { authorization: 'Bearer user-a-token' },
      payload: {
        id: goalId,
        name: 'Emergency Reserve',
        description: 'Liquid buffer',
        targetAmountPaise: '1200000',
        monthlyContributionPaise: '200000',
        targetDate: '2027-06-30',
        priorityTier: 1,
        initialSavedPaise: '200000',
        initialContributionId: openingContribId,
        initialContributionDate: '2026-12-01',
      },
    });
    assert.equal(createRes.statusCode, 201);
    const created = createRes.json().goal;
    assert.equal(created.id, goalId);
    assert.equal(created.currentSavedPaise, '200000');
    assert.equal(created.shortfallPaise, '1000000');

    // 2. Colliding opening contribution rolls back creation atomically
    const rollbackGoalId = uuidv7();
    const rbRes = await app.inject({
      method: 'POST',
      url: '/api/v1/planning/goals',
      headers: { authorization: 'Bearer user-a-token' },
      payload: {
        id: rollbackGoalId,
        name: 'Should Rollback',
        targetAmountPaise: '500000',
        targetDate: '2027-06-30',
        initialSavedPaise: '10000',
        initialContributionId: openingContribId, // collides with existing contrib!
      },
    });
    assert.equal(rbRes.statusCode, 409);
    const rbCheck = await app.inject({
      method: 'GET',
      url: `/api/v1/planning/goals/${rollbackGoalId}`,
      headers: { authorization: 'Bearer user-a-token' },
    });
    assert.equal(rbCheck.statusCode, 404);

    // 3. Protected field tampering rejected on PATCH
    for (const tampered of [
      { currentSavedPaise: '9999999' },
      { current_saved_paise: '9999999' },
      { user_id: userB.userId },
      { id: uuidv7() },
      { deletedAt: null },
    ]) {
      const tamperRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/planning/goals/${goalId}`,
        headers: { authorization: 'Bearer user-a-token' },
        payload: tampered,
      });
      assert.equal(tamperRes.statusCode, 400);
    }

    // 4. Pause & reactivate via PATCH
    const pauseRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/planning/goals/${goalId}`,
      headers: { authorization: 'Bearer user-a-token' },
      payload: { isActive: false, name: 'Emergency Reserve Updated' },
    });
    assert.equal(pauseRes.statusCode, 200);
    assert.equal(pauseRes.json().goal.isActive, false);
    assert.equal(pauseRes.json().goal.status, 'inactive');

    // Inactive goal rejects contributions with 409
    const pausedContribRes = await app.inject({
      method: 'POST',
      url: `/api/v1/planning/goals/${goalId}/contributions`,
      headers: { authorization: 'Bearer user-a-token' },
      payload: { amountPaise: '50000' },
    });
    assert.equal(pausedContribRes.statusCode, 409);

    const reactivateRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/planning/goals/${goalId}`,
      headers: { authorization: 'Bearer user-a-token' },
      payload: { isActive: true },
    });
    assert.equal(reactivateRes.statusCode, 200);
    assert.equal(reactivateRes.json().goal.isActive, true);

    // 5. Retrieve detail & contribution history
    const detailRes = await app.inject({
      method: 'GET',
      url: `/api/v1/planning/goals/${goalId}`,
      headers: { authorization: 'Bearer user-a-token' },
    });
    assert.equal(detailRes.statusCode, 200);
    assert.equal(detailRes.json().contributions.length, 1);

    // 6. Soft delete
    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/planning/goals/${goalId}`,
      headers: { authorization: 'Bearer user-a-token' },
    });
    assert.equal(delRes.statusCode, 200);
    assert.equal(delRes.json().deleted, true);

    const afterDelGet = await app.inject({
      method: 'GET',
      url: `/api/v1/planning/goals/${goalId}`,
      headers: { authorization: 'Bearer user-a-token' },
    });
    assert.equal(afterDelGet.statusCode, 404);

    // Visible only when include_deleted=true, and isActive must consistently be false
    const listDeleted = await app.inject({
      method: 'GET',
      url: '/api/v1/planning/goals?include_deleted=true',
      headers: { authorization: 'Bearer user-a-token' },
    });
    assert.equal(listDeleted.statusCode, 200);
    assert.ok(
      listDeleted.json().goals.some(
        (g: { id: string; deletedAt: string | null; isActive: boolean; status: string }) =>
          g.id === goalId &&
          g.deletedAt !== null &&
          g.isActive === false &&
          g.status === 'inactive',
      ),
    );

    // Repeat DELETE, PATCH, and contribution attempt against soft-deleted goal
    const repeatDelRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/planning/goals/${goalId}`,
      headers: { authorization: 'Bearer user-a-token' },
    });
    assert.equal(repeatDelRes.statusCode, 404);

    const patchDeletedRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/planning/goals/${goalId}`,
      headers: { authorization: 'Bearer user-a-token' },
      payload: { name: 'Resurrected' },
    });
    assert.equal(patchDeletedRes.statusCode, 404);

    const contribDeletedRes = await app.inject({
      method: 'POST',
      url: `/api/v1/planning/goals/${goalId}/contributions`,
      headers: { authorization: 'Bearer user-a-token' },
      payload: { amountPaise: '10000' },
    });
    assert.equal(contribDeletedRes.statusCode, 409);
  });

  test('supports GET contribution history, header/body key mismatch, query params, pool-constrained timelines, and deterministic ordering', async () => {
    const p1Id = uuidv7();
    const p2Id = uuidv7();

    await app.inject({
      method: 'POST',
      url: '/api/v1/planning/goals',
      headers: { authorization: 'Bearer user-a-token' },
      payload: {
        id: p1Id,
        name: 'Priority 1 Reserve',
        targetAmountPaise: '600000',
        monthlyContributionPaise: '200000',
        targetDate: '2027-03-31',
        priorityTier: 1,
      },
    });
    await app.inject({
      method: 'POST',
      url: '/api/v1/planning/goals',
      headers: { authorization: 'Bearer user-a-token' },
      payload: {
        id: p2Id,
        name: 'Priority 2 Travel',
        targetAmountPaise: '600000',
        monthlyContributionPaise: '200000',
        targetDate: '2027-03-31',
        priorityTier: 2,
      },
    });

    // Header vs body Idempotency-Key mismatch -> 400
    const mismatchRes = await app.inject({
      method: 'POST',
      url: `/api/v1/planning/goals/${p1Id}/contributions`,
      headers: {
        authorization: 'Bearer user-a-token',
        'idempotency-key': 'header-key',
      },
      payload: {
        amountPaise: '50000',
        idempotencyKey: 'body-key',
      },
    });
    assert.equal(mismatchRes.statusCode, 400);

    // Insert 3 contributions to verify deterministic ordering (contribution_date DESC, created_at DESC, id DESC)
    const cOlderDate = uuidv7();
    const cTieLow = '01930000-0000-7000-8000-000000000001';
    const cTieHigh = '01930000-0000-7000-8000-000000000002';

    await app.inject({
      method: 'POST',
      url: `/api/v1/planning/goals/${p1Id}/contributions`,
      headers: { authorization: 'Bearer user-a-token' },
      payload: { id: cOlderDate, amountPaise: '50000', contributionDate: '2026-11-15' },
    });
    await app.inject({
      method: 'POST',
      url: `/api/v1/planning/goals/${p1Id}/contributions`,
      headers: { authorization: 'Bearer user-a-token' },
      payload: { id: cTieLow, amountPaise: '50000', contributionDate: '2026-12-01' },
    });
    await app.inject({
      method: 'POST',
      url: `/api/v1/planning/goals/${p1Id}/contributions`,
      headers: { authorization: 'Bearer user-a-token' },
      payload: { id: cTieHigh, amountPaise: '100000', contributionDate: '2026-12-01' },
    });
    // Force identical created_at on the two 2026-12-01 rows to exercise the id DESC tie-breaker
    const sameTs = '2026-12-01T10:00:00.000Z';
    for (const row of goalService.contributions) {
      if (row.id === cTieLow || row.id === cTieHigh) {
        row.created_at = sameTs;
      }
    }

    const histRes = await app.inject({
      method: 'GET',
      url: `/api/v1/planning/goals/${p1Id}/contributions`,
      headers: { authorization: 'Bearer user-a-token' },
    });
    assert.equal(histRes.statusCode, 200);
    const histBody = histRes.json();
    assert.equal(histBody.goalId, p1Id);
    assert.deepEqual(
      histBody.contributions.map((c: { id: string }) => c.id),
      [cTieHigh, cTieLow, cOlderDate],
    );

    // Invalid GET query params rejected cleanly
    const badQueryRes = await app.inject({
      method: 'GET',
      url: '/api/v1/planning/goals?include_deleted=maybe',
      headers: { authorization: 'Bearer user-a-token' },
    });
    assert.equal(badQueryRes.statusCode, 400);

    // Pool-constrained GET /goals aligns goal timelines with waterfall allocations
    const constrainedRes = await app.inject({
      method: 'GET',
      url: '/api/v1/planning/goals?as_of_date=2026-12-01&available_monthly_savings_paise=300000',
      headers: { authorization: 'Bearer user-a-token' },
    });
    assert.equal(constrainedRes.statusCode, 200);
    const body = constrainedRes.json();
    assert.equal(body.summary.asOfDate, '2026-12-01');
    assert.equal(body.summary.availableMonthlySavingsPaise, '300000');

    const p1Goal = body.goals.find((g: { id: string }) => g.id === p1Id);
    const p2Goal = body.goals.find((g: { id: string }) => g.id === p2Id);
    // P1 receives full 200_000/mo -> shortfall 400_000 takes 2 months (2027-02-01, on_track)
    assert.equal(p1Goal.monthsToComplete, 2);
    assert.equal(p1Goal.status, 'on_track');
    // P2 receives remaining 100_000/mo instead of 200_000/mo -> 600_000 takes 6 months (2027-06-01, delayed by 3 months past 2027-03-31)
    assert.equal(p2Goal.monthsToComplete, 6);
    assert.equal(p2Goal.projectedCompletionDate, '2027-06-01');
    assert.equal(p2Goal.delayMonths, 3);
    assert.equal(p2Goal.status, 'delayed');

    // Pool = 200_000 leaves P2 unfunded -> unattainable under constrained pool
    const zeroP2Res = await app.inject({
      method: 'GET',
      url: '/api/v1/planning/goals?as_of_date=2026-12-01&available_monthly_savings_paise=200000',
      headers: { authorization: 'Bearer user-a-token' },
    });
    assert.equal(zeroP2Res.statusCode, 200);
    const p2Zero = zeroP2Res.json().goals.find((g: { id: string }) => g.id === p2Id);
    assert.equal(p2Zero.status, 'unattainable');
    assert.equal(p2Zero.monthsToComplete, null);
  });

  test('enforces contribution idempotency (201 vs 200 + replayed: true), conflict 409, and BIGINT overflow', async () => {
    const goalId = uuidv7();
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/planning/goals',
      headers: { authorization: 'Bearer user-a-token' },
      payload: {
        id: goalId,
        name: 'Idempotency Goal',
        targetAmountPaise: '1000000',
        monthlyContributionPaise: '100000',
        targetDate: '2027-06-30',
      },
    });
    assert.equal(createRes.statusCode, 201);

    const contribId = uuidv7();
    const firstRes = await app.inject({
      method: 'POST',
      url: `/api/v1/planning/goals/${goalId}/contributions`,
      headers: {
        authorization: 'Bearer user-a-token',
        'idempotency-key': 'retry-key-1',
      },
      payload: {
        id: contribId,
        amountPaise: '150000',
        contributionDate: '2026-12-01',
        notes: 'Dec deposit',
      },
    });
    assert.equal(firstRes.statusCode, 201);
    assert.equal(firstRes.json().replayed, false);
    assert.equal(firstRes.json().goal.currentSavedPaise, '150000');

    // Exact replay with same ID -> 200 + replayed: true
    const replaySameId = await app.inject({
      method: 'POST',
      url: `/api/v1/planning/goals/${goalId}/contributions`,
      headers: {
        authorization: 'Bearer user-a-token',
        'idempotency-key': 'retry-key-1',
      },
      payload: {
        id: contribId,
        amountPaise: '150000',
        contributionDate: '2026-12-01',
        notes: 'Dec deposit',
      },
    });
    assert.equal(replaySameId.statusCode, 200);
    assert.equal(replaySameId.json().replayed, true);
    assert.equal(replaySameId.json().goal.currentSavedPaise, '150000');

    // Exact replay with different ID + same Idempotency-Key -> 200 + replayed: true
    const replaySameKey = await app.inject({
      method: 'POST',
      url: `/api/v1/planning/goals/${goalId}/contributions`,
      headers: {
        authorization: 'Bearer user-a-token',
        'idempotency-key': 'retry-key-1',
      },
      payload: {
        id: uuidv7(),
        amountPaise: '150000',
        contributionDate: '2026-12-01',
        notes: 'Dec deposit',
      },
    });
    assert.equal(replaySameKey.statusCode, 200);
    assert.equal(replaySameKey.json().replayed, true);
    assert.equal(replaySameKey.json().contribution.id, contribId);

    // Conflicting payload with same key -> 409
    const conflictKey = await app.inject({
      method: 'POST',
      url: `/api/v1/planning/goals/${goalId}/contributions`,
      headers: {
        authorization: 'Bearer user-a-token',
        'idempotency-key': 'retry-key-1',
      },
      payload: {
        amountPaise: '200000',
        contributionDate: '2026-12-01',
      },
    });
    assert.equal(conflictKey.statusCode, 409);

    // BIGINT overflow check
    const maxGoalId = uuidv7();
    await app.inject({
      method: 'POST',
      url: '/api/v1/planning/goals',
      headers: { authorization: 'Bearer user-a-token' },
      payload: {
        id: maxGoalId,
        name: 'Overflow Boundary',
        targetAmountPaise: '9223372036854775807',
        targetDate: '2028-01-01',
        initialSavedPaise: '9223372036854775800',
      },
    });
    const overflowRes = await app.inject({
      method: 'POST',
      url: `/api/v1/planning/goals/${maxGoalId}/contributions`,
      headers: { authorization: 'Bearer user-a-token' },
      payload: { amountPaise: '100' },
    });
    assert.equal(overflowRes.statusCode, 400);
  });

  test('enforces cross-user isolation and never trusts user_id in body', async () => {
    const userBGoalId = uuidv7();
    const createB = await app.inject({
      method: 'POST',
      url: '/api/v1/planning/goals',
      headers: { authorization: 'Bearer user-b-token' },
      payload: {
        id: userBGoalId,
        user_id: userA.userId, // spoof attempt must be ignored cleanly -> owned by userB
        name: 'User B Private Goal',
        targetAmountPaise: '500000',
        monthlyContributionPaise: '50000',
        targetDate: '2027-05-01',
      },
    });
    assert.equal(createB.statusCode, 201);

    // User A cannot see, edit, delete, or contribute to User B's goal
    const getByA = await app.inject({
      method: 'GET',
      url: `/api/v1/planning/goals/${userBGoalId}`,
      headers: { authorization: 'Bearer user-a-token' },
    });
    assert.equal(getByA.statusCode, 404);

    const patchByA = await app.inject({
      method: 'PATCH',
      url: `/api/v1/planning/goals/${userBGoalId}`,
      headers: { authorization: 'Bearer user-a-token' },
      payload: { name: 'Hacked' },
    });
    assert.equal(patchByA.statusCode, 404);

    const deleteByA = await app.inject({
      method: 'DELETE',
      url: `/api/v1/planning/goals/${userBGoalId}`,
      headers: { authorization: 'Bearer user-a-token' },
    });
    assert.equal(deleteByA.statusCode, 404);

    const contribByA = await app.inject({
      method: 'POST',
      url: `/api/v1/planning/goals/${userBGoalId}/contributions`,
      headers: { authorization: 'Bearer user-a-token' },
      payload: { amountPaise: '1000' },
    });
    assert.equal(contribByA.statusCode, 404);
  });

  test('computes GoalCommitmentProvider across IST cycle boundaries without double counting', async () => {
    const isolatedGoalSvc = new InMemoryGoalPlannerService();
    const g1 = uuidv7();
    const g2 = uuidv7();
    const userId = '33333333-3333-7333-8333-333333333333';

    await isolatedGoalSvc.createGoal(userId, {
      id: g1,
      name: 'Goal One',
      description: null,
      targetAmountPaise: 1_000_000n,
      monthlyContributionPaise: 300_000n,
      targetDate: '2027-06-30',
      priorityTier: 1,
      isActive: true,
      initialSavedPaise: 100_000n,
      initialContributionDate: '2026-12-01', // inside Dec cycle
      initialNotes: null,
      idempotencyKey: null,
    });
    await isolatedGoalSvc.createGoal(userId, {
      id: g2,
      name: 'Goal Two',
      description: null,
      targetAmountPaise: 1_000_000n,
      monthlyContributionPaise: 200_000n,
      targetDate: '2027-06-30',
      priorityTier: 2,
      isActive: true,
      initialSavedPaise: 500_000n,
      initialContributionDate: '2026-11-30', // outside Dec cycle
      initialNotes: null,
      idempotencyKey: null,
    });

    const domainCommitment = await isolatedGoalSvc.getScheduledSavingsDomain(
      userId,
      undefined,
      '2026-12-15',
    );
    assert.equal(domainCommitment.cycleStart, '2026-12-01');
    assert.equal(domainCommitment.cycleEnd, '2026-12-31');
    assert.equal(domainCommitment.totalMonthlyContributionPaise, 500_000n);
    assert.equal(domainCommitment.paidThisCyclePaise, 100_000n);
    assert.equal(domainCommitment.remainingUnpaidPaise, 400_000n);

    const paiseCommitment = await isolatedGoalSvc.getScheduledSavings(
      userId,
      undefined,
      '2026-12-15',
    );
    assert.equal(paiseCommitment.remainingUnpaidPaise, 400_000);
  });

  test('maps PostgreSQL RPC error codes and exercises SupabaseGoalPlannerService queries, safety, and error paths', async () => {
    assert.ok(mapSupabaseGoalRpcError({ code: 'P0002', message: 'not found' }, 'test') instanceof GoalNotFoundError);
    assert.ok(mapSupabaseGoalRpcError({ code: '23505', message: 'already exists with different attributes' }, 'test') instanceof GoalConflictError);
    assert.ok(mapSupabaseGoalRpcError({ code: '22000', message: 'Cannot record contribution for an inactive goal' }, 'test') instanceof GoalConflictError);
    assert.ok(mapSupabaseGoalRpcError({ code: '22003', message: 'exceeds maximum BIGINT limit' }, 'test') instanceof GoalValidationError);

    const goalId = uuidv7();
    const specialKey = 'retry,id.neq.00000000-0000-0000-0000-000000000000("test")';

    interface MockFilterLog {
      table: string;
      op: string;
      eqCalls: Array<[string, unknown]>;
      orCalled: boolean;
      orderCalls: Array<[string, { ascending?: boolean } | undefined]>;
      updatePayload?: Record<string, unknown>;
    }

    function createSpySupabaseClient(handlers: {
      onLimit?: (log: MockFilterLog) => Promise<{ data: unknown; error: { code?: string; message: string } | null }>;
      onMaybeSingle?: (log: MockFilterLog) => Promise<{ data: unknown; error: { code?: string; message: string } | null }>;
      onOrderEnd?: (log: MockFilterLog) => Promise<{ data: unknown; error: { code?: string; message: string } | null }>;
      onRpc?: (fn: string, params: Record<string, unknown>) => Promise<{ data: unknown; error: { code?: string; message: string } | null }>;
    }): { client: SupabaseClient; logs: MockFilterLog[]; rpcCalls: Array<{ fn: string; params: Record<string, unknown> }> } {
      const logs: MockFilterLog[] = [];
      const rpcCalls: Array<{ fn: string; params: Record<string, unknown> }> = [];

      const client = {
        from(table: string) {
          const log: MockFilterLog = {
            table,
            op: 'select',
            eqCalls: [],
            orCalled: false,
            orderCalls: [],
          };
          logs.push(log);

          const builder: Record<string, unknown> = {
            select() {
              return builder;
            },
            update(payload: Record<string, unknown>) {
              log.op = 'update';
              log.updatePayload = payload;
              return builder;
            },
            eq(col: string, val: unknown) {
              log.eqCalls.push([col, val]);
              return builder;
            },
            is() {
              return builder;
            },
            gte() {
              return builder;
            },
            lte() {
              return builder;
            },
            or() {
              log.orCalled = true;
              throw new Error('.or() must NEVER be called for contribution idempotency pre-checks');
            },
            order(col: string, opts?: { ascending?: boolean }) {
              log.orderCalls.push([col, opts]);
              return builder;
            },
            limit() {
              if (handlers.onLimit) return handlers.onLimit(log);
              return Promise.resolve({ data: [], error: null });
            },
            maybeSingle() {
              if (handlers.onMaybeSingle) return handlers.onMaybeSingle(log);
              return Promise.resolve({ data: null, error: null });
            },
            then(resolve: (val: unknown) => unknown, reject: (err: unknown) => unknown) {
              if (handlers.onOrderEnd) {
                return handlers.onOrderEnd(log).then(resolve, reject);
              }
              return Promise.resolve({ data: [], error: null }).then(resolve, reject);
            },
          };
          return builder;
        },
        rpc(fn: string, params: Record<string, unknown>) {
          rpcCalls.push({ fn, params });
          if (handlers.onRpc) return handlers.onRpc(fn, params);
          return Promise.resolve({ data: null, error: null });
        },
      } as unknown as SupabaseClient;

      return { client, logs, rpcCalls };
    }

    const baseGoalRow = {
      id: goalId,
      user_id: userA.userId,
      name: 'Mock Goal',
      description: null,
      target_amount_paise: '500000',
      current_saved_paise: '100000',
      monthly_contribution_paise: '50000',
      target_date: '2027-06-30',
      priority_tier: 1 as const,
      is_active: true,
      deleted_at: null,
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-01T00:00:00Z',
    };

    // 1. Pre-check by ID uses parameterized .eq(), detects exact replay even with special-char key
    const explicitId = uuidv7();
    const idMatchSpy = createSpySupabaseClient({
      onLimit: async () => ({ data: [{ id: explicitId }], error: null }),
      onMaybeSingle: async () => ({ data: baseGoalRow, error: null }),
      onRpc: async () => ({
        data: {
          id: explicitId,
          goal_id: goalId,
          user_id: userA.userId,
          amount_paise: '100000',
          contribution_date: '2026-12-01',
          notes: null,
          idempotency_key: specialKey,
          created_at: '2026-12-01T00:00:00Z',
        },
        error: null,
      }),
    });
    const svcIdMatch = new SupabaseGoalPlannerService({ env: 'test' }, idMatchSpy.client);
    const idReplayRes = await svcIdMatch.recordContribution(userA.userId, goalId, {
      id: explicitId,
      amountPaise: 100_000n,
      contributionDate: '2026-12-01',
      notes: null,
      idempotencyKey: specialKey,
    });
    assert.equal(idReplayRes.replayed, true);
    assert.equal(idReplayRes.contribution.id, explicitId);
    assert.equal(idMatchSpy.logs[0]!.orCalled, false);
    assert.deepEqual(idMatchSpy.logs[0]!.eqCalls, [
      ['user_id', userA.userId],
      ['id', explicitId],
    ]);

    // 2. When ID misses, separate parameterized .eq('idempotency_key', specialKey) runs safely without .or()
    const origContribId = uuidv7();
    const retryContribId = uuidv7();
    let limitCount = 0;
    const keyMatchSpy = createSpySupabaseClient({
      onLimit: async () => {
        limitCount += 1;
        return { data: limitCount === 1 ? [] : [{ id: origContribId }], error: null };
      },
      onMaybeSingle: async () => ({ data: baseGoalRow, error: null }),
      onRpc: async () => ({
        data: {
          id: origContribId,
          goal_id: goalId,
          user_id: userA.userId,
          amount_paise: '100000',
          contribution_date: '2026-12-01',
          notes: null,
          idempotency_key: specialKey,
          created_at: '2026-12-01T00:00:00Z',
        },
        error: null,
      }),
    });
    const svcKeyMatch = new SupabaseGoalPlannerService({ env: 'test' }, keyMatchSpy.client);
    const keyReplayRes = await svcKeyMatch.recordContribution(userA.userId, goalId, {
      id: retryContribId,
      amountPaise: 100_000n,
      contributionDate: '2026-12-01',
      notes: null,
      idempotencyKey: specialKey,
    });
    assert.equal(keyReplayRes.replayed, true);
    assert.equal(keyReplayRes.contribution.id, origContribId);
    assert.deepEqual(keyMatchSpy.logs[0]!.eqCalls, [
      ['user_id', userA.userId],
      ['id', retryContribId],
    ]);
    assert.deepEqual(keyMatchSpy.logs[1]!.eqCalls, [
      ['user_id', userA.userId],
      ['idempotency_key', specialKey],
    ]);

    // 3. Brand-new contribution is NOT marked replayed when pre-checks return empty
    const newContribId = uuidv7();
    const freshSpy = createSpySupabaseClient({
      onLimit: async () => ({ data: [], error: null }),
      onMaybeSingle: async () => ({ data: baseGoalRow, error: null }),
      onRpc: async () => ({
        data: {
          id: newContribId,
          goal_id: goalId,
          user_id: userA.userId,
          amount_paise: '100000',
          contribution_date: '2026-12-01',
          notes: null,
          idempotency_key: specialKey,
          created_at: '2026-12-01T00:00:00Z',
        },
        error: null,
      }),
    });
    const svcFresh = new SupabaseGoalPlannerService({ env: 'test' }, freshSpy.client);
    const freshRes = await svcFresh.recordContribution(userA.userId, goalId, {
      id: newContribId,
      amountPaise: 100_000n,
      contributionDate: '2026-12-01',
      notes: null,
      idempotencyKey: specialKey,
    });
    assert.equal(freshRes.replayed, false);
    assert.equal(freshSpy.rpcCalls[0]!.fn, 'fn_record_goal_contribution');
    assert.equal(freshSpy.rpcCalls[0]!.params.p_amount_paise, '100000');

    // 4. Pre-check query error propagates cleanly (not swallowed)
    const preCheckErrSpy = createSpySupabaseClient({
      onLimit: async () => ({ data: null, error: { code: 'XX000', message: 'connection reset' } }),
    });
    const svcPreCheckErr = new SupabaseGoalPlannerService({ env: 'test' }, preCheckErrSpy.client);
    await assert.rejects(
      () =>
        svcPreCheckErr.recordContribution(userA.userId, goalId, {
          id: uuidv7(),
          amountPaise: 100_000n,
          contributionDate: '2026-12-01',
          notes: null,
          idempotencyKey: 'k-err',
        }),
      /Failed to verify contribution idempotency by ID: connection reset/,
    );

    // 5. Key pre-check query error also propagates cleanly when ID is omitted
    const keyErrSpy = createSpySupabaseClient({
      onLimit: async () => ({
        data: null,
        error: { code: 'XX000', message: 'timeout' },
      }),
    });
    const svcKeyErr = new SupabaseGoalPlannerService({ env: 'test' }, keyErrSpy.client);
    await assert.rejects(
      () =>
        svcKeyErr.recordContribution(userA.userId, goalId, {
          amountPaise: 100_000n,
          contributionDate: '2026-12-01',
          notes: null,
          idempotencyKey: 'k-timeout',
        }),
      /Failed to verify contribution idempotency by key: timeout/,
    );
    assert.deepEqual(keyErrSpy.logs[0]!.eqCalls, [
      ['user_id', userA.userId],
      ['idempotency_key', 'k-timeout'],
    ]);

    // 6. Conflicting RPC payload maps SQLSTATE 23505 -> GoalConflictError (409)
    const conflictSpy = createSpySupabaseClient({
      onLimit: async () => ({ data: [{ id: origContribId }], error: null }),
      onRpc: async () => ({
        data: null,
        error: { code: '23505', message: 'Idempotency key already used with different contribution attributes' },
      }),
    });
    const svcConflict = new SupabaseGoalPlannerService({ env: 'test' }, conflictSpy.client);
    await assert.rejects(
      () =>
        svcConflict.recordContribution(userA.userId, goalId, {
          amountPaise: 200_000n,
          contributionDate: '2026-12-01',
          notes: null,
          idempotencyKey: 'k-conflict',
        }),
      (err: unknown) => err instanceof GoalConflictError,
    );

    // 7. Post-RPC goal reload DB error is NOT masked as GoalNotFoundError (404 -> becomes 500)
    const reloadErrSpy = createSpySupabaseClient({
      onLimit: async () => ({ data: [], error: null }),
      onRpc: async () => ({
        data: {
          id: newContribId,
          goal_id: goalId,
          user_id: userA.userId,
          amount_paise: '100000',
          contribution_date: '2026-12-01',
          notes: null,
          idempotency_key: null,
          created_at: '2026-12-01T00:00:00Z',
        },
        error: null,
      }),
      onMaybeSingle: async () => ({
        data: null,
        error: { code: '57014', message: 'canceling statement due to statement timeout' },
      }),
    });
    const svcReloadErr = new SupabaseGoalPlannerService({ env: 'test' }, reloadErrSpy.client);
    await assert.rejects(
      () =>
        svcReloadErr.recordContribution(userA.userId, goalId, {
          id: newContribId,
          amountPaise: 100_000n,
          contributionDate: '2026-12-01',
          notes: null,
          idempotencyKey: null,
        }),
      (err: unknown) =>
        !(err instanceof GoalNotFoundError) &&
        err instanceof Error &&
        /Failed to reload financial goal after contribution/.test(err.message),
    );

    // 8. softDeleteGoal sets both deleted_at AND is_active = false under Supabase client
    const softDelSpy = createSpySupabaseClient({
      onMaybeSingle: async (log) => ({
        data: { id: goalId, deleted_at: String(log.updatePayload?.deleted_at) },
        error: null,
      }),
    });
    const svcSoftDel = new SupabaseGoalPlannerService({ env: 'test' }, softDelSpy.client);
    const delResult = await svcSoftDel.softDeleteGoal(userA.userId, goalId);
    assert.equal(delResult.deleted, true);
    assert.equal(softDelSpy.logs[0]!.updatePayload?.is_active, false);
    assert.equal(typeof softDelSpy.logs[0]!.updatePayload?.deleted_at, 'string');

    // 9. getGoal orders contributions deterministically (contribution_date DESC, created_at DESC, id DESC)
    const getGoalSpy = createSpySupabaseClient({
      onMaybeSingle: async () => ({ data: baseGoalRow, error: null }),
      onOrderEnd: async () => ({ data: [], error: null }),
    });
    const svcGetGoal = new SupabaseGoalPlannerService({ env: 'test' }, getGoalSpy.client);
    await svcGetGoal.getGoal(userA.userId, goalId);
    assert.deepEqual(getGoalSpy.logs[1]!.orderCalls, [
      ['contribution_date', { ascending: false }],
      ['created_at', { ascending: false }],
      ['id', { ascending: false }],
    ]);
  });

  test('Checkpoint 5C BIGINT precision: preserves MAX_POSTGRES_BIGINT via PostgREST fetch & rejects unsafe DB payloads', async () => {
    // 1. parseStoredPaiseBigInt validates safe numbers, exact strings, and rejects unsafe payloads
    assert.equal(parseStoredPaiseBigInt(0, 'amount_paise'), 0n);
    assert.equal(parseStoredPaiseBigInt(Number.MAX_SAFE_INTEGER, 'amount_paise'), BigInt(Number.MAX_SAFE_INTEGER));
    assert.equal(parseStoredPaiseBigInt('9007199254740993', 'target_amount_paise'), 9007199254740993n);
    assert.equal(parseStoredPaiseBigInt(MAX_POSTGRES_BIGINT.toString(), 'target_amount_paise'), MAX_POSTGRES_BIGINT);

    for (const invalid of [
      Number.MAX_SAFE_INTEGER + 1, // unsafe JS number (9007199254740992)
      12.34,
      -100,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      '9223372036854775808', // > MAX_POSTGRES_BIGINT
      '-1',
      '10.5',
      '0x10',
      'abc',
      null,
      undefined,
      { amount: 10 },
    ]) {
      assert.throws(() => parseStoredPaiseBigInt(invalid, 'test_field'));
    }

    // 2. quoteUnsafePostgrestBigInts preserves raw PostgREST integers while leaving strings & small fields intact
    const rawPostgrestJson =
      '[{"id":"' +
      uuidv7() +
      '","user_id":"' +
      userA.userId +
      '","name":"Mega Goal","description":"amount_paise: 999999999999999999","target_amount_paise":9223372036854775807,"current_saved_paise":9007199254740993,"monthly_contribution_paise":50000,"target_date":"2030-01-01","priority_tier":1,"is_active":true,"deleted_at":null,"created_at":"2026-12-01T00:00:00Z","updated_at":"2026-12-01T00:00:00Z"}]';

    const quoted = quoteUnsafePostgrestBigInts(rawPostgrestJson);
    const parsedFromTokenized = JSON.parse(quoted) as Array<Record<string, unknown>>;
    assert.equal(parsedFromTokenized[0]!.target_amount_paise, '9223372036854775807');
    assert.equal(parsedFromTokenized[0]!.current_saved_paise, '9007199254740993');
    assert.equal(parsedFromTokenized[0]!.monthly_contribution_paise, '50000');
    assert.equal(parsedFromTokenized[0]!.priority_tier, 1);
    assert.equal(parsedFromTokenized[0]!.description, 'amount_paise: 999999999999999999');

    // 3. End-to-end through real @supabase/supabase-js client using createBigIntSafePostgrestFetch
    const goalId = uuidv7();
    const rowJson = JSON.stringify([
      {
        id: goalId,
        user_id: userA.userId,
        name: 'Precision Goal',
        description: null,
        target_amount_paise: 0, // replaced below with exact literal
        current_saved_paise: 0,
        monthly_contribution_paise: 500000,
        target_date: '2029-12-31',
        priority_tier: 1,
        is_active: true,
        deleted_at: null,
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-01T00:00:00Z',
      },
    ])
      .replace('"target_amount_paise":0', '"target_amount_paise":9223372036854775807')
      .replace('"current_saved_paise":0', '"current_saved_paise":9007199254740993');

    const mockHttpFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('goal_contributions')) {
        return new Response('[]', {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(rowJson, {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const pgClient = createClient('http://127.0.0.1:54321', 'mock-anon', {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch: createBigIntSafePostgrestFetch(mockHttpFetch) },
    });
    const svc = new SupabaseGoalPlannerService({ env: 'test' }, pgClient);
    const listRes = await svc.listGoals(userA.userId, { includeDeleted: false, asOfDate: '2026-12-01' });
    assert.equal(listRes.goals.length, 1);
    assert.equal(listRes.goals[0]!.targetAmountPaise, '9223372036854775807');
    assert.equal(listRes.goals[0]!.currentSavedPaise, '9007199254740993');
    assert.equal(listRes.goals[0]!.shortfallPaise, '9214364837600034814');

    // Downstream branded Paise (number) adapter rejects unsafe values > Number.MAX_SAFE_INTEGER explicitly
    await assert.rejects(
      () => svc.getScheduledSavings(userA.userId, undefined, '2026-12-01'),
      /exceeds MAX_SAFE_PAISE/,
    );
  });

  test('Checkpoint 5C concurrent replay metadata: deterministic replayed flags, conflict checks, and error recovery', async () => {
    const goalId = uuidv7();

    // Stateful async mock mimicking real PostgreSQL fn_record_goal_contribution under concurrency
    const createAsyncRpcMock = () => {
      const persistedContribs: Array<Record<string, unknown>> = [];
      let goalSaved = 100_000n;
      let failNextRpc = false;

      const client = {
        from(table: string) {
          const filters: Array<[string, unknown]> = [];
          const q = {
            select() { return q; },
            eq(col: string, val: unknown) {
              filters.push([col, val]);
              return q;
            },
            limit() {
              const matched = persistedContribs.filter((row) =>
                filters.every(([c, v]) => row[c] === v),
              );
              return Promise.resolve({ data: matched.map((m) => ({ id: m.id })), error: null });
            },
            maybeSingle() {
              return Promise.resolve({
                data: {
                  id: goalId,
                  user_id: userA.userId,
                  name: 'Concurrent Goal',
                  description: null,
                  target_amount_paise: '1000000',
                  current_saved_paise: goalSaved.toString(),
                  monthly_contribution_paise: '50000',
                  target_date: '2027-06-30',
                  priority_tier: 1 as const,
                  is_active: true,
                  deleted_at: null,
                  created_at: '2026-12-01T00:00:00Z',
                  updated_at: '2026-12-01T00:00:00Z',
                },
                error: null,
              });
            },
          };
          void table;
          return q;
        },
        async rpc(_fn: string, params: Record<string, unknown>) {
          // Simulate async DB round trip before checking/inserting
          await new Promise((r) => setTimeout(r, 15));
          if (failNextRpc) {
            failNextRpc = false;
            return { data: null, error: { code: '57014', message: 'simulated timeout' } };
          }
          const byId = persistedContribs.find((c) => c.id === params.p_id);
          if (byId) {
            if (
              byId.goal_id === params.p_goal_id &&
              byId.amount_paise === params.p_amount_paise &&
              byId.contribution_date === params.p_contribution_date &&
              byId.notes === params.p_notes &&
              byId.idempotency_key === params.p_idempotency_key
            ) {
              return { data: byId, error: null };
            }
            return { data: null, error: { code: '23505', message: 'A contribution with this ID already exists with different attributes' } };
          }
          if (params.p_idempotency_key !== null) {
            const byKey = persistedContribs.find((c) => c.idempotency_key === params.p_idempotency_key);
            if (byKey) {
              if (
                byKey.goal_id === params.p_goal_id &&
                byKey.amount_paise === params.p_amount_paise &&
                byKey.contribution_date === params.p_contribution_date &&
                byKey.notes === params.p_notes
              ) {
                return { data: byKey, error: null };
              }
              return { data: null, error: { code: '23505', message: 'Idempotency key already used with different contribution attributes' } };
            }
          }
          const row = {
            id: params.p_id,
            goal_id: params.p_goal_id,
            user_id: userA.userId,
            amount_paise: params.p_amount_paise,
            contribution_date: params.p_contribution_date,
            notes: params.p_notes,
            idempotency_key: params.p_idempotency_key,
            created_at: '2026-12-01T00:00:00Z',
          };
          persistedContribs.push(row);
          goalSaved += BigInt(String(params.p_amount_paise));
          return { data: row, error: null };
        },
      } as unknown as SupabaseClient;

      return {
        client,
        getRows: () => persistedContribs,
        getSaved: () => goalSaved,
        triggerNextFailure: () => {
          failNextRpc = true;
        },
      };
    };

    // 1. Concurrent identical calls sharing the EXACT SAME contribution ID & key
    const mock1 = createAsyncRpcMock();
    const svc1 = new SupabaseGoalPlannerService({ env: 'test' }, mock1.client);
    const sameId = uuidv7();
    const [r1, r2, r3] = await Promise.all([
      svc1.recordContribution(userA.userId, goalId, {
        id: sameId,
        amountPaise: 25_000n,
        contributionDate: '2026-12-01',
        notes: 'Parallel same-id',
        idempotencyKey: 'conc-key-1',
      }),
      svc1.recordContribution(userA.userId, goalId, {
        id: sameId,
        amountPaise: 25_000n,
        contributionDate: '2026-12-01',
        notes: 'Parallel same-id',
        idempotencyKey: 'conc-key-1',
      }),
      svc1.recordContribution(userA.userId, goalId, {
        id: sameId,
        amountPaise: 25_000n,
        contributionDate: '2026-12-01',
        notes: 'Parallel same-id',
        idempotencyKey: 'conc-key-1',
      }),
    ]);

    assert.equal(r1.replayed, false);
    assert.equal(r2.replayed, true);
    assert.equal(r3.replayed, true);
    assert.equal(mock1.getRows().length, 1);
    assert.equal(mock1.getSaved(), 125_000n);

    // Sequential follow-up with same ID returns replayed: true cleanly
    const seqFollow = await svc1.recordContribution(userA.userId, goalId, {
      id: sameId,
      amountPaise: 25_000n,
      contributionDate: '2026-12-01',
      notes: 'Parallel same-id',
      idempotencyKey: 'conc-key-1',
    });
    assert.equal(seqFollow.replayed, true);
    assert.equal(mock1.getSaved(), 125_000n);

    // 2. Concurrent different IDs sharing the SAME idempotencyKey
    const idA = uuidv7();
    const idB = uuidv7();
    const [k1, k2] = await Promise.all([
      svc1.recordContribution(userA.userId, goalId, {
        id: idA,
        amountPaise: 15_000n,
        contributionDate: '2026-12-01',
        notes: 'Diff IDs same key',
        idempotencyKey: 'conc-key-diff-ids',
      }),
      svc1.recordContribution(userA.userId, goalId, {
        id: idB,
        amountPaise: 15_000n,
        contributionDate: '2026-12-01',
        notes: 'Diff IDs same key',
        idempotencyKey: 'conc-key-diff-ids',
      }),
    ]);
    assert.equal(k1.replayed, false);
    assert.equal(k2.replayed, true);
    assert.equal(k2.contribution.id, idA);
    assert.equal(mock1.getRows().length, 2);
    assert.equal(mock1.getSaved(), 140_000n);

    // 3. Concurrent conflicting payload sharing same key is rejected with GoalConflictError (409)
    const idC = uuidv7();
    const [validRes, conflictErr] = await Promise.allSettled([
      svc1.recordContribution(userA.userId, goalId, {
        id: idC,
        amountPaise: 20_000n,
        contributionDate: '2026-12-01',
        notes: 'Conflict race',
        idempotencyKey: 'conc-key-conflict',
      }),
      svc1.recordContribution(userA.userId, goalId, {
        id: uuidv7(),
        amountPaise: 99_000n,
        contributionDate: '2026-12-01',
        notes: 'Conflict race',
        idempotencyKey: 'conc-key-conflict',
      }),
    ]);
    assert.equal(validRes.status, 'fulfilled');
    if (validRes.status === 'fulfilled') {
      assert.equal(validRes.value.replayed, false);
    }
    assert.equal(conflictErr.status, 'rejected');
    if (conflictErr.status === 'rejected') {
      assert.ok(conflictErr.reason instanceof GoalConflictError);
    }
    assert.equal(mock1.getSaved(), 160_000n);

    // 4. Leader failure does not poison concurrent retryer — second caller recovers cleanly
    const mock2 = createAsyncRpcMock();
    mock2.triggerNextFailure();
    const svc2 = new SupabaseGoalPlannerService({ env: 'test' }, mock2.client);
    const errId = uuidv7();
    const [failRes, retryRes] = await Promise.allSettled([
      svc2.recordContribution(userA.userId, goalId, {
        id: errId,
        amountPaise: 30_000n,
        contributionDate: '2026-12-01',
        notes: 'Transient error',
        idempotencyKey: 'conc-key-err',
      }),
      svc2.recordContribution(userA.userId, goalId, {
        id: errId,
        amountPaise: 30_000n,
        contributionDate: '2026-12-01',
        notes: 'Transient error',
        idempotencyKey: 'conc-key-err',
      }),
    ]);
    assert.equal(failRes.status, 'rejected');
    assert.equal(retryRes.status, 'fulfilled');
    if (retryRes.status === 'fulfilled') {
      assert.equal(retryRes.value.replayed, false);
    }
    assert.equal(mock2.getRows().length, 1);
    assert.equal(mock2.getSaved(), 130_000n);
  });
});
