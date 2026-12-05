import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { isGoalPlannerEnabledOnServer } from '../src/features/goal-planner/feature-flag.js';
import {
  createInitialGoalFormDraft,
  extractGoalOverviewMetrics,
  filterGoals,
  formatPaiseStringToINR,
  validateAndBuildCreateGoalPayload,
} from '../src/features/goal-planner/goal-planner-helpers.js';
import { GoalCard } from '../src/features/goal-planner/GoalCard.js';
import { GoalSummaryStrip } from '../src/features/goal-planner/GoalSummaryStrip.js';
import { GoalPlannerPage } from '../src/features/goal-planner/GoalPlannerPage.js';
import { BackNavigationProvider } from '../src/features/navigation/index.js';
import type {
  GoalAllocationDTO,
  GoalWithProgressDTO,
  ListGoalsResponse,
} from '../src/features/goal-planner/types.js';

const projectRoot = path.resolve(__dirname, '..');

function makeGoal(overrides: Partial<GoalWithProgressDTO> = {}): GoalWithProgressDTO {
  return {
    id: '01930000-0000-7000-8000-000000000001',
    name: 'Emergency Reserve',
    description: 'Liquid cash buffer',
    targetAmountPaise: '12000000',
    currentSavedPaise: '4000000',
    monthlyContributionPaise: '2000000',
    targetDate: '2027-06-30',
    priorityTier: 1,
    isActive: true,
    deletedAt: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    progressBps: 3333,
    progressPercent: 33.33,
    shortfallPaise: '8000000',
    status: 'on_track',
    monthsToComplete: 4,
    projectedCompletionDate: '2027-04-01',
    delayMonths: 0,
    ...overrides,
  };
}

