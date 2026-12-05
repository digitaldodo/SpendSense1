import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Paise } from '../../../shared/contracts.js';
import { Service } from '../application/service.js';
import {
  GoalPlannerProvider,
  GoalCommitmentDomainProvider,
  evaluateGoalPlannerFromPaise,
} from '../adapters/provider.js';
import {
  MAX_PROJECTED_MONTHS,
  MAX_SAFE_PAISE,
  addCalendarMonthsIST,
  bigIntToPaise,
  bigIntToSafeMonths,
  bigIntToSignedPaise,
  calendarMonthsDiff,
  ceilDiv,
  computeGoalCommitment,
  computeGoalProgress,
  getISTMonthBoundaries,
  paiseToBigInt,
  runPriorityWaterfall,
  signedPaiseToBigInt,
} from '../domain/calculations.js';
import type { GoalInput } from '../contracts/types.js';

function makeGoal(overrides: Partial<GoalInput> = {}): GoalInput {
  return {
    id: '01930000-0000-7000-8000-000000000001',
    name: 'Test Goal',
    description: null,
    targetAmountPaise: 1_000_000n, // ₹10,000
    currentSavedPaise: 0n,
    monthlyContributionPaise: 200_000n, // ₹2,000
    targetDate: '2027-06-30',
    priorityTier: 1,
    isActive: true,
    deletedAt: null,
    createdAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

describe('goal-planner scaffold', () => {
  it('stays unavailable until its owner enables the module and configures a provider', async () => {
    assert.deepEqual(await new Service().evaluate({} as never), {
      status: 'unavailable',
      reason: 'feature_disabled',
    });
  });

  it('keeps feature_disabled gate even when a real GoalPlannerProvider is supplied', async () => {
    const svc = new Service(new GoalPlannerProvider());
    assert.deepEqual(
      await svc.evaluate({
        goals: [makeGoal()],
        availableMonthlySavingsPaise: 500_000n,
        asOfDate: '2026-11-30',
      }),
      { status: 'unavailable', reason: 'feature_disabled' },
    );
  });
});

describe('goal-planner arithmetic & monetary boundaries', () => {
  it('computes integer ceilDiv accurately without floating point', () => {
    assert.equal(ceilDiv(0n, 3n), 0n);
    assert.equal(ceilDiv(1n, 3n), 1n);
    assert.equal(ceilDiv(5n, 3n), 2n);
    assert.equal(ceilDiv(6n, 3n), 2n);
    assert.equal(ceilDiv(7n, 3n), 3n);
    assert.throws(() => ceilDiv(10n, 0n), RangeError);
  });

  it('enforces safe integer bounds on Paise conversion and rejects unsafe conversions', () => {
    assert.equal(bigIntToPaise(0n), 0 as Paise);
    assert.equal(bigIntToPaise(MAX_SAFE_PAISE), Number(MAX_SAFE_PAISE) as Paise);
    assert.equal(paiseToBigInt(Number(MAX_SAFE_PAISE) as Paise), MAX_SAFE_PAISE);

    assert.throws(() => bigIntToPaise(MAX_SAFE_PAISE + 1n), RangeError);
    assert.throws(() => bigIntToPaise(-1n), RangeError);
    assert.throws(() => bigIntToSignedPaise(MAX_SAFE_PAISE + 1n), RangeError);
    assert.throws(() => bigIntToSignedPaise(-MAX_SAFE_PAISE - 1n), RangeError);
    assert.equal(bigIntToSignedPaise(-500n), -500 as Paise);
    assert.equal(signedPaiseToBigInt(-500 as Paise), -500n);

    // Rejects floats, NaN, Infinity, negative on non-negative boundary, and unsafe ints
    assert.throws(() => paiseToBigInt(100.5), RangeError);
    assert.throws(() => paiseToBigInt(Number.NaN), RangeError);
    assert.throws(() => paiseToBigInt(Number.POSITIVE_INFINITY), RangeError);
    assert.throws(() => paiseToBigInt(-1), RangeError);
    assert.throws(() => paiseToBigInt(Number.MAX_SAFE_INTEGER + 1), RangeError);
    assert.throws(() => signedPaiseToBigInt(Number.MAX_SAFE_INTEGER + 1), RangeError);
  });

  it('preserves full precision in internal bigint math even beyond MAX_SAFE_INTEGER', () => {
    const hugeTarget = MAX_SAFE_PAISE * 10n;
    const hugeMonthly = MAX_SAFE_PAISE * 2n;
    const g = makeGoal({
      targetAmountPaise: hugeTarget,
      currentSavedPaise: 0n,
      monthlyContributionPaise: hugeMonthly,
      targetDate: '2027-06-30',
    });
    const res = computeGoalProgress(g, '2026-11-30');
    assert.equal(res.shortfallPaise, hugeTarget);
    assert.equal(res.monthsToComplete, 5);
    assert.equal(res.progressBps, 0);
  });

  it('validates bigint-to-number month counts and marks oversized horizons unattainable (Fix G2)', () => {
    assert.equal(bigIntToSafeMonths(0n), 0);
    assert.equal(bigIntToSafeMonths(MAX_PROJECTED_MONTHS), 12_000);
    assert.equal(bigIntToSafeMonths(MAX_SAFE_PAISE), Number(MAX_SAFE_PAISE));
    assert.throws(() => bigIntToSafeMonths(-1n), RangeError);
    assert.throws(() => bigIntToSafeMonths(MAX_SAFE_PAISE + 1n), RangeError);

    // Horizon exceeding MAX_PROJECTED_MONTHS (e.g. > 12,000 months) is handled explicitly as unattainable
    const centuries = makeGoal({
      targetAmountPaise: 1_000_000n,
      currentSavedPaise: 0n,
      monthlyContributionPaise: 1n, // needs 1,000,000 months > MAX_PROJECTED_MONTHS
    });
    const res = computeGoalProgress(centuries, '2026-11-30');
    assert.equal(res.status, 'unattainable');
    assert.equal(res.monthsToComplete, null);
    assert.equal(res.projectedCompletionDate, null);
    assert.equal(res.delayMonths, null);

    // Huge bigint exceeding MAX_SAFE_INTEGER with 1n/month never attempts unsafe Number() cast
    const unsafeMonthsGoal = makeGoal({
      targetAmountPaise: MAX_SAFE_PAISE + 500n,
      currentSavedPaise: 0n,
      monthlyContributionPaise: 1n,
    });
    const resUnsafe = computeGoalProgress(unsafeMonthsGoal, '2026-11-30');
    assert.equal(resUnsafe.status, 'unattainable');
    assert.equal(resUnsafe.monthsToComplete, null);

    // addCalendarMonthsIST rejects out-of-range months and year > 9999
    assert.throws(() => addCalendarMonthsIST('2026-01-31', 12_001), RangeError);
    assert.throws(() => addCalendarMonthsIST('9990-01-31', 200), RangeError);
  });
});

describe('goal-planner calendar & progress calculations', () => {
  it('handles end-of-month clamping including non-leap and leap years in IST', () => {
    assert.equal(addCalendarMonthsIST('2026-01-31', 1), '2026-02-28');
    assert.equal(addCalendarMonthsIST('2024-01-31', 1), '2024-02-29'); // leap year
    assert.equal(addCalendarMonthsIST('2026-03-31', 1), '2026-04-30');
    assert.equal(addCalendarMonthsIST('2026-11-30', 14), '2028-01-30');
    assert.throws(() => addCalendarMonthsIST('2026-02-30', 1), RangeError);
  });

  it('computes IST month boundaries cleanly', () => {
    assert.deepEqual(getISTMonthBoundaries('2026-02-14'), {
      cycleStart: '2026-02-01',
      cycleEnd: '2026-02-28',
    });
    assert.deepEqual(getISTMonthBoundaries('2024-02-29'), {
      cycleStart: '2024-02-01',
      cycleEnd: '2024-02-29',
    });
    assert.equal(calendarMonthsDiff('2026-11-30', '2027-02-28'), 3);
    assert.equal(calendarMonthsDiff('2026-11-30', '2026-09-30'), -2);
  });

  it('computes zero-savings goal progress, shortfall, and on-track completion', () => {
    const g = makeGoal({
      targetAmountPaise: 1_000_000n,
      currentSavedPaise: 0n,
      monthlyContributionPaise: 250_000n,
      targetDate: '2027-05-31', // 6 months from 2026-11-30
    });
    const progress = computeGoalProgress(g, '2026-11-30');
    assert.equal(progress.progressBps, 0);
    assert.equal(progress.progressPercent, 0);
    assert.equal(progress.shortfallPaise, 1_000_000n);
    assert.equal(progress.status, 'on_track');
    assert.equal(progress.monthsToComplete, 4);
    assert.equal(progress.projectedCompletionDate, '2027-03-30');
    assert.equal(progress.delayMonths, 0);
  });

  it('handles delayed goals and goals whose target date is already in the past', () => {
    const delayed = makeGoal({
      targetAmountPaise: 1_200_000n,
      currentSavedPaise: 0n,
      monthlyContributionPaise: 200_000n, // needs 6 months
      targetDate: '2027-02-28', // 3 months from 2026-11-30
    });
    const res1 = computeGoalProgress(delayed, '2026-11-30');
    assert.equal(res1.status, 'delayed');
    assert.equal(res1.monthsToComplete, 6);
    assert.equal(res1.delayMonths, 3);

    const pastTarget = makeGoal({
      targetAmountPaise: 800_000n,
      currentSavedPaise: 0n,
      monthlyContributionPaise: 200_000n, // needs 4 months
      targetDate: '2026-09-30', // 2 months in past from 2026-11-30
    });
    const res2 = computeGoalProgress(pastTarget, '2026-11-30');
    assert.equal(res2.status, 'delayed');
    assert.equal(res2.monthsToComplete, 4);
    assert.equal(res2.delayMonths, 6);
  });

  it('handles completed and overfunded goals cleanly', () => {
    const completed = makeGoal({
      targetAmountPaise: 500_000n,
      currentSavedPaise: 500_000n,
      monthlyContributionPaise: 0n,
    });
    const cRes = computeGoalProgress(completed, '2026-11-30');
    assert.equal(cRes.status, 'completed');
    assert.equal(cRes.shortfallPaise, 0n);
    assert.equal(cRes.progressBps, 10000);
    assert.equal(cRes.progressPercent, 100);
    assert.equal(cRes.monthsToComplete, 0);
    assert.equal(cRes.delayMonths, 0);

    const overfunded = makeGoal({
      targetAmountPaise: 500_000n,
      currentSavedPaise: 750_000n,
      monthlyContributionPaise: 100_000n,
    });
    const oRes = computeGoalProgress(overfunded, '2026-11-30');
    assert.equal(oRes.status, 'completed');
    assert.equal(oRes.shortfallPaise, 0n);
    assert.equal(oRes.progressBps, 10000);
    assert.equal(oRes.progressPercent, 100);
  });

  it('marks incomplete goals with zero contribution as unattainable without Infinity or NaN', () => {
    const g = makeGoal({
      targetAmountPaise: 1_000_000n,
      currentSavedPaise: 333_300n,
      monthlyContributionPaise: 0n,
    });
    const res = computeGoalProgress(g, '2026-11-30');
    assert.equal(res.status, 'unattainable');
    assert.equal(res.progressBps, 3333);
    assert.equal(res.progressPercent, 33.33);
    assert.equal(res.shortfallPaise, 666_700n);
    assert.equal(res.monthsToComplete, null);
    assert.equal(res.projectedCompletionDate, null);
    assert.equal(res.delayMonths, null);
  });

  it('marks paused or soft-deleted goals as inactive', () => {
    const paused = makeGoal({ isActive: false, currentSavedPaise: 250_000n });
    const deleted = makeGoal({ deletedAt: '2026-11-01T10:00:00Z' });

    const pRes = computeGoalProgress(paused, '2026-11-30');
    assert.equal(pRes.status, 'inactive');
    assert.equal(pRes.progressBps, 2500);
    assert.equal(pRes.monthsToComplete, null);

    const dRes = computeGoalProgress(deleted, '2026-11-30');
    assert.equal(dRes.status, 'inactive');
    assert.equal(dRes.monthsToComplete, null);
  });

  it('implements consistent calendar-month delay semantics across all target-date boundary cases (Fix G1)', () => {
    // 1. Target date in the current month (incomplete -> finishes next month -> delay 1)
    const currentMonthTarget = makeGoal({
      targetAmountPaise: 200_000n,
      currentSavedPaise: 0n,
      monthlyContributionPaise: 200_000n, // 1 month -> 2026-12-15
      targetDate: '2026-11-30',
    });
    const rCurrent = computeGoalProgress(currentMonthTarget, '2026-11-15');
    assert.equal(rCurrent.projectedCompletionDate, '2026-12-15');
    assert.equal(rCurrent.delayMonths, 1);
    assert.equal(rCurrent.status, 'delayed');

    // 2. Target date in the following month — completion in target month => delay 0 (on_track)
    const nextMonthOnTrack = makeGoal({
      targetAmountPaise: 200_000n,
      currentSavedPaise: 0n,
      monthlyContributionPaise: 200_000n, // 1 month -> 2026-12-25
      targetDate: '2026-12-05', // same target calendar month 2026-12
    });
    const rNextOnTrack = computeGoalProgress(nextMonthOnTrack, '2026-11-25');
    assert.equal(rNextOnTrack.projectedCompletionDate, '2026-12-25');
    assert.equal(rNextOnTrack.delayMonths, 0);
    assert.equal(rNextOnTrack.status, 'on_track');

    // 3. Target date in following month — completion after target month => delay >= 1
    const nextMonthDelayed = makeGoal({
      targetAmountPaise: 400_000n,
      currentSavedPaise: 0n,
      monthlyContributionPaise: 200_000n, // 2 months -> 2027-01-15
      targetDate: '2026-12-31',
    });
    const rNextDelayed = computeGoalProgress(nextMonthDelayed, '2026-11-15');
    assert.equal(rNextDelayed.projectedCompletionDate, '2027-01-15');
    assert.equal(rNextDelayed.delayMonths, 1);
    assert.equal(rNextDelayed.status, 'delayed');

    // 4. Month-end and leap-year completion in target month vs after target month
    const leapYearOnTrack = makeGoal({
      targetAmountPaise: 200_000n,
      currentSavedPaise: 0n,
      monthlyContributionPaise: 200_000n, // 1 month from Jan 31 2024 -> Feb 29 2024
      targetDate: '2024-02-29',
    });
    const rLeap = computeGoalProgress(leapYearOnTrack, '2024-01-31');
    assert.equal(rLeap.projectedCompletionDate, '2024-02-29');
    assert.equal(rLeap.delayMonths, 0);
    assert.equal(rLeap.status, 'on_track');

    const nonLeapAfterTarget = makeGoal({
      targetAmountPaise: 400_000n,
      currentSavedPaise: 0n,
      monthlyContributionPaise: 200_000n, // 2 months from Jan 31 2026 -> Mar 31 2026
      targetDate: '2026-02-28',
    });
    const rNonLeapLate = computeGoalProgress(nonLeapAfterTarget, '2026-01-31');
    assert.equal(rNonLeapLate.projectedCompletionDate, '2026-03-31');
    assert.equal(rNonLeapLate.delayMonths, 1);
    assert.equal(rNonLeapLate.status, 'delayed');

    // 5. Past target date when goal is already completed => delay 0 ('completed')
    const pastTargetCompleted = makeGoal({
      targetAmountPaise: 200_000n,
      currentSavedPaise: 200_000n,
      monthlyContributionPaise: 100_000n,
      targetDate: '2026-09-30',
    });
    const rPastDone = computeGoalProgress(pastTargetCompleted, '2026-11-30');
    assert.equal(rPastDone.status, 'completed');
    assert.equal(rPastDone.delayMonths, 0);
  });
});

describe('goal-planner priority-waterfall allocation', () => {
  it('funds P1 -> P2 -> P3 strictly and handles partial funding', () => {
    const p3 = makeGoal({ id: 'g-p3', priorityTier: 3, monthlyContributionPaise: 300_000n });
    const p1 = makeGoal({ id: 'g-p1', priorityTier: 1, monthlyContributionPaise: 400_000n });
    const p2 = makeGoal({ id: 'g-p2', priorityTier: 2, monthlyContributionPaise: 500_000n });

    // Available = ₹6,000 -> P1 gets ₹4,000 (full), P2 gets ₹2,000 (partial), P3 gets ₹0 (unfunded)
    const allocs = runPriorityWaterfall([p3, p1, p2], 600_000n, '2026-11-30');

    // Output preserves input array order: [p3, p1, p2]
    assert.deepEqual(allocs[0], {
      goalId: 'g-p3',
      allocatedPaise: 0n,
      desiredPaise: 300_000n,
      fundingStatus: 'unfunded',
    });
    assert.deepEqual(allocs[1], {
      goalId: 'g-p1',
      allocatedPaise: 400_000n,
      desiredPaise: 400_000n,
      fundingStatus: 'fully_funded',
    });
    assert.deepEqual(allocs[2], {
      goalId: 'g-p2',
      allocatedPaise: 200_000n,
      desiredPaise: 500_000n,
      fundingStatus: 'partially_funded',
    });
  });

  it('breaks ties deterministically by targetDate ASC then UUID id ASC regardless of input order', () => {
    const laterDate = makeGoal({
      id: '0001-a',
      priorityTier: 1,
      targetDate: '2027-06-01',
      monthlyContributionPaise: 300_000n,
    });
    const sameDateIdB = makeGoal({
      id: '0002-b',
      priorityTier: 1,
      targetDate: '2027-03-01',
      monthlyContributionPaise: 300_000n,
    });
    const sameDateIdA = makeGoal({
      id: '0002-a',
      priorityTier: 1,
      targetDate: '2027-03-01',
      monthlyContributionPaise: 300_000n,
    });

    // Pool of ₹4,000 -> 0002-a gets ₹3,000 (full), 0002-b gets ₹1,000 (partial), 0001-a gets ₹0
    const alloc1 = runPriorityWaterfall([laterDate, sameDateIdB, sameDateIdA], 400_000n);
    const alloc2 = runPriorityWaterfall([sameDateIdA, laterDate, sameDateIdB], 400_000n);

    const byId1 = Object.fromEntries(alloc1.map((a) => [a.goalId, a.allocatedPaise]));
    const byId2 = Object.fromEntries(alloc2.map((a) => [a.goalId, a.allocatedPaise]));

    assert.deepEqual(byId1, byId2);
    assert.equal(byId1['0002-a'], 300_000n);
    assert.equal(byId1['0002-b'], 100_000n);
    assert.equal(byId1['0001-a'], 0n);
  });

  it('handles zero available savings, completed goals, inactive goals, and shortfall caps', () => {
    const almostDone = makeGoal({
      id: 'g-almost',
      priorityTier: 1,
      targetAmountPaise: 500_000n,
      currentSavedPaise: 450_000n, // only 50_000n shortfall
      monthlyContributionPaise: 200_000n,
    });
    const completed = makeGoal({
      id: 'g-done',
      priorityTier: 1,
      targetAmountPaise: 100_000n,
      currentSavedPaise: 150_000n,
      monthlyContributionPaise: 50_000n,
    });
    const inactive = makeGoal({
      id: 'g-off',
      priorityTier: 1,
      isActive: false,
      monthlyContributionPaise: 100_000n,
    });
    const second = makeGoal({
      id: 'g-second',
      priorityTier: 2,
      monthlyContributionPaise: 200_000n,
    });

    const zeroPool = runPriorityWaterfall([almostDone, second], 0n);
    assert.equal(zeroPool[0]!.allocatedPaise, 0n);
    assert.equal(zeroPool[0]!.fundingStatus, 'unfunded');
    assert.equal(zeroPool[1]!.allocatedPaise, 0n);

    // Pool = ₹1,000 (100_000n): g-almost only wants 50_000n shortfall, g-done wants 0, g-off inactive -> g-second gets remaining 50_000n
    const allocs = runPriorityWaterfall([almostDone, completed, inactive, second], 100_000n);
    assert.deepEqual(allocs[0], {
      goalId: 'g-almost',
      allocatedPaise: 50_000n,
      desiredPaise: 50_000n,
      fundingStatus: 'fully_funded',
    });
    assert.deepEqual(allocs[1], {
      goalId: 'g-done',
      allocatedPaise: 0n,
      desiredPaise: 0n,
      fundingStatus: 'completed',
    });
    assert.deepEqual(allocs[2], {
      goalId: 'g-off',
      allocatedPaise: 0n,
      desiredPaise: 0n,
      fundingStatus: 'inactive',
    });
    assert.deepEqual(allocs[3], {
      goalId: 'g-second',
      allocatedPaise: 50_000n,
      desiredPaise: 200_000n,
      fundingStatus: 'partially_funded',
    });
  });

  it('evaluates end-to-end via GoalPlannerProvider and Paise adapter boundary', async () => {
    const paiseOut = await evaluateGoalPlannerFromPaise({
      availableMonthlySavingsPaise: 500_000 as Paise,
      asOfDate: '2026-11-30',
      goals: [
        {
          id: 'g-1',
          name: 'Emergency',
          targetAmountPaise: 1_000_000 as Paise,
          currentSavedPaise: 0 as Paise,
          monthlyContributionPaise: 300_000 as Paise,
          targetDate: '2027-06-30',
          priorityTier: 1,
          isActive: true,
          deletedAt: null,
          createdAt: '2026-01-01T00:00:00Z',
        },
        {
          id: 'g-2',
          name: 'Laptop',
          targetAmountPaise: 1_000_000 as Paise,
          currentSavedPaise: 0 as Paise,
          monthlyContributionPaise: 300_000 as Paise,
          targetDate: '2027-06-30',
          priorityTier: 2,
          isActive: true,
          deletedAt: null,
          createdAt: '2026-01-01T00:00:00Z',
        },
      ],
    });

    assert.equal(paiseOut.totalAllocatedPaise, 500_000 as Paise);
    assert.equal(paiseOut.totalUnfundedPaise, 100_000 as Paise);
    assert.equal(paiseOut.goals[0]!.monthsToComplete, 4); // 1_000_000 / 300_000 -> 4
    assert.equal(paiseOut.goals[1]!.monthsToComplete, 5); // 1_000_000 / 200_000 -> 5
  });
});

describe('goal-planner commitment cycle calculations', () => {
  it('handles empty goals cleanly', () => {
    const res = computeGoalCommitment({
      goals: [],
      contributions: [],
      cycleStart: '2026-11-01',
      cycleEnd: '2026-11-30',
    });
    assert.equal(res.totalMonthlyContributionPaise, 0n);
    assert.equal(res.paidThisCyclePaise, 0n);
    assert.equal(res.remainingUnpaidPaise, 0n);
    assert.equal(res.goals.length, 0);
  });

  it('tracks partial/full cycle payments per goal without cross-goal double-counting', () => {
    const goalA = makeGoal({
      id: 'goal-a',
      name: 'Goal A',
      targetAmountPaise: 2_000_000n,
      currentSavedPaise: 800_000n, // shortfall = 1_200_000
      monthlyContributionPaise: 500_000n,
    });
    const goalB = makeGoal({
      id: 'goal-b',
      name: 'Goal B',
      targetAmountPaise: 1_000_000n,
      currentSavedPaise: 200_000n, // shortfall = 800_000
      monthlyContributionPaise: 300_000n,
    });

    // Overpay Goal A (700_000 >= 500_000), partially pay Goal B (100_000 of 300_000)
    // Also include outside-cycle contributions that must be ignored
    const provider = new GoalCommitmentDomainProvider();
    const res = provider.evaluate({
      goals: [goalA, goalB],
      contributions: [
        { goalId: 'goal-a', amountPaise: 400_000n, contributionDate: '2026-11-01' }, // boundary inclusive
        { goalId: 'goal-a', amountPaise: 300_000n, contributionDate: '2026-11-30' }, // boundary inclusive
        { goalId: 'goal-b', amountPaise: 100_000n, contributionDate: '2026-11-15' },
        { goalId: 'goal-b', amountPaise: 200_000n, contributionDate: '2026-10-31' }, // previous cycle -> ignored
        { goalId: 'goal-b', amountPaise: 200_000n, contributionDate: '2026-12-01' }, // next cycle -> ignored
      ],
      cycleStart: '2026-11-01',
      cycleEnd: '2026-11-30',
    });

    assert.equal(res.goals.length, 2);
    // Goal A remaining must be 0n, and its ₹2,000 overpayment MUST NOT reduce Goal B's remainingUnpaid
    assert.equal(res.goals[0]!.paidThisCyclePaise, 700_000n);
    assert.equal(res.goals[0]!.remainingUnpaidPaise, 0n);
    assert.equal(res.goals[1]!.paidThisCyclePaise, 100_000n);
    assert.equal(res.goals[1]!.remainingUnpaidPaise, 200_000n);

    assert.equal(res.totalMonthlyContributionPaise, 800_000n);
    assert.equal(res.paidThisCyclePaise, 800_000n);
    assert.equal(res.remainingUnpaidPaise, 200_000n);
  });

  it('excludes completed, inactive, and deleted goals and caps commitment at remaining shortfall', () => {
    const nearComplete = makeGoal({
      id: 'near-done',
      targetAmountPaise: 1_000_000n,
      currentSavedPaise: 900_000n, // shortfall 100_000 < monthly 500_000
      monthlyContributionPaise: 500_000n,
    });
    const completed = makeGoal({
      id: 'done',
      targetAmountPaise: 500_000n,
      currentSavedPaise: 500_000n,
      monthlyContributionPaise: 200_000n,
    });
    const paused = makeGoal({ id: 'paused', isActive: false });
    const deleted = makeGoal({ id: 'deleted', deletedAt: '2026-11-10T00:00:00Z' });

    const summary = new GoalCommitmentDomainProvider().evaluatePaise({
      goals: [nearComplete, completed, paused, deleted],
      contributions: [
        { goalId: 'done', amountPaise: 200_000n, contributionDate: '2026-11-10' },
        { goalId: 'paused', amountPaise: 100_000n, contributionDate: '2026-11-10' },
      ],
      cycleStart: '2026-11-01',
      cycleEnd: '2026-11-30',
    });

    assert.equal(summary.goals.length, 1);
    assert.equal(summary.goals[0]!.id, 'near-done');
    assert.equal(summary.goals[0]!.monthlyContributionPaise, 500_000 as Paise);
    assert.equal(summary.goals[0]!.shortfallPaise, 100_000 as Paise);
    assert.equal(summary.totalMonthlyContributionPaise, 500_000 as Paise);
    assert.equal(summary.totalShortfallPaise, 100_000 as Paise);
    assert.equal(summary.remainingUnpaidPaise, 100_000 as Paise);
  });

  it('distinguishes scheduled, paid, remaining unpaid, and shortfall across all commitment states (Fix G3)', () => {
    // 1. Zero paid contributions
    const gZero = makeGoal({
      id: 'g-zero',
      targetAmountPaise: 1_000_000n,
      currentSavedPaise: 200_000n, // shortfall = 800_000
      monthlyContributionPaise: 300_000n,
    });
    // 2. Partial paid contribution
    const gPartial = makeGoal({
      id: 'g-partial',
      targetAmountPaise: 1_000_000n,
      currentSavedPaise: 300_000n, // shortfall = 700_000
      monthlyContributionPaise: 300_000n,
    });
    // 3. Paid equals monthly contribution
    const gEqual = makeGoal({
      id: 'g-equal',
      targetAmountPaise: 1_000_000n,
      currentSavedPaise: 300_000n, // shortfall = 700_000
      monthlyContributionPaise: 300_000n,
    });
    // 4. Paid exceeds monthly contribution while shortfall remains
    const gOverMonthly = makeGoal({
      id: 'g-over-monthly',
      targetAmountPaise: 1_000_000n,
      currentSavedPaise: 500_000n, // shortfall = 500_000
      monthlyContributionPaise: 300_000n,
    });
    // 5. Remaining unpaid capped at smaller remaining shortfall even when monthly - paid is larger
    const gExceedsShortfall = makeGoal({
      id: 'g-cap-shortfall',
      targetAmountPaise: 1_000_000n,
      currentSavedPaise: 900_000n, // shortfall = 100_000 (< 300_000 - 150_000)
      monthlyContributionPaise: 300_000n,
    });
    // 6. Goal becomes completed during this cycle (paid 400_000 when shortfall was 400_000)
    const gCompletedInCycle = makeGoal({
      id: 'g-now-done',
      targetAmountPaise: 1_000_000n,
      currentSavedPaise: 1_000_000n, // shortfall = 0
      monthlyContributionPaise: 300_000n,
    });

    const summary = computeGoalCommitment({
      goals: [gZero, gPartial, gEqual, gOverMonthly, gExceedsShortfall, gCompletedInCycle],
      contributions: [
        { goalId: 'g-partial', amountPaise: 100_000n, contributionDate: '2026-11-05' },
        { goalId: 'g-equal', amountPaise: 300_000n, contributionDate: '2026-11-10' },
        { goalId: 'g-over-monthly', amountPaise: 450_000n, contributionDate: '2026-11-12' },
        { goalId: 'g-cap-shortfall', amountPaise: 150_000n, contributionDate: '2026-11-14' },
        { goalId: 'g-now-done', amountPaise: 400_000n, contributionDate: '2026-11-15' },
      ],
      cycleStart: '2026-11-01',
      cycleEnd: '2026-11-30',
    });

    // Completed goal g-now-done excluded so Module B reserves 0n for it
    assert.equal(summary.goals.length, 5);
    const byId = Object.fromEntries(summary.goals.map((g) => [g.id, g]));

    assert.equal(byId['g-zero']!.remainingUnpaidPaise, 300_000n);
    assert.equal(byId['g-partial']!.remainingUnpaidPaise, 200_000n);
    assert.equal(byId['g-equal']!.remainingUnpaidPaise, 0n);
    assert.equal(byId['g-over-monthly']!.remainingUnpaidPaise, 0n);
    assert.equal(byId['g-cap-shortfall']!.remainingUnpaidPaise, 100_000n);

    // Every entry keeps its distinct scheduled monthlyContributionPaise (300_000n) and exact shortfallPaise
    assert.equal(byId['g-cap-shortfall']!.monthlyContributionPaise, 300_000n);
    assert.equal(byId['g-cap-shortfall']!.shortfallPaise, 100_000n);
    assert.equal(byId['g-cap-shortfall']!.paidThisCyclePaise, 150_000n);

    assert.equal(summary.totalMonthlyContributionPaise, 1_500_000n); // 5 * 300_000
    assert.equal(summary.totalShortfallPaise, 2_800_000n); // 800k + 700k + 700k + 500k + 100k
    assert.equal(summary.paidThisCyclePaise, 1_000_000n); // 0 + 100k + 300k + 450k + 150k
    assert.equal(summary.remainingUnpaidPaise, 600_000n); // 300k + 200k + 0 + 0 + 100k
  });
});
