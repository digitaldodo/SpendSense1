import type { BankSimModuleDescriptor } from '../index.js';

/** Periodic Asia/Kolkata statement generation boundary (Task 03+). */
export interface StatementPeriodSpec {
  readonly timezone: 'Asia/Kolkata';
  readonly startDate: string;
  readonly endDate: string;
}

export const STATEMENTS_MODULE: BankSimModuleDescriptor = {
  name: 'statements',
  targetPhase: 'Task 03',
  status: 'planned_foundation',
  responsibility: 'Deterministic periodic INR statement snapshots for reconciliation testing against SpendSense.',
};
