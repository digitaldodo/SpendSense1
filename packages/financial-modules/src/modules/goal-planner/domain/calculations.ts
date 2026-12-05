/**
 * Goal Planner — Pure Domain Calculations (Module D)
 *
 * ALL monetary arithmetic uses pure bigint.
 * No floating-point operations on monetary values.
 * No external dependencies — deterministic and testable in isolation.
 *
 * IST (Asia/Kolkata, UTC+5:30) is used for all date boundaries.
 */

import type { Paise } from '../../../shared/contracts.js';
import type {
  GoalInput,
  GoalProgress,
  GoalAllocationResult,
  GoalCommitmentInput,
  GoalCommitmentSummary,
  GoalCommitmentEntry,
  FundingStatus,
} from '../contracts/types.js';

// Max integer safely representable in JS Number without precision loss (9,007,199,254,740,991)
export const MAX_SAFE_PAISE = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * Maximum supported calendar projection horizon in months (1,000 years).
 * Ensures projected ISO completion dates remain within valid 4-digit years (<= 9999)
 * and safely representable as JS integers without silent precision loss.
 */
export const MAX_PROJECTED_MONTHS = 12_000n;

// ---------------------------------------------------------------------------
// Low-level BigInt arithmetic helpers
// ---------------------------------------------------------------------------

/** Integer ceiling division: ceil(num / den). den must be > 0n. */
export function ceilDiv(num: bigint, den: bigint): bigint {
  if (den <= 0n) throw new RangeError('ceilDiv: denominator must be > 0');
  if (num <= 0n) return 0n;
  return (num + den - 1n) / den;
}

/** Clamp to zero from below: max(0, x). */
export function max0(x: bigint): bigint {
  return x > 0n ? x : 0n;
}

/** Minimum of two bigints. */
export function minB(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}

/** Maximum of two bigints. */
export function maxB(a: bigint, b: bigint): bigint {
  return a > b ? a : b;
}

// ---------------------------------------------------------------------------
// Paise brand-type conversion (at the adapter boundary)
// ---------------------------------------------------------------------------

/**
 * Convert a non-negative branded Paise number to bigint.
 * Throws if the value is not a safe integer or is negative.
 */
export function paiseToBigInt(value: Paise | number): bigint {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`paiseToBigInt: value ${value} is not a safe integer`);
  }
  if (value < 0) {
    throw new RangeError(`paiseToBigInt: value ${value} is negative`);
  }
  return BigInt(value);
}

/**
 * Convert a signed branded Paise number (e.g. post-purchase cash deficit) to bigint.
 * Throws if the value is not a safe integer.
 */
export function signedPaiseToBigInt(value: Paise | number): bigint {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`signedPaiseToBigInt: value ${value} is not a safe integer`);
  }
  return BigInt(value);
}

/**
 * Convert a non-negative internal bigint paise value to a branded Paise number.
 * Throws if the value exceeds MAX_SAFE_PAISE or is negative.
 */
export function bigIntToPaise(value: bigint): Paise {
  if (value < 0n) {
    throw new RangeError(`bigIntToPaise: value ${value} is negative`);
  }
  if (value > MAX_SAFE_PAISE) {
    throw new RangeError(
      `bigIntToPaise: value ${value} exceeds MAX_SAFE_PAISE (${MAX_SAFE_PAISE})`
    );
  }
  return Number(value) as Paise;
}

/**
 * Convert a signed internal bigint paise value to a branded Paise number.
 * Throws if |value| exceeds MAX_SAFE_PAISE.
 */
export function bigIntToSignedPaise(value: bigint): Paise {
  if (value < -MAX_SAFE_PAISE || value > MAX_SAFE_PAISE) {
    throw new RangeError(
      `bigIntToSignedPaise: value ${value} exceeds safe integer bounds (${MAX_SAFE_PAISE})`
    );
  }
  return Number(value) as Paise;
}

/**
 * Convert a non-negative bigint month count to a safe JS integer.
 * Throws RangeError if negative or exceeding Number.MAX_SAFE_INTEGER.
 */
export function bigIntToSafeMonths(months: bigint): number {
  if (months < 0n) {
    throw new RangeError(`bigIntToSafeMonths: months ${months} cannot be negative`);
  }
  if (months > MAX_SAFE_PAISE) {
    throw new RangeError(
      `bigIntToSafeMonths: months ${months} exceeds Number.MAX_SAFE_INTEGER (${MAX_SAFE_PAISE})`
    );
  }
  return Number(months);
}

// ---------------------------------------------------------------------------
// IST date utilities
// ---------------------------------------------------------------------------

/**
 * Returns today's date as a YYYY-MM-DD string in IST (Asia/Kolkata).
 */
