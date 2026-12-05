/**
 * Purchase Simulator — Domain Types (Module D)
 *
 * Pure domain types use bigint for all monetary amounts.
 * External EMI simulation is strictly delegated via EmiSimulatorPort (Module C);
 * Module D never implements a competing EMI formula.
 */

import type { ExplainableOutput } from '../../../shared/contracts.js';
import type { GoalInput } from '../../goal-planner/contracts/types.js';

export type PaymentMode = 'cash' | 'emi';

// ---------------------------------------------------------------------------
// CashFlowBaseline input (supplied from Module B or manual baseline fallback)
// ---------------------------------------------------------------------------

export interface CashFlowBaselineInput {
  readonly avgMonthlyNetIncomePaise: bigint;
  readonly essentialMonthlyBaselinePaise: bigint;
  readonly currentAvailableLiquidityPaise: bigint;
  readonly emergencyReservePaise: bigint;
  readonly existingEmisPaise: bigint;
  readonly source: 'live' | 'manual_user_input';
}

// ---------------------------------------------------------------------------
// External EMI Simulator Port (delegates to Module C)
// ---------------------------------------------------------------------------

export type EmiSustainability = 'comfortable' | 'stretched' | 'unsustainable';

export interface EmiSimulatorPortInput {
  readonly netMonthlyIncomePaise: bigint;
  readonly existingEmisPaise: bigint;
  readonly essentialsPaise: bigint;
  readonly proposedPrincipalPaise: bigint;
  readonly annualInterestRateBasisPoints: number; // 0..5000
  readonly tenureMonths: number;                  // 1..480
  readonly emergencyFundPaise: bigint;
}

export interface EmiSimulatorResult {
  readonly monthlyEmiPaise: bigint;
  readonly totalRepaymentPaise: bigint;
  readonly totalInterestPaise: bigint;
  readonly sustainability: EmiSustainability;
  readonly personalizedFoirPercent: number;
  readonly remainingMonthlyCashPaise: bigint;
}

export type EmiSimulatorPortResult =
  | { readonly status: 'ready'; readonly value: EmiSimulatorResult }
  | { readonly status: 'unavailable'; readonly reason: string };

export interface EmiSimulatorPort {
  evaluate(input: EmiSimulatorPortInput): Promise<EmiSimulatorPortResult>;
}

// ---------------------------------------------------------------------------
// Purchase Simulation Output Structures
// ---------------------------------------------------------------------------

export type LiquidityAssessment =
  | 'comfortable'
  | 'buffer_breached'
  | 'insufficient_cash';

export interface LiquidityImpact {
  readonly availableLiquidityPaise: bigint;
  /** Available liquidity minus upfront cash outflow (may be negative). */
  readonly postPurchaseAvailablePaise: bigint;
  readonly emergencyReservePaise: bigint;
  /** True only when emergencyReservePaise > 0 and postPurchaseAvailablePaise < emergencyReservePaise. */
  readonly bufferBreached: boolean;
  /** How far below emergencyReservePaise liquidity falls (0n if not breached). */
  readonly reserveDeficitPaise: bigint;
  /** True when postPurchaseAvailablePaise < 0n (cannot cover upfront outflow with cash on hand). */
  readonly insufficientLiquidity: boolean;
  readonly assessment: LiquidityAssessment;
}

export interface EmiImpact {
  readonly proposedPrincipalPaise: bigint;
  readonly monthlyEmiPaise: bigint;
  readonly totalRepaymentPaise: bigint;
  readonly totalInterestPaise: bigint;
  readonly sustainability: EmiSustainability;
  readonly personalizedFoirPercent: number;
  readonly remainingMonthlyCashPaise: bigint;
  /** Available liquidity after upfront down payment (may be negative). */
  readonly downPaymentLiquidityPaise: bigint;
}

export interface GoalImpact {
  readonly goalId: string;
  readonly goalName: string;
  readonly priorityTier: 1 | 2 | 3;
  readonly baselineMonthlyContributionPaise: bigint;
  readonly adjustedMonthlyContributionPaise: bigint;
  readonly baselineMonthsToComplete: number | null;
  readonly projectedMonthsToComplete: number | null;
  readonly baselineCompletionDate: string | null;
  readonly projectedCompletionDate: string | null;
  readonly delayMonths: number | null;
  /** Total paise diverted from this goal during the purchase accumulation/EMI window. */
  readonly contributionDivertedPaise: bigint;
}