describe('Module D Checkpoint 4B — Goal Planner Frontend UI & Flag Gating', () => {
  test('server visibility flag is disabled by default and requires explicit SPENDSENSE_ENABLE_GOAL_PLANNER=true', () => {
    assert.equal(isGoalPlannerEnabledOnServer({}), false);
    assert.equal(isGoalPlannerEnabledOnServer({ SPENDSENSE_ENABLE_GOAL_PLANNER: '' }), false);
    assert.equal(isGoalPlannerEnabledOnServer({ SPENDSENSE_ENABLE_GOAL_PLANNER: 'false' }), false);
    assert.equal(isGoalPlannerEnabledOnServer({ SPENDSENSE_ENABLE_GOAL_PLANNER: '1' }), false);
    assert.equal(isGoalPlannerEnabledOnServer({ SPENDSENSE_ENABLE_GOAL_PLANNER: 'true' }), true);
    assert.equal(isGoalPlannerEnabledOnServer({ SPENDSENSE_ENABLE_GOAL_PLANNER: ' TRUE ' }), true);

    const flagSource = fs.readFileSync(
      path.join(projectRoot, 'src/features/goal-planner/feature-flag.ts'),
      'utf8',
    );
    assert.ok(!flagSource.includes('NEXT_PUBLIC_'), 'Visibility flag must stay non-public server env');
  });

  test('shell integration gates Goal Planner and Purchase Simulator independently and preserves 5 mobile tabs', () => {
    const pageSource = fs.readFileSync(path.join(projectRoot, 'src/app/page.tsx'), 'utf8');
    const shellSource = fs.readFileSync(
      path.join(projectRoot, 'src/features/transactions/TransactionAppShell.tsx'),
      'utf8',
    );

    assert.ok(pageSource.includes('isGoalPlannerEnabledOnServer'));
    assert.ok(pageSource.includes('enableGoalPlanner={isGoalPlannerEnabledOnServer()}'));
    assert.ok(pageSource.includes('isPurchaseSimulatorEnabledOnServer'));
    assert.ok(pageSource.includes('enablePurchaseSimulator={isPurchaseSimulatorEnabledOnServer()}'));

    assert.ok(shellSource.includes('enableGoalPlanner = false'));
    assert.ok(shellSource.includes('enablePurchaseSimulator = false'));
    assert.ok(shellSource.includes('enableGoalPlanner ?'));
    assert.ok(shellSource.includes('enablePurchaseSimulator ?'));
    assert.ok(shellSource.includes('<GoalPlannerPage'));
    assert.ok(shellSource.includes('<PurchaseSimulatorPage'));
    assert.ok(shellSource.includes('<FeatureComingSoon'));

    const navMatch = shellSource.match(/<nav[\s\S]*?<\/nav>/);
    assert.ok(navMatch);
    const navContent = navMatch[0];
    assert.ok(navContent.includes('Home'));
    assert.ok(navContent.includes('Ledger'));
    assert.ok(navContent.includes('Add transaction'));
    assert.ok(navContent.includes('People'));
    assert.ok(navContent.includes('More'));
    assert.ok(!navContent.includes('Goals'), 'Do not add an extra mobile bottom nav destination');
  });

  test('extractGoalOverviewMetrics and filterGoals use backend fields accurately without duplicating domain math', () => {
    const goals: GoalWithProgressDTO[] = [
      makeGoal({ id: 'g1', name: 'Emergency Reserve', status: 'on_track', currentSavedPaise: '500000', targetAmountPaise: '1000000' }),
      makeGoal({ id: 'g2', name: 'Japan Trip', description: 'Autumn holiday', status: 'delayed', currentSavedPaise: '200000', targetAmountPaise: '1000000' }),
      makeGoal({ id: 'g3', name: 'Laptop', status: 'completed', currentSavedPaise: '1500000', targetAmountPaise: '1500000', shortfallPaise: '0' }),
      makeGoal({ id: 'g4', name: 'Old Car', status: 'inactive', isActive: false, deletedAt: '2026-11-30T00:00:00Z', currentSavedPaise: '999999', targetAmountPaise: '999999' }),
    ];

    const listResp: ListGoalsResponse = {
      goals,
      allocations: [],
      commitments: {
        cycleStart: '2026-12-01',
        cycleEnd: '2026-12-31',
        totalMonthlyContributionPaise: '400000',
        totalShortfallPaise: '1300000',
        paidThisCyclePaise: '100000',
        remainingUnpaidPaise: '300000',
        goals: [],
      },
      summary: {
        totalAllocatedPaise: '300000',
        totalUnfundedPaise: '100000',
        availableMonthlySavingsPaise: '300000',
        asOfDate: '2026-12-01',
      },
    };

    const metrics = extractGoalOverviewMetrics(listResp);
    assert.equal(metrics.totalSavedPaise, '2200000'); // excludes soft-deleted g4
    assert.equal(metrics.totalTargetPaise, '3500000');
    assert.equal(metrics.activeCount, 3);
    assert.equal(metrics.nonDeletedCount, 3);

    assert.equal(filterGoals(goals, { searchQuery: '', statusFilter: 'all' }).length, 4);
    assert.deepEqual(
      filterGoals(goals, { searchQuery: 'holiday', statusFilter: 'all' }).map((g) => g.id),
      ['g2'],
    );
    assert.deepEqual(
      filterGoals(goals, { searchQuery: '', statusFilter: 'delayed' }).map((g) => g.id),
      ['g2'],
    );
    assert.equal(filterGoals(goals, { searchQuery: 'Japan', statusFilter: 'completed' }).length, 0);
    assert.equal(formatPaiseStringToINR('123456789'), '₹12,34,567.89');
  });

  test('validateAndBuildCreateGoalPayload enforces validation rules, exact INR-to-paise BigInt math, opening balance, and retry ID stability', () => {
    const draftIds = {
      goalId: '01930000-0000-7000-8000-000000000010',
      initialContributionId: '01930000-0000-7000-8000-000000000011',
    };

    // Valid goal with decimal INR entries and atomic opening balance
    const draft = createInitialGoalFormDraft();
    draft.name = '  Home Down Payment  ';
    draft.description = 'HDFC savings corpus';
    draft.targetAmountInr = '250000.5';
    draft.monthlyContributionInr = '15000.25';
    draft.targetDate = '2028-06-30';
    draft.priorityTier = 1;
    draft.isActive = true;
    draft.includeOpeningBalance = true;
    draft.initialSavedInr = '50000.75';
    draft.initialContributionDate = '2026-12-01';
    draft.initialNotes = 'Initial transfer from bonus';

    const res1 = validateAndBuildCreateGoalPayload(draft, draftIds);
    assert.equal(res1.ok, true);
    if (!res1.ok) throw new Error('Expected valid payload');
    assert.equal(res1.payload.id, draftIds.goalId);
    assert.equal(res1.payload.name, 'Home Down Payment');
    assert.equal(res1.payload.targetAmountPaise, '25000050');
    assert.equal(res1.payload.monthlyContributionPaise, '1500025');
    assert.equal(res1.payload.initialSavedPaise, '5000075');
    assert.equal(res1.payload.initialContributionId, draftIds.initialContributionId);
    assert.equal(res1.payload.initialContributionDate, '2026-12-01');
    assert.equal(res1.payload.initialNotes, 'Initial transfer from bonus');

    // Retry reuses the same deterministic UUIDv7 IDs to avoid duplicate goals
    const resRetry = validateAndBuildCreateGoalPayload(draft, draftIds);
    assert.equal(resRetry.ok, true);
    if (resRetry.ok) {
      assert.equal(resRetry.payload.id, res1.payload.id);
      assert.equal(resRetry.payload.initialContributionId, res1.payload.initialContributionId);
    }

    // Invalid cases rejected cleanly
    const badName = validateAndBuildCreateGoalPayload({ ...draft, name: '   ' }, draftIds);
    assert.equal(badName.ok, false);

    const badTargetZero = validateAndBuildCreateGoalPayload({ ...draft, targetAmountInr: '0.00' }, draftIds);
    assert.equal(badTargetZero.ok, false);

    const badDate = validateAndBuildCreateGoalPayload({ ...draft, targetDate: '2027-02-30' }, draftIds);
    assert.equal(badDate.ok, false);

    const pausedWithOpening = validateAndBuildCreateGoalPayload(
      { ...draft, isActive: false },
      draftIds,
    );
    assert.equal(pausedWithOpening.ok, false);

    const noOpening = validateAndBuildCreateGoalPayload(
      { ...createInitialGoalFormDraft(), name: 'Simple Goal', targetAmountInr: '1000', targetDate: '2027-05-01' },
      draftIds,
    );
    assert.equal(noOpening.ok, true);
    if (noOpening.ok) {
      assert.equal(noOpening.payload.monthlyContributionPaise, '0');
      assert.equal(noOpening.payload.initialSavedPaise, undefined);
    }
  });

  test('renders GoalSummaryStrip, GoalCard, and GoalPlannerPage loading state with accessible attributes', () => {
    const goalDelayed = makeGoal({
      id: 'g-delay',
      name: 'Europe Trip',
      status: 'delayed',
      priorityTier: 2,
      delayMonths: 3,
      projectedCompletionDate: '2027-09-30',
      progressPercent: 40,
      shortfallPaise: '6000000',
    });
    const alloc: GoalAllocationDTO = {
      goalId: 'g-delay',
      allocatedPaise: '1000000',
      desiredPaise: '2000000',
      fundingStatus: 'partially_funded',
    };
    const cardHtml = renderToStaticMarkup(
      React.createElement(GoalCard, { goal: goalDelayed, allocation: alloc }),
    );
    assert.ok(cardHtml.includes('Europe Trip'));
    assert.ok(cardHtml.includes('P2 Medium'));
    assert.ok(cardHtml.includes('Delayed'));
    assert.ok(cardHtml.includes('Partial Pool'));
    assert.ok(cardHtml.includes('role="progressbar"'));
    assert.ok(cardHtml.includes('aria-valuenow="40"'));
    assert.ok(cardHtml.includes('+3 mo behind target'));

    const summaryHtml = renderToStaticMarkup(
      React.createElement(GoalSummaryStrip, {
        data: {
          goals: [goalDelayed],
          allocations: [alloc],
          commitments: {
            cycleStart: '2026-12-01',
            cycleEnd: '2026-12-31',
            totalMonthlyContributionPaise: '2000000',
            totalShortfallPaise: '6000000',
            paidThisCyclePaise: '500000',
            remainingUnpaidPaise: '1500000',
            goals: [],
          },
          summary: {
            totalAllocatedPaise: '1000000',
            totalUnfundedPaise: '1000000',
            availableMonthlySavingsPaise: '1000000',
            asOfDate: '2026-12-01',
          },
        },
        onApplyPoolOverride: () => {},
      }),
    );
    assert.ok(summaryHtml.includes('Saved vs Target'));
    assert.ok(summaryHtml.includes("This Month&#x27;s Cycle") || summaryHtml.includes("This Month's Cycle"));
    assert.ok(summaryHtml.includes('Monthly Pool Allocation'));
    assert.ok(summaryHtml.includes('₹60,000.00'));

    const pageLoadingHtml = renderToStaticMarkup(
      React.createElement(
        BackNavigationProvider,
        null,
        React.createElement(GoalPlannerPage, { onBackToDashboard: () => {} }),
      ),
    );
    assert.ok(pageLoadingHtml.includes('Financial Goals'));
    assert.ok(pageLoadingHtml.includes('+ New Goal'));
    assert.ok(pageLoadingHtml.includes('aria-busy="true"'));
  });

  test('frontend Goal Planner contains zero backend domain logic or detail/contribution/simulator UI shortcuts', () => {
    const dir = path.join(projectRoot, 'src/features/goal-planner');
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'));

    for (const file of files) {
      const content = fs.readFileSync(path.join(dir, file), 'utf8');
      assert.ok(
        !content.includes('@spendsense/financial-modules'),
        `${file} must not duplicate/import financial-modules calculations`,
      );
      assert.ok(
        !content.includes('runPriorityWaterfall') && !content.includes('computeGoalProgress'),
        `${file} must rely on backend DTO projections`,
      );
      if (file === 'GoalCard.tsx' || file === 'GoalPlannerPage.tsx') {
        assert.ok(!content.includes('softDeleteGoal'), `${file} must defer delete UI to 4C`);
        assert.ok(!content.includes('recordGoalContribution'), `${file} must defer contribution UI to 4C`);
        assert.ok(!content.includes('simulatePurchase'), `${file} must defer simulator UI to 4D`);
      }
    }
  });
});
