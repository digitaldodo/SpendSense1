/**
 * Purchase Simulator — Domain-Facing Provider & Paise Boundary Adapters (Module D)
 *
 * Bridges pure bigint simulation functions with:
 * - FinancialModule Provider interface (PurchaseSimulatorProvider)
 * - Branded Paise (number) adapters for Module B (CashFlowBaseline) and Module C (EmiSimulatorProvider)
 */

import type { ExplainableOutput, ModelMetadata, Paise } from '../../../shared/contracts.js';
import type { Provider } from '../application/service.js';
import type { PaiseGoalInput } from '../../goal-planner/adapters/provider.js';
import { paiseGoalToDomain } from '../../goal-planner/adapters/provider.js';
import {
  bigIntToPaise,
  bigIntToSignedPaise,
  paiseToBigInt,
  signedPaiseToBigInt,
} from '../../goal-planner/domain/calculations.js';
import type {
  CashFlowBaselineInput,
  EmiSimulatorPort,
  EmiSimulatorPortInput,
  EmiSimulatorPortResult,
  EmiSustainability,
  GoalImpact,
  LiquidityAssessment,
  PaymentMode,
  PurchaseSimulateOutput,
  PurchaseSimulateResult,
  PurchaseSimulatorInput,
} from '../contracts/types.js';
import {
  simulateCashPurchase,
  simulateEmiPurchase,
  simulatePurchase,
} from '../domain/calculations.js';

export type { Provider };

// ---------------------------------------------------------------------------
// PurchaseSimulatorProvider (domain Provider implementation)
// ---------------------------------------------------------------------------

export const PURCHASE_SIMULATOR_MODEL: ModelMetadata = {
  modelId: 'module-d-purchase-simulator',
  version: '1.0.0',
  method: 'deterministic-counterfactual-bigint',
};

export class PurchaseSimulatorProvider implements Provider {
  readonly model: ModelMetadata = PURCHASE_SIMULATOR_MODEL;

  constructor(private readonly defaultEmiPort?: EmiSimulatorPort) {}

  async evaluate(input: PurchaseSimulatorInput): Promise<PurchaseSimulateResult> {
    const resolvedInput: PurchaseSimulatorInput =
      input.emiPort || !this.defaultEmiPort
        ? input
        : { ...input, emiPort: this.defaultEmiPort };
    return simulatePurchase(resolvedInput);
  }

  evaluateCash(input: PurchaseSimulatorInput): PurchaseSimulateOutput {
    return simulateCashPurchase(input);
  }

  async evaluateEmi(input: PurchaseSimulatorInput): Promise<PurchaseSimulateResult> {
    const resolvedInput: PurchaseSimulatorInput =
      input.emiPort || !this.defaultEmiPort
        ? input
        : { ...input, emiPort: this.defaultEmiPort };
    return simulateEmiPurchase(resolvedInput);
  }
}

// ---------------------------------------------------------------------------
// Module C Paise-Contract Adapter (EmiSimulatorProvider -> EmiSimulatorPort)
// ---------------------------------------------------------------------------

/**
 * Matches the Module C integration contract shape documented in team/integration-contracts.md.
 * Uses branded Paise (number) at the Module C boundary.
 *
 * NOTE (Unresolved cross-module contract in scaffold):
 * packages/financial-modules/src/modules/emi-affordability/contracts/types.ts still reflects
 * the unimplemented scaffold (proposedEmiPaise, essentialsPaise: Paise[], and no monthlyEmiPaise
 * or remainingMonthlyCashPaise in Output). Until Module C freezes and implements its domain
 * provider, Module D isolates this dependency behind ExternalPaiseEmiProvider / EmiSimulatorPort
 * and fails closed whenever Module C is unavailable.
 */
export interface ExternalPaiseEmiInput {
  readonly netMonthlyIncomePaise: Paise;
  readonly existingEmisPaise: readonly Paise[];
  readonly fixedObligationsPaise: readonly Paise[];
  readonly essentialsPaise: Paise;
  readonly proposedPrincipalPaise: Paise;
  readonly annualInterestRateBasisPoints: number;
  readonly tenureMonths: number;
  readonly emergencyFundPaise: Paise;
}

