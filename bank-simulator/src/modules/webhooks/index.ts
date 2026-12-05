import type { BankSimModuleDescriptor } from '../index.js';

/** Durable webhook outbox & exponential backoff delivery boundary (Task 05+). */
export interface WebhookDeliveryEnvelope {
  readonly deliveryId: string;
  readonly eventType: string;
  readonly signatureHeader: 'X-BankSim-Signature';
}

export const WEBHOOKS_MODULE: BankSimModuleDescriptor = {
  name: 'webhooks',
  targetPhase: 'Task 05',
  status: 'planned_foundation',
  responsibility: 'Durable persistent outbox delivery with HMAC-SHA256 signatures and bounded retry/dead-letter handling.',
};
