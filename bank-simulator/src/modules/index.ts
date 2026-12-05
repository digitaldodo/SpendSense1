export interface BankSimModuleDescriptor {
  readonly name: string;
  readonly targetPhase: string;
  readonly status: 'active_task_02' | 'active_task_03' | 'active_task_04' | 'active_task_05' | 'planned_foundation';
  readonly responsibility: string;
}

export * from './customers/index.js';
export * from './accounts/index.js';
export * from './transactions/index.js';
export * from './statements/index.js';
export * from './simulation/index.js';
export * from './consent/index.js';
export * from './webhooks/index.js';

import { CUSTOMERS_MODULE } from './customers/index.js';
import { ACCOUNTS_MODULE } from './accounts/index.js';
import { TRANSACTIONS_MODULE } from './transactions/index.js';
import { STATEMENTS_MODULE } from './statements/index.js';
import { SIMULATION_MODULE } from './simulation/index.js';
import { CONSENT_MODULE } from './consent/index.js';
import { WEBHOOKS_MODULE } from './webhooks/index.js';

export const BANK_SIMULATOR_MODULES: readonly BankSimModuleDescriptor[] = [
  CUSTOMERS_MODULE,
  ACCOUNTS_MODULE,
  TRANSACTIONS_MODULE,
  STATEMENTS_MODULE,
  SIMULATION_MODULE,
  CONSENT_MODULE,
  WEBHOOKS_MODULE,
];
