/**
 * Pure deterministic integer-paise spending forecast engine for backend routes.
 * Operates strictly in BigInt paise and Asia/Kolkata (IST) calendar dates.
 */

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_MIN_HISTORY_DAYS = 7;
export const MAX_FORECAST_HORIZON_DAYS = 90;

export function getTodayIST(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export function isValidCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_DATE_RE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function addCalendarDays(dateStr: string, days: number): string {
  const base = new Date(`${dateStr}T00:00:00.000Z`);
  base.setUTCDate(base.getUTCDate() + days);
  return base.toISOString().slice(0, 10);
}

export function diffCalendarDays(startDate: string, endDate: string): number {
  const start = Date.parse(`${startDate}T00:00:00.000Z`);
  const end = Date.parse(`${endDate}T00:00:00.000Z`);
  return Math.round((end - start) / 86_400_000);
}

export function getDayOfWeek(dateStr: string): number {
  return new Date(`${dateStr}T00:00:00.000Z`).getUTCDay();
}

export function formatBigIntPaiseINR(paise: bigint): string {
  const neg = paise < 0n;
  const abs = neg ? -paise : paise;
  const rupees = abs / 100n;
  const rem = abs % 100n;
  const formattedRupees = Number(rupees).toLocaleString('en-IN');
  return `${neg ? '-' : ''}₹${formattedRupees}.${rem.toString().padStart(2, '0')}`;
}

function medianBigInt(values: readonly bigint[]): bigint {
  if (values.length === 0) return 0n;
  const sorted = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2n;
}

function quantileBigInt(values: readonly bigint[], numerator: bigint, denominator: bigint): bigint {
  if (values.length === 0) return 0n;
  const sorted = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const idx = Number((BigInt(sorted.length - 1) * numerator) / denominator);
  return sorted[Math.max(0, Math.min(sorted.length - 1, idx))];
}

export interface ForecastInputTransaction {
  readonly id: string;
  readonly transactionDate: string;
  readonly amountPaise: bigint;
  readonly type: 'income' | 'expense';
  readonly necessity: 'essential' | 'optional' | 'luxury' | null;
  readonly isInternalTransfer?: boolean;
  readonly excludedByCommitment?: boolean;
}

export interface ForecastPointOutput {
  readonly date: string;
  readonly dayOfWeek: number;
  readonly predictedAmountPaise: string;
  readonly lowerBoundPaise: string;
  readonly upperBoundPaise: string;
}

export interface SpendingForecastSuccess {
  readonly status: 'ready';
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
  readonly points: readonly ForecastPointOutput[];
  readonly assumptions: readonly string[];
  readonly explanation: {
    readonly summary: string;
    readonly evidence: readonly string[];
  };
}

export interface SpendingForecastUnavailable {
  readonly status: 'unavailable';
  readonly reason: 'unsupported_input';
  readonly message: string;
}

export type SpendingForecastComputeResult = SpendingForecastSuccess | SpendingForecastUnavailable;

export function computeBackendSpendingForecast(input: {
  asOfDate: string;
  horizonDays: number;
  transactions: readonly ForecastInputTransaction[];
  necessityFilter?: 'essential' | 'all_expense';
  minHistoryDays?: number;
}): SpendingForecastComputeResult {
  if (
    !isValidCalendarDate(input.asOfDate) ||
    !Number.isInteger(input.horizonDays) ||
    input.horizonDays <= 0 ||
    input.horizonDays > MAX_FORECAST_HORIZON_DAYS
  ) {
    return {
      status: 'unavailable',
      reason: 'unsupported_input',
      message: 'Forecast requires a valid IST as_of date and horizon_days between 1 and 90.',
    };
  }

  const necessityFilter = input.necessityFilter ?? 'essential';
  const minHistoryDays = input.minHistoryDays ?? DEFAULT_MIN_HISTORY_DAYS;

  const byDate = new Map<string, bigint>();
  let excludedTransferCount = 0;
  let minDate: string | null = null;

  for (const tx of input.transactions) {
    if (tx.type !== 'expense') continue;
    if (!isValidCalendarDate(tx.transactionDate) || tx.transactionDate > input.asOfDate) continue;
    if (tx.isInternalTransfer) {
      excludedTransferCount += 1;
      continue;
    }
    if (tx.excludedByCommitment) continue;
    if (necessityFilter === 'essential' && tx.necessity !== 'essential') continue;
    if (tx.amountPaise < 0n) continue;
    if (!minDate || tx.transactionDate < minDate) minDate = tx.transactionDate;
    byDate.set(tx.transactionDate, (byDate.get(tx.transactionDate) ?? 0n) + tx.amountPaise);
  }

  if (!minDate) {
    return {
      status: 'unavailable',
      reason: 'unsupported_input',
      message: `No matching ${necessityFilter === 'essential' ? 'essential ' : ''}expense transactions found up to ${input.asOfDate}.`,
    };
  }

  const earliestAllowed = addCalendarDays(input.asOfDate, -179);
  const windowStart = minDate > earliestAllowed ? minDate : earliestAllowed;
  const totalDays = Math.max(1, diffCalendarDays(windowStart, input.asOfDate) + 1);
  const series: Array<{ date: string; amountPaise: bigint }> = [];
  let activeSpendDaysCount = 0;

  for (let i = 0; i < totalDays; i += 1) {
    const date = addCalendarDays(windowStart, i);
    const amountPaise = byDate.get(date) ?? 0n;
    if (amountPaise > 0n) activeSpendDaysCount += 1;
    series.push({ date, amountPaise });
  }

  if (series.length < minHistoryDays || activeSpendDaysCount === 0) {
    return {
      status: 'unavailable',
      reason: 'unsupported_input',
      message: `At least ${minHistoryDays} days of historical expense observations are required before forecasting.`,
    };
  }

  const amounts = series.map((s) => s.amountPaise);
  const totalObserved = amounts.reduce((acc, v) => acc + v, 0n);
  const historicalDailyMeanPaise = totalObserved / BigInt(series.length);
  const historicalDailyMedianPaise = medianBigInt(amounts);
  const dailyMadPaise = medianBigInt(
    amounts.map((v) =>
      v >= historicalDailyMedianPaise ? v - historicalDailyMedianPaise : historicalDailyMedianPaise - v,
    ),
  );

  const recentWindow = series.slice(-28);
  const recentMedianPaise = medianBigInt(recentWindow.map((s) => s.amountPaise));
  const recentMeanPaise =
    recentWindow.reduce((acc, s) => acc + s.amountPaise, 0n) / BigInt(recentWindow.length);
  const baselineDailyPaise =
    recentMedianPaise > 0n
      ? (recentMedianPaise * 7n + recentMeanPaise * 3n) / 10n
      : recentMeanPaise;

  const dowBuckets: bigint[][] = [[], [], [], [], [], [], []];
  for (const point of series) {
    dowBuckets[getDayOfWeek(point.date)].push(point.amountPaise);
  }

  const points: ForecastPointOutput[] = [];
  let totalPredictedPaise = 0n;
  let totalLowerPaise = 0n;
  let totalUpperPaise = 0n;

  for (let offset = 1; offset <= input.horizonDays; offset += 1) {
    const date = addCalendarDays(input.asOfDate, offset);
    const dow = getDayOfWeek(date);
    const bucket = dowBuckets[dow];

    let predicted = baselineDailyPaise;
    let lower = baselineDailyPaise > dailyMadPaise ? baselineDailyPaise - dailyMadPaise : 0n;
    let upper = baselineDailyPaise + dailyMadPaise;

    if (bucket.length >= 3) {
      const dowMedian = medianBigInt(bucket);
      const dowQ25 = quantileBigInt(bucket, 1n, 4n);
      const dowQ75 = quantileBigInt(bucket, 3n, 4n);
      predicted = (dowMedian + baselineDailyPaise) / 2n;
      const bandHalf = (dowQ75 - dowQ25) / 2n;
      const spread = bandHalf > dailyMadPaise ? bandHalf : dailyMadPaise;
      lower = predicted > spread ? predicted - spread : 0n;
      upper = predicted + spread;
    }

    totalPredictedPaise += predicted;
    totalLowerPaise += lower;
    totalUpperPaise += upper;

    points.push({
      date,
      dayOfWeek: dow,
      predictedAmountPaise: predicted.toString(),
      lowerBoundPaise: lower.toString(),
      upperBoundPaise: upper.toString(),
    });
  }

  return {
    status: 'ready',
    asOfDate: input.asOfDate,
    horizonDays: input.horizonDays,
    necessityFilter,
    observedDaysCount: series.length,
    activeSpendDaysCount,
    excludedTransferCount,
    historicalDailyMedianPaise,
    historicalDailyMeanPaise,
    dailyMadPaise,
    totalPredictedPaise,
    totalLowerPaise,
    totalUpperPaise,
    points,
    assumptions: [
      `Analyzed ${series.length} calendar days (${activeSpendDaysCount} active spend days) up to ${input.asOfDate} (IST).`,
      'Uses 28-day rolling median/mean blend combined with day-of-week IQR bounds in integer paise.',
      excludedTransferCount > 0
        ? `Excluded ${excludedTransferCount} confirmed internal transfer/settlement transactions.`
        : 'No confirmed internal transfer pairs required exclusion.',
    ],
    explanation: {
      summary: `Projected ${formatBigIntPaiseINR(totalPredictedPaise)} over the next ${input.horizonDays} days (range ${formatBigIntPaiseINR(totalLowerPaise)} – ${formatBigIntPaiseINR(totalUpperPaise)}).`,
      evidence: [
        `Historical daily median: ${formatBigIntPaiseINR(historicalDailyMedianPaise)}, mean: ${formatBigIntPaiseINR(historicalDailyMeanPaise)}`,
        `MAD spread: ${formatBigIntPaiseINR(dailyMadPaise)}/day`,
        `Observed window: ${series[0].date} to ${series[series.length - 1].date}`,
      ],
    },
  };
}
