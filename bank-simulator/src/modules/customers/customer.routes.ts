import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { BankSimDomainError } from '../../shared/errors.js';
import { BankCustomerService } from './customer.service.js';

export interface CustomerRoutesOptions {
  service: BankCustomerService;
}

export const customerRoutes: FastifyPluginAsync<CustomerRoutesOptions> = async (
  app: FastifyInstance,
  { service },
) => {
  app.post('/api/banksim/v1/customers', async (request, reply) => {
    try {
      const headerKey = request.headers['idempotency-key'];
      const bodyObj =
        request.body && typeof request.body === 'object' && !Array.isArray(request.body)
          ? { ...(request.body as Record<string, unknown>) }
          : request.body;

      if (typeof headerKey === 'string' && bodyObj && typeof bodyObj === 'object' && !Array.isArray(bodyObj)) {
        (bodyObj as Record<string, unknown>).idempotency_key ??= headerKey;
      }

      const result = await service.createCustomer(bodyObj as never);
      return reply.status(result.idempotentReplay ? 200 : 201).send({
        customer: result.customer,
        idempotent_replay: result.idempotentReplay,
      });
    } catch (err) {
      if (err instanceof BankSimDomainError) {
        return reply.status(err.statusCode).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.get<{ Params: { customerId: string } }>(
    '/api/banksim/v1/customers/:customerId',
    async (request, reply) => {
      try {
        const customer = await service.getCustomer(request.params.customerId);
        return reply.status(200).send({ customer });
      } catch (err) {
        if (err instanceof BankSimDomainError) {
          return reply.status(err.statusCode).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );
};
