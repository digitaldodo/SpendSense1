import { createClient } from '@supabase/supabase-js';
import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { v7 as uuidv7 } from 'uuid';
import type { AppConfig } from '../../config/index.js';

export interface FinancialAccountsRoutesOptions {
  config: AppConfig;
}

function objectBody(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function safeText(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null;
  const result = value.trim();
  return result.length > 0 && result.length <= maxLength ? result : null;
}

function calendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/**
 * Registers user-scoped financial accounts & transaction link read/creation endpoints
 * previously defined only inside unregistered tax.routes.ts.
 */
export const financialAccountsRoutes: FastifyPluginAsync<FinancialAccountsRoutesOptions> = async (
  app: FastifyInstance,
  { config },
) => {
  const db = (token?: string) => {
    if (!config.supabaseUrl || !config.supabaseAnonKey) {
      throw new Error('DATABASE_NOT_CONFIGURED');
    }
    return createClient(config.supabaseUrl, config.supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { headers: token ? { Authorization: `Bearer ${token}` } : {} },
    });
  };

  app.get('/api/v1/financial/accounts', { preHandler: [app.verifyAuth] }, async (request, reply) => {
    if (!request.user) return reply.code(401).send({ error: 'Unauthorized' });
    try {
      const client = db(request.token);
      const [{ data, error }, { data: balances, error: balanceError }] = await Promise.all([
        client
          .from('financial_accounts')
          .select('*')
          .eq('user_id', request.user.userId)
          .order('created_at', { ascending: false }),
        client.rpc('fn_financial_account_balances'),
      ]);
      if (error) throw error;
      if (balanceError) throw balanceError;
      const currentByAccount = new Map(
        ((balances || []) as Array<{ account_id: string; current_balance_paise: string }>).map(
          (balance) => [balance.account_id, balance.current_balance_paise],
        ),
      );
      return reply.send({
        accounts: (data || []).map((account) => ({
          ...account,
          current_balance_paise:
            account.current_balance_paise !== null && account.current_balance_paise !== undefined
              ? String(account.current_balance_paise)
              : (currentByAccount.get(account.id) ?? String(account.opening_balance_paise)),
        })),
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Database failure';
      return reply.code(503).send({
        error: 'FINANCIAL_ACCOUNTS_UNAVAILABLE',
        message: config.env === 'production' ? 'Financial accounts service unavailable' : msg,
      });
    }
  });

  app.post('/api/v1/financial/accounts', { preHandler: [app.verifyAuth] }, async (request, reply) => {
    if (!request.user) return reply.code(401).send({ error: 'Unauthorized' });
    const body = objectBody(request.body);
    const name = body && safeText(body.name, 80);
    const institution = body && safeText(body.institution, 100);
    const accountType = body?.account_type;
    const tail = body?.account_number_last4;
    const opening = body?.opening_balance_paise;
    const openingDate = body?.opening_balance_date;
    if (
      !body ||
      !name ||
      !institution ||
      !['bank', 'credit_card', 'cash', 'wallet', 'investment', 'loan'].includes(String(accountType)) ||
      (tail !== null && tail !== undefined && !/^\d{4}$/.test(String(tail))) ||
      (opening !== undefined && (typeof opening !== 'string' || !/^-?\d{1,15}$/.test(opening))) ||
      (openingDate !== undefined && openingDate !== null && !calendarDate(openingDate)) ||
      (opening !== undefined && opening !== '0' && !openingDate)
    ) {
      return reply.code(400).send({
        error:
          'Invalid account details. Only the last four account digits may be stored; non-zero opening balances require a valid as-of date.',
      });
    }
    try {
      const { data, error } = await db(request.token)
        .from('financial_accounts')
        .insert({
          id: uuidv7(),
          user_id: request.user.userId,
          name,
          institution,
          account_type: accountType,
          account_number_last4: tail || null,
          currency: 'INR',
          opening_balance_paise: opening || '0',
          opening_balance_date: openingDate || null,
        })
        .select('*')
        .single();
      if (error) throw error;
      return reply.code(201).send({
        account: { ...data, current_balance_paise: String(data.opening_balance_paise) },
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Database failure';
      return reply.code(503).send({
        error: 'FINANCIAL_ACCOUNTS_UNAVAILABLE',
        message: config.env === 'production' ? 'Financial accounts service unavailable' : msg,
      });
    }
  });

  app.get(
    '/api/v1/financial/transaction-links',
    { preHandler: [app.verifyAuth] },
    async (request, reply) => {
      if (!request.user) return reply.code(401).send({ error: 'Unauthorized' });
      try {
        const { data, error } = await db(request.token)
          .from('transaction_links')
          .select('*')
          .eq('user_id', request.user.userId)
          .order('created_at', { ascending: false });
        if (error) throw error;
        return reply.send({ links: data || [] });
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'Database failure';
        return reply.code(503).send({
          error: 'FINANCIAL_LINKS_UNAVAILABLE',
          message: config.env === 'production' ? 'Transaction links service unavailable' : msg,
        });
      }
    },
  );
};
