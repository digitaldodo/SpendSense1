import type { Pool } from 'pg';
import { withTransaction } from '../../database/pool.js';
import { NotFoundError, UnsupportedProductError, ValidationError } from '../../shared/errors.js';
import { emitDomainEventInTx } from '../webhooks/webhook.events.js';
import { formatDbCalendarDate, parseCalendarDate, toIstDateString, validateDateRange } from '../../shared/ist-date.js';
import {
  formatPaiseToDecimalINR,
  parseSignedPaiseFromDb,
  serializePaise,
} from '../../shared/money.js';

export interface StatementLineItemDTO {
  transaction_id: string;
  external_transaction_id: string;
  transaction_date: string;
  booked_at: string;
  operation_type: string;
  direction: 'DEBIT' | 'CREDIT';
  status: 'BOOKED' | 'REVERSED';
  narration: string;
  reference_number: string;
  debit_paise: string;
  credit_paise: string;
  running_balance_paise: string;
  running_balance_inr: string;
}

export interface AccountStatementDTO {
  statement_generated_at: string;
  timezone: 'Asia/Kolkata';
  currency: 'INR';
  from_date: string;
  to_date: string;
  account: {
    account_id: string;
    account_number_masked: string;
    ifsc_code: string;
    institution_name: string;
    product_type: string;
    customer_name: string;
    customer_mobile_masked: string;
  };
  opening_balance_paise: string;
  opening_balance_inr: string;
  total_credits_paise: string;
  total_debits_paise: string;
  closing_balance_paise: string;
  closing_balance_inr: string;
  credit_count: number;
  debit_count: number;
  equation_verified: boolean;
  transactions: StatementLineItemDTO[];
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function sanitizeCsvCell(raw: string): string {
  const safe = /^[=+\-@]/.test(raw) ? `'${raw}` : raw;
  const escaped = safe.replace(/"/g, '""');
  return `"${escaped}"`;
}

export function formatStatementCsv(statement: AccountStatementDTO): string {
  const lines: string[] = [];

  lines.push(
    [
      'account_number_masked',
      'ifsc_code',
      'product_type',
      'from_date',
      'to_date',
      'transaction_date',
      'booked_at',
      'external_transaction_id',
      'reference_number',
      'operation_type',
      'status',
      'narration',
      'debit_paise',
      'credit_paise',
      'running_balance_paise',
      'opening_balance_paise',
      'closing_balance_paise',
    ].join(','),
  );

  for (const row of statement.transactions) {
    lines.push(
      [
        sanitizeCsvCell(statement.account.account_number_masked),
        sanitizeCsvCell(statement.account.ifsc_code),
        sanitizeCsvCell(statement.account.product_type),
        statement.from_date,
        statement.to_date,
        row.transaction_date,
        row.booked_at,
        sanitizeCsvCell(row.external_transaction_id),
        sanitizeCsvCell(row.reference_number),
        row.operation_type,
        row.status,
        sanitizeCsvCell(row.narration),
        row.debit_paise,
        row.credit_paise,
        row.running_balance_paise,
        statement.opening_balance_paise,
        statement.closing_balance_paise,
      ].join(','),
    );
  }

  return `${lines.join('\r\n')}\r\n`;
}

export class BankStatementService {
  constructor(private readonly pool: Pool) {}

  async generateStatement(
    accountId: string,
    params: { from_date?: string; to_date?: string },
  ): Promise<AccountStatementDTO> {
    if (!UUID_REGEX.test(accountId)) {
      throw new ValidationError('accountId must be a valid UUID.');
    }

    const todayIst = toIstDateString();
    const fromDate =
      params.from_date === undefined
        ? `${todayIst.slice(0, 7)}-01`
        : parseCalendarDate(params.from_date, 'from_date');
    const toDate =
      params.to_date === undefined ? todayIst : parseCalendarDate(params.to_date, 'to_date');
    validateDateRange(fromDate, toDate);

    const accRes = await this.pool.query<{
      id: string;
      account_number_masked: string;
      ifsc_code: string;
      institution_name: string;
      product_type: string;
      balance_semantics: string;
      full_name: string;
      mobile_masked: string;
    }>(
      `SELECT a.id, a.account_number_masked, a.ifsc_code, a.institution_name,
              a.product_type, a.balance_semantics, c.full_name, c.mobile_masked
       FROM public.bank_accounts a
       JOIN public.customers c ON c.id = a.customer_id
       WHERE a.id = $1 AND a.is_system_account = FALSE`,
      [accountId],
    );

    if (accRes.rowCount === 0) {
      throw new NotFoundError(`Account ${accountId} not found.`);
    }
    const account = accRes.rows[0];
    if (account.balance_semantics !== 'DEPOSIT_ASSET') {
      throw new UnsupportedProductError(account.product_type);
    }

    // Exact opening balance strictly before from_date from booked transactions only (journal_entry_id IS NOT NULL).
    const openRes = await this.pool.query<{ opening_paise: string }>(
      `SELECT coalesce(
         sum(CASE WHEN direction = 'CREDIT' THEN amount_paise ELSE -amount_paise END),
         0
       )::text AS opening_paise
       FROM public.bank_transactions
       WHERE account_id = $1
         AND journal_entry_id IS NOT NULL
         AND value_date < $2::date`,
      [accountId, fromDate],
    );

    const openingPaise = parseSignedPaiseFromDb(
      openRes.rows[0]?.opening_paise ?? '0',
      'opening_paise',
    );

    // Fetch all booked entries (including compensating REVERSALs and original transactions transitioned to REVERSED)
    // excluding PENDING and FAILED entries.
    const txnsRes = await this.pool.query<{
      id: string;
      external_transaction_id: string;
      value_date: string | Date;
      booked_at: string | Date;
      operation_type: string;
      direction: 'DEBIT' | 'CREDIT';
      status: 'BOOKED' | 'REVERSED';
      narration: string;
      amount_paise: string;
      reference_value: string | null;
    }>(
      `SELECT t.id, t.external_transaction_id, t.value_date, t.booked_at, t.operation_type,
              t.direction, t.status, t.narration, t.amount_paise, r.reference_value
       FROM public.bank_transactions t
       LEFT JOIN LATERAL (
         SELECT reference_value
         FROM public.transaction_references tr
         WHERE tr.transaction_id = t.id
         ORDER BY tr.created_at ASC
         LIMIT 1
       ) r ON TRUE
       WHERE t.account_id = $1
         AND t.journal_entry_id IS NOT NULL
         AND t.value_date >= $2::date
         AND t.value_date <= $3::date
       ORDER BY t.value_date ASC, t.sequence_no ASC, t.id ASC`,
      [accountId, fromDate, toDate],
    );

    let runningPaise = openingPaise;
    let totalCreditsPaise = 0n;
    let totalDebitsPaise = 0n;
    let creditCount = 0;
    let debitCount = 0;

    const items: StatementLineItemDTO[] = txnsRes.rows.map((row) => {
      const amountPaise = parseSignedPaiseFromDb(row.amount_paise, 'amount_paise');
      const isCredit = row.direction === 'CREDIT';
      if (isCredit) {
        totalCreditsPaise += amountPaise;
        runningPaise += amountPaise;
        creditCount++;
      } else {
        totalDebitsPaise += amountPaise;
        runningPaise -= amountPaise;
        debitCount++;
      }

      const txnDate = formatDbCalendarDate(row.value_date);

      return {
        transaction_id: row.id,
        external_transaction_id: row.external_transaction_id,
        transaction_date: txnDate,
        booked_at: new Date(String(row.booked_at)).toISOString(),
        operation_type: row.operation_type,
        direction: row.direction,
        status: row.status,
        narration: row.narration,
        reference_number: row.reference_value ?? row.external_transaction_id,
        debit_paise: isCredit ? '0' : serializePaise(amountPaise),
        credit_paise: isCredit ? serializePaise(amountPaise) : '0',
        running_balance_paise: serializePaise(runningPaise),
        running_balance_inr: formatPaiseToDecimalINR(runningPaise),
      };
    });

    const closingPaise = openingPaise + totalCreditsPaise - totalDebitsPaise;
    const equationVerified = closingPaise === runningPaise;
    if (!equationVerified) {
      throw new Error(
        `Statement balance equation mismatch: opening(${openingPaise}) + credits(${totalCreditsPaise}) - debits(${totalDebitsPaise}) != running(${runningPaise})`,
      );
    }

    return {
      statement_generated_at: new Date().toISOString(),
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      from_date: fromDate,
      to_date: toDate,
      account: {
        account_id: account.id,
        account_number_masked: account.account_number_masked,
        ifsc_code: account.ifsc_code,
        institution_name: account.institution_name,
        product_type: account.product_type,
        customer_name: account.full_name,
        customer_mobile_masked: account.mobile_masked,
      },
      opening_balance_paise: serializePaise(openingPaise),
      opening_balance_inr: formatPaiseToDecimalINR(openingPaise),
      total_credits_paise: serializePaise(totalCreditsPaise),
      total_debits_paise: serializePaise(totalDebitsPaise),
      closing_balance_paise: serializePaise(closingPaise),
      closing_balance_inr: formatPaiseToDecimalINR(closingPaise),
      credit_count: creditCount,
      debit_count: debitCount,
      equation_verified: equationVerified,
      transactions: items,
    };
  }

  /**
   * Generates a verified INR statement window and atomically emits a
   * statement.available domain event into the durable webhook outbox.
   */
  async publishStatementAvailability(
    accountId: string,
    params: { from_date?: string; to_date?: string } = {},
  ): Promise<{
    statement: AccountStatementDTO;
    domain_event: { event_id: string; sequence: string; occurred_at: string };
  }> {
    const statement = await this.generateStatement(accountId, params);

    const domainEvent = await withTransaction(this.pool, async (client) => {
      const accRes = await client.query<{ customer_id: string | null }>(
        'SELECT customer_id FROM public.bank_accounts WHERE id = $1 AND is_system_account = FALSE',
        [accountId],
      );
      if (accRes.rowCount === 0 || !accRes.rows[0].customer_id) {
        throw new NotFoundError(`Account ${accountId} not found.`);
      }

      return emitDomainEventInTx(client, {
        eventType: 'statement.available',
        accountId,
        customerId: accRes.rows[0].customer_id,
        valueDate: statement.to_date,
        metadata: {
          from_date: statement.from_date,
          to_date: statement.to_date,
          currency: 'INR',
          credit_count: statement.credit_count,
          debit_count: statement.debit_count,
          formats: ['json', 'csv'],
        },
      });
    });

    return { statement, domain_event: domainEvent };
  }
}
