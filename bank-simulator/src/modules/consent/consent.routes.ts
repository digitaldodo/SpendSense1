import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { BankSimDomainError } from '../../shared/errors.js';
import { BankConsentService } from './consent.service.js';

export interface ConsentRoutesOptions {
  service: BankConsentService;
}

function sendConsentError(reply: import('fastify').FastifyReply, err: unknown, requestId: string) {
  if (err instanceof BankSimDomainError) {
    return reply.status(err.statusCode).send({
      simulated: true,
      request_id: requestId,
      error: err.code,
      message: err.message,
    });
  }
  throw err;
}

export const consentRoutes: FastifyPluginAsync<ConsentRoutesOptions> = async (
  app: FastifyInstance,
  { service },
) => {
  app.post('/v1/consents', async (request, reply) => {
    try {
      const client = await service.authenticateClient(
        request.headers['x-banksim-client-id'],
        request.headers['x-banksim-client-secret'],
      );
      const consent = await service.createConsent(client, request.body);
      return reply.status(201).send({
        simulated: true,
        request_id: request.id,
        consent,
        authorization_endpoint: `/v1/consents/${consent.id}/authorize`,
      });
    } catch (err) {
      return sendConsentError(reply, err, request.id);
    }
  });

  app.post<{
    Params: { consentId: string };
    Body: { customer_id?: string; decision?: 'APPROVE' | 'REJECT'; approved_account_ids?: string[] };
  }>('/v1/consents/:consentId/authorize', async (request, reply) => {
    try {
      const customerId = request.body?.customer_id ?? request.headers['x-banksim-customer-id'];
      const result = await service.authorizeConsent(request.params.consentId, customerId, request.body ?? {});
      return reply.status(200).send({
        simulated: true,
        request_id: request.id,
        ...result,
      });
    } catch (err) {
      return sendConsentError(reply, err, request.id);
    }
  });

  app.post('/v1/oauth/token', async (request, reply) => {
    try {
      const bodyObj =
        request.body && typeof request.body === 'object' && !Array.isArray(request.body)
          ? (request.body as Record<string, unknown>)
          : {};
      const clientId = request.headers['x-banksim-client-id'] ?? bodyObj.client_id;
      const clientSecret = request.headers['x-banksim-client-secret'] ?? bodyObj.client_secret;
      const client = await service.authenticateClient(clientId, clientSecret);
      const tokenPayload = await service.exchangeToken(client, bodyObj);
      return reply.status(200).send({
        simulated: true,
        request_id: request.id,
        ...tokenPayload,
      });
    } catch (err) {
      return sendConsentError(reply, err, request.id);
    }
  });

  app.get<{ Params: { consentId: string } }>(
    '/v1/consents/:consentId',
    async (request, reply) => {
      try {
        await service.resolveConsentCaller({
          consentId: request.params.consentId,
          authHeader: request.headers.authorization,
          clientIdHeader: request.headers['x-banksim-client-id'],
          clientSecretHeader: request.headers['x-banksim-client-secret'],
        });
        const consent = await service.getConsent(request.params.consentId);
        return reply.status(200).send({
          simulated: true,
          request_id: request.id,
          consent,
        });
      } catch (err) {
        return sendConsentError(reply, err, request.id);
      }
    },
  );

  app.delete<{ Params: { consentId: string }; Body?: { reason?: string } }>(
    '/v1/consents/:consentId',
    async (request, reply) => {
      try {
        await service.resolveConsentCaller({
          consentId: request.params.consentId,
          authHeader: request.headers.authorization,
          clientIdHeader: request.headers['x-banksim-client-id'],
          clientSecretHeader: request.headers['x-banksim-client-secret'],
        });
        const consent = await service.revokeConsent(request.params.consentId, request.body?.reason);
        return reply.status(200).send({
          simulated: true,
          request_id: request.id,
          consent,
        });
      } catch (err) {
        return sendConsentError(reply, err, request.id);
      }
    },
  );
};
