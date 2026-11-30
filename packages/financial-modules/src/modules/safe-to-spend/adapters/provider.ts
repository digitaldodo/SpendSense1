import type { Provider } from '../application/service.js';
import type { SafeToSpendInput, Output } from '../contracts/types.js';
import { evaluateLegacySafeToSpendInput } from '../domain/index.js';

export type { Provider };

export class SafeToSpendProvider implements Provider {
  readonly modelId = 'spendsense-safe-to-spend-deterministic';
  readonly version = '1.0.0';

  async evaluate(input: SafeToSpendInput): Promise<Output> {
    return evaluateLegacySafeToSpendInput(input);
  }
}