export function todayIST(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

/**
 * Returns the last day of a given year/month (1-based month), TZ-independent.
 */
function lastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * Parses and validates a YYYY-MM-DD calendar date string into { year, month (1-12), day }.
 * Throws on malformed or nonexistent dates (e.g. 2026-02-30).
 */
export function parseDateStr(dateStr: string): { year: number; month: number; day: number } {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) throw new RangeError(`Invalid date string: "${dateStr}"`);
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12) {
    throw new RangeError(`Invalid month in date string: "${dateStr}"`);
  }
  const maxDay = lastDayOfMonth(year, month);
  if (day < 1 || day > maxDay) {
    throw new RangeError(`Invalid day in date string: "${dateStr}"`);
  }
  return { year, month, day };
}

/**
 * Adds `months` non-negative calendar months to a YYYY-MM-DD date string in IST,
 * clamping to the last valid day of the resulting month (e.g. Jan 31 + 1 -> Feb 28/29).
 */
export function addCalendarMonthsIST(dateStr: string, months: number): string {
  if (!Number.isSafeInteger(months) || months < 0 || BigInt(months) > MAX_PROJECTED_MONTHS) {
    throw new RangeError(
      `addCalendarMonthsIST: months must be a safe integer in [0, ${MAX_PROJECTED_MONTHS}], got ${months}`
    );
  }
  const { year, month, day } = parseDateStr(dateStr);
  if (months === 0) return dateStr;
  const totalMonths = (year * 12 + (month - 1)) + months;
  const newYear = Math.floor(totalMonths / 12);
  if (newYear > 9999) {
    throw new RangeError(
      `addCalendarMonthsIST: resulting year ${newYear} exceeds 4-digit ISO date range (9999)`
    );
  }
  const newMonth = (totalMonths % 12) + 1;
  const maxDay = lastDayOfMonth(newYear, newMonth);
  const newDay = Math.min(day, maxDay);
  return `${String(newYear).padStart(4, '0')}-${String(newMonth).padStart(2, '0')}-${String(newDay).padStart(2, '0')}`;
}

/**
 * Counts the number of calendar months from `fromDate` to `toDate` (IST).
 * Positive if toDate is in a later month than fromDate, negative if earlier, 0 if same month.
 */
export function calendarMonthsDiff(fromDate: string, toDate: string): number {
  const f = parseDateStr(fromDate);
  const t = parseDateStr(toDate);
  return (t.year - f.year) * 12 + (t.month - f.month);
}

/**
 * Returns whether dateStr is within [cycleStart, cycleEnd] inclusive.
 */
export function isInCycle(dateStr: string, cycleStart: string, cycleEnd: string): boolean {
  return dateStr >= cycleStart && dateStr <= cycleEnd;
}

/**
 * Returns the first and last day of the calendar month containing `dateStr` in IST.
 */
