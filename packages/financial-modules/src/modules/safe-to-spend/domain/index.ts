import type { Paise } from '../../../shared/contracts.js';
import {
  addCalendarDays,
  computeSpendingForecast,
  diffCalendarDays,
  formatPaiseINR,
  isValidCalendarDate,
} from '../../spending-forecast/domain/index.js';
import type {
  CashFlowBaseline,
  CashFlowCommitmentRecord,
  ExcludedAlreadyPaidItem,
  Output,
  SafeToSpendEvaluation,
  SafeToSpendEvaluationInput,
  SafeToSpendInput,
  SafeToSpendLedgerTransaction,
  SafeToSpendModuleResult,
  SafeToSpendResult,
} from '../contracts/types.js';

export type { SafeToSpendInput, Output } from '../contracts/types.js';

function daysInMonth(year: number, month1To12: number): number {
  return new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
}

function makeClampedDate(year: number, month1To12: number, day: number): string {
  const clampedDay = Math.max(1, Math.min(day, daysInMonth(year, month1To12)));
  return `${String(year).padStart(4, '0')}-${String(month1To12).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}

function shiftMonth(year: number, month1To12: number, deltaMonths: number): { year: number; month: number } {
  const total = year * 12 + (month1To12 - 1) + deltaMonths;
  const nextYear = Math.floor(total / 12);
  const nextMonth = (total % 12) + 1;
  return { year: nextYear, month: nextMonth };
}

export interface PayCycleWindow {
  readonly cycleStart: string;
  readonly nextIncomeDate: string;
  readonly daysRemaining: number;
}

/**
 * Resolves [cycleStart, nextIncomeDate) in IST calendar dates (YYYY-MM-DD).
 */
export function resolvePayCycleWindow(
  asOfDate: string,
  payCycleDay = 1,
  nextIncomeDateOverride?: string | null,
): PayCycleWindow | null {
  if (!isValidCalendarDate(asOfDate)) return null;
  if (!Number.isInteger(payCycleDay) || payCycleDay < 1 || payCycleDay > 31) return null;

  const [yStr, mStr] = asOfDate.split('-');
  const year = Number(yStr);
  const month = Number(mStr);

  const thisMonthStart = makeClampedDate(year, month, payCycleDay);
  let cycleStart: string;
  let defaultNextIncomeDate: string;

  if (asOfDate >= thisMonthStart) {
    cycleStart = thisMonthStart;
    const next = shiftMonth(year, month, 1);
    defaultNextIncomeDate = makeClampedDate(next.year, next.month, payCycleDay);
  } else {
    const prev = shiftMonth(year, month, -1);
    cycleStart = makeClampedDate(prev.year, prev.month, payCycleDay);
    defaultNextIncomeDate = thisMonthStart;
  }

  let nextIncomeDate = defaultNextIncomeDate;
  if (nextIncomeDateOverride && isValidCalendarDate(nextIncomeDateOverride)) {
    if (nextIncomeDateOverride <= asOfDate) {
      return null;
    }
    nextIncomeDate = nextIncomeDateOverride;
  }

  const daysRemaining = Math.max(1, diffCalendarDays(asOfDate, nextIncomeDate));
  return { cycleStart, nextIncomeDate, daysRemaining };
}

function normalizeTokenText(raw: string | null | undefined): string {
  return (raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function matchesTextHint(tx: SafeToSpendLedgerTransaction, hint: string | null | undefined, label: string): boolean {
  const desc = normalizeTokenText(tx.description);
  const cat = normalizeTokenText(tx.categoryName);
  const candidateText = `${desc} ${cat}`.trim();
  if (!candidateText) return false;

  const normalizedHint = normalizeTokenText(hint);
  if (normalizedHint.length >= 2 && candidateText.includes(normalizedHint)) {
    return true;
  }

  const normalizedLabel = normalizeTokenText(label);
  if (normalizedLabel.length >= 3 && candidateText.includes(normalizedLabel)) {
    return true;
  }

  return false;
}

function withinTolerance(txAmount: bigint, targetAmount: bigint, pctTolerance: bigint): boolean {
  if (targetAmount <= 0n) return false;
  const delta = (targetAmount * pctTolerance) / 100n;
  const minAllowed = targetAmount > delta ? targetAmount - delta : 1n;
  const maxAllowed = targetAmount + delta;
  return txAmount >= minAllowed && txAmount <= maxAllowed;
}

function findMatchingTransaction(
  candidates: readonly SafeToSpendLedgerTransaction[],
  usedTxIds: ReadonlySet<string>,
  opts: {
    type: 'income' | 'expense';
    amountPaise: bigint;
    categoryId?: string | null;
    merchantHint?: string | null;
    label: string;
    pctTolerance: bigint;
  },
): SafeToSpendLedgerTransaction | null {
  for (const tx of candidates) {
    if (usedTxIds.has(tx.id)) continue;
    if (tx.isInternalTransfer) continue;
    if (tx.type !== opts.type) continue;

    // 1. Exact category + exact amount match
    if (opts.categoryId && tx.categoryId === opts.categoryId && tx.amountPaise === opts.amountPaise) {
      return tx;
    }

    // 2. Hint/label text match + amount within tolerance
    if (
      matchesTextHint(tx, opts.merchantHint, opts.label) &&
      withinTolerance(tx.amountPaise, opts.amountPaise, opts.pctTolerance)
    ) {
      return tx;
    }
  }
  return null;
}

function isDueInCycle(
  commitment: CashFlowCommitmentRecord,
  cycleStart: string,
  nextIncomeDate: string,
): boolean {
  if (commitment.kind === 'one_off_bill' || (commitment.cadence === 'once' && commitment.due_date)) {
    if (!commitment.due_date || !isValidCalendarDate(commitment.due_date)) return false;
    return commitment.due_date >= cycleStart && commitment.due_date < nextIncomeDate;
  }
  if (commitment.cadence === 'quarterly' || commitment.cadence === 'annual') {
    if (commitment.due_date && isValidCalendarDate(commitment.due_date)) {
      return commitment.due_date >= cycleStart && commitment.due_date < nextIncomeDate;
    }
  }
  return true;
}

function scaleCommitmentAmountForCycle(
  commitment: CashFlowCommitmentRecord,
  asOfDate: string,
  nextIncomeDate: string,
): bigint {
  const base = BigInt(commitment.amount_paise);
  if (base <= 0n) return 0n;
  if (commitment.cadence === 'weekly') {
    const remainingWeeks = BigInt(Math.max(1, Math.ceil(diffCalendarDays(asOfDate, nextIncomeDate) / 7)));
    return base * remainingWeeks;
  }
  if (commitment.cadence === 'biweekly') {
    const remainingPeriods = BigInt(Math.max(1, Math.ceil(diffCalendarDays(asOfDate, nextIncomeDate) / 14)));
    return base * remainingPeriods;
  }
  return base;
}

/**
 * Deterministic integer-paise Safe-to-Spend evaluation engine.
 * Formula:
 *   SafeToSpend = AvailableBalance + ExpectedIncome - UnpaidBills
 *                 - RemainingEssentialForecast - ActiveEMIs - ScheduledGoalSavings - CashBuffer
 */
export function computeSafeToSpend(input: SafeToSpendEvaluationInput): SafeToSpendModuleResult {
  if (!input.balancesConfigured || !isValidCalendarDate(input.asOfDate) || input.availableBalancePaise < 0n) {
    return { status: 'unavailable', reason: 'unsupported_input' };
  }

  const activeCommitments = input.commitments.filter((c) => c.is_active);
  const excludedIds = new Set(input.whatIf?.excludeCommitmentIds ?? []);

  const cycleConfig = activeCommitments.find((c) => c.kind === 'pay_cycle_config');
  const payCycleDay = input.payCycleDay ?? cycleConfig?.due_day_of_month ?? 1;
  const nextIncomeOverride = input.nextIncomeDateOverride ?? cycleConfig?.due_date ?? null;

  const window = resolvePayCycleWindow(input.asOfDate, payCycleDay, nextIncomeOverride);
  if (!window) {
    return { status: 'unavailable', reason: 'unsupported_input' };
  }

  const { cycleStart, nextIncomeDate, daysRemaining } = window;
  const assumptions: string[] = [
    `Active pay cycle window: ${cycleStart} to ${nextIncomeDate} (IST), ${daysRemaining} day(s) remaining including today (${input.asOfDate}).`,
  ];

  if (!cycleConfig && input.payCycleDay === undefined) {
    assumptions.push('No explicit pay-cycle day configured; defaulting to the 1st of each month.');
  }

  const cycleTxs = input.transactions.filter(
    (t) =>
      !t.isInternalTransfer &&
      isValidCalendarDate(t.transactionDate) &&
      t.transactionDate >= cycleStart &&
      t.transactionDate <= input.asOfDate,
  );

  const usedTxIds = new Set<string>();
  const excludedAlreadyPaid: ExcludedAlreadyPaidItem[] = [];

  // 1. Expected Income within current cycle (excluding income already received in [cycleStart, asOfDate])
  let expectedIncomePaise = 0n;
  for (const c of activeCommitments) {
    if (c.kind !== 'expected_income' || excludedIds.has(c.id)) continue;
    if (!isDueInCycle(c, cycleStart, nextIncomeDate)) continue;
    const amt = BigInt(c.amount_paise);
    if (amt <= 0n) continue;

    const matched = findMatchingTransaction(cycleTxs, usedTxIds, {
      type: 'income',
      amountPaise: amt,
      categoryId: c.category_id,
      merchantHint: c.merchant_hint,
      label: c.label,
      pctTolerance: 10n,
    });

    if (matched) {
      usedTxIds.add(matched.id);
      excludedAlreadyPaid.push({
        commitmentId: c.id,
        kind: 'expected_income',
        label: c.label,
        amountPaise: amt,
        matchedTransactionId: matched.id,
        reason: `Already credited on ${matched.transactionDate} (already included in available balance)`,
      });
    } else {
      expectedIncomePaise += amt;
    }
  }
  if (input.whatIf?.extraIncomePaise && input.whatIf.extraIncomePaise > 0n) {
    expectedIncomePaise += input.whatIf.extraIncomePaise;
    assumptions.push(`Applied temporary what-if extra income of ${formatPaiseINR(input.whatIf.extraIncomePaise)}.`);
  }

  // 2. Unpaid Bills (recurring_bill + one_off_bill) with 1-to-1 double-counting exclusion
  let unpaidBillsPaise = 0n;
  for (const c of activeCommitments) {
    if ((c.kind !== 'recurring_bill' && c.kind !== 'one_off_bill') || excludedIds.has(c.id)) continue;
    if (!isDueInCycle(c, cycleStart, nextIncomeDate)) continue;
    const amt = scaleCommitmentAmountForCycle(c, input.asOfDate, nextIncomeDate);
    if (amt <= 0n) continue;

    const matched = findMatchingTransaction(cycleTxs, usedTxIds, {
      type: 'expense',
      amountPaise: amt,
      categoryId: c.category_id,
      merchantHint: c.merchant_hint,
      label: c.label,
      pctTolerance: 10n,
    });

    if (matched) {
      usedTxIds.add(matched.id);
      excludedAlreadyPaid.push({
        commitmentId: c.id,
        kind: 'bill',
        label: c.label,
        amountPaise: amt,
        matchedTransactionId: matched.id,
        reason: `Already paid on ${matched.transactionDate}`,
      });
    } else {
      unpaidBillsPaise += amt;
    }
  }
  if (input.whatIf?.extraExpensePaise && input.whatIf.extraExpensePaise > 0n) {
    unpaidBillsPaise += input.whatIf.extraExpensePaise;
    assumptions.push(`Applied temporary what-if expense of ${formatPaiseINR(input.whatIf.extraExpensePaise)}.`);
  }

  // 3. Active EMIs from Module C (excluding EMIs already paid in this cycle)
  let activeEmisPaise = 0n;
  for (const emi of input.activeEmis ?? []) {
    const amt = BigInt(emi.monthlyEmiPaise);
    if (amt <= 0n || emi.remainingMonths <= 0) continue;

    const matched = findMatchingTransaction(cycleTxs, usedTxIds, {
      type: 'expense',
      amountPaise: amt,
      merchantHint: emi.lender,
      label: `${emi.lender} emi`,
      pctTolerance: 2n,
    });

    if (matched) {
      usedTxIds.add(matched.id);
      excludedAlreadyPaid.push({
        commitmentId: emi.id,
        kind: 'emi',
        label: `${emi.lender} EMI`,
        amountPaise: amt,
        matchedTransactionId: matched.id,
        reason: `EMI already debited on ${matched.transactionDate}`,
      });
    } else {
      activeEmisPaise += amt;
    }
  }

  // 4. Scheduled Goal Savings from Module D (deduct only remaining unpaid monthly allocation)
  let scheduledGoalSavingsPaise = 0n;
  for (const goal of input.scheduledGoals ?? []) {
    const target = BigInt(goal.monthlyContributionPaise);
    if (target <= 0n) continue;
    const recorded = BigInt(goal.recordedThisCyclePaise ?? 0);
    const clampedRecorded = recorded > target ? target : recorded < 0n ? 0n : recorded;
    const remaining = target - clampedRecorded;

    if (clampedRecorded > 0n) {
      excludedAlreadyPaid.push({
        commitmentId: goal.id,
        kind: 'goal',
        label: goal.name,
        amountPaise: clampedRecorded,
        matchedTransactionId: null,
        reason: `Goal contribution already recorded this cycle`,
      });
    }
    scheduledGoalSavingsPaise += remaining;
  }

  // 5. Cash Buffer (target reserve protected from discretionary spend)
  const configuredBuffers = activeCommitments.filter((c) => c.kind === 'cash_buffer' && !excludedIds.has(c.id));
  let cashBufferPaise = configuredBuffers.reduce((acc, c) => acc + BigInt(c.amount_paise), 0n);
  if (input.whatIf?.bufferOverridePaise !== undefined && input.whatIf.bufferOverridePaise >= 0n) {
    cashBufferPaise = input.whatIf.bufferOverridePaise;
    assumptions.push(`Cash buffer overridden for what-if simulation to ${formatPaiseINR(cashBufferPaise)}.`);
  }

  // 6. Remaining Essential Spending Forecast (excludes already-matched fixed commitments & internal transfers)
  const forecastResult = computeSpendingForecast({
    asOfDate: input.asOfDate,
    horizonDays: daysRemaining,
    necessityFilter: 'essential',
    transactions: input.transactions.map((t) => ({
      id: t.id,
      transactionDate: t.transactionDate,
      amountPaise: t.amountPaise,
      type: t.type,
      necessity: t.necessity,
      isInternalTransfer: t.isInternalTransfer,
      excludedCommitmentId: usedTxIds.has(t.id) ? t.id : null,
    })),
  });

  let remainingEssentialForecastPaise = 0n;
  let essentialForecastLowerPaise = 0n;
  let essentialForecastUpperPaise = 0n;

  if (forecastResult.status === 'ready') {
    remainingEssentialForecastPaise = forecastResult.value.totalPredictedPaise;
    essentialForecastLowerPaise = forecastResult.value.totalLowerPaise;
    essentialForecastUpperPaise = forecastResult.value.totalUpperPaise;
    assumptions.push(
      `Remaining essential forecast (${formatPaiseINR(remainingEssentialForecastPaise)}, range ${formatPaiseINR(essentialForecastLowerPaise)} – ${formatPaiseINR(essentialForecastUpperPaise)}) derived from ${forecastResult.value.observedDaysCount} days of variable essential spend.`,
    );
  } else {
    assumptions.push(
      'Insufficient essential spending history (< 7 days or zero essential transactions); variable essential forecast defaults to ₹0.00.',
    );
  }

  if (excludedAlreadyPaid.length > 0) {
    assumptions.push(
      `Double-counting protection excluded ${excludedAlreadyPaid.length} already-settled item(s) in the active cycle.`,
    );
  }

  const safeToSpendPaise =
    input.availableBalancePaise +
    expectedIncomePaise -
    unpaidBillsPaise -
    remainingEssentialForecastPaise -
    activeEmisPaise -
    scheduledGoalSavingsPaise -
    cashBufferPaise;

  const dailyAllowancePaise =
    safeToSpendPaise > 0n ? safeToSpendPaise / BigInt(daysRemaining) : 0n;

  const summary =
    safeToSpendPaise >= 0n
      ? `Safe to spend ${formatPaiseINR(safeToSpendPaise)} (${formatPaiseINR(dailyAllowancePaise)}/day) until ${nextIncomeDate}.`
      : `Cash-flow deficit of ${formatPaiseINR(-safeToSpendPaise)} before ${nextIncomeDate}; discretionary headroom is ₹0.00.`;

  const evaluation: SafeToSpendEvaluation = {
    cycleStart,
    nextIncomeDate,
    daysRemaining,
    availableBalancePaise: input.availableBalancePaise,
    expectedIncomePaise,
    unpaidBillsPaise,
    remainingEssentialForecastPaise,
    essentialForecastLowerPaise,
    essentialForecastUpperPaise,
    activeEmisPaise,
    scheduledGoalSavingsPaise,
    cashBufferPaise,
    safeToSpendPaise,
    dailyAllowancePaise,
    excludedAlreadyPaid,
    assumptions,
    explanation: {
      summary,
      evidence: [
        `Available balance: ${formatPaiseINR(input.availableBalancePaise)}`,
        `Expected remaining income: +${formatPaiseINR(expectedIncomePaise)}`,
        `Unpaid bills: -${formatPaiseINR(unpaidBillsPaise)}`,
        `Remaining essential forecast: -${formatPaiseINR(remainingEssentialForecastPaise)}`,
        `Active unpaid EMIs: -${formatPaiseINR(activeEmisPaise)}`,
        `Remaining scheduled goal savings: -${formatPaiseINR(scheduledGoalSavingsPaise)}`,
        `Protected cash buffer: -${formatPaiseINR(cashBufferPaise)}`,
      ],
    },
  };

  return {
    status: 'ready',
    value: evaluation,
    model: {
      modelId: 'spendsense-safe-to-spend-deterministic',
      version: '1.0.0',
      method: 'integer_paise_cashflow_waterfall',
    },
  };
}

/**
 * Computes the shared CashFlowBaseline exposed by Module B to Modules C and D.
 */
export function computeCashFlowBaseline(input: {
  availableBalancePaise: bigint;
  emergencyReservePaise: bigint;
  transactions: readonly SafeToSpendLedgerTransaction[];
}): CashFlowBaseline {
  const monthlyIncome = new Map<string, bigint>();
  const monthlyEssential = new Map<string, bigint>();
  const observedMonths = new Set<string>();

  for (const tx of input.transactions) {
    if (tx.isInternalTransfer || !isValidCalendarDate(tx.transactionDate)) continue;
    const ym = tx.transactionDate.slice(0, 7);
    observedMonths.add(ym);
    if (tx.type === 'income') {
      monthlyIncome.set(ym, (monthlyIncome.get(ym) ?? 0n) + tx.amountPaise);
    } else if (tx.type === 'expense' && tx.necessity === 'essential') {
      monthlyEssential.set(ym, (monthlyEssential.get(ym) ?? 0n) + tx.amountPaise);
    }
  }

  const monthsObserved = observedMonths.size;
  const totalIncome = [...monthlyIncome.values()].reduce((acc, v) => acc + v, 0n);
  const totalEssential = [...monthlyEssential.values()].reduce((acc, v) => acc + v, 0n);
  const divisor = monthsObserved > 0 ? BigInt(monthsObserved) : 1n;

  return {
    avgMonthlyNetIncomePaise: Number(totalIncome / divisor) as Paise,
    essentialMonthlyBaselinePaise: Number(totalEssential / divisor) as Paise,
    currentAvailableLiquidityPaise: Number(input.availableBalancePaise) as Paise,
    emergencyReservePaise: Number(input.emergencyReservePaise) as Paise,
    monthsObserved,
  };
}

export function toSafeToSpendResult(evaluation: SafeToSpendEvaluation): SafeToSpendResult {
  return {
    availableBalancePaise: Number(evaluation.availableBalancePaise) as Paise,
    expectedIncomePaise: Number(evaluation.expectedIncomePaise) as Paise,
    unpaidBillsPaise: Number(evaluation.unpaidBillsPaise) as Paise,
    essentialForecastPaise: Number(evaluation.remainingEssentialForecastPaise) as Paise,
    activeEmisPaise: Number(evaluation.activeEmisPaise) as Paise,
    scheduledSavingsPaise: Number(evaluation.scheduledGoalSavingsPaise) as Paise,
    cashBufferPaise: Number(evaluation.cashBufferPaise) as Paise,
    safeToSpendPaise: Number(evaluation.safeToSpendPaise) as Paise,
    excludedAlreadyPaidItems: evaluation.excludedAlreadyPaid.map((item) => ({
      id: item.commitmentId,
      label: item.label,
      amountPaise: Number(item.amountPaise) as Paise,
      reason: item.reason,
    })),
    assumptions: evaluation.assumptions,
  };
}

/**
 * Adapts the scaffold SafeToSpendInput contract to deterministic BigInt arithmetic.
 */
export function evaluateLegacySafeToSpendInput(input: SafeToSpendInput): Output {
  if (!input || typeof input.balancePaise !== 'number' || !Number.isFinite(input.balancePaise)) {
    throw new Error('SafeToSpendInput requires a valid numeric balancePaise');
  }
  const balance = BigInt(Math.round(input.balancePaise));
  const fixed = (input.fixedCommitmentsPaise ?? []).reduce((a, v) => a + BigInt(Math.round(v)), 0n);
  const essentials = (input.essentialsPaise ?? []).reduce((a, v) => a + BigInt(Math.round(v)), 0n);
  const goals = (input.goalAllocationsPaise ?? []).reduce((a, v) => a + BigInt(Math.round(v)), 0n);
  const discretionary = BigInt(Math.round(input.discretionaryForecastPaise ?? 0));

  const safe = balance - fixed - essentials - goals - discretionary;
  return {
    safeToSpendPaise: Number(safe) as Paise,
    explanation: {
      summary:
        safe >= 0n
          ? `Safe to spend ${formatPaiseINR(safe)} after commitments, essentials, and goal allocations.`
          : `Projected shortfall of ${formatPaiseINR(-safe)} after deducting commitments, essentials, and goal allocations.`,
      evidence: [
        `Balance: ${formatPaiseINR(balance)}`,
        `Fixed commitments: ${formatPaiseINR(fixed)}`,
        `Essentials: ${formatPaiseINR(essentials)}`,
        `Goal allocations: ${formatPaiseINR(goals)}`,
        `Discretionary buffer: ${formatPaiseINR(discretionary)}`,
      ],
    },
  };
}
