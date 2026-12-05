import type { BankSimModuleDescriptor } from '../index.js';

/** Append-only simulated posting and cursor pagination boundary (Task 02+). */
export interface SimulatedPostingCursorPage {
  readonly cursor: string | null;
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
}

export const TRANSACTIONS_MODULE: BankSimModuleDescriptor = {
  name: 'transactions',
  targetPhase: 'Task 02',
  status: 'planned_foundation',
  responsibility: 'Append-only ledger postings (reversals via offsetting entries), UTR/reference IDs, and cursor polling.',
};