export function getISTMonthBoundaries(dateStr: string): { cycleStart: string; cycleEnd: string } {
  const { year, month } = parseDateStr(dateStr);
  const cycleStart = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`;
  const lastDay = lastDayOfMonth(year, month);
  const cycleEnd = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  return { cycleStart, cycleEnd };
}

// ---------------------------------------------------------------------------
// Goal Progress Calculation
// ---------------------------------------------------------------------------

function validateGoalAmounts(goal: GoalInput): void {
  if (goal.targetAmountPaise < 0n) {
    throw new RangeError(`Goal "${goal.id}": targetAmountPaise cannot be negative`);
  }
  if (goal.currentSavedPaise < 0n) {
    throw new RangeError(`Goal "${goal.id}": currentSavedPaise cannot be negative`);
  }
  if (goal.monthlyContributionPaise < 0n) {
    throw new RangeError(`Goal "${goal.id}": monthlyContributionPaise cannot be negative`);
  }
}

/**
 * Computes progress, shortfall, projected completion and delay for a single goal.
 * Pure function — no side effects, no I/O.
 *
 * @param goal - Goal with bigint monetary fields.
 * @param asOfDate - Reference date YYYY-MM-DD IST.
 * @param effectiveMonthlyContributionPaise - Optional override (e.g. waterfall-allocated amount).
 */
export function computeGoalProgress(
  goal: GoalInput,
  asOfDate: string,
  effectiveMonthlyContributionPaise?: bigint,
): GoalProgress {
  validateGoalAmounts(goal);
  parseDateStr(asOfDate);
  parseDateStr(goal.targetDate);

  const monthlyRate = effectiveMonthlyContributionPaise ?? goal.monthlyContributionPaise;
  if (monthlyRate < 0n) {
    throw new RangeError(`Goal "${goal.id}": effectiveMonthlyContributionPaise cannot be negative`);
  }

  const shortfallPaise = max0(goal.targetAmountPaise - goal.currentSavedPaise);

  // Progress basis points (0-10000), clamped for overfunded goals (bigint arithmetic)
  const progressBps =
    goal.targetAmountPaise === 0n
      ? 10000
      : Number(minB(10000n, (goal.currentSavedPaise * 10000n) / goal.targetAmountPaise));
  const progressPercent = progressBps / 100;

  // Inactive / soft-deleted goals
  if (!goal.isActive || goal.deletedAt !== null) {
    return {
      id: goal.id,
      progressBps,
      progressPercent,
      shortfallPaise,
      status: 'inactive',
      monthsToComplete: null,
      projectedCompletionDate: null,
      delayMonths: null,
    };
  }

  // Completed
  if (shortfallPaise === 0n) {
    return {
      id: goal.id,
      progressBps,
      progressPercent,
      shortfallPaise: 0n,
      status: 'completed',
      monthsToComplete: 0,
      projectedCompletionDate: asOfDate,
      delayMonths: 0,
    };
  }

  // Unattainable — no monthly contribution configured or exceeds supported projection horizon
  if (monthlyRate === 0n) {
    return {
      id: goal.id,
      progressBps,
      progressPercent,
      shortfallPaise,
      status: 'unattainable',
      monthsToComplete: null,
      projectedCompletionDate: null,
      delayMonths: null,
    };
  }

  // Months to cover the shortfall in bigint first; reject/flag horizons > MAX_PROJECTED_MONTHS cleanly
  const monthsNeededBigInt = ceilDiv(shortfallPaise, monthlyRate);
  if (monthsNeededBigInt > MAX_PROJECTED_MONTHS) {
    return {
      id: goal.id,
      progressBps,
      progressPercent,
      shortfallPaise,
      status: 'unattainable',
      monthsToComplete: null,
      projectedCompletionDate: null,
      delayMonths: null,
    };
  }

  const monthsToComplete = bigIntToSafeMonths(monthsNeededBigInt);
  const projectedCompletionDate = addCalendarMonthsIST(asOfDate, monthsToComplete);

  /**
   * Calendar-month delay semantics:
   * Delay is measured at whole calendar-month grain (YYYY-MM) from goal.targetDate
   * to projectedCompletionDate: max(0, calendarMonthsDiff(targetDate, projectedCompletionDate)).
   * Completing in the target calendar month yields delayMonths = 0 ('on_track'),
   * regardless of day-of-month; past target dates accrue elapsed months plus monthsToComplete.
   */
  const delayMonths = Math.max(0, calendarMonthsDiff(goal.targetDate, projectedCompletionDate));
  const status = delayMonths > 0 ? 'delayed' : 'on_track';

  return {
    id: goal.id,
    progressBps,
    progressPercent,
    shortfallPaise,
    status,
    monthsToComplete,
    projectedCompletionDate,
    delayMonths,
  };
}

// ---------------------------------------------------------------------------
// Priority-Waterfall Allocator
// ---------------------------------------------------------------------------

/**
 * Allocates `availableMonthlySavingsPaise` across active, non-deleted, incomplete goals
 * using a strict priority-waterfall algorithm.
 *
 * Sort order (deterministic):
 *   1. priorityTier ASC (P1 first)
 *   2. targetDate ASC (earlier deadline first)
 *   3. id ASC (lexicographic UUID for tie-breaking)
 *
 * Each goal receives min(monthlyContributionPaise, shortfall, remainingPool).
 * Completed and inactive goals receive 0 allocation.
 * Result array is in the SAME ORDER as the input `goals` array.
 */
export function runPriorityWaterfall(
  goals: readonly GoalInput[],
  availableMonthlySavingsPaise: bigint,
  _asOfDate?: string,
): GoalAllocationResult[] {
  let remainingPool = max0(availableMonthlySavingsPaise);

  // Build sortable indices for eligible goals
  const eligible = goals
    .map((g, idx) => {
      validateGoalAmounts(g);
      parseDateStr(g.targetDate);
      return { g, idx };
    })
    .filter(({ g }) => g.isActive && g.deletedAt === null)
    .sort((a, b) => {
      if (a.g.priorityTier !== b.g.priorityTier) return a.g.priorityTier - b.g.priorityTier;
      if (a.g.targetDate !== b.g.targetDate) return a.g.targetDate < b.g.targetDate ? -1 : 1;
      return a.g.id < b.g.id ? -1 : a.g.id > b.g.id ? 1 : 0;
    });

  const allocationMap = new Map<number, GoalAllocationResult>();

  for (const { g, idx } of eligible) {
    const shortfall = max0(g.targetAmountPaise - g.currentSavedPaise);

    if (shortfall === 0n) {
      allocationMap.set(idx, {
        goalId: g.id,
        allocatedPaise: 0n,
        desiredPaise: 0n,
        fundingStatus: 'completed',
      });
      continue;
    }

    const desiredPaise = minB(g.monthlyContributionPaise, shortfall);
    const allocatedPaise = minB(remainingPool, desiredPaise);
    remainingPool -= allocatedPaise;

    let fundingStatus: FundingStatus;
    if (desiredPaise === 0n) {
      // Goal has 0 monthlyContributionPaise configured
      fundingStatus = 'unfunded';
    } else if (allocatedPaise === 0n) {
      fundingStatus = 'unfunded';
    } else if (allocatedPaise >= desiredPaise) {
      fundingStatus = 'fully_funded';
    } else {
      fundingStatus = 'partially_funded';
    }

    allocationMap.set(idx, {
      goalId: g.id,
      allocatedPaise,
      desiredPaise,
      fundingStatus,
    });
  }

  return goals.map((g, idx) => {
    const allocated = allocationMap.get(idx);
    if (allocated) return allocated;
    return {
      goalId: g.id,
      allocatedPaise: 0n,
      desiredPaise: 0n,
      fundingStatus: 'inactive' as FundingStatus,
    };
  });
}

// ---------------------------------------------------------------------------
// Goal Commitment Calculator (for GoalCommitmentProvider -> Module B)
// ---------------------------------------------------------------------------

/**
 * Computes per-goal and aggregate commitment summaries for the current cycle.
 *
 * Rules:
 * - Only active, non-deleted, incomplete goals are included.
 * - Completed goals (shortfall === 0n) are excluded from remainingUnpaid.
 * - Inactive or deleted goals are excluded entirely.
 * - Contributions outside [cycleStart, cycleEnd] are ignored.
 * - Per-goal computation prevents cross-goal double-counting or cross-goal overpayment bleed.
 * - Partially paid: remainingUnpaid = min(max(0, monthlyContribution - paidThisCycle), shortfall).
 */
export function computeGoalCommitment(input: GoalCommitmentInput): GoalCommitmentSummary {
  const { goals, contributions, cycleStart, cycleEnd } = input;
  parseDateStr(cycleStart);
  parseDateStr(cycleEnd);
  if (cycleStart > cycleEnd) {
    throw new RangeError(`computeGoalCommitment: cycleStart (${cycleStart}) > cycleEnd (${cycleEnd})`);
  }

  const cycleContribsByGoal = new Map<string, bigint>();
  for (const c of contributions) {
    if (c.amountPaise < 0n) {
      throw new RangeError(`Contribution for goal "${c.goalId}" cannot be negative`);
    }
    parseDateStr(c.contributionDate);
    if (isInCycle(c.contributionDate, cycleStart, cycleEnd)) {
      cycleContribsByGoal.set(
        c.goalId,
        (cycleContribsByGoal.get(c.goalId) ?? 0n) + c.amountPaise,
      );
    }
  }

  const entries: GoalCommitmentEntry[] = [];
  let totalMonthlyContributionPaise = 0n;
  let totalShortfallPaise = 0n;
  let paidThisCyclePaise = 0n;
  let remainingUnpaidPaise = 0n;

  for (const goal of goals) {
    validateGoalAmounts(goal);
    parseDateStr(goal.targetDate);

    // Exclude inactive and soft-deleted goals entirely
    if (!goal.isActive || goal.deletedAt !== null) continue;

    const shortfall = max0(goal.targetAmountPaise - goal.currentSavedPaise);

    // Completed goals contribute 0 to future commitment
    if (shortfall === 0n) continue;

    const paidThisCycle = cycleContribsByGoal.get(goal.id) ?? 0n;
    const remaining = minB(max0(goal.monthlyContributionPaise - paidThisCycle), shortfall);

    totalMonthlyContributionPaise += goal.monthlyContributionPaise;
    totalShortfallPaise += shortfall;
    paidThisCyclePaise += paidThisCycle;
    remainingUnpaidPaise += remaining;

    entries.push({
      id: goal.id,
      name: goal.name,
      priorityTier: goal.priorityTier,
      monthlyContributionPaise: goal.monthlyContributionPaise,
      shortfallPaise: shortfall,
      paidThisCyclePaise: paidThisCycle,
      remainingUnpaidPaise: remaining,
      targetDate: goal.targetDate,
    });
  }

  return {
    cycleStart,
    cycleEnd,
    totalMonthlyContributionPaise,
    totalShortfallPaise,
    paidThisCyclePaise,
    remainingUnpaidPaise,
    goals: entries,
  };
}
