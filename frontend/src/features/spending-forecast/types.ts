export interface ForecastPointDTO {
  readonly date: string;
  readonly dayOfWeek: number;
  readonly predictedAmountPaise: string;
  readonly lowerBoundPaise: string;
  readonly upperBoundPaise: string;
}

export interface SpendingForecastResponse {
  readonly status: 'ready' | 'unavailable';
  readonly reason?: 'unsupported_input';
  readonly message?: string;
  readonly asOfDate?: string;
  readonly horizonDays?: number;
  readonly necessityFilter?: 'essential' | 'all_expense';
  readonly observedDaysCount?: number;
  readonly activeSpendDaysCount?: number;
  readonly excludedTransferCount?: number;
  readonly historicalDailyMedianPaise?: string;
  readonly historicalDailyMeanPaise?: string;
  readonly dailyMadPaise?: string;
  readonly totalPredictedPaise?: string;
  readonly totalLowerPaise?: string;
  readonly totalUpperPaise?: string;
  readonly points?: readonly ForecastPointDTO[];
  readonly assumptions?: readonly string[];
  readonly explanation?: {
    readonly summary: string;
    readonly evidence: readonly string[];
  };
}
