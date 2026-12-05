import type { BankSimModuleDescriptor } from '../index.js';

/** Synthetic BankSim account & balance invariant boundary (Task 02+). */
export interface SimulatedAccountSummary {
  readonly accountId: string;
  readonly currency: 'INR';
  readonly balancePaise: bigint;
  readonly accountType: 'savings' | 'current' | 'credit_card';
}

export const ACCOUNTS_MODULE: BankSimModuleDescriptor = {
  name: 'accounts',
  targetPhase: 'Task 02',
  status: 'planned_foundation',
  responsibility: 'Stores synthetic INR accounts and computes authoritative balances in integer paise.',
};
