import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import type { Pool } from 'pg';
import { BankSimDomainError, ValidationError } from '../../shared/errors.js';
import { parseCalendarDate, validateDateRange } from '../../shared/ist-date.js';
import { BankAccountService, mapAccountRow } from '../accounts/account.service.js';
import { BankConsentService } from '../consent/consent.service.js';
import { BankStatementService, formatStatementCsv } from '../statements/statement.service.js';
import { fetchIncrementalAccountTransactions } from '../transactions/change-feed.js';

export interface ExternalApiRoutesOptions {
  pool: Pool;
  consentService: BankConsentService;
  accountService: BankAccountService;
  statementService: BankStatementService;
}

function sendExternalError(reply: import('fastify').FastifyReply, err: unknown, requestId: string) {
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

function toPublicAccountMetadata(row: Record<string, unknown>) {
  const mapped = mapAccountRow(row);
  return {
    id: mapped.id,
    customer_id: mapped.customer_id,
    account_number_masked: mapped.account_number_masked,
    ifsc_code: mapped.ifsc_code,
    institution_name: mapped.institution_name,
    product_type: mapped.product_type,
    balance_semantics: mapped.balance_semantics,
    currency: mapped.currency,
    status: mapped.status,
    opened_business_date: mapped.opened_business_date,
    created_at: mapped.created_at,
  };
}

export const externalBankingApiRoutes: FastifyPluginAsync<ExternalApiRoutesOptions> = async (
  app: FastifyInstance,
  { pool, consentService, accountService, statementService },
) => {
  // 1. List accounts authorized by the active consent (accounts:read)
  app.get('/v1/accounts', async (request, reply) => {
    try {
      const ctx = await consentService.authorizeBearerRequest(
        request.headers.authorization,
        'accounts:read',
      );
      if (ctx.accountIds.length === 0) {
        return reply.status(200).send({
          simulated: true,
          service: 'bank-simulator',
          request_id: request.id,
          consent_id: ctx.consent.id,
          accounts: [],
        });
      }

      const res = await pool.query<Record<string, unknown>>(
        `SELECT * FROM public.bank_accounts
         WHERE id = ANY($1::uuid[])
           AND customer_id = $2
           AND is_system_account = FALSE
         ORDER BY created_at ASC`,
        [ctx.accountIds, ctx.customerId],
      );

      return reply.status(200).send({
        simulated: true,
        service: 'bank-simulator',
        request_id: request.id,
        consent_id: ctx.consent.id,
        accounts: res.rows.map(toPublicAccountMetadata),
      });
    } catch (err) {
      return sendExternalError(reply, err, request.id);
    }
  });

  // 2. Get metadata for a single consent-authorized account (accounts:read)
  app.get<{ Params: { accountId: string } }>(
    '/v1/accounts/:accountId',
    async (request, reply) => {
      try {
        const ctx = await consentService.authorizeBearerRequest(
          request.headers.authorization,
          'accounts:read',
          request.params.accountId,
        );
        const res = await pool.query<Record<string, unknown>>(
          `SELECT * FROM public.bank_accounts
           WHERE id = $1 AND customer_id = $2 AND is_system_account = FALSE`,
          [request.params.accountId, ctx.customerId],
        );

        return reply.status(200).send({
          simulated: true,
          service: 'bank-simulator',
          request_id: request.id,
          consent_id: ctx.consent.id,
          account: toPublicAccountMetadata(res.rows[0]),
        });
      } catch (err) {
        return sendExternalError(reply, err, request.id);
      }
    },
  );

  // 3. Get reconciled balance for a single consent-authorized account (balances:read)
  app.get<{ Params: { accountId: string } }>(
    '/v1/accounts/:accountId/balance',
    async (request, reply) => {
      try {
        const ctx = await consentService.authorizeBearerRequest(
          request.headers.authorization,
          'balances:read',
          request.params.accountId,
        );
        const balance = await accountService.getAccountBalanceWithReconciliation(
          request.params.accountId,
        );
        return reply.status(200).send({
          simulated: true,
          service: 'bank-simulator',
          request_id: request.id,
          consent_id: ctx.consent.id,
          balance,
        });
      } catch (err) {
        return sendExternalError(reply, err, request.id);
      }
    },
  );

  // 4. Cursor-based incremental transaction feed & booked history (transactions:read)
  app.get<{
    Params: { accountId: string };
    Querystring: {
      cursor?: string;
      limit?: string;
      from_date?: string;
      to_date?: string;
      include_pending?: string;
    };
  }>('/v1/accounts/:accountId/transactions', async (request, reply) => {
    try {
      const preCtx = await consentService.authorizeBearerRequest(
        request.headers.authorization,
        'transactions:read',
        request.params.accountId,
      );

      const fromDate =
        request.query.from_date !== undefined
          ? parseCalendarDate(request.query.from_date, 'from_date')
          : preCtx.consent.data_from_date;
      const toDate =
        request.query.to_date !== undefined
          ? parseCalendarDate(request.query.to_date, 'to_date')
          : preCtx.consent.data_to_date;
      validateDateRange(fromDate, toDate);

      // Re-verify consent date window bounds strictly
      await consentService.authorizeBearerRequest(
        request.headers.authorization,
        'transactions:read',
        request.params.accountId,
        { fromDate, toDate },
      );

      let limit = 50;
      if (request.query.limit !== undefined) {
        if (!/^\d+$/.test(request.query.limit)) {
          throw new ValidationError('limit must be a positive integer between 1 and 100.');
        }
        limit = Number.parseInt(request.query.limit, 10);
      }

      const includePending = request.query.include_pending === 'true';

      const feed = await fetchIncrementalAccountTransactions(pool, {
        accountId: request.params.accountId,
        fromDate,
        toDate,
        cursor: request.query.cursor,
        limit,
        includePending,
      });

      return reply.status(200).send({
        simulated: true,
        service: 'bank-simulator',
        request_id: request.id,
        consent_id: preCtx.consent.id,
        account_id: request.params.accountId,
        ...feed,
      });
    } catch (err) {
      return sendExternalError(reply, err, request.id);
    }
  });

  // 5. Periodic INR statement within consent window (statements:read)
  app.get<{
    Params: { accountId: string };
    Querystring: { from_date?: string; to_date?: string; format?: string };
  }>('/v1/accounts/:accountId/statement', async (request, reply) => {
    try {
      const preCtx = await consentService.authorizeBearerRequest(
        request.headers.authorization,
        'statements:read',
        request.params.accountId,
      );

      const fromDate =
        request.query.from_date !== undefined
          ? parseCalendarDate(request.query.from_date, 'from_date')
          : preCtx.consent.data_from_date;
      const toDate =
        request.query.to_date !== undefined
          ? parseCalendarDate(request.query.to_date, 'to_date')
          : preCtx.consent.data_to_date;
      validateDateRange(fromDate, toDate);

      await consentService.authorizeBearerRequest(
        request.headers.authorization,
        'statements:read',
        request.params.accountId,
        { fromDate, toDate },
      );

      const format = String(request.query.format ?? 'json').trim().toLowerCase();
      if (format !== 'json' && format !== 'csv') {
        throw new ValidationError('format must be json or csv.');
      }

      const statement = await statementService.generateStatement(request.params.accountId, {
        from_date: fromDate,
        to_date: toDate,
      });

      if (format === 'csv') {
        const csv = formatStatementCsv(statement);
        return reply
          .status(200)
          .header('Content-Type', 'text/csv; charset=utf-8')
          .header(
            'Content-Disposition',
            `attachment; filename="banksim-statement-${statement.account.account_number_masked}-${fromDate}_${toDate}.csv"`,
          )
          .send(csv);
      }

      return reply.status(200).send({
        simulated: true,
        service: 'bank-simulator',
        request_id: request.id,
        consent_id: preCtx.consent.id,
        statement,
      });
    } catch (err) {
      return sendExternalError(reply, err, request.id);
    }
  });
};
