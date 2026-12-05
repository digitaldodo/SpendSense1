import type { BankSimModuleDescriptor } from '../index.js';

/** Synthetic BankSim customer profile contract boundary (Task 02+). */
export interface SimulatedCustomerProfile {
  readonly customerId: string;
  readonly handle: string;
  readonly status: 'active' | 'frozen';
}

export const CUSTOMERS_MODULE: BankSimModuleDescriptor = {
  name: 'customers',
  targetPhase: 'Task 02',
  status: 'planned_foundation',
  responsibility: 'Manages synthetic BankSim customer personas without real PII or banking credentials.',
};
