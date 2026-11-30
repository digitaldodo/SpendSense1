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

export interface CashFlowCommitmentDTO {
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

export interface ExcludedAlreadyPaidItem {
  readonly commitmentId: string;
  readonly kind: 'bill' | 'expected_income' | 'emi' | 'goal';
  readonly label: string;
  readonly amountPaise: string;
  readonly matchedTransactionId: string | null;
  readonly reason: string;
}

export interface CashFlowBaselineDTO {
  readonly avgMonthlyNetIncomePaise: string;
  readonly essentialMonthlyBaselinePaise: string;
  readonly currentAvailableLiquidityPaise: string;
  readonly emergencyReservePaise: string;
  readonly monthsObserved: number;
}

export interface SafeToSpendResponse {
  readonly status: 'ready' | 'unavailable';
  readonly reason?: 'unsupported_input';
  readonly message?: string;
  readonly cycleStart?: string;
  readonly nextIncomeDate?: string;
  readonly daysRemaining?: number;
  readonly availableBalancePaise?: string;
  readonly expectedIncomePaise?: string;
  readonly unpaidBillsPaise?: string;
  readonly remainingEssentialForecastPaise?: string;
  readonly essentialForecastLowerPaise?: string;
  readonly essentialForecastUpperPaise?: string;
  readonly activeEmisPaise?: string;
  readonly scheduledGoalSavingsPaise?: string;
  readonly cashBufferPaise?: string;
  readonly safeToSpendPaise?: string;
  readonly dailyAllowancePaise?: string;
  readonly excludedAlreadyPaid?: readonly ExcludedAlreadyPaidItem[];
  readonly assumptions?: readonly string[];
  readonly explanation?: {
    readonly summary: string;
    readonly evidence: readonly string[];
  };
  readonly cashFlowBaseline?: CashFlowBaselineDTO;
}

export interface SafeToSpendWhatIfParams {
  readonly asOfDate?: string;
  readonly extraIncomePaise?: string;
  readonly extraExpensePaise?: string;
  readonly bufferOverridePaise?: string;
  readonly excludeIds?: readonly string[];
}

export interface CreateCommitmentPayload {
  readonly kind: CashFlowCommitmentKind;
  readonly label: string;
  readonly amount_paise: string;
  readonly cadence: CommitmentCadence;
  readonly due_date?: string | null;
  readonly due_day_of_month?: number | null;
  readonly merchant_hint?: string | null;
  readonly notes?: string | null;
}
