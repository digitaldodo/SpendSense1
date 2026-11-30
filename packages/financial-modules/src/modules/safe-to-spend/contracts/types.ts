import type {
  FinancialFact,
  ExplainableOutput,
  Paise,
  TaxPeriod,
  TransactionReference,
  UserReference,
  ModuleResult,
} from '../../../shared/contracts.js';

export interface SafeToSpendInput { balancePaise: Paise; fixedCommitmentsPaise: readonly Paise[]; essentialsPaise: readonly Paise[]; goalAllocationsPaise: readonly Paise[]; discretionaryForecastPaise: Paise; forecastUncertainty: number; riskTolerance: number; }
export interface Output { safeToSpendPaise: Paise; explanation: ExplainableOutput; }
export interface GoalInput { readonly id: string; readonly amountPaise: Paise; readonly targetDate: string; readonly priorityTier: 1 | 2 | 3; readonly monthlyContributionPaise: Paise; }
export interface GoalProgress { readonly id: string; readonly progressPaise: Paise; readonly shortfallPaise: Paise; readonly delayMonths?: number; }
export interface FireScenario { readonly id: string; readonly retirementCorpusPaise?: Paise; readonly requiredMonthlySavingsPaise?: Paise; readonly assumptions: Readonly<Record<string, number>>; }
export interface DailySpend { readonly date: string; readonly amountPaise: Paise; }
export interface ForecastPoint { readonly date: string; readonly predictedAmountPaise?: Paise; readonly intervalPaise?: readonly [Paise, Paise]; }
export interface RecurringTransaction { readonly id: TransactionReference; readonly merchantReference: string; readonly amountPaise: Paise; readonly date: string; }
export interface RecurringCandidate { readonly merchantReference: string; readonly expectedAmountPaise?: Paise; readonly expectedIntervalDays?: number; readonly anomalyScore?: number; readonly reviewStatus: 'needs_review' | 'confirmed' | 'dismissed'; }
export interface CategoryRecommendation { readonly categoryReference: string; readonly confidence: number; readonly evidence: readonly string[]; }
export interface Intervention { readonly trigger: string; readonly message: string; readonly channel: 'in_app' | 'notification' | 'email'; readonly feedback?: 'helpful' | 'dismissed'; }

export type CashFlowCommitmentKind =
  | 'expected_income'
  | 'recurring_bill'
  | 'one_off_bill'
  | 'cash_buffer'
  | 'pay_cycle_config';

export type CommitmentCadence =
  | 'once'
  | 'weekly'
  | 'biweekly'
  | 'monthly'
  | 'quarterly'
  | 'annual';

export interface CashFlowCommitmentRecord {
  readonly id: string;
  readonly user_id: string;
  readonly kind: CashFlowCommitmentKind;
  readonly label: string;
  readonly amount_paise: string;
  readonly cadence: CommitmentCadence;
  readonly due_date: string | null;
  readonly due_day_of_month: number | null;
  readonly category_id: string | null;
  readonly merchant_hint: string | null;
  readonly is_active: boolean;
  readonly notes: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface EmiObligationItem {
  readonly id: string;
  readonly lender: string;
  readonly monthlyEmiPaise: Paise;
  readonly dueDayOfMonth: number;
  readonly remainingMonths: number;
}

export interface EmiObligationsResponse {
  readonly totalMonthlyEmiPaise: Paise;
  readonly obligations: readonly EmiObligationItem[];
}

export interface EmiCommitmentProvider {
  getActiveObligations(userId: string, token?: string): Promise<EmiObligationsResponse>;
}

export interface ScheduledGoalItem {
  readonly id: string;
  readonly name: string;
  readonly priorityTier: 1 | 2 | 3;
  readonly monthlyContributionPaise: Paise;
  readonly targetDate: string;
  readonly recordedThisCyclePaise?: Paise;
}

export interface ScheduledSavingsResponse {
  readonly totalMonthlyContributionPaise: Paise;
  readonly goals: readonly ScheduledGoalItem[];
}

export interface GoalCommitmentProvider {
  getScheduledSavings(userId: string, token?: string): Promise<ScheduledSavingsResponse>;
}

export interface ExcludedAlreadyPaidItem {
  readonly commitmentId: string;
  readonly kind: 'bill' | 'expected_income' | 'emi' | 'goal';
  readonly label: string;
  readonly amountPaise: bigint;
  readonly matchedTransactionId: string | null;
  readonly reason: string;
}

export interface SafeToSpendResult {
  readonly availableBalancePaise: Paise;
  readonly expectedIncomePaise: Paise;
  readonly unpaidBillsPaise: Paise;
  readonly essentialForecastPaise: Paise;
  readonly activeEmisPaise: Paise;
  readonly scheduledSavingsPaise: Paise;
  readonly cashBufferPaise: Paise;
  readonly safeToSpendPaise: Paise;
  readonly excludedAlreadyPaidItems: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly amountPaise: Paise;
    readonly reason: string;
  }>;
  readonly assumptions: readonly string[];
}

export interface CashFlowBaseline {
  readonly avgMonthlyNetIncomePaise: Paise;
  readonly essentialMonthlyBaselinePaise: Paise;
  readonly currentAvailableLiquidityPaise: Paise;
  readonly emergencyReservePaise: Paise;
  readonly monthsObserved: number;
}

export interface SafeToSpendLedgerTransaction {
  readonly id: string;
  readonly type: 'income' | 'expense';
  readonly amountPaise: bigint;
  readonly transactionDate: string; // YYYY-MM-DD (IST)
  readonly categoryId?: string | null;
  readonly categoryName?: string | null;
  readonly necessity: 'essential' | 'optional' | 'luxury' | null;
  readonly description?: string | null;
  readonly isInternalTransfer?: boolean;
}

export interface SafeToSpendWhatIfOverrides {
  readonly extraIncomePaise?: bigint;
  readonly extraExpensePaise?: bigint;
  readonly bufferOverridePaise?: bigint;
  readonly excludeCommitmentIds?: readonly string[];
}

export interface SafeToSpendEvaluationInput {
  readonly asOfDate: string; // YYYY-MM-DD (IST)
  readonly balancesConfigured: boolean;
  readonly availableBalancePaise: bigint;
  readonly payCycleDay?: number;
  readonly nextIncomeDateOverride?: string | null;
  readonly commitments: readonly CashFlowCommitmentRecord[];
  readonly transactions: readonly SafeToSpendLedgerTransaction[];
  readonly activeEmis?: readonly EmiObligationItem[];
  readonly scheduledGoals?: readonly ScheduledGoalItem[];
  readonly whatIf?: SafeToSpendWhatIfOverrides;
}

export interface SafeToSpendEvaluation {
  readonly cycleStart: string;
  readonly nextIncomeDate: string;
  readonly daysRemaining: number;
  readonly availableBalancePaise: bigint;
  readonly expectedIncomePaise: bigint;
  readonly unpaidBillsPaise: bigint;
  readonly remainingEssentialForecastPaise: bigint;
  readonly essentialForecastLowerPaise: bigint;
  readonly essentialForecastUpperPaise: bigint;
  readonly activeEmisPaise: bigint;
  readonly scheduledGoalSavingsPaise: bigint;
  readonly cashBufferPaise: bigint;
  readonly safeToSpendPaise: bigint;
  readonly dailyAllowancePaise: bigint;
  readonly excludedAlreadyPaid: readonly ExcludedAlreadyPaidItem[];
  readonly assumptions: readonly string[];
  readonly explanation: ExplainableOutput;
}

export type SafeToSpendModuleResult = ModuleResult<SafeToSpendEvaluation>;
