import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { BankSimDomainError, ValidationError } from '../../shared/errors.js';
import { BankStatementService, formatStatementCsv } from './statement.service.js';

export interface StatementRoutesOptions {
  service: BankStatementService;
}

export const statementRoutes: FastifyPluginAsync<StatementRoutesOptions> = async (
  app: FastifyInstance,
  { service },
) => {
  app.get<{
    Params: { accountId: string };
    Querystring: { from_date?: string; to_date?: string; format?: string };
  }>('/api/banksim/v1/accounts/:accountId/statements', async (request, reply) => {
    try {
      const format = String(request.query.format ?? 'json').trim().toLowerCase();
      if (format !== 'json' && format !== 'csv') {
        throw new ValidationError('format must be json or csv.');
      }

      const statement = await service.generateStatement(request.params.accountId, {
        from_date: request.query.from_date,
        to_date: request.query.to_date,
      });

      if (format === 'csv') {
        const csv = formatStatementCsv(statement);
        return reply
          .status(200)
          .header('Content-Type', 'text/csv; charset=utf-8')
          .header(
            'Content-Disposition',
            `attachment; filename="banksim-statement-${statement.account.account_number_masked}-${statement.from_date}_${statement.to_date}.csv"`,
          )
          .send(csv);
      }

      return reply.status(200).send({ statement });
    } catch (err) {
      if (err instanceof BankSimDomainError) {
        return reply.status(err.statusCode).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.post<{
    Params: { accountId: string };
    Body: { from_date?: string; to_date?: string } | undefined;
  }>('/api/banksim/v1/accounts/:accountId/statements/publish', async (request, reply) => {
    try {
      const result = await service.publishStatementAvailability(request.params.accountId, {
        from_date: request.body?.from_date,
        to_date: request.body?.to_date,
      });
      return reply.status(201).send({
        simulated: true,
        ...result,
      });
    } catch (err) {
      if (err instanceof BankSimDomainError) {
        return reply.status(err.statusCode).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });
};
