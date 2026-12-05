import type { GoalPriorityTier } from '../goal-planner/types';

export type PaymentMode = 'cash' | 'emi';

export type LiquidityAssessment =
  | 'comfortable'
  | 'buffer_breached'
  | 'insufficient_cash';

export type EmiSustainability = 'comfortable' | 'stretched' | 'unsustainable';

export type PurchaseSimulateUnavailableReason =
  | 'cash_flow_baseline_unavailable'
  | 'emi_module_unavailable';

export interface ManualCashFlowBaselineInput {
  avgMonthlyNetIncomePaise: string;
  essentialMonthlyBaselinePaise: string;
  currentAvailableLiquidityPaise: string;
  emergencyReservePaise: string;
  existingEmisPaise?: string;
}

export interface PurchaseSimulateRequest {
  purchaseName: string;
  purchaseAmountPaise: string;
  paymentMode: PaymentMode;
  downPaymentPaise?: string;
  annualInterestRateBps?: number;
  tenureMonths?: number;
  targetGoalIds: string[];
  proposedDate: string;
  asOfDate?: string;
  baselineMonthlySavingsPaise?: string;
  reserveReplenishmentMonths?: number;
  manualBaseline?: ManualCashFlowBaselineInput;
}

export interface LiquidityImpactDTO {
  availableLiquidityPaise: string;
  postPurchaseAvailablePaise: string;
  emergencyReservePaise: string;
  bufferBreached: boolean;
  reserveDeficitPaise: string;
  insufficientLiquidity: boolean;
  assessment: LiquidityAssessment;
}

export interface CashAccumulationFeasibilityDTO {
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
}

export interface EmiImpactDTO {
  proposedPrincipalPaise: string;
  monthlyEmiPaise: string;
  totalRepaymentPaise: string;
  totalInterestPaise: string;
  sustainability: EmiSustainability;
  personalizedFoirPercent: number;
  remainingMonthlyCashPaise: string;
  downPaymentLiquidityPaise: string;
}

export interface GoalImpactDTO {
  goalId: string;
  goalName: string;
  priorityTier: GoalPriorityTier;
  baselineMonthlyContributionPaise: string;
  adjustedMonthlyContributionPaise: string;
  baselineMonthsToComplete: number | null;
  projectedMonthsToComplete: number | null;
  baselineCompletionDate: string | null;
  projectedCompletionDate: string | null;
  delayMonths: number | null;
  contributionDivertedPaise: string;
}

export interface PurchaseSimulateResponseDTO {
  purchaseName: string;
  paymentMode: PaymentMode;
  liquidityImpact: LiquidityImpactDTO;
  cashFeasibility: CashAccumulationFeasibilityDTO | null;
  emiImpact: EmiImpactDTO | null;
  goalImpacts: GoalImpactDTO[];
  assumptions: string[];
  explanation: {
    summary: string;
    evidence: string[];
  };
}

export interface PurchaseSimulateReadyResponse {
  status: 'ready';
  value: PurchaseSimulateResponseDTO;
}

export interface PurchaseSimulateUnavailableResponse {
  statusCode: 422;
  error: string;
  status: 'unavailable';
  reason: PurchaseSimulateUnavailableReason;
  message: string;
}
