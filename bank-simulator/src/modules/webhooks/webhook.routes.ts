import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { BankSimDomainError, ValidationError } from '../../shared/errors.js';
import type { BankConsentService } from '../consent/consent.service.js';
import type { BankWebhookService } from './webhook.service.js';
import type { WebhookDeliveryWorker } from './webhook.worker.js';

export interface WebhookRoutesOptions {
  consentService: BankConsentService;
  webhookService: BankWebhookService;
  worker?: WebhookDeliveryWorker;
}

function sendWebhookError(reply: import('fastify').FastifyReply, err: unknown, requestId: string) {
  if (err instanceof BankSimDomainError) {
    return reply.status(err.statusCode).send({
      simulated: true,
      service: 'bank-simulator',
      request_id: requestId,
      error: err.code,
      message: err.message,
    });
  }
  throw err;
}

export const webhookRoutes: FastifyPluginAsync<WebhookRoutesOptions> = async (
  app: FastifyInstance,
  { consentService, webhookService, worker },
) => {
  app.post('/v1/webhooks/subscriptions', async (request, reply) => {
    try {
      const client = await consentService.authenticateClient(
        request.headers['x-banksim-client-id'],
        request.headers['x-banksim-client-secret'],
      );
      const created = await webhookService.createSubscription(client.client_id, request.body);
      return reply.status(201).send({
        simulated: true,
        service: 'bank-simulator',
        request_id: request.id,
        ...created,
      });
    } catch (err) {
      return sendWebhookError(reply, err, request.id);
    }
  });

  app.get<{ Querystring: { consent_id?: string } }>(
    '/v1/webhooks/subscriptions',
    async (request, reply) => {
      try {
        const client = await consentService.authenticateClient(
          request.headers['x-banksim-client-id'],
          request.headers['x-banksim-client-secret'],
        );
        const subscriptions = await webhookService.listSubscriptions(
          client.client_id,
          request.query.consent_id,
        );
        return reply.status(200).send({
          simulated: true,
          service: 'bank-simulator',
          request_id: request.id,
          subscriptions,
        });
      } catch (err) {
        return sendWebhookError(reply, err, request.id);
      }
    },
  );

  app.get<{ Params: { subscriptionId: string } }>(
    '/v1/webhooks/subscriptions/:subscriptionId',
    async (request, reply) => {
      try {
        const client = await consentService.authenticateClient(
          request.headers['x-banksim-client-id'],
          request.headers['x-banksim-client-secret'],
        );
        const result = await webhookService.getSubscription(
          client.client_id,
          request.params.subscriptionId,
        );
        return reply.status(200).send({
          simulated: true,
          service: 'bank-simulator',
          request_id: request.id,
          ...result,
        });
      } catch (err) {
        return sendWebhookError(reply, err, request.id);
      }
    },
  );

  app.patch<{ Params: { subscriptionId: string } }>(
    '/v1/webhooks/subscriptions/:subscriptionId',
    async (request, reply) => {
      try {
        const client = await consentService.authenticateClient(
          request.headers['x-banksim-client-id'],
          request.headers['x-banksim-client-secret'],
        );
        const updated = await webhookService.updateSubscription(
          client.client_id,
          request.params.subscriptionId,
          request.body,
        );
        return reply.status(200).send({
          simulated: true,
          service: 'bank-simulator',
          request_id: request.id,
          ...updated,
        });
      } catch (err) {
        return sendWebhookError(reply, err, request.id);
      }
    },
  );

  app.delete<{
    Params: { subscriptionId: string };
    Body: { reason?: string } | undefined;
  }>('/v1/webhooks/subscriptions/:subscriptionId', async (request, reply) => {
    try {
      const client = await consentService.authenticateClient(
        request.headers['x-banksim-client-id'],
        request.headers['x-banksim-client-secret'],
      );
      const subscription = await webhookService.revokeSubscription(
        client.client_id,
        request.params.subscriptionId,
        request.body?.reason,
      );
      return reply.status(200).send({
        simulated: true,
        service: 'bank-simulator',
        request_id: request.id,
        subscription,
      });
    } catch (err) {
      return sendWebhookError(reply, err, request.id);
    }
  });

  app.get<{
    Params: { subscriptionId: string };
    Querystring: { status?: string; limit?: string };
  }>('/v1/webhooks/subscriptions/:subscriptionId/deliveries', async (request, reply) => {
    try {
      const client = await consentService.authenticateClient(
        request.headers['x-banksim-client-id'],
        request.headers['x-banksim-client-secret'],
      );
      let limit = 50;
      if (request.query.limit !== undefined) {
        if (!/^\d+$/.test(request.query.limit)) {
          throw new ValidationError('limit must be an integer between 1 and 100.');
        }
        limit = Number.parseInt(request.query.limit, 10);
      }
      const deliveries = await webhookService.listDeliveries(
        client.client_id,
        request.params.subscriptionId,
        { status: request.query.status, limit },
      );
      return reply.status(200).send({
        simulated: true,
        service: 'bank-simulator',
        request_id: request.id,
        deliveries,
      });
    } catch (err) {
      return sendWebhookError(reply, err, request.id);
    }
  });

  app.get<{ Params: { deliveryId: string } }>(
    '/v1/webhooks/deliveries/:deliveryId',
    async (request, reply) => {
      try {
        const client = await consentService.authenticateClient(
          request.headers['x-banksim-client-id'],
          request.headers['x-banksim-client-secret'],
        );
        const detail = await webhookService.getDeliveryDetail(
          client.client_id,
          request.params.deliveryId,
        );
        return reply.status(200).send({
          simulated: true,
          service: 'bank-simulator',
          request_id: request.id,
          ...detail,
        });
      } catch (err) {
        return sendWebhookError(reply, err, request.id);
      }
    },
  );

  app.post<{ Params: { deliveryId: string } }>(
    '/v1/webhooks/deliveries/:deliveryId/replay',
    async (request, reply) => {
      try {
        const client = await consentService.authenticateClient(
          request.headers['x-banksim-client-id'],
          request.headers['x-banksim-client-secret'],
        );
        const delivery = await webhookService.replayDelivery(
          client.client_id,
          request.params.deliveryId,
        );
        worker?.nudge();
        return reply.status(200).send({
          simulated: true,
          service: 'bank-simulator',
          request_id: request.id,
          delivery,
        });
      } catch (err) {
        return sendWebhookError(reply, err, request.id);
      }
    },
  );

  app.post<{ Params: { subscriptionId: string } }>(
    '/v1/webhooks/subscriptions/:subscriptionId/replay',
    async (request, reply) => {
      try {
        const client = await consentService.authenticateClient(
          request.headers['x-banksim-client-id'],
          request.headers['x-banksim-client-secret'],
        );
        const result = await webhookService.replayDeadLettersForSubscription(
          client.client_id,
          request.params.subscriptionId,
        );
        if (result.replayed_count > 0) {
          worker?.nudge();
        }
        return reply.status(200).send({
          simulated: true,
          service: 'bank-simulator',
          request_id: request.id,
          ...result,
        });
      } catch (err) {
        return sendWebhookError(reply, err, request.id);
      }
    },
  );
};
