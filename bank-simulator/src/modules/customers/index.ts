import type { BankSimModuleDescriptor } from '../index.js';

export * from './customer.service.js';
export * from './customer.routes.js';

export const CUSTOMERS_MODULE: BankSimModuleDescriptor = {
  name: 'customers',
  targetPhase: 'Task 02',
  status: 'active_task_02',
  responsibility: 'Manages synthetic BankSim customer personas without real PII or banking credentials.',
};
