import type { BankSimModuleDescriptor } from '../index.js';

export * from './webhook.events.js';
export * from './webhook.crypto.js';
export * from './webhook.ssrf.js';
export * from './webhook.service.js';
export * from './webhook.worker.js';
export * from './webhook.routes.js';

export interface WebhookDeliveryEnvelope {
  readonly deliveryId: string;
  readonly eventType: string;
  readonly signatureHeader: 'X-BankSim-Signature';
}

export const WEBHOOKS_MODULE: BankSimModuleDescriptor = {
  name: 'webhooks',
  targetPhase: 'Task 05',
  status: 'active_task_05',
  responsibility: 'Durable persistent outbox delivery with HMAC-SHA256 signatures and bounded retry/dead-letter handling.',
};