export interface ExternalPaiseEmiOutput {
  readonly monthlyEmiPaise: Paise;
  readonly totalRepaymentPaise: Paise;
  readonly totalInterestPaise: Paise;
  readonly sustainability: EmiSustainability;
  readonly personalizedFoirPercent: number;
  readonly remainingMonthlyCashPaise: Paise;
}

export type ExternalPaiseEmiProviderResult =
  | { readonly status: 'ready'; readonly value: ExternalPaiseEmiOutput }
  | { readonly status: 'unavailable'; readonly reason: string };

export interface ExternalPaiseEmiProvider {
  evaluate(input: ExternalPaiseEmiInput): Promise<ExternalPaiseEmiProviderResult>;
}

/**
 * Adapts a Paise-based Module C provider into Module D's bigint EmiSimulatorPort.
 * Fails closed when the upstream provider returns unavailable or throws/misses.
 */
export function createPaiseEmiSimulatorPort(
  externalProvider?: ExternalPaiseEmiProvider,
): EmiSimulatorPort {
  return {
    async evaluate(input: EmiSimulatorPortInput): Promise<EmiSimulatorPortResult> {
      if (!externalProvider) {
        return { status: 'unavailable', reason: 'emi_module_unavailable' };
      }

      const result = await externalProvider.evaluate({
        netMonthlyIncomePaise: bigIntToPaise(input.netMonthlyIncomePaise),
        existingEmisPaise:
          input.existingEmisPaise > 0n ? [bigIntToPaise(input.existingEmisPaise)] : [],
        fixedObligationsPaise: [],
        essentialsPaise: bigIntToPaise(input.essentialsPaise),
        proposedPrincipalPaise: bigIntToPaise(input.proposedPrincipalPaise),
        annualInterestRateBasisPoints: input.annualInterestRateBasisPoints,
        tenureMonths: input.tenureMonths,
        emergencyFundPaise: bigIntToPaise(input.emergencyFundPaise),
      });

      if (result.status === 'unavailable') {
        return { status: 'unavailable', reason: result.reason };
      }

      return {
        status: 'ready',
        value: {
          monthlyEmiPaise: paiseToBigInt(result.value.monthlyEmiPaise),
          totalRepaymentPaise: paiseToBigInt(result.value.totalRepaymentPaise),
          totalInterestPaise: paiseToBigInt(result.value.totalInterestPaise),
          sustainability: result.value.sustainability,
          personalizedFoirPercent: result.value.personalizedFoirPercent,
          remainingMonthlyCashPaise: signedPaiseToBigInt(
            result.value.remainingMonthlyCashPaise,
          ),
        },
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Paise Boundary Types & Evaluation Adapter for PurchaseSimulator
// ---------------------------------------------------------------------------

export interface PaiseCashFlowBaselineInput {
  readonly avgMonthlyNetIncomePaise: Paise;
  readonly essentialMonthlyBaselinePaise: Paise;
  readonly currentAvailableLiquidityPaise: Paise;
  readonly emergencyReservePaise: Paise;
  readonly existingEmisPaise: Paise;
  readonly source: 'live' | 'manual_user_input';
}

export interface PaisePurchaseSimulatorInput {
  readonly purchaseName: string;
  readonly purchaseAmountPaise: Paise;
  readonly paymentMode: PaymentMode;
  readonly downPaymentPaise?: Paise;
  readonly annualInterestRateBasisPoints?: number;
  readonly tenureMonths?: number;
  readonly targetGoalIds: readonly string[];
  readonly proposedDate: string;
  readonly asOfDate?: string;
  readonly baseline: PaiseCashFlowBaselineInput;
  readonly activeGoals: readonly PaiseGoalInput[];
  readonly baselineMonthlySavingsPaise?: Paise;
  readonly reserveReplenishmentMonths?: number;
  readonly emiPort?: EmiSimulatorPort;
}

export interface PaiseLiquidityImpact {
  readonly availableLiquidityPaise: Paise;
  readonly postPurchaseAvailablePaise: Paise;
  readonly emergencyReservePaise: Paise;
  readonly bufferBreached: boolean;
  readonly reserveDeficitPaise: Paise;
  readonly insufficientLiquidity: boolean;
  readonly assessment: LiquidityAssessment;
}

export interface PaiseEmiImpact {
  readonly proposedPrincipalPaise: Paise;
  readonly monthlyEmiPaise: Paise;
  readonly totalRepaymentPaise: Paise;
  readonly totalInterestPaise: Paise;
  readonly sustainability: EmiSustainability;
  readonly personalizedFoirPercent: number;
  readonly remainingMonthlyCashPaise: Paise;
  readonly downPaymentLiquidityPaise: Paise;
}

export interface PaiseGoalImpact {
  readonly goalId: string;
  readonly goalName: string;
  readonly priorityTier: 1 | 2 | 3;
  readonly baselineMonthlyContributionPaise: Paise;
  readonly adjustedMonthlyContributionPaise: Paise;
  readonly baselineMonthsToComplete: number | null;
  readonly projectedMonthsToComplete: number | null;
  readonly baselineCompletionDate: string | null;
  readonly projectedCompletionDate: string | null;
  readonly delayMonths: number | null;
  readonly contributionDivertedPaise: Paise;
}

export interface PaiseCashAccumulationFeasibility {
  readonly monthsUntilPurchase: number;
  readonly freeCashAboveReservePaise: Paise;
  readonly accumulableBeforePurchasePaise: Paise;
  readonly maxFundableWithoutReserveBreachPaise: Paise;
  readonly requiredMonthlyAccumulationPaise: Paise;
  readonly availableMonthlySavingsPaise: Paise;
  readonly monthlyAccumulationShortfallPaise: Paise;
  readonly totalAccumulationShortfallPaise: Paise;
  readonly feasible: boolean;
  readonly preservesEmergencyReserve: boolean;
}

export interface PaisePurchaseSimulateOutput {
  readonly purchaseName: string;
  readonly paymentMode: PaymentMode;
  readonly liquidityImpact: PaiseLiquidityImpact;
  readonly cashFeasibility: PaiseCashAccumulationFeasibility | null;
  readonly emiImpact: PaiseEmiImpact | null;
  readonly goalImpacts: readonly PaiseGoalImpact[];
  readonly assumptions: readonly string[];
  readonly explanation: ExplainableOutput;
}

export type PaisePurchaseSimulateResult =
  | { readonly status: 'ready'; readonly value: PaisePurchaseSimulateOutput }
  | { readonly status: 'unavailable'; readonly reason: 'emi_module_unavailable' };

export function paiseBaselineToDomain(
  baseline: PaiseCashFlowBaselineInput,
): CashFlowBaselineInput {
  return {
    avgMonthlyNetIncomePaise: paiseToBigInt(baseline.avgMonthlyNetIncomePaise),
    essentialMonthlyBaselinePaise: paiseToBigInt(baseline.essentialMonthlyBaselinePaise),
    currentAvailableLiquidityPaise: paiseToBigInt(baseline.currentAvailableLiquidityPaise),
    emergencyReservePaise: paiseToBigInt(baseline.emergencyReservePaise),
    existingEmisPaise: paiseToBigInt(baseline.existingEmisPaise),
    source: baseline.source,
  };
}

export function domainPurchaseOutputToPaise(
  output: PurchaseSimulateOutput,
): PaisePurchaseSimulateOutput {
  return {
    purchaseName: output.purchaseName,
    paymentMode: output.paymentMode,
    liquidityImpact: {
      availableLiquidityPaise: bigIntToPaise(output.liquidityImpact.availableLiquidityPaise),
      postPurchaseAvailablePaise: bigIntToSignedPaise(
        output.liquidityImpact.postPurchaseAvailablePaise,
      ),
      emergencyReservePaise: bigIntToPaise(output.liquidityImpact.emergencyReservePaise),
      bufferBreached: output.liquidityImpact.bufferBreached,
      reserveDeficitPaise: bigIntToPaise(output.liquidityImpact.reserveDeficitPaise),
      insufficientLiquidity: output.liquidityImpact.insufficientLiquidity,
      assessment: output.liquidityImpact.assessment,
    },
    cashFeasibility: output.cashFeasibility
      ? {
          monthsUntilPurchase: output.cashFeasibility.monthsUntilPurchase,
          freeCashAboveReservePaise: bigIntToPaise(
            output.cashFeasibility.freeCashAboveReservePaise,
          ),
          accumulableBeforePurchasePaise: bigIntToPaise(
            output.cashFeasibility.accumulableBeforePurchasePaise,
          ),
          maxFundableWithoutReserveBreachPaise: bigIntToPaise(
            output.cashFeasibility.maxFundableWithoutReserveBreachPaise,
          ),
          requiredMonthlyAccumulationPaise: bigIntToPaise(
            output.cashFeasibility.requiredMonthlyAccumulationPaise,
          ),
          availableMonthlySavingsPaise: bigIntToPaise(
            output.cashFeasibility.availableMonthlySavingsPaise,
          ),
          monthlyAccumulationShortfallPaise: bigIntToPaise(
            output.cashFeasibility.monthlyAccumulationShortfallPaise,
          ),
          totalAccumulationShortfallPaise: bigIntToPaise(
            output.cashFeasibility.totalAccumulationShortfallPaise,
          ),
          feasible: output.cashFeasibility.feasible,
          preservesEmergencyReserve: output.cashFeasibility.preservesEmergencyReserve,
        }
      : null,
    emiImpact: output.emiImpact
      ? {
          proposedPrincipalPaise: bigIntToPaise(output.emiImpact.proposedPrincipalPaise),
          monthlyEmiPaise: bigIntToPaise(output.emiImpact.monthlyEmiPaise),
          totalRepaymentPaise: bigIntToPaise(output.emiImpact.totalRepaymentPaise),
          totalInterestPaise: bigIntToPaise(output.emiImpact.totalInterestPaise),
          sustainability: output.emiImpact.sustainability,
          personalizedFoirPercent: output.emiImpact.personalizedFoirPercent,
          remainingMonthlyCashPaise: bigIntToSignedPaise(
            output.emiImpact.remainingMonthlyCashPaise,
          ),
          downPaymentLiquidityPaise: bigIntToSignedPaise(
            output.emiImpact.downPaymentLiquidityPaise,
          ),
        }
      : null,
    goalImpacts: output.goalImpacts.map((g: GoalImpact) => ({
      goalId: g.goalId,
      goalName: g.goalName,
      priorityTier: g.priorityTier,
      baselineMonthlyContributionPaise: bigIntToPaise(g.baselineMonthlyContributionPaise),
      adjustedMonthlyContributionPaise: bigIntToPaise(g.adjustedMonthlyContributionPaise),
      baselineMonthsToComplete: g.baselineMonthsToComplete,
      projectedMonthsToComplete: g.projectedMonthsToComplete,
      baselineCompletionDate: g.baselineCompletionDate,
      projectedCompletionDate: g.projectedCompletionDate,
      delayMonths: g.delayMonths,
      contributionDivertedPaise: bigIntToPaise(g.contributionDivertedPaise),
    })),
    assumptions: output.assumptions,
    explanation: output.explanation,
  };
}

export async function evaluatePurchaseSimulatorFromPaise(
  input: PaisePurchaseSimulatorInput,
  provider: PurchaseSimulatorProvider = new PurchaseSimulatorProvider(),
): Promise<PaisePurchaseSimulateResult> {
  const domainResult = await provider.evaluate({
    purchaseName: input.purchaseName,
    purchaseAmountPaise: paiseToBigInt(input.purchaseAmountPaise),
    paymentMode: input.paymentMode,
    downPaymentPaise:
      input.downPaymentPaise !== undefined
        ? paiseToBigInt(input.downPaymentPaise)
        : undefined,
    annualInterestRateBasisPoints: input.annualInterestRateBasisPoints,
    tenureMonths: input.tenureMonths,
    targetGoalIds: input.targetGoalIds,
    proposedDate: input.proposedDate,
    asOfDate: input.asOfDate,
    baseline: paiseBaselineToDomain(input.baseline),
    activeGoals: input.activeGoals.map(paiseGoalToDomain),
    baselineMonthlySavingsPaise:
      input.baselineMonthlySavingsPaise !== undefined
        ? paiseToBigInt(input.baselineMonthlySavingsPaise)
        : undefined,
    reserveReplenishmentMonths: input.reserveReplenishmentMonths,
    emiPort: input.emiPort,
  });

  if (domainResult.status === 'unavailable') {
    return domainResult;
  }

  return {
    status: 'ready',
    value: domainPurchaseOutputToPaise(domainResult.value),
  };
}
