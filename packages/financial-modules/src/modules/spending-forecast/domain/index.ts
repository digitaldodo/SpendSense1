import type { Paise } from '../../../shared/contracts.js';
import type {
  DailySpend,
  ForecastPoint,
  Output,
  SpendingForecastEvaluation,
  SpendingForecastEvaluationInput,
  SpendingForecastInput,
  SpendingForecastModuleResult,
  SpendingForecastPointPaise,
} from '../contracts/types.js';

export type { SpendingForecastInput, Output } from '../contracts/types.js';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_MIN_HISTORY_DAYS = 7;
const MAX_HORIZON_DAYS = 90;

export function isValidCalendarDate(value: string): boolean {
  if (!ISO_DATE_RE.test(value)) return false;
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

export function formatPaiseINR(paise: bigint): string {
  const neg = paise < 0n;
  const abs = neg ? -paise : paise;
  const rupees = abs / 100n;
  const rem = abs % 100n;
  const formattedRupees = Number(rupees).toLocaleString('en-IN');
  return `${neg ? '-' : ''}₹${formattedRupees}.${rem.toString().padStart(2, '0')}`;
}

export function medianBigInt(values: readonly bigint[]): bigint {
  if (values.length === 0) return 0n;
  const sorted = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2n;
}

export function quantileBigInt(values: readonly bigint[], numerator: bigint, denominator: bigint): bigint {
  if (values.length === 0) return 0n;
  const sorted = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const idx = Number((BigInt(sorted.length - 1) * numerator) / denominator);
  return sorted[Math.max(0, Math.min(sorted.length - 1, idx))];
}

function buildDailyTotalsFromInput(input: SpendingForecastEvaluationInput): {
  series: Array<{ date: string; amountPaise: bigint }>;
  excludedTransferCount: number;
  activeSpendDaysCount: number;
} {
  const necessityFilter = input.necessityFilter ?? 'essential';

  if (input.dailySeries && input.dailySeries.length > 0) {
    const byDate = new Map<string, bigint>();
    for (const point of input.dailySeries) {
      if (!isValidCalendarDate(point.date) || point.amountPaise < 0n) continue;
      if (point.date > input.asOfDate) continue;
      byDate.set(point.date, (byDate.get(point.date) ?? 0n) + point.amountPaise);
    }
    const sorted = [...byDate.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([date, amountPaise]) => ({ date, amountPaise }));
    const activeSpendDaysCount = sorted.filter((d) => d.amountPaise > 0n).length;
    return { series: sorted, excludedTransferCount: 0, activeSpendDaysCount };
  }

  const txs = input.transactions ?? [];
  const byDate = new Map<string, bigint>();
  let excludedTransferCount = 0;
  let minDate: string | null = null;

  for (const tx of txs) {
    if (tx.type !== 'expense') continue;
    if (!isValidCalendarDate(tx.transactionDate) || tx.transactionDate > input.asOfDate) continue;
    if (tx.isInternalTransfer) {
      excludedTransferCount += 1;
      continue;
    }
    if (tx.excludedCommitmentId) {
      continue;
    }
    if (necessityFilter === 'essential' && tx.necessity !== 'essential') {
      continue;
    }
    if (tx.amountPaise < 0n) continue;
    if (!minDate || tx.transactionDate < minDate) minDate = tx.transactionDate;
    byDate.set(tx.transactionDate, (byDate.get(tx.transactionDate) ?? 0n) + tx.amountPaise);
  }

  if (!minDate) {
    return { series: [], excludedTransferCount, activeSpendDaysCount: 0 };
  }

  // Fill calendar days from earliest observed transaction (bounded to 180 days) up to asOfDate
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

  return { series, excludedTransferCount, activeSpendDaysCount };
}

/**
 * Deterministic rolling-median + day-of-week spending forecast engine.
 * Operates strictly in integer paise (bigint) and IST calendar dates.
 * Returns { status: 'unavailable', reason: 'unsupported_input' } when history or horizon is invalid.
 */
export function computeSpendingForecast(input: SpendingForecastEvaluationInput): SpendingForecastModuleResult {
  if (
    !isValidCalendarDate(input.asOfDate) ||
    !Number.isInteger(input.horizonDays) ||
    input.horizonDays <= 0 ||
    input.horizonDays > MAX_HORIZON_DAYS
  ) {
    return { status: 'unavailable', reason: 'unsupported_input' };
  }

  const minHistoryDays = input.minHistoryDays ?? DEFAULT_MIN_HISTORY_DAYS;
  const { series, excludedTransferCount, activeSpendDaysCount } = buildDailyTotalsFromInput(input);

  if (series.length < minHistoryDays || activeSpendDaysCount === 0) {
    return { status: 'unavailable', reason: 'unsupported_input' };
  }

  const amounts = series.map((s) => s.amountPaise);
  const totalObserved = amounts.reduce((acc, v) => acc + v, 0n);
  const historicalDailyMeanPaise = totalObserved / BigInt(series.length);
  const historicalDailyMedianPaise = medianBigInt(amounts);

  const absDeviations = amounts.map((v) =>
    v >= historicalDailyMedianPaise ? v - historicalDailyMedianPaise : historicalDailyMedianPaise - v,
  );
  const dailyMadPaise = medianBigInt(absDeviations);

  // Recent 28-day rolling window median (falls back to full window if < 28 days)
  const recentWindow = series.slice(-28);
  const recentMedianPaise = medianBigInt(recentWindow.map((s) => s.amountPaise));
  const recentMeanPaise =
    recentWindow.reduce((acc, s) => acc + s.amountPaise, 0n) / BigInt(recentWindow.length);

  // Robust baseline blends recent median (70%) and recent mean (30%) so sparse zero-days don't collapse to 0
  const baselineDailyPaise =
    recentMedianPaise > 0n
      ? (recentMedianPaise * 7n + recentMeanPaise * 3n) / 10n
      : recentMeanPaise;

  // Day-of-week buckets for weekday vs weekend transparency
  const dowBuckets: bigint[][] = [[], [], [], [], [], [], []];
  for (const point of series) {
    dowBuckets[getDayOfWeek(point.date)].push(point.amountPaise);
  }

  const points: SpendingForecastPointPaise[] = [];
  let totalPredictedPaise = 0n;
  let totalLowerPaise = 0n;
  let totalUpperPaise = 0n;

  for (let offset = 1; offset <= input.horizonDays; offset += 1) {
    const date = addCalendarDays(input.asOfDate, offset);
    const dow = getDayOfWeek(date);
    const bucket = dowBuckets[dow];

    let predictedAmountPaise = baselineDailyPaise;
    let lowerBoundPaise = baselineDailyPaise > dailyMadPaise ? baselineDailyPaise - dailyMadPaise : 0n;
    let upperBoundPaise = baselineDailyPaise + dailyMadPaise;

    if (bucket.length >= 3) {
      const dowMedian = medianBigInt(bucket);
      const dowQ25 = quantileBigInt(bucket, 1n, 4n);
      const dowQ75 = quantileBigInt(bucket, 3n, 4n);
      // Blend 50% day-of-week median + 50% rolling baseline
      predictedAmountPaise = (dowMedian + baselineDailyPaise) / 2n;
      const bandHalf = (dowQ75 - dowQ25) / 2n;
      const spread = bandHalf > dailyMadPaise ? bandHalf : dailyMadPaise;
      lowerBoundPaise = predictedAmountPaise > spread ? predictedAmountPaise - spread : 0n;
      upperBoundPaise = predictedAmountPaise + spread;
    }

    totalPredictedPaise += predictedAmountPaise;
    totalLowerPaise += lowerBoundPaise;
    totalUpperPaise += upperBoundPaise;

    points.push({
      date,
      dayOfWeek: dow,
      predictedAmountPaise,
      lowerBoundPaise,
      upperBoundPaise,
    });
  }

  const filterLabel = (input.necessityFilter ?? 'essential') === 'essential' ? 'essential expenses' : 'all expenses';
  const assumptions: string[] = [
    `Analyzed ${series.length} calendar days (${activeSpendDaysCount} active spend days) of ${filterLabel} up to ${input.asOfDate} (IST).`,
    'Uses 28-day rolling median/mean blend combined with day-of-week IQR bounds; all arithmetic uses exact integer paise.',
    excludedTransferCount > 0
      ? `Excluded ${excludedTransferCount} confirmed internal transfer/settlement transactions from spend history.`
      : 'No confirmed internal transfer pairs required exclusion in the observed window.',
    'Uncertainty bounds represent ±1 MAD / day-of-week interquartile range; unexpected one-off bills should be tracked separately in Safe-to-Spend commitments.',
  ];

  const evaluation: SpendingForecastEvaluation = {
    asOfDate: input.asOfDate,
    horizonDays: input.horizonDays,
    necessityFilter: input.necessityFilter ?? 'essential',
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
    assumptions,
    explanation: {
      summary: `Projected ${formatPaiseINR(totalPredictedPaise)} over the next ${input.horizonDays} days (range ${formatPaiseINR(totalLowerPaise)} – ${formatPaiseINR(totalUpperPaise)}).`,
      evidence: [
        `Historical daily median: ${formatPaiseINR(historicalDailyMedianPaise)}, daily mean: ${formatPaiseINR(historicalDailyMeanPaise)}`,
        `Median absolute deviation (MAD): ${formatPaiseINR(dailyMadPaise)}/day`,
        `Observed window: ${series[0].date} to ${series[series.length - 1].date}`,
      ],
    },
  };

  return {
    status: 'ready',
    value: evaluation,
    model: {
      modelId: 'spendsense-rolling-median-forecast',
      version: '1.0.0',
      method: 'rolling_median_dow_iqr',
    },
  };
}

/**
 * Adapts the scaffold SpendingForecastInput contract to the deterministic domain engine.
 */
export function evaluateLegacySpendingForecastInput(input: SpendingForecastInput): Output {
  if (!input || !Array.isArray(input.dailySeries) || input.dailySeries.length === 0 || input.horizonDays <= 0) {
    throw new Error('SpendingForecastInput requires a non-empty dailySeries and positive horizonDays');
  }
  const sortedDates = [...input.dailySeries]
    .map((d) => d.date)
    .filter(isValidCalendarDate)
    .sort();
  const asOfDate = sortedDates[sortedDates.length - 1];
  if (!asOfDate) {
    throw new Error('SpendingForecastInput contains no valid YYYY-MM-DD dates');
  }

  const res = computeSpendingForecast({
    asOfDate,
    horizonDays: Math.min(input.horizonDays, MAX_HORIZON_DAYS),
    dailySeries: input.dailySeries.map((d: DailySpend) => ({
      date: d.date,
      amountPaise: BigInt(Math.round(d.amountPaise)),
    })),
    necessityFilter: 'all_expense',
    minHistoryDays: 1,
  });

  if (res.status !== 'ready') {
    throw new Error('Insufficient valid spending series to forecast');
  }

  const points: ForecastPoint[] = res.value.points.map((p) => ({
    date: p.date,
    predictedAmountPaise: Number(p.predictedAmountPaise) as Paise,
    intervalPaise: [Number(p.lowerBoundPaise) as Paise, Number(p.upperBoundPaise) as Paise],
  }));

  return {
    points,
    errorEstimate: Number(res.value.dailyMadPaise),
  };
}
