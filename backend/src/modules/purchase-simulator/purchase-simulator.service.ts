import {
  simulatePurchase,
  type CashFlowBaselineInput,
  type EmiSimulatorPort,
  type EmiSustainability,
  type LiquidityAssessment,
  type PaymentMode,
  type PurchaseSimulateOutput,
} from '@spendsense/financial-modules/purchase-simulator';
import type { IGoalPlannerService } from '../goal-planner/goal-planner.service.js';
import { GoalNotFoundError } from '../goal-planner/goal-planner.validation.js';
import {
  DependencyUnavailableError,
  type ValidatedPurchaseSimulateInput,
} from './purchase-simulator.validation.js';

export type CashFlowBaselineProviderResult =
  | { readonly status: 'ready'; readonly value: CashFlowBaselineInput }
  | { readonly status: 'unavailable'; readonly reason: string };

/**
 * Port for Module B (Safe-to-Spend / CashFlowBaseline).
 * Unimplemented until Module B ships its provider; Module D never fabricates
 * income/essential baselines from raw balance totals.
 */
export interface ICashFlowBaselineProvider {
  getBaseline(userId: string, token?: string): Promise<CashFlowBaselineProviderResult>;
}

export interface PurchaseSimulateResponseDTO {
  purchaseName: string;
  paymentMode: PaymentMode;
  liquidityImpact: {
    availableLiquidityPaise: string;
    postPurchaseAvailablePaise: string;
    emergencyReservePaise: string;
    bufferBreached: boolean;
    reserveDeficitPaise: string;
    insufficientLiquidity: boolean;
    assessment: LiquidityAssessment;
  };
  cashFeasibility: {
    monthsUntilPurchase: number;
    freeCashAboveReservePaise: string;
    accumulableBeforePurchasePaise: string;
    maxFundableWithoutReserveBreachPaise: string;
    requiredMonthlyAccumulationPaise: string;
    availableMonthlySavingsPaise: string;
    monthlyAccumulationShortfallPaise: string;
    totalAccumulationShortfallPaise: string;
    feasible: boolean;
    preservesEmergencyReserve: boolean;
  } | null;
  emiImpact: {
    proposedPrincipalPaise: string;
    monthlyEmiPaise: string;
    totalRepaymentPaise: string;
    totalInterestPaise: string;
    sustainability: EmiSustainability;
    personalizedFoirPercent: number;
    remainingMonthlyCashPaise: string;
    downPaymentLiquidityPaise: string;
  } | null;
  goalImpacts: Array<{
    goalId: string;
    goalName: string;
    priorityTier: 1 | 2 | 3;
    baselineMonthlyContributionPaise: string;
    adjustedMonthlyContributionPaise: string;
    baselineMonthsToComplete: number | null;
    projectedMonthsToComplete: number | null;
    baselineCompletionDate: string | null;
    projectedCompletionDate: string | null;
    delayMonths: number | null;
    contributionDivertedPaise: string;
  }>;
  assumptions: string[];
  explanation: {
    summary: string;
    evidence: string[];
  };
}

export interface IPurchaseSimulatorService {
  simulate(
    userId: string,
    input: ValidatedPurchaseSimulateInput,
    token?: string,
  ): Promise<PurchaseSimulateResponseDTO>;
}

