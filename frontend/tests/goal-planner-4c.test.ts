import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ContributionForm,
  createContributionAttemptTokens,
} from '../src/features/goal-planner/ContributionForm.js';
import { ContributionHistory } from '../src/features/goal-planner/ContributionHistory.js';
import { GoalEditForm } from '../src/features/goal-planner/GoalEditForm.js';
import { GoalLifecycleActions } from '../src/features/goal-planner/GoalLifecycleActions.js';
import {
  createGoalEditDraft,
  createInitialContributionDraft,
  sortContributionsDeterministic,
  validateAndBuildContributionPayload,
  validateAndBuildUpdateGoalPayload,
} from '../src/features/goal-planner/goal-planner-helpers.js';
import {
  recordGoalContribution,
  softDeleteGoal,
  updateGoal,
} from '../src/lib/api-client/index.js';
import { BackNavigationProvider } from '../src/features/navigation/index.js';
import type {
  GoalContributionDTO,
  GoalWithProgressDTO,
} from '../src/features/goal-planner/types.js';

const projectRoot = path.resolve(__dirname, '..');

function makeGoal(overrides: Partial<GoalWithProgressDTO> = {}): GoalWithProgressDTO {
  return {
    id: '01930000-0000-7000-8000-000000000101',
    name: 'Emergency Reserve',
    description: '6-month household buffer',
    targetAmountPaise: '12000000',
    currentSavedPaise: '3000000',
    monthlyContributionPaise: '1500000',
    targetDate: '2027-06-30',
    priorityTier: 1,
    isActive: true,
    deletedAt: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    progressBps: 2500,
    progressPercent: 25,
    shortfallPaise: '9000000',
    status: 'on_track',
    monthsToComplete: 6,
    projectedCompletionDate: '2027-06-01',
    delayMonths: 0,
    ...overrides,
  };
}

