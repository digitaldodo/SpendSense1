import type { BankSimModuleDescriptor } from '../index.js';

export * from './statement.service.js';
export * from './statement.routes.js';

export const STATEMENTS_MODULE: BankSimModuleDescriptor = {
  name: 'statements',
  targetPhase: 'Task 02',
  status: 'active_task_02',
  responsibility: 'Deterministic Asia/Kolkata INR statement snapshots (JSON/CSV) reconciling opening + credits - debits = closing.',
};
