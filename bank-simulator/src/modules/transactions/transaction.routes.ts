import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { BankSimDomainError, ValidationError } from '../../shared/errors.js';
import { BankLedgerService } from './ledger.service.js';
import type { TransactionStatus } from './ledger-core.js';

export interface TransactionRoutesOptions {
  service: BankLedgerService;
}

function attachIdempotencyHeader(
  body: unknown,
  headerValue: string | string[] | undefined,
): Record<string, unknown> {
  const base =
    body && typeof body === 'object' && !Array.isArray(body)
      ? { ...(body as Record<string, unknown>) }
      : {};
  if (typeof headerValue === 'string' && base.idempotency_key === undefined) {
    base.idempotency_key = headerValue;
  }
  return base;
}

export const transactionRoutes: FastifyPluginAsync<TransactionRoutesOptions> = async (
  app: FastifyInstance,
  { service },
) => {
  app.post('/api/banksim/v1/transactions', async (request, reply) => {
    try {
      const payload = attachIdempotencyHeader(request.body, request.headers['idempotency-key']);
      const res = await service.postOperation(payload);
      return reply.status(res.idempotentReplay ? 200 : 201).send({
        transaction: res.transaction,
        idempotent_replay: res.idempotentReplay,
      });
    } catch (err) {
      if (err instanceof BankSimDomainError) {
        return reply.status(err.statusCode).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.post('/api/banksim/v1/transfers/internal', async (request, reply) => {
    try {
      const payload = attachIdempotencyHeader(request.body, request.headers['idempotency-key']);
      const res = await service.transferInternal(payload);
      return reply.status(res.idempotentReplay ? 200 : 201).send({
        debit_transaction: res.debit_transaction,
        credit_transaction: res.credit_transaction,
        journal_entry_id: res.journal_entry_id,
        idempotent_replay: res.idempotentReplay,
      });
    } catch (err) {
      if (err instanceof BankSimDomainError) {
        return reply.status(err.statusCode).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.post<{ Params: { transactionId: string } }>(
    '/api/banksim/v1/transactions/:transactionId/settle',
    async (request, reply) => {
      try {
        const payload = attachIdempotencyHeader(request.body, request.headers['idempotency-key']);
        const res = await service.settlePendingTransaction(
          request.params.transactionId,
          typeof payload.idempotency_key === 'string' ? payload.idempotency_key : undefined,
        );
        return reply.status(200).send({
          transaction: res.transaction,
          idempotent_replay: res.idempotentReplay,
        });
      } catch (err) {
        if (err instanceof BankSimDomainError) {
          return reply.status(err.statusCode).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.post<{ Params: { transactionId: string } }>(
    '/api/banksim/v1/transactions/:transactionId/fail',
    async (request, reply) => {
      try {
        const payload = attachIdempotencyHeader(request.body, request.headers['idempotency-key']);
        const reason =
          typeof payload.failure_reason === 'string'
            ? payload.failure_reason
            : typeof payload.reason === 'string'
              ? payload.reason
              : '';
        const res = await service.failPendingTransaction(
          request.params.transactionId,
          reason,
          typeof payload.idempotency_key === 'string' ? payload.idempotency_key : undefined,
        );
        return reply.status(200).send({
          transaction: res.transaction,
          idempotent_replay: res.idempotentReplay,
        });
      } catch (err) {
        if (err instanceof BankSimDomainError) {
          return reply.status(err.statusCode).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.post<{ Params: { transactionId: string } }>(
    '/api/banksim/v1/transactions/:transactionId/reverse',
    async (request, reply) => {
      try {
        const payload = attachIdempotencyHeader(request.body, request.headers['idempotency-key']);
        const res = await service.reverseBookedTransaction(
          request.params.transactionId,
          typeof payload.reason === 'string' ? payload.reason : undefined,
          typeof payload.value_date === 'string' ? payload.value_date : undefined,
          typeof payload.idempotency_key === 'string' ? payload.idempotency_key : undefined,
        );
        return reply.status(200).send({
          reversed_transactions: res.reversed_transactions,
          compensating_transactions: res.compensating_transactions,
          idempotent_replay: res.idempotentReplay,
        });
      } catch (err) {
        if (err instanceof BankSimDomainError) {
          return reply.status(err.statusCode).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.get<{
    Params: { accountId: string };
    Querystring: { cursor?: string; limit?: string; status?: string };
  }>('/api/banksim/v1/accounts/:accountId/transactions', async (request, reply) => {
    try {
      let limit: number | undefined;
      if (request.query.limit !== undefined) {
        if (!/^\d+$/.test(request.query.limit)) {
          throw new ValidationError('limit must be a positive integer.');
        }
        limit = Number.parseInt(request.query.limit, 10);
      }

      const result = await service.listAccountTransactions(request.params.accountId, {
        cursor: request.query.cursor,
        limit,
        status: request.query.status as TransactionStatus | undefined,
      });

      return reply.status(200).send(result);
    } catch (err) {
      if (err instanceof BankSimDomainError) {
        return reply.status(err.statusCode).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });
};
