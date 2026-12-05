import type { BankSimModuleDescriptor } from '../index.js';

export * from './identifiers.js';
export * from './ledger-core.js';
export * from './ledger.service.js';
export * from './change-feed.js';
export * from './transaction.routes.js';

export const TRANSACTIONS_MODULE: BankSimModuleDescriptor = {
  name: 'transactions',
  targetPhase: 'Task 02',
  status: 'active_task_02',
  responsibility: 'Append-only double-entry ledger postings, reversals, UTR/RRN generation, and cursor polling.',
};
