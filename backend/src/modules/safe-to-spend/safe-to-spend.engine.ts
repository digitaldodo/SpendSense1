import {
  computeBackendSpendingForecast,
  diffCalendarDays,
  formatBigIntPaiseINR,
  isValidCalendarDate,
} from '../spending-forecast/spending-forecast.engine.js';
import type { CashFlowCommitmentDTO } from './safe-to-spend.validation.js';

export interface EmiObligationRecord {
  readonly id: string;
  readonly lender: string;
  readonly monthlyEmiPaise: number;
  readonly dueDayOfMonth: number;
  readonly remainingMonths: number;
}

export interface EmiObligationsSnapshot {
  readonly totalMonthlyEmiPaise: number;
  readonly obligations: readonly EmiObligationRecord[];
}

export interface EmiCommitmentProvider {
  getActiveObligations(userId: string, token?: string): Promise<EmiObligationsSnapshot>;
}

export interface ScheduledGoalRecord {
  readonly id: string;
  readonly name: string;
  readonly priorityTier: 1 | 2 | 3;
  readonly monthlyContributionPaise: number;
  readonly targetDate: string;
  readonly recordedThisCyclePaise?: number;
}

export interface ScheduledSavingsSnapshot {
  readonly totalMonthlyContributionPaise: number;
  readonly goals: readonly ScheduledGoalRecord[];
}

export interface GoalCommitmentProvider {
  getScheduledSavings(userId: string, token?: string): Promise<ScheduledSavingsSnapshot>;
}

export interface SafeToSpendLedgerTx {
  readonly id: string;
  readonly type: 'income' | 'expense';
  readonly amountPaise: bigint;
  readonly transactionDate: string;
  readonly categoryId?: string | null;
  readonly categoryName?: string | null;
  readonly necessity: 'essential' | 'optional' | 'luxury' | null;
  readonly description?: string | null;
  readonly isInternalTransfer?: boolean;
}

