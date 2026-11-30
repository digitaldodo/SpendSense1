import type { FinancialFact, ExplainableOutput, Paise, TaxPeriod, TransactionReference, UserReference, ModuleResult } from '../../../shared/contracts.js';

export interface SpendingForecastInput { dailySeries: readonly DailySpend[]; horizonDays: number; }
export interface Output { points: readonly ForecastPoint[]; errorEstimate?: number; }
export interface GoalInput { readonly id: string; readonly amountPaise: Paise; readonly targetDate: string; readonly priorityTier: 1 | 2 | 3; readonly monthlyContributionPaise: Paise; }
export interface GoalProgress { readonly id: string; readonly progressPaise: Paise; readonly shortfallPaise: Paise; readonly delayMonths?: number; }
export interface FireScenario { readonly id: string; readonly retirementCorpusPaise?: Paise; readonly requiredMonthlySavingsPaise?: Paise; readonly assumptions: Readonly<Record<string, number>>; }
export interface DailySpend { readonly date: string; readonly amountPaise: Paise; }
export interface ForecastPoint { readonly date: string; readonly predictedAmountPaise?: Paise; readonly intervalPaise?: readonly [Paise, Paise]; }
export interface RecurringTransaction { readonly id: TransactionReference; readonly merchantReference: string; readonly amountPaise: Paise; readonly date: string; }
export interface RecurringCandidate { readonly merchantReference: string; readonly expectedAmountPaise?: Paise; readonly expectedIntervalDays?: number; readonly anomalyScore?: number; readonly reviewStatus: 'needs_review' | 'confirmed' | 'dismissed'; }
export interface CategoryRecommendation { readonly categoryReference: string; readonly confidence: number; readonly evidence: readonly string[]; }
export interface Intervention { readonly trigger: string; readonly message: string; readonly channel: 'in_app' | 'notification' | 'email'; readonly feedback?: 'helpful' | 'dismissed'; }

export interface ForecastLedgerTransaction {
  readonly id: string;
  readonly transactionDate: string; // YYYY-MM-DD (IST)
  readonly amountPaise: bigint;
  readonly type: 'income' | 'expense';
  readonly necessity: 'essential' | 'optional' | 'luxury' | null;
  readonly isInternalTransfer?: boolean;
  readonly excludedCommitmentId?: string | null;
}

export interface SpendingForecastEvaluationInput {
  readonly asOfDate: string; // YYYY-MM-DD (IST)
  readonly horizonDays: number;
  readonly dailySeries?: ReadonlyArray<{ readonly date: string; readonly amountPaise: bigint }>;
  readonly transactions?: readonly ForecastLedgerTransaction[];
  readonly necessityFilter?: 'essential' | 'all_expense';
  readonly minHistoryDays?: number;
}

export interface SpendingForecastPointPaise {
  readonly date: string;
  readonly dayOfWeek: number; // 0 = Sun .. 6 = Sat
  readonly predictedAmountPaise: bigint;
  readonly lowerBoundPaise: bigint;
  readonly upperBoundPaise: bigint;
}

export interface SpendingForecastEvaluation {
  readonly asOfDate: string;
  readonly horizonDays: number;
  readonly necessityFilter: 'essential' | 'all_expense';
  readonly observedDaysCount: number;
  readonly activeSpendDaysCount: number;
  readonly excludedTransferCount: number;
  readonly historicalDailyMedianPaise: bigint;
  readonly historicalDailyMeanPaise: bigint;
  readonly dailyMadPaise: bigint;
  readonly totalPredictedPaise: bigint;
  readonly totalLowerPaise: bigint;
  readonly totalUpperPaise: bigint;
  readonly points: readonly SpendingForecastPointPaise[];
  readonly assumptions: readonly string[];
  readonly explanation: ExplainableOutput;
}

export type SpendingForecastModuleResult = ModuleResult<SpendingForecastEvaluation>;
