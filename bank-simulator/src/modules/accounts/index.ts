import type { BankSimModuleDescriptor } from '../index.js';

export * from './account.service.js';
export * from './account.routes.js';

export const ACCOUNTS_MODULE: BankSimModuleDescriptor = {
  name: 'accounts',
  targetPhase: 'Task 02',
  status: 'active_task_02',
  responsibility: 'Stores synthetic INR accounts and computes authoritative balances in integer paise.',
};