describe('Module D Checkpoint 4C — Detail, Editing, Lifecycle & Contributions', () => {
  test('ContributionHistory renders loading, error with Retry, empty state, and deterministic ordered records', () => {
    const loadingHtml = renderToStaticMarkup(
      React.createElement(ContributionHistory, {
        contributions: [],
        isLoading: true,
        errorMessage: null,
        onRetry: () => {},
      }),
    );
    assert.ok(loadingHtml.includes('aria-busy="true"'));

    const errHtml = renderToStaticMarkup(
      React.createElement(ContributionHistory, {
        contributions: [],
        isLoading: false,
        errorMessage: 'Network timeout while loading ledger',
        onRetry: () => {},
      }),
    );
    assert.ok(errHtml.includes('Could not load contributions'));
    assert.ok(errHtml.includes('Retry'));

    const emptyHtml = renderToStaticMarkup(
      React.createElement(ContributionHistory, {
        contributions: [],
        isLoading: false,
        errorMessage: null,
        onRetry: () => {},
      }),
    );
    assert.ok(emptyHtml.includes('No contributions recorded yet'));

    const cOld: GoalContributionDTO = {
      id: '01930000-0000-7000-8000-000000000001',
      goalId: 'g1',
      amountPaise: '500000',
      contributionDate: '2026-11-10',
      notes: 'Nov saving',
      idempotencyKey: null,
      createdAt: '2026-11-10T10:00:00.000Z',
    };
    const cTieLow: GoalContributionDTO = {
      id: '01930000-0000-7000-8000-000000000002',
      goalId: 'g1',
      amountPaise: '250050',
      contributionDate: '2026-12-01',
      notes: 'First dec entry',
      idempotencyKey: 'k1',
      createdAt: '2026-12-01T10:00:00.000Z',
    };
    const cTieHigh: GoalContributionDTO = {
      id: '01930000-0000-7000-8000-000000000003',
      goalId: 'g1',
      amountPaise: '750000',
      contributionDate: '2026-12-01',
      notes: 'Second dec entry',
      idempotencyKey: 'k2',
      createdAt: '2026-12-01T10:00:00.000Z',
    };

    const sorted = sortContributionsDeterministic([cOld, cTieLow, cTieHigh]);
    assert.deepEqual(
      sorted.map((c) => c.id),
      [cTieHigh.id, cTieLow.id, cOld.id],
    );

    const listHtml = renderToStaticMarkup(
      React.createElement(ContributionHistory, {
        contributions: [cOld, cTieLow, cTieHigh],
        isLoading: false,
        errorMessage: null,
        onRetry: () => {},
      }),
    );
    assert.ok(listHtml.includes('+₹7,500.00'));
    assert.ok(listHtml.includes('+₹2,500.50'));
    assert.ok(listHtml.includes('3 entries'));
    assert.ok(listHtml.indexOf('Second dec entry') < listHtml.indexOf('First dec entry'));
  });

  test('Goal edit validation converts INR accurately, diffs PATCH payload, and never emits protected fields', () => {
    const original = makeGoal();
    const draft = createGoalEditDraft(original);
    assert.equal(draft.targetAmountInr, '120000.00');
    assert.equal(draft.monthlyContributionInr, '15000.00');

    // Unchanged draft rejected cleanly without firing empty PATCH
    const unchanged = validateAndBuildUpdateGoalPayload(draft, original);
    assert.equal(unchanged.ok, false);

    // Invalid inputs rejected
    assert.equal(
      validateAndBuildUpdateGoalPayload({ ...draft, name: '   ' }, original).ok,
      false,
    );
    assert.equal(
      validateAndBuildUpdateGoalPayload({ ...draft, targetAmountInr: '0' }, original).ok,
      false,
    );
    assert.equal(
      validateAndBuildUpdateGoalPayload({ ...draft, targetDate: '2027-02-31' }, original).ok,
      false,
    );

    // Valid diff update
    const updatedRes = validateAndBuildUpdateGoalPayload(
      {
        ...draft,
        name: 'Updated Emergency Reserve',
        targetAmountInr: '150000.75',
        monthlyContributionInr: '0',
        priorityTier: 2,
      },
      original,
    );
    assert.equal(updatedRes.ok, true);
    if (!updatedRes.ok) throw new Error('Expected valid edit payload');

    assert.deepEqual(updatedRes.payload, {
      name: 'Updated Emergency Reserve',
      targetAmountPaise: '15000075',
      monthlyContributionPaise: '0',
      priorityTier: 2,
    });

    // Protected fields must never exist on payload
    const rawKeys = Object.keys(updatedRes.payload);
    for (const protectedKey of [
      'id',
      'user_id',
      'userId',
      'currentSavedPaise',
      'current_saved_paise',
      'deletedAt',
      'createdAt',
      'updatedAt',
    ]) {
      assert.ok(!rawKeys.includes(protectedKey), `Protected key ${protectedKey} leaked`);
    }

    const editHtml = renderToStaticMarkup(
      React.createElement(GoalEditForm, {
        goal: original,
        onCancel: () => {},
        onSaved: () => {},
      }),
    );
    assert.ok(editHtml.includes('Current Saved Balance (Read-Only)'));
    assert.ok(editHtml.includes('₹30,000.00'));
    assert.ok(editHtml.includes('Save Changes'));
  });

  test('validateAndBuildContributionPayload enforces positive amounts, exact paise, and stable/new idempotency tokens', () => {
    const tokens1 = createContributionAttemptTokens();
    const tokens2 = createContributionAttemptTokens();
    assert.notEqual(tokens1.contributionId, tokens2.contributionId);
    assert.notEqual(tokens1.idempotencyKey, tokens2.idempotencyKey);

    const draft = createInitialContributionDraft();
    // Reject zero/negative/malformed
    assert.equal(
      validateAndBuildContributionPayload({ ...draft, amountInr: '0' }, tokens1).ok,
      false,
    );
    assert.equal(
      validateAndBuildContributionPayload({ ...draft, amountInr: '-100' }, tokens1).ok,
      false,
    );
    assert.equal(
      validateAndBuildContributionPayload({ ...draft, amountInr: '10.999' }, tokens1).ok,
      false,
    );
    assert.equal(
      validateAndBuildContributionPayload(
        { ...draft, amountInr: '500', contributionDate: '2027-02-30' },
        tokens1,
      ).ok,
      false,
    );

    const ok1 = validateAndBuildContributionPayload(
      { amountInr: '2500.50', contributionDate: '2026-12-01', notes: '  Bonus deposit  ' },
      tokens1,
    );
    assert.equal(ok1.ok, true);
    if (!ok1.ok) throw new Error('Expected valid contribution payload');
    assert.equal(ok1.payload.amountPaise, '250050');
    assert.equal(ok1.payload.notes, 'Bonus deposit');
    assert.equal(ok1.payload.id, tokens1.contributionId);
    assert.equal(ok1.idempotencyKey, tokens1.idempotencyKey);

    // Retry with same logical tokens retains identical id + idempotencyKey
    const retry = validateAndBuildContributionPayload(
      { amountInr: '2500.50', contributionDate: '2026-12-01', notes: 'Bonus deposit' },
      tokens1,
    );
    assert.equal(retry.ok, true);
    if (retry.ok) {
      assert.equal(retry.idempotencyKey, ok1.idempotencyKey);
      assert.equal(retry.payload.id, ok1.payload.id);
    }

    const pausedGoal = makeGoal({ isActive: false, status: 'inactive' });
    const pausedFormHtml = renderToStaticMarkup(
      React.createElement(ContributionForm, {
        goal: pausedGoal,
        onCancel: () => {},
        onSuccess: () => {},
      }),
    );
    assert.ok(pausedFormHtml.includes('Contributions paused'));
    assert.ok(pausedFormHtml.includes('does not debit your Cash/Online balances'));
  });

  test('PATCH, DELETE, and POST contributions API client calls hit BFF URLs, retain retry key, and handle failures', async () => {
    const originalFetch = globalThis.fetch;
    const calls: Array<{ url: string; method: string; headers: Record<string, string>; body?: string }> = [];

    try {
      let attempt = 0;
      globalThis.fetch = async (url: RequestInfo | URL, init?: RequestInit) => {
        const entry = {
          url: url.toString(),
          method: init?.method || 'GET',
          headers: (init?.headers ?? {}) as Record<string, string>,
          body: typeof init?.body === 'string' ? init.body : undefined,
        };
        calls.push(entry);

        if (entry.url.endsWith('/contributions')) {
          attempt += 1;
          if (attempt === 1) {
            return new Response(
              JSON.stringify({ statusCode: 502, error: 'Bad Gateway', message: 'Temporary outage' }),
              { status: 502, headers: { 'Content-Type': 'application/json' } },
            );
          }
          return new Response(
            JSON.stringify({
              replayed: true,
              contribution: { id: 'c1', amountPaise: '250050' },
              goal: makeGoal({ currentSavedPaise: '3250050' }),
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }

        if (entry.method === 'PATCH') {
          return new Response(
            JSON.stringify({ goal: makeGoal({ isActive: false, status: 'inactive' }) }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }

        if (entry.method === 'DELETE') {
          return new Response(
            JSON.stringify({ deleted: true, id: 'g1', deletedAt: '2026-12-01T12:00:00Z' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }

        throw new Error(`Unexpected call: ${entry.method} ${entry.url}`);
      };

      // Pause / reactivate via PATCH
      const patchRes = await updateGoal('g1', { isActive: false });
      assert.equal(patchRes.goal.isActive, false);
      assert.equal(calls[0]!.url, '/api/backend/planning/goals/g1');
      assert.equal(calls[0]!.method, 'PATCH');

      // Soft delete via DELETE
      const delRes = await softDeleteGoal('g1');
      assert.equal(delRes.deleted, true);
      assert.equal(calls[1]!.url, '/api/backend/planning/goals/g1');
      assert.equal(calls[1]!.method, 'DELETE');

      // Contribution retry keeps identical Idempotency-Key across transient 502 -> 200 replay
      const tokens = createContributionAttemptTokens();
      const built = validateAndBuildContributionPayload(
        { amountInr: '2500.50', contributionDate: '2026-12-01', notes: 'Dec' },
        tokens,
      );
      if (!built.ok) throw new Error('Expected built payload');

      await assert.rejects(() =>
        recordGoalContribution('g1', built.payload, { idempotencyKey: built.idempotencyKey }),
      );
      const replayRes = await recordGoalContribution('g1', built.payload, {
        idempotencyKey: built.idempotencyKey,
      });
      assert.equal(replayRes.replayed, true);
      assert.equal(calls[2]!.headers['Idempotency-Key'], tokens.idempotencyKey);
      assert.equal(calls[3]!.headers['Idempotency-Key'], tokens.idempotencyKey);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('renders GoalLifecycleActions cleanly and enforces zero offline queue, direct Fastify calls, or simulator leakage', () => {
    const activeHtml = renderToStaticMarkup(
      React.createElement(
        BackNavigationProvider,
        null,
        React.createElement(GoalLifecycleActions, {
          goal: makeGoal({ isActive: true }),
          onStatusChanged: () => {},
          onDeleted: () => {},
        }),
      ),
    );
    assert.ok(activeHtml.includes('Pause Goal'));
    assert.ok(activeHtml.includes('Delete Goal'));

    const pausedHtml = renderToStaticMarkup(
      React.createElement(
        BackNavigationProvider,
        null,
        React.createElement(GoalLifecycleActions, {
          goal: makeGoal({ isActive: false, status: 'inactive' }),
          onStatusChanged: () => {},
          onDeleted: () => {},
        }),
      ),
    );
    assert.ok(pausedHtml.includes('Reactivate Goal'));

    const deletedHtml = renderToStaticMarkup(
      React.createElement(
        BackNavigationProvider,
        null,
        React.createElement(GoalLifecycleActions, {
          goal: makeGoal({ deletedAt: '2026-12-01T00:00:00Z', status: 'inactive' }),
          onStatusChanged: () => {},
          onDeleted: () => {},
        }),
      ),
    );
    assert.equal(deletedHtml, '');

    // Architectural invariants across all goal-planner files
    const dir = path.join(projectRoot, 'src/features/goal-planner');
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'));
    for (const file of files) {
      const content = fs.readFileSync(path.join(dir, file), 'utf8');
      assert.ok(!content.includes('offline-db'), `${file} must not queue goal mutations offline`);
      assert.ok(!content.includes('PendingMutation'), `${file} must not touch PendingMutation`);
      assert.ok(!content.includes('/api/v1/'), `${file} must route through BFF, not Fastify directly`);
      assert.ok(!content.includes('simulatePurchase'), `${file} must defer simulator UI to 4D`);
    }
  });
});
