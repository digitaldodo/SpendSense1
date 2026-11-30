import type { Provider } from '../application/service.js';
import type { SpendingForecastInput, Output } from '../contracts/types.js';
import { evaluateLegacySpendingForecastInput } from '../domain/index.js';

export type { Provider };

export class SpendingForecastProvider implements Provider {
  readonly modelId = 'spendsense-rolling-median-forecast';
  readonly version = '1.0.0';

  async evaluate(input: SpendingForecastInput): Promise<Output> {
    return evaluateLegacySpendingForecastInput(input);
  }
}