export interface PurchaseSimulatorInput {
  readonly purchaseName: string;
  readonly purchaseAmountPaise: bigint;
  readonly paymentMode: PaymentMode;
  /** EMI only: upfront down payment (defaults to 0n). */
  readonly downPaymentPaise?: bigint;
  /** EMI only: annual interest rate in basis points (0..5000). */
  readonly annualInterestRateBasisPoints?: number;
  /** EMI only: loan tenure in months (1..480). */
  readonly tenureMonths?: number;
  /** Goal IDs whose timelines should be reported in goalImpacts. */
  readonly targetGoalIds: readonly string[];
  /** Proposed purchase date (YYYY-MM-DD IST). */
  readonly proposedDate: string;
  /** Simulation reference date (YYYY-MM-DD IST). Defaults to today IST. */
  readonly asOfDate?: string;
  readonly baseline: CashFlowBaselineInput;
  readonly activeGoals: readonly GoalInput[];
  /**
   * Optional explicit monthly savings pool override; defaults to
   * max(0, avgMonthlyNetIncome - essentialMonthlyBaseline - existingEmis).
   */
  readonly baselineMonthlySavingsPaise?: bigint;
  /**
   * Cash mode Condition C1: optional number of months over which to replenish
   * a breached emergency reserve. Omitting (or 0) keeps ongoing goal contributions unchanged.
   */
  readonly reserveReplenishmentMonths?: number;
  /** Required when paymentMode === 'emi'; fails closed if omitted or unavailable. */
  readonly emiPort?: EmiSimulatorPort;
}

export interface CashAccumulationFeasibility {
  readonly monthsUntilPurchase: number;
  /** Liquid funds currently held above the emergency reserve. */
  readonly freeCashAboveReservePaise: bigint;
  /** Total savings accumulable before proposedDate under baseline monthly savings. */
  readonly accumulableBeforePurchasePaise: bigint;
  /**
   * Maximum purchase amount fundable by proposedDate from free cash + monthly savings
   * without breaching the emergency reserve or borrowing.
   */
  readonly maxFundableWithoutReserveBreachPaise: bigint;
  /** Monthly diversion needed over monthsUntilPurchase (0n if covered by free cash or immediate). */
  readonly requiredMonthlyAccumulationPaise: bigint;
  /** Modeled baseline monthly savings pool available for accumulation/goals. */
  readonly availableMonthlySavingsPaise: bigint;
  /** Monthly funding gap: max(0, requiredMonthlyAccumulationPaise - availableMonthlySavingsPaise). */
  readonly monthlyAccumulationShortfallPaise: bigint;
  /** Total gap above reserve-preserving capacity: max(0, purchaseAmountPaise - maxFundableWithoutReserveBreachPaise). */
  readonly totalAccumulationShortfallPaise: bigint;
  /**
   * True when the purchase can be executed under the modeled baseline without borrowing:
   * - Immediate (months === 0): availableLiquidityPaise >= purchaseAmountPaise
   * - Future (months >= 1): Condition A, or requiredMonthlyAccumulationPaise <= availableMonthlySavingsPaise
   */
  readonly feasible: boolean;
  /** True when the purchase preserves the full emergencyReservePaise without reserve drawdown. */
  readonly preservesEmergencyReserve: boolean;
}

export interface PurchaseSimulateOutput {
  readonly purchaseName: string;
  readonly paymentMode: PaymentMode;
  readonly liquidityImpact: LiquidityImpact;
  /** Populated for cash simulations; null for EMI simulations. */
  readonly cashFeasibility: CashAccumulationFeasibility | null;
  readonly emiImpact: EmiImpact | null;
  readonly goalImpacts: readonly GoalImpact[];
  readonly assumptions: readonly string[];
  readonly explanation: ExplainableOutput;
}

export type PurchaseSimulateResult =
  | { readonly status: 'ready'; readonly value: PurchaseSimulateOutput }
  | { readonly status: 'unavailable'; readonly reason: 'emi_module_unavailable' };

/** Backwards-compatible alias expected by the Service/FinancialModule scaffold. */
export type Output = PurchaseSimulateResult;
