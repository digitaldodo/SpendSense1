import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { BankSimDomainError } from '../../shared/errors.js';
import { BankAccountService } from './account.service.js';

export interface AccountRoutesOptions {
  service: BankAccountService;
}

export const accountRoutes: FastifyPluginAsync<AccountRoutesOptions> = async (
  app: FastifyInstance,
  { service },
) => {
  app.post('/api/banksim/v1/accounts', async (request, reply) => {
    try {
      const headerKey = request.headers['idempotency-key'];
      const bodyObj =
        request.body && typeof request.body === 'object' && !Array.isArray(request.body)
          ? { ...(request.body as Record<string, unknown>) }
          : request.body;

      if (typeof headerKey === 'string' && bodyObj && typeof bodyObj === 'object' && !Array.isArray(bodyObj)) {
        (bodyObj as Record<string, unknown>).idempotency_key ??= headerKey;
      }

      const result = await service.createAccount(bodyObj);
      return reply.status(result.idempotentReplay ? 200 : 201).send({
        account: result.account,
        opening_transaction_id: result.openingTransactionId,
        idempotent_replay: result.idempotentReplay,
      });
    } catch (err) {
      if (err instanceof BankSimDomainError) {
        return reply.status(err.statusCode).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.get<{ Params: { accountId: string } }>(
    '/api/banksim/v1/accounts/:accountId',
    async (request, reply) => {
      try {
        const account = await service.getAccount(request.params.accountId);
        return reply.status(200).send({ account });
      } catch (err) {
        if (err instanceof BankSimDomainError) {
          return reply.status(err.statusCode).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.get<{ Params: { accountId: string } }>(
    '/api/banksim/v1/accounts/:accountId/balance',
    async (request, reply) => {
      try {
        const balance = await service.getAccountBalanceWithReconciliation(request.params.accountId);
        return reply.status(200).send({ balance });
      } catch (err) {
        if (err instanceof BankSimDomainError) {
          return reply.status(err.statusCode).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.post<{ Params: { accountId: string }; Body: { snapshot_date?: string; snapshot_type?: 'EOD' | 'CHECKPOINT' } }>(
    '/api/banksim/v1/accounts/:accountId/snapshots',
    async (request, reply) => {
      try {
        const snapshot = await service.createBalanceSnapshot(request.params.accountId, request.body ?? {});
        return reply.status(201).send({ snapshot });
      } catch (err) {
        if (err instanceof BankSimDomainError) {
          return reply.status(err.statusCode).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );
};
