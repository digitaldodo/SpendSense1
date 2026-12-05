/**
 * Goal Planner — Domain Types (Module D)
 *
 * Monetary amounts inside domain functions are always pure bigint.
 * The Paise brand type (number & { __brand: 'Paise' }) is used only at
 * the adapter/service boundary — see adapters/provider.ts.
 */

// ---------------------------------------------------------------------------
// Goal input (supplied by the service layer from DB records)
// ---------------------------------------------------------------------------

export interface GoalInput {
  /** UUID v7 — used for deterministic tie-breaking in the waterfall. */
  readonly id: string;
  readonly name: string;
  readonly description?: string | null;
  /** Target amount in paise (bigint). */
  readonly targetAmountPaise: bigint;
  /** Amount already saved towards this goal in paise (bigint). */
  readonly currentSavedPaise: bigint;
  /** Desired monthly contribution in paise (bigint). Set by the user. */
  readonly monthlyContributionPaise: bigint;
  /** ISO date string YYYY-MM-DD in IST — when the user wants to reach the target. */
  readonly targetDate: string;
  /** 1 = highest priority, 3 = lowest priority. */
  readonly priorityTier: 1 | 2 | 3;
  /** false = paused by user, excluded from waterfall allocation. */
  readonly isActive: boolean;
  /** null = not deleted; ISO timestamp string = soft-deleted. */
  readonly deletedAt: string | null;
  readonly createdAt: string;
}

// ---------------------------------------------------------------------------
// Goal progress (output of computeGoalProgress)
// ---------------------------------------------------------------------------

export type GoalStatus =
  | 'completed'    // shortfall === 0n
  | 'on_track'     // will reach target on or before targetDate
  | 'delayed'      // will overshoot targetDate
  | 'unattainable' // monthlyContribution === 0n and shortfall > 0n
  | 'inactive';    // goal is not active (paused/deleted)

export interface GoalProgress {
  readonly id: string;
  /**
   * Progress in basis points (0–10000).
   * 10000 bps = 100.00%.  Clamped at 10000 for overfunded goals.
   */
  readonly progressBps: number;
  /**
   * Exact progress percentage with 2 decimal places (0.00–100.00).
   * Derived from progressBps: progressBps / 100.
   */
  readonly progressPercent: number;
  /** Remaining amount to reach target in paise (bigint). 0n when completed. */
  readonly shortfallPaise: bigint;
  readonly status: GoalStatus;
  /**
   * Months needed to cover shortfall at current monthly contribution.
   * null when completed, inactive, or unattainable (rate === 0n or > MAX_PROJECTED_MONTHS).
   */
  readonly monthsToComplete: number | null;
  /**
   * Projected completion date in IST (YYYY-MM-DD).
   * null when completed, inactive, or unattainable.
   */
  readonly projectedCompletionDate: string | null;
  /**
   * Whole calendar-month delay relative to targetDate's calendar month:
   * max(0, calendarMonthsDiff(targetDate, projectedCompletionDate)).
   * 0 when completed or completing on/before targetDate's calendar month;
   * null when inactive or unattainable.
   */
  readonly delayMonths: number | null;
}

// ---------------------------------------------------------------------------
// Priority-waterfall allocation output
// ---------------------------------------------------------------------------

export type FundingStatus =
  | 'fully_funded'
  | 'partially_funded'
  | 'unfunded'
  | 'completed'
  | 'inactive';

export interface GoalAllocationResult {
  readonly goalId: string;
  /**
   * Paise actually allocated from the available pool this month (bigint).
   * Always <= desiredPaise.
   */
  readonly allocatedPaise: bigint;
  /**
   * What the goal would ideally receive (min of monthly contribution and remaining shortfall).
   * 0n for completed or inactive goals.
   */
  readonly desiredPaise: bigint;
  readonly fundingStatus: FundingStatus;
}

// ---------------------------------------------------------------------------
// GoalPlanner module I/O (used by Service / Provider)
// ---------------------------------------------------------------------------

export interface GoalPlannerInput {
  readonly goals: readonly GoalInput[];
  /**
   * Total monthly savings available for allocation across all goals.
   * Supplied as bigint by the domain layer; the adapter converts from Paise.
   */
  readonly availableMonthlySavingsPaise: bigint;
  /**
   * Reference date for calculations (YYYY-MM-DD IST).
   * Defaults to today in IST when omitted.
   */
  readonly asOfDate?: string;
}

export interface GoalPlannerOutput {
  readonly goals: readonly GoalProgress[];
  readonly allocations: readonly GoalAllocationResult[];
  readonly totalAllocatedPaise: bigint;
  readonly totalUnfundedPaise: bigint;
  /** Human-readable explanation of assumptions used. */
  readonly assumptions: readonly string[];
}

/** Backwards-compatible alias expected by the Service/FinancialModule scaffold. */
export type Output = GoalPlannerOutput;

// ---------------------------------------------------------------------------
// Goal Commitment Provider types (Module D → Module B)
// ---------------------------------------------------------------------------

export interface ContributionRecord {
  readonly goalId: string;
  readonly amountPaise: bigint;
  /** YYYY-MM-DD IST — the date the contribution was recorded. */
  readonly contributionDate: string;
}

export interface GoalCommitmentInput {
  readonly goals: readonly GoalInput[];
  readonly contributions: readonly ContributionRecord[];
  /** First day of cycle, inclusive (YYYY-MM-DD IST). */
  readonly cycleStart: string;
  /** Last day of cycle, inclusive (YYYY-MM-DD IST). */
  readonly cycleEnd: string;
}

export interface GoalCommitmentEntry {
  readonly id: string;
  readonly name: string;
  readonly priorityTier: 1 | 2 | 3;
  /** User-configured recurring monthly scheduled contribution in paise (never mutated by cycle payments). */
  readonly monthlyContributionPaise: bigint;
  /** Remaining goal target shortfall in paise: max(0, targetAmountPaise - currentSavedPaise). */
  readonly shortfallPaise: bigint;
  /** Actual contributions recorded within [cycleStart, cycleEnd] for this goal. */
  readonly paidThisCyclePaise: bigint;
  /**
   * Remaining unpaid commitment for this cycle:
   * min(max(0, monthlyContributionPaise - paidThisCyclePaise), shortfallPaise).
   * Module B deducts ONLY this field so already-paid contributions are never double-counted.
   */
  readonly remainingUnpaidPaise: bigint;
  readonly targetDate: string;
}

/**
 * Returned by GoalCommitmentProvider.getScheduledSavings().
 * Module B deducts remainingUnpaidPaise (NOT totalMonthlyContributionPaise) so
 * contributions already recorded in the active cycle are never deducted twice.
 */
export interface GoalCommitmentSummary {
  readonly cycleStart: string;
  readonly cycleEnd: string;
  /** Sum of monthlyContributionPaise across all active, non-deleted, incomplete goals. */
  readonly totalMonthlyContributionPaise: bigint;
  /** Sum of remaining goal shortfallPaise across included goals. */
  readonly totalShortfallPaise: bigint;
  /** Sum of actual contributions paid during [cycleStart, cycleEnd] across included goals. */
  readonly paidThisCyclePaise: bigint;
  /** Sum of remaining unpaid commitments for this cycle — authoritative deduction for Module B. */
  readonly remainingUnpaidPaise: bigint;
  readonly goals: readonly GoalCommitmentEntry[];
}
