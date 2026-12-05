/**
 * Goal Planner — Domain-Facing Providers & Paise Boundary Adapters (Module D)
 *
 * Bridges pure bigint domain functions with:
 * - FinancialModule Provider interface (GoalPlannerProvider)
 * - Branded Paise (number) adapters for cross-module boundaries (Module B)
 */

import type { ModelMetadata, Paise } from '../../../shared/contracts.js';
import type { Provider } from '../application/service.js';
import type {
  GoalInput,
  GoalPlannerInput,
  GoalPlannerOutput,
  GoalCommitmentInput,
  GoalCommitmentSummary,
  GoalAllocationResult,
  GoalProgress,
  FundingStatus,
  GoalStatus,
} from '../contracts/types.js';
import {
  bigIntToPaise,
  paiseToBigInt,
  todayIST,
  computeGoalProgress,
  runPriorityWaterfall,
  computeGoalCommitment,
  max0,
} from '../domain/calculations.js';

export type { Provider };

// ---------------------------------------------------------------------------
// GoalPlannerProvider (domain Provider implementation)
// ---------------------------------------------------------------------------

export const GOAL_PLANNER_MODEL: ModelMetadata = {
  modelId: 'module-d-goal-planner',
  version: '1.0.0',
  method: 'deterministic-priority-waterfall-bigint',
};

export class GoalPlannerProvider implements Provider {
  readonly model: ModelMetadata = GOAL_PLANNER_MODEL;

  async evaluate(input: GoalPlannerInput): Promise<GoalPlannerOutput> {
    if (input.availableMonthlySavingsPaise < 0n) {
      throw new RangeError('GoalPlannerProvider: availableMonthlySavingsPaise cannot be negative');
    }

    const asOfDate = input.asOfDate ?? todayIST();
    const allocations = runPriorityWaterfall(
      input.goals,
      input.availableMonthlySavingsPaise,
      asOfDate,
    );

    let totalAllocatedPaise = 0n;
    let totalUnfundedPaise = 0n;

    const goals: GoalProgress[] = input.goals.map((goal, idx) => {
      const alloc = allocations[idx]!;
      totalAllocatedPaise += alloc.allocatedPaise;
      totalUnfundedPaise += max0(alloc.desiredPaise - alloc.allocatedPaise);

      // For active incomplete goals, reflect allocated monthly contribution when computing
      // constrained completion timelines.
      const isEligible =
        goal.isActive &&
        goal.deletedAt === null &&
        max0(goal.targetAmountPaise - goal.currentSavedPaise) > 0n;

      return computeGoalProgress(
        goal,
        asOfDate,
        isEligible ? alloc.allocatedPaise : undefined,
      );
    });

    const assumptions = [
      'All monetary calculations executed in exact integer paise (bigint).',
      'Goals prioritized strictly by priorityTier ASC, targetDate ASC, id ASC.',
      `Evaluated as of ${asOfDate} (Asia/Kolkata calendar months with end-of-month clamping).`,
      'Delay is measured in whole calendar months (YYYY-MM) past targetDate; horizons > 12,000 months are marked unattainable.',
      'Inactive and soft-deleted goals receive zero monthly allocation.',
    ];

    return {
      goals,
      allocations,
      totalAllocatedPaise,
      totalUnfundedPaise,
      assumptions,
    };
  }
}

// ---------------------------------------------------------------------------
// Paise Brand Boundary Types & Conversion Helpers
// ---------------------------------------------------------------------------

export interface PaiseGoalInput {
  readonly id: string;
  readonly name: string;
  readonly description?: string | null;
  readonly targetAmountPaise: Paise;
  readonly currentSavedPaise: Paise;
  readonly monthlyContributionPaise: Paise;
  readonly targetDate: string;
  readonly priorityTier: 1 | 2 | 3;
  readonly isActive: boolean;
  readonly deletedAt: string | null;
  readonly createdAt: string;
}

export interface PaiseGoalAllocationResult {
  readonly goalId: string;
  readonly allocatedPaise: Paise;
  readonly desiredPaise: Paise;
  readonly fundingStatus: FundingStatus;
}

export interface PaiseGoalProgress {
  readonly id: string;
  readonly progressBps: number;
  readonly progressPercent: number;
  readonly shortfallPaise: Paise;
  readonly status: GoalStatus;
  readonly monthsToComplete: number | null;
  readonly projectedCompletionDate: string | null;
  readonly delayMonths: number | null;
}

export interface PaiseGoalPlannerInput {
  readonly goals: readonly PaiseGoalInput[];
  readonly availableMonthlySavingsPaise: Paise;
  readonly asOfDate?: string;
}

export interface PaiseGoalPlannerOutput {
  readonly goals: readonly PaiseGoalProgress[];
  readonly allocations: readonly PaiseGoalAllocationResult[];
  readonly totalAllocatedPaise: Paise;
  readonly totalUnfundedPaise: Paise;
  readonly assumptions: readonly string[];
}

