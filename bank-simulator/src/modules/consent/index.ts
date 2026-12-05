import type { BankSimModuleDescriptor } from '../index.js';

export * from './consent.crypto.js';
export * from './consent.service.js';
export * from './consent.routes.js';

export const CONSENT_MODULE: BankSimModuleDescriptor = {
  name: 'consent',
  targetPhase: 'Task 04',
  status: 'active_task_04',
  responsibility: 'Read-only OAuth2/PKCE consent grant/revocation lifecycle and short-lived HS256 JWT enforcement.',
};