export interface ExcludedAlreadyPaidDTO {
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

export interface SafeToSpendApiResponse {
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
  readonly excludedAlreadyPaid?: readonly ExcludedAlreadyPaidDTO[];
  readonly assumptions?: readonly string[];
  readonly explanation?: {
    readonly summary: string;
    readonly evidence: readonly string[];
  };
  readonly cashFlowBaseline?: CashFlowBaselineDTO;
}

function daysInMonth(year: number, month1To12: number): number {
  return new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
}

function makeClampedDate(year: number, month1To12: number, day: number): string {
  const clampedDay = Math.max(1, Math.min(day, daysInMonth(year, month1To12)));
  return `${String(year).padStart(4, '0')}-${String(month1To12).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}

function shiftMonth(year: number, month1To12: number, deltaMonths: number): { year: number; month: number } {
  const total = year * 12 + (month1To12 - 1) + deltaMonths;
  return {
    year: Math.floor(total / 12),
    month: (total % 12) + 1,
  };
}

export function resolvePayCycleWindow(
  asOfDate: string,
  payCycleDay = 1,
  nextIncomeDateOverride?: string | null,
): { cycleStart: string; nextIncomeDate: string; daysRemaining: number } | null {
  if (!isValidCalendarDate(asOfDate)) return null;
  if (!Number.isInteger(payCycleDay) || payCycleDay < 1 || payCycleDay > 31) return null;

  const [yStr, mStr] = asOfDate.split('-');
  const year = Number(yStr);
  const month = Number(mStr);

  const thisMonthStart = makeClampedDate(year, month, payCycleDay);
  let cycleStart: string;
  let defaultNext: string;

  if (asOfDate >= thisMonthStart) {
    cycleStart = thisMonthStart;
    const next = shiftMonth(year, month, 1);
    defaultNext = makeClampedDate(next.year, next.month, payCycleDay);
  } else {
    const prev = shiftMonth(year, month, -1);
    cycleStart = makeClampedDate(prev.year, prev.month, payCycleDay);
    defaultNext = thisMonthStart;
  }

  let nextIncomeDate = defaultNext;
  if (nextIncomeDateOverride && isValidCalendarDate(nextIncomeDateOverride)) {
    if (nextIncomeDateOverride <= asOfDate) return null;
    nextIncomeDate = nextIncomeDateOverride;
  }

  const daysRemaining = Math.max(1, diffCalendarDays(asOfDate, nextIncomeDate));
  return { cycleStart, nextIncomeDate, daysRemaining };
}

function normalizeText(raw: string | null | undefined): string {
  return (raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function matchesHint(tx: SafeToSpendLedgerTx, hint: string | null | undefined, label: string): boolean {
  const text = `${normalizeText(tx.description)} ${normalizeText(tx.categoryName)}`.trim();
  if (!text) return false;
  const normalizedHint = normalizeText(hint);
  if (normalizedHint.length >= 2 && text.includes(normalizedHint)) return true;
  const normalizedLabel = normalizeText(label);
  if (normalizedLabel.length >= 3 && text.includes(normalizedLabel)) return true;
  return false;
}

function withinTolerance(txAmount: bigint, targetAmount: bigint, pctTolerance: bigint): boolean {
  if (targetAmount <= 0n) return false;
  const delta = (targetAmount * pctTolerance) / 100n;
  const minAllowed = targetAmount > delta ? targetAmount - delta : 1n;
  return txAmount >= minAllowed && txAmount <= targetAmount + delta;
}

function findMatch(
  cycleTxs: readonly SafeToSpendLedgerTx[],
  usedTxIds: ReadonlySet<string>,
  opts: {
    type: 'income' | 'expense';
    amountPaise: bigint;
    categoryId?: string | null;
    merchantHint?: string | null;
    label: string;
    pctTolerance: bigint;
  },
): SafeToSpendLedgerTx | null {
  for (const tx of cycleTxs) {
    if (usedTxIds.has(tx.id) || tx.isInternalTransfer || tx.type !== opts.type) continue;
    if (opts.categoryId && tx.categoryId === opts.categoryId && tx.amountPaise === opts.amountPaise) {
      return tx;
    }
    if (
      matchesHint(tx, opts.merchantHint, opts.label) &&
      withinTolerance(tx.amountPaise, opts.amountPaise, opts.pctTolerance)
    ) {
      return tx;
    }
  }
  return null;
}

function isDueInCycle(c: CashFlowCommitmentDTO, cycleStart: string, nextIncomeDate: string): boolean {
  if (c.kind === 'one_off_bill' || (c.cadence === 'once' && c.due_date)) {
    if (!c.due_date || !isValidCalendarDate(c.due_date)) return false;
    return c.due_date >= cycleStart && c.due_date < nextIncomeDate;
  }
  if ((c.cadence === 'quarterly' || c.cadence === 'annual') && c.due_date && isValidCalendarDate(c.due_date)) {
    return c.due_date >= cycleStart && c.due_date < nextIncomeDate;
  }
  return true;
}

function scaleForCycle(c: CashFlowCommitmentDTO, asOfDate: string, nextIncomeDate: string): bigint {
  const base = BigInt(c.amount_paise);
  if (base <= 0n) return 0n;
  if (c.cadence === 'weekly') {
    return base * BigInt(Math.max(1, Math.ceil(diffCalendarDays(asOfDate, nextIncomeDate) / 7)));
  }
  if (c.cadence === 'biweekly') {
    return base * BigInt(Math.max(1, Math.ceil(diffCalendarDays(asOfDate, nextIncomeDate) / 14)));
  }
  return base;
}

export function computeBackendCashFlowBaseline(input: {
  availableBalancePaise: bigint;
  emergencyReservePaise: bigint;
  transactions: readonly SafeToSpendLedgerTx[];
}): CashFlowBaselineDTO {
  const monthlyIncome = new Map<string, bigint>();
  const monthlyEssential = new Map<string, bigint>();
  const months = new Set<string>();

  for (const tx of input.transactions) {
    if (tx.isInternalTransfer || !isValidCalendarDate(tx.transactionDate)) continue;
    const ym = tx.transactionDate.slice(0, 7);
    months.add(ym);
    if (tx.type === 'income') {
      monthlyIncome.set(ym, (monthlyIncome.get(ym) ?? 0n) + tx.amountPaise);
    } else if (tx.type === 'expense' && tx.necessity === 'essential') {
      monthlyEssential.set(ym, (monthlyEssential.get(ym) ?? 0n) + tx.amountPaise);
    }
  }

  const divisor = months.size > 0 ? BigInt(months.size) : 1n;
  const totalIncome = [...monthlyIncome.values()].reduce((a, v) => a + v, 0n);
  const totalEssential = [...monthlyEssential.values()].reduce((a, v) => a + v, 0n);

  return {
    avgMonthlyNetIncomePaise: (totalIncome / divisor).toString(),
    essentialMonthlyBaselinePaise: (totalEssential / divisor).toString(),
    currentAvailableLiquidityPaise: input.availableBalancePaise.toString(),
    emergencyReservePaise: input.emergencyReservePaise.toString(),
    monthsObserved: months.size,
  };
}

export function computeBackendSafeToSpend(input: {
  asOfDate: string;
  balancesConfigured: boolean;
  availableBalancePaise: bigint;
  commitments: readonly CashFlowCommitmentDTO[];
  transactions: readonly SafeToSpendLedgerTx[];
  activeEmis: readonly EmiObligationRecord[];
  scheduledGoals: readonly ScheduledGoalRecord[];
  extraIncomePaise?: bigint;
  extraExpensePaise?: bigint;
  bufferOverridePaise?: bigint;
  excludeCommitmentIds?: readonly string[];
}): SafeToSpendApiResponse {
  if (!input.balancesConfigured) {
    return {
      status: 'unavailable',
      reason: 'unsupported_input',
      message: 'Configure your starting Cash & Online balances before computing Safe-to-Spend.',
    };
  }
  if (!isValidCalendarDate(input.asOfDate) || input.availableBalancePaise < 0n) {
    return {
      status: 'unavailable',
      reason: 'unsupported_input',
      message: 'Invalid evaluation date or negative available balance.',
    };
  }

  const activeCommitments = input.commitments.filter((c) => c.is_active);
  const excludedIds = new Set(input.excludeCommitmentIds ?? []);
  const cycleConfig = activeCommitments.find((c) => c.kind === 'pay_cycle_config');
  const payCycleDay = cycleConfig?.due_day_of_month ?? 1;

  const window = resolvePayCycleWindow(input.asOfDate, payCycleDay, cycleConfig?.due_date ?? null);
  if (!window) {
    return {
      status: 'unavailable',
      reason: 'unsupported_input',
      message: 'Configured pay cycle next income date must be strictly after as_of date.',
    };
  }

  const { cycleStart, nextIncomeDate, daysRemaining } = window;
  const assumptions: string[] = [
    `Active pay cycle: ${cycleStart} to ${nextIncomeDate} (IST), ${daysRemaining} day(s) remaining including ${input.asOfDate}.`,
  ];
  if (!cycleConfig) {
    assumptions.push('No pay-cycle configuration saved yet; defaulting cycle start to the 1st of the month.');
  }

  const cycleTxs = input.transactions.filter(
    (t) =>
      !t.isInternalTransfer &&
      isValidCalendarDate(t.transactionDate) &&
      t.transactionDate >= cycleStart &&
      t.transactionDate <= input.asOfDate,
  );

  const usedTxIds = new Set<string>();
  const excludedAlreadyPaid: ExcludedAlreadyPaidDTO[] = [];

  let expectedIncomePaise = 0n;
  for (const c of activeCommitments) {
    if (c.kind !== 'expected_income' || excludedIds.has(c.id)) continue;
    if (!isDueInCycle(c, cycleStart, nextIncomeDate)) continue;
    const amt = BigInt(c.amount_paise);
    if (amt <= 0n) continue;

    const matched = findMatch(cycleTxs, usedTxIds, {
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
        amountPaise: amt.toString(),
        matchedTransactionId: matched.id,
        reason: `Already credited on ${matched.transactionDate}`,
      });
    } else {
      expectedIncomePaise += amt;
    }
  }
  if (input.extraIncomePaise && input.extraIncomePaise > 0n) {
    expectedIncomePaise += input.extraIncomePaise;
    assumptions.push(`What-if extra expected income applied: +${formatBigIntPaiseINR(input.extraIncomePaise)}.`);
  }

  let unpaidBillsPaise = 0n;
  for (const c of activeCommitments) {
    if ((c.kind !== 'recurring_bill' && c.kind !== 'one_off_bill') || excludedIds.has(c.id)) continue;
    if (!isDueInCycle(c, cycleStart, nextIncomeDate)) continue;
    const amt = scaleForCycle(c, input.asOfDate, nextIncomeDate);
    if (amt <= 0n) continue;

    const matched = findMatch(cycleTxs, usedTxIds, {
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
        amountPaise: amt.toString(),
        matchedTransactionId: matched.id,
        reason: `Already paid on ${matched.transactionDate}`,
      });
    } else {
      unpaidBillsPaise += amt;
    }
  }
  if (input.extraExpensePaise && input.extraExpensePaise > 0n) {
    unpaidBillsPaise += input.extraExpensePaise;
    assumptions.push(`What-if extra expense applied: -${formatBigIntPaiseINR(input.extraExpensePaise)}.`);
  }

  let activeEmisPaise = 0n;
  for (const emi of input.activeEmis) {
    const amt = BigInt(emi.monthlyEmiPaise);
    if (amt <= 0n || emi.remainingMonths <= 0) continue;
    const matched = findMatch(cycleTxs, usedTxIds, {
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
        amountPaise: amt.toString(),
        matchedTransactionId: matched.id,
        reason: `EMI already debited on ${matched.transactionDate}`,
      });
    } else {
      activeEmisPaise += amt;
    }
  }

  let scheduledGoalSavingsPaise = 0n;
  for (const goal of input.scheduledGoals) {
    const target = BigInt(goal.monthlyContributionPaise);
    if (target <= 0n) continue;
    const recorded = BigInt(goal.recordedThisCyclePaise ?? 0);
    const clamped = recorded > target ? target : recorded < 0n ? 0n : recorded;
    const remaining = target - clamped;
    if (clamped > 0n) {
      excludedAlreadyPaid.push({
        commitmentId: goal.id,
        kind: 'goal',
        label: goal.name,
        amountPaise: clamped.toString(),
        matchedTransactionId: null,
        reason: 'Goal contribution already recorded this cycle',
      });
    }
    scheduledGoalSavingsPaise += remaining;
  }

  let cashBufferPaise = activeCommitments
    .filter((c) => c.kind === 'cash_buffer' && !excludedIds.has(c.id))
    .reduce((acc, c) => acc + BigInt(c.amount_paise), 0n);
  if (input.bufferOverridePaise !== undefined && input.bufferOverridePaise >= 0n) {
    cashBufferPaise = input.bufferOverridePaise;
    assumptions.push(`What-if cash buffer override applied: ${formatBigIntPaiseINR(cashBufferPaise)}.`);
  }

  const forecast = computeBackendSpendingForecast({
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
      excludedByCommitment: usedTxIds.has(t.id),
    })),
  });

  let remainingEssentialForecastPaise = 0n;
  let essentialForecastLowerPaise = 0n;
  let essentialForecastUpperPaise = 0n;
  if (forecast.status === 'ready') {
    remainingEssentialForecastPaise = forecast.totalPredictedPaise;
    essentialForecastLowerPaise = forecast.totalLowerPaise;
    essentialForecastUpperPaise = forecast.totalUpperPaise;
    assumptions.push(
      `Variable essential forecast (${formatBigIntPaiseINR(remainingEssentialForecastPaise)}, range ${formatBigIntPaiseINR(essentialForecastLowerPaise)} – ${formatBigIntPaiseINR(essentialForecastUpperPaise)}) over ${daysRemaining} day(s).`,
    );
  } else {
    assumptions.push(
      'Insufficient variable essential history (< 7 days); remaining essential forecast defaults to ₹0.00.',
    );
  }

  if (excludedAlreadyPaid.length > 0) {
    assumptions.push(
      `Double-counting guard excluded ${excludedAlreadyPaid.length} already-settled item(s) in the active cycle.`,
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

  const cashFlowBaseline = computeBackendCashFlowBaseline({
    availableBalancePaise: input.availableBalancePaise,
    emergencyReservePaise: cashBufferPaise,
    transactions: input.transactions,
  });

  return {
    status: 'ready',
    cycleStart,
    nextIncomeDate,
    daysRemaining,
    availableBalancePaise: input.availableBalancePaise.toString(),
    expectedIncomePaise: expectedIncomePaise.toString(),
    unpaidBillsPaise: unpaidBillsPaise.toString(),
    remainingEssentialForecastPaise: remainingEssentialForecastPaise.toString(),
    essentialForecastLowerPaise: essentialForecastLowerPaise.toString(),
    essentialForecastUpperPaise: essentialForecastUpperPaise.toString(),
    activeEmisPaise: activeEmisPaise.toString(),
    scheduledGoalSavingsPaise: scheduledGoalSavingsPaise.toString(),
    cashBufferPaise: cashBufferPaise.toString(),
    safeToSpendPaise: safeToSpendPaise.toString(),
    dailyAllowancePaise: dailyAllowancePaise.toString(),
    excludedAlreadyPaid,
    assumptions,
    explanation: {
      summary:
        safeToSpendPaise >= 0n
          ? `Safe to spend ${formatBigIntPaiseINR(safeToSpendPaise)} (${formatBigIntPaiseINR(dailyAllowancePaise)}/day) until ${nextIncomeDate}.`
          : `Projected deficit of ${formatBigIntPaiseINR(-safeToSpendPaise)} before ${nextIncomeDate}; discretionary allowance is ₹0.00.`,
      evidence: [
        `Available balance: ${formatBigIntPaiseINR(input.availableBalancePaise)}`,
        `Expected income: +${formatBigIntPaiseINR(expectedIncomePaise)}`,
        `Unpaid bills: -${formatBigIntPaiseINR(unpaidBillsPaise)}`,
        `Remaining essential forecast: -${formatBigIntPaiseINR(remainingEssentialForecastPaise)}`,
        `Active unpaid EMIs: -${formatBigIntPaiseINR(activeEmisPaise)}`,
        `Remaining goal savings: -${formatBigIntPaiseINR(scheduledGoalSavingsPaise)}`,
        `Cash buffer: -${formatBigIntPaiseINR(cashBufferPaise)}`,
      ],
    },
    cashFlowBaseline,
  };
}