export function paiseGoalToDomain(goal: PaiseGoalInput): GoalInput {
  return {
    id: goal.id,
    name: goal.name,
    description: goal.description,
    targetAmountPaise: paiseToBigInt(goal.targetAmountPaise),
    currentSavedPaise: paiseToBigInt(goal.currentSavedPaise),
    monthlyContributionPaise: paiseToBigInt(goal.monthlyContributionPaise),
    targetDate: goal.targetDate,
    priorityTier: goal.priorityTier,
    isActive: goal.isActive,
    deletedAt: goal.deletedAt,
    createdAt: goal.createdAt,
  };
}

export function domainOutputToPaise(output: GoalPlannerOutput): PaiseGoalPlannerOutput {
  return {
    goals: output.goals.map((g) => ({
      id: g.id,
      progressBps: g.progressBps,
      progressPercent: g.progressPercent,
      shortfallPaise: bigIntToPaise(g.shortfallPaise),
      status: g.status,
      monthsToComplete: g.monthsToComplete,
      projectedCompletionDate: g.projectedCompletionDate,
      delayMonths: g.delayMonths,
    })),
    allocations: output.allocations.map((a: GoalAllocationResult) => ({
      goalId: a.goalId,
      allocatedPaise: bigIntToPaise(a.allocatedPaise),
      desiredPaise: bigIntToPaise(a.desiredPaise),
      fundingStatus: a.fundingStatus,
    })),
    totalAllocatedPaise: bigIntToPaise(output.totalAllocatedPaise),
    totalUnfundedPaise: bigIntToPaise(output.totalUnfundedPaise),
    assumptions: output.assumptions,
  };
}

export async function evaluateGoalPlannerFromPaise(
  input: PaiseGoalPlannerInput,
  provider: GoalPlannerProvider = new GoalPlannerProvider(),
): Promise<PaiseGoalPlannerOutput> {
  const domainInput: GoalPlannerInput = {
    goals: input.goals.map(paiseGoalToDomain),
    availableMonthlySavingsPaise: paiseToBigInt(input.availableMonthlySavingsPaise),
    asOfDate: input.asOfDate,
  };
  const domainOutput = await provider.evaluate(domainInput);
  return domainOutputToPaise(domainOutput);
}

// ---------------------------------------------------------------------------
// GoalCommitmentDomainProvider (Module D -> Module B adapter contract)
// ---------------------------------------------------------------------------

export interface GoalCommitmentPaiseEntry {
  readonly id: string;
  readonly name: string;
  readonly priorityTier: 1 | 2 | 3;
  readonly monthlyContributionPaise: Paise;
  readonly shortfallPaise: Paise;
  readonly paidThisCyclePaise: Paise;
  readonly remainingUnpaidPaise: Paise;
  readonly targetDate: string;
}

export interface GoalCommitmentPaiseSummary {
  readonly cycleStart: string;
  readonly cycleEnd: string;
  readonly totalMonthlyContributionPaise: Paise;
  readonly totalShortfallPaise: Paise;
  readonly paidThisCyclePaise: Paise;
  readonly remainingUnpaidPaise: Paise;
  readonly goals: readonly GoalCommitmentPaiseEntry[];
}

export function toPaiseGoalCommitmentSummary(
  summary: GoalCommitmentSummary,
): GoalCommitmentPaiseSummary {
  return {
    cycleStart: summary.cycleStart,
    cycleEnd: summary.cycleEnd,
    totalMonthlyContributionPaise: bigIntToPaise(summary.totalMonthlyContributionPaise),
    totalShortfallPaise: bigIntToPaise(summary.totalShortfallPaise),
    paidThisCyclePaise: bigIntToPaise(summary.paidThisCyclePaise),
    remainingUnpaidPaise: bigIntToPaise(summary.remainingUnpaidPaise),
    goals: summary.goals.map((g) => ({
      id: g.id,
      name: g.name,
      priorityTier: g.priorityTier,
      monthlyContributionPaise: bigIntToPaise(g.monthlyContributionPaise),
      shortfallPaise: bigIntToPaise(g.shortfallPaise),
      paidThisCyclePaise: bigIntToPaise(g.paidThisCyclePaise),
      remainingUnpaidPaise: bigIntToPaise(g.remainingUnpaidPaise),
      targetDate: g.targetDate,
    })),
  };
}

export class GoalCommitmentDomainProvider {
  evaluate(input: GoalCommitmentInput): GoalCommitmentSummary {
    return computeGoalCommitment(input);
  }

  evaluatePaise(input: GoalCommitmentInput): GoalCommitmentPaiseSummary {
    return toPaiseGoalCommitmentSummary(computeGoalCommitment(input));
  }
}
