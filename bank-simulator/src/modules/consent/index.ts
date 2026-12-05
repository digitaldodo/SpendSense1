import type { BankSimModuleDescriptor } from '../index.js';

/** Account-Aggregator-style scoped consent grant/revocation boundary (Task 03+). */
export interface ConsentArtifactScope {
  readonly consentId: string;
  readonly scopes: readonly ('ACCOUNTS_READ' | 'TRANSACTIONS_READ' | 'STATEMENTS_READ' | 'WEBHOOKS_SUBSCRIBE')[];
  readonly expiresAt: string;
}

export const CONSENT_MODULE: BankSimModuleDescriptor = {
  name: 'consent',
  targetPhase: 'Task 03',
  status: 'planned_foundation',
  responsibility: 'Time-bounded, revocable, consent-scoped authorization artefacts gating BankSim data endpoints.',
};