export function mapDomainSimulationToDTO(
  output: PurchaseSimulateOutput,
): PurchaseSimulateResponseDTO {
  return {
    purchaseName: output.purchaseName,
    paymentMode: output.paymentMode,
    liquidityImpact: {
      availableLiquidityPaise: output.liquidityImpact.availableLiquidityPaise.toString(),
      postPurchaseAvailablePaise: output.liquidityImpact.postPurchaseAvailablePaise.toString(),
      emergencyReservePaise: output.liquidityImpact.emergencyReservePaise.toString(),
      bufferBreached: output.liquidityImpact.bufferBreached,
      reserveDeficitPaise: output.liquidityImpact.reserveDeficitPaise.toString(),
      insufficientLiquidity: output.liquidityImpact.insufficientLiquidity,
      assessment: output.liquidityImpact.assessment,
    },
    cashFeasibility: output.cashFeasibility
      ? {
          monthsUntilPurchase: output.cashFeasibility.monthsUntilPurchase,
          freeCashAboveReservePaise: output.cashFeasibility.freeCashAboveReservePaise.toString(),
          accumulableBeforePurchasePaise:
            output.cashFeasibility.accumulableBeforePurchasePaise.toString(),
          maxFundableWithoutReserveBreachPaise:
            output.cashFeasibility.maxFundableWithoutReserveBreachPaise.toString(),
          requiredMonthlyAccumulationPaise:
            output.cashFeasibility.requiredMonthlyAccumulationPaise.toString(),
          availableMonthlySavingsPaise:
            output.cashFeasibility.availableMonthlySavingsPaise.toString(),
          monthlyAccumulationShortfallPaise:
            output.cashFeasibility.monthlyAccumulationShortfallPaise.toString(),
          totalAccumulationShortfallPaise:
            output.cashFeasibility.totalAccumulationShortfallPaise.toString(),
          feasible: output.cashFeasibility.feasible,
          preservesEmergencyReserve: output.cashFeasibility.preservesEmergencyReserve,
        }
      : null,
    emiImpact: output.emiImpact
      ? {
          proposedPrincipalPaise: output.emiImpact.proposedPrincipalPaise.toString(),
          monthlyEmiPaise: output.emiImpact.monthlyEmiPaise.toString(),
          totalRepaymentPaise: output.emiImpact.totalRepaymentPaise.toString(),
          totalInterestPaise: output.emiImpact.totalInterestPaise.toString(),
          sustainability: output.emiImpact.sustainability,
          personalizedFoirPercent: output.emiImpact.personalizedFoirPercent,
          remainingMonthlyCashPaise: output.emiImpact.remainingMonthlyCashPaise.toString(),
          downPaymentLiquidityPaise: output.emiImpact.downPaymentLiquidityPaise.toString(),
        }
      : null,
    goalImpacts: output.goalImpacts.map((g) => ({
      goalId: g.goalId,
      goalName: g.goalName,
      priorityTier: g.priorityTier,
      baselineMonthlyContributionPaise: g.baselineMonthlyContributionPaise.toString(),
      adjustedMonthlyContributionPaise: g.adjustedMonthlyContributionPaise.toString(),
      baselineMonthsToComplete: g.baselineMonthsToComplete,
      projectedMonthsToComplete: g.projectedMonthsToComplete,
      baselineCompletionDate: g.baselineCompletionDate,
      projectedCompletionDate: g.projectedCompletionDate,
      delayMonths: g.delayMonths,
      contributionDivertedPaise: g.contributionDivertedPaise.toString(),
    })),
    assumptions: [...output.assumptions],
    explanation: {
      summary: output.explanation.summary,
      evidence: [...output.explanation.evidence],
    },
  };
}

/**
 * Coordinates Module D Goal Planner persistence with Module B (CashFlowBaseline)
 * and Module C (EmiSimulatorPort) to run deterministic purchase simulations.
 */
export class PurchaseSimulatorService implements IPurchaseSimulatorService {
  constructor(
    private readonly goalService: IGoalPlannerService,
    private readonly baselineProvider?: ICashFlowBaselineProvider,
    private readonly emiPort?: EmiSimulatorPort,
  ) {}

  async simulate(
    userId: string,
    input: ValidatedPurchaseSimulateInput,
    token?: string,
  ): Promise<PurchaseSimulateResponseDTO> {
    // 1. Load caller's owned active goals & verify every targetGoalIds entry belongs to caller
    const ownedGoals = await this.goalService.getOwnedGoalsForDomain(userId, token);
    const ownedIds = new Set(ownedGoals.map((g) => g.id.toLowerCase()));
    for (const targetId of input.targetGoalIds) {
      if (!ownedIds.has(targetId.toLowerCase())) {
        throw new GoalNotFoundError(`Target financial goal '${targetId}' not found`);
      }
    }

    // 2. Resolve cash-flow baseline (explicit manualBaseline OR live Module B provider; else fail closed)
    let baseline: CashFlowBaselineInput | undefined = input.manualBaseline;
    if (!baseline && this.baselineProvider) {
      const baselineRes = await this.baselineProvider.getBaseline(userId, token);
      if (baselineRes.status === 'ready') {
        baseline = baselineRes.value;
      }
    }

    if (!baseline) {
      throw new DependencyUnavailableError(
        'cash_flow_baseline_unavailable',
        'Live cash-flow baseline (Module B) is unavailable; provide manualBaseline to simulate',
      );
    }

    // 3. Execute pure domain engine (delegates EMI strictly to Module C port)
    const domainResult = await simulatePurchase({
      purchaseName: input.purchaseName,
      purchaseAmountPaise: input.purchaseAmountPaise,
      paymentMode: input.paymentMode,
      downPaymentPaise: input.downPaymentPaise,
      annualInterestRateBasisPoints: input.annualInterestRateBasisPoints,
      tenureMonths: input.tenureMonths,
      targetGoalIds: input.targetGoalIds,
      proposedDate: input.proposedDate,
      asOfDate: input.asOfDate,
      baseline,
      activeGoals: ownedGoals,
      baselineMonthlySavingsPaise: input.baselineMonthlySavingsPaise,
      reserveReplenishmentMonths: input.reserveReplenishmentMonths,
      emiPort: this.emiPort,
    });

    if (domainResult.status === 'unavailable') {
      throw new DependencyUnavailableError(
        'emi_module_unavailable',
        'EMI simulator (Module C) is currently unavailable',
      );
    }

    return mapDomainSimulationToDTO(domainResult.value);
  }
}
