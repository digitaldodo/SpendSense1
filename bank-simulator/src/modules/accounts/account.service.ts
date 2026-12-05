import { randomInt } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { v7 as uuidv7 } from 'uuid';
import {
  ConflictError,
  NotFoundError,
  UnsupportedProductError,
  ValidationError,
} from '../../shared/errors.js';
import { executeIdempotentTransaction, parseOptionalIdempotencyKey } from '../../shared/idempotency.js';
import { parseCalendarDate, toIstDateString } from '../../shared/ist-date.js';
import {
  formatPaiseToDecimalINR,
  parseNonNegativePaise,
  parseSignedPaiseFromDb,
  serializePaise,
} from '../../shared/money.js';
import {
  generateExternalTransactionId,
  generateSyntheticReference,
  maskAccountNumber,
} from '../transactions/identifiers.js';
import {
  appendTransactionStateHistory,
  lockAccountsOrdered,
  OPERATION_SPECS,
  postBalancedJournalEntry,
} from '../transactions/ledger-core.js';

export type BankAccountProductType = 'SAVINGS' | 'CURRENT' | 'CREDIT_CARD' | 'LOAN' | 'INVESTMENT';

export interface BankAccountDTO {
  id: string;
  customer_id: string;
  account_number_masked: string;
  ifsc_code: string;
  institution_name: string;
  product_type: BankAccountProductType;
  balance_semantics: string;
  currency: 'INR';
  ledger_balance_paise: string;
  available_balance_paise: string;
  pending_hold_paise: string;
  overdraft_limit_paise: string;
  credit_limit_paise: string | null;
  formatted_ledger_inr: string;
  formatted_available_inr: string;
  status: 'ACTIVE' | 'FROZEN' | 'CLOSED';
  opened_business_date: string;
  created_at: string;
  updated_at: string;
}

export interface CreateBankAccountInput {
  customer_id: string;
  product_type: BankAccountProductType;
  opening_balance_paise?: string;
  overdraft_limit_paise?: string;
  opened_business_date?: string;
  idempotency_key?: string;
}

export interface AccountBalanceReconciliationDTO {
  account_id: string;
  account_number_masked: string;
  product_type: string;
  balance_semantics: string;
  currency: 'INR';
  ledger_balance_paise: string;
  available_balance_paise: string;
  pending_hold_paise: string;
  overdraft_limit_paise: string;
  journal_reconciled_paise: string;
  reconciled: boolean;
}

export interface BalanceSnapshotDTO {
  id: string;
  account_id: string;
  snapshot_date: string;
  snapshot_type: 'EOD' | 'STATEMENT_OPENING' | 'STATEMENT_CLOSING' | 'CHECKPOINT';
  ledger_balance_paise: string;
  available_balance_paise: string;
  pending_hold_paise: string;
  posting_sequence_watermark: string;
  created_at: string;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEPOSIT_PRODUCTS = new Set(['SAVINGS', 'CURRENT']);
const ALL_PRODUCT_TYPES = new Set(['SAVINGS', 'CURRENT', 'CREDIT_CARD', 'LOAN', 'INVESTMENT']);

function generateSyntheticAccountNumber(): string {
  const randomDigits = randomInt(10000000, 99999999).toString(10);
  const suffix = uuidv7().replace(/[^0-9]/g, '').slice(0, 4).padStart(4, '7');
  return `91${randomDigits}${suffix}`;
}

export function mapAccountRow(row: Record<string, unknown>): BankAccountDTO {
  const ledger = parseSignedPaiseFromDb(row.ledger_balance_paise, 'ledger_balance_paise');
  const available = parseSignedPaiseFromDb(row.available_balance_paise, 'available_balance_paise');
  const hold = parseSignedPaiseFromDb(row.pending_hold_paise, 'pending_hold_paise');
  const overdraft = parseSignedPaiseFromDb(row.overdraft_limit_paise, 'overdraft_limit_paise');
  const creditLimit =
    row.credit_limit_paise === null || row.credit_limit_paise === undefined
      ? null
      : serializePaise(parseSignedPaiseFromDb(row.credit_limit_paise, 'credit_limit_paise'));

  return {
    id: String(row.id),
    customer_id: String(row.customer_id),
    account_number_masked: String(row.account_number_masked),
    ifsc_code: String(row.ifsc_code),
    institution_name: String(row.institution_name),
    product_type: String(row.product_type) as BankAccountProductType,
    balance_semantics: String(row.balance_semantics),
    currency: 'INR',
    ledger_balance_paise: serializePaise(ledger),
    available_balance_paise: serializePaise(available),
    pending_hold_paise: serializePaise(hold),
    overdraft_limit_paise: serializePaise(overdraft),
    credit_limit_paise: creditLimit,
    formatted_ledger_inr: formatPaiseToDecimalINR(ledger),
    formatted_available_inr: formatPaiseToDecimalINR(available),
    status: String(row.status) as BankAccountDTO['status'],
    opened_business_date:
      row.opened_business_date instanceof Date
        ? row.opened_business_date.toISOString().slice(0, 10)
        : String(row.opened_business_date).slice(0, 10),
    created_at: new Date(String(row.created_at)).toISOString(),
    updated_at: new Date(String(row.updated_at)).toISOString(),
  };
}

export class BankAccountService {
  constructor(private readonly pool: Pool) {}

  async createAccount(input: unknown): Promise<{
    account: BankAccountDTO;
    openingTransactionId: string | null;
    idempotentReplay: boolean;
  }> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new ValidationError('Request body must be a JSON object.');
    }
    const payload = input as Record<string, unknown>;
    const customerId = typeof payload.customer_id === 'string' ? payload.customer_id.trim() : '';
    if (!UUID_REGEX.test(customerId)) {
      throw new ValidationError('customer_id must be a valid UUID.');
    }

    const productType = String(payload.product_type ?? '').trim().toUpperCase();
    if (!ALL_PRODUCT_TYPES.has(productType)) {
      throw new ValidationError(
        'product_type must be one of SAVINGS, CURRENT, CREDIT_CARD, LOAN, or INVESTMENT.',
      );
    }

    if (!DEPOSIT_PRODUCTS.has(productType)) {
      throw new UnsupportedProductError(productType);
    }

    let openingPaise: bigint;
    let overdraftPaise: bigint;
    try {
      openingPaise =
        payload.opening_balance_paise === undefined
          ? 0n
          : parseNonNegativePaise(payload.opening_balance_paise, 'opening_balance_paise');
      overdraftPaise =
        payload.overdraft_limit_paise === undefined
          ? 0n
          : parseNonNegativePaise(payload.overdraft_limit_paise, 'overdraft_limit_paise');
    } catch (err) {
      throw new ValidationError(err instanceof Error ? err.message : 'Invalid paise amount.');
    }

    if (productType === 'SAVINGS' && overdraftPaise > 0n) {
      throw new ValidationError('SAVINGS accounts cannot carry an overdraft limit.');
    }

    const openedDate =
      payload.opened_business_date === undefined
        ? toIstDateString()
        : parseCalendarDate(payload.opened_business_date, 'opened_business_date');

    const idempotencyKey = parseOptionalIdempotencyKey(payload.idempotency_key);

    const exec = await executeIdempotentTransaction<{
      account: BankAccountDTO;
      openingTransactionId: string | null;
    }>(
      this.pool,
      'create_account',
      idempotencyKey,
      {
        customer_id: customerId,
        product_type: productType,
        opening_balance_paise: openingPaise.toString(),
        overdraft_limit_paise: overdraftPaise.toString(),
        opened_business_date: openedDate,
      },
      async (client: PoolClient) => {
        const custRes = await client.query<{ id: string; status: string }>(
          'SELECT id, status FROM public.customers WHERE id = $1',
          [customerId],
        );
        if (custRes.rowCount === 0) {
          throw new NotFoundError(`Customer ${customerId} not found.`);
        }
        if (custRes.rows[0].status !== 'ACTIVE') {
          throw new ConflictError('Cannot open an account for a frozen or closed customer.');
        }

        const accountId = uuidv7();
        const accountNumber = generateSyntheticAccountNumber();
        const masked = maskAccountNumber(accountNumber);

        await client.query(
          `INSERT INTO public.bank_accounts (
             id, customer_id, is_system_account, account_number, account_number_masked,
             ifsc_code, institution_name, product_type, balance_semantics, currency,
             ledger_balance_paise, available_balance_paise, pending_hold_paise,
             overdraft_limit_paise, credit_limit_paise, status, opened_business_date
           ) VALUES (
             $1, $2, FALSE, $3, $4,
             'BSIM0000001', 'BankSim Synthetic Bank', $5, 'DEPOSIT_ASSET', 'INR',
             0, 0, 0,
             $6, NULL, 'ACTIVE', $7::date
           )`,
          [accountId, customerId, accountNumber, masked, productType, overdraftPaise.toString(), openedDate],
        );

        let openingTransactionId: string | null = null;

        if (openingPaise > 0n) {
          const spec = OPERATION_SPECS.OPENING_FUNDING;
          const lockedMap = await lockAccountsOrdered(client, [accountId, spec.controlAccountId]);
          const accountRow = lockedMap.get(accountId)!;
          const clearingRow = lockedMap.get(spec.controlAccountId)!;

          const journal = await postBalancedJournalEntry(client, {
            entryType: spec.entryType,
            description: `Opening funding for ${masked}`,
            postedBusinessDate: openedDate,
            legs: [
              { account: accountRow, entrySide: 'CREDIT', amountPaise: openingPaise },
              { account: clearingRow, entrySide: 'DEBIT', amountPaise: openingPaise },
            ],
          });

          openingTransactionId = uuidv7();
          const extId = generateExternalTransactionId();
          const refVal = generateSyntheticReference(spec.referenceType, openedDate);
          const runningAfter = journal.balanceAfterByAccount.get(accountId)!;

          await client.query(
            `INSERT INTO public.bank_transactions (
               id, external_transaction_id, account_id, journal_entry_id,
               operation_type, direction, rail, amount_paise, currency,
               status, narration, value_date, booked_at, running_balance_after_paise
             ) VALUES (
               $1, $2, $3, $4,
               'OPENING_FUNDING', 'CREDIT', $5, $6, 'INR',
               'BOOKED', $7, $8::date, now(), $9
             )`,
            [
              openingTransactionId,
              extId,
              accountId,
              journal.journalEntryId,
              spec.rail,
              openingPaise.toString(),
              spec.defaultNarration,
              openedDate,
              runningAfter.toString(),
            ],
          );

          await appendTransactionStateHistory(
            client,
            openingTransactionId,
            null,
            'BOOKED',
            'Opening balance funding booked on account creation',
          );

          await client.query(
            `INSERT INTO public.transaction_references (id, transaction_id, reference_type, reference_value)
             VALUES ($1, $2, $3, $4)`,
            [uuidv7(), openingTransactionId, spec.referenceType, refVal],
          );
        }

        const fresh = await client.query<Record<string, unknown>>(
          'SELECT * FROM public.bank_accounts WHERE id = $1',
          [accountId],
        );

        return {
          statusCode: 201,
          body: {
            account: mapAccountRow(fresh.rows[0]),
            openingTransactionId,
          },
        };
      },
    );

    return {
      account: exec.body.account,
      openingTransactionId: exec.body.openingTransactionId,
      idempotentReplay: exec.idempotentReplay,
    };
  }

  async getAccount(accountId: string): Promise<BankAccountDTO> {
    if (!UUID_REGEX.test(accountId)) {
      throw new ValidationError('accountId must be a valid UUID.');
    }
    const found = await this.pool.query<Record<string, unknown>>(
      'SELECT * FROM public.bank_accounts WHERE id = $1 AND is_system_account = FALSE',
      [accountId],
    );
    if (found.rowCount === 0) {
      throw new NotFoundError(`Account ${accountId} not found.`);
    }
    return mapAccountRow(found.rows[0]);
  }

  async getAccountBalanceWithReconciliation(
    accountId: string,
  ): Promise<AccountBalanceReconciliationDTO> {
    if (!UUID_REGEX.test(accountId)) {
      throw new ValidationError('accountId must be a valid UUID.');
    }
    const accRes = await this.pool.query<Record<string, unknown>>(
      'SELECT * FROM public.bank_accounts WHERE id = $1 AND is_system_account = FALSE',
      [accountId],
    );
    if (accRes.rowCount === 0) {
      throw new NotFoundError(`Account ${accountId} not found.`);
    }
    const account = mapAccountRow(accRes.rows[0]);

    const sumRes = await this.pool.query<{ journal_sum_paise: string }>(
      `SELECT coalesce(sum(signed_amount_paise), 0)::text AS journal_sum_paise
       FROM public.journal_postings
       WHERE account_id = $1`,
      [accountId],
    );

    const journalSum = parseSignedPaiseFromDb(
      sumRes.rows[0]?.journal_sum_paise ?? '0',
      'journal_sum_paise',
    );
    const ledger = BigInt(account.ledger_balance_paise);

    return {
      account_id: account.id,
      account_number_masked: account.account_number_masked,
      product_type: account.product_type,
      balance_semantics: account.balance_semantics,
      currency: 'INR',
      ledger_balance_paise: account.ledger_balance_paise,
      available_balance_paise: account.available_balance_paise,
      pending_hold_paise: account.pending_hold_paise,
      overdraft_limit_paise: account.overdraft_limit_paise,
      journal_reconciled_paise: serializePaise(journalSum),
      reconciled: journalSum === ledger,
    };
  }

  async createBalanceSnapshot(
    accountId: string,
    params: { snapshot_date?: string; snapshot_type?: 'EOD' | 'CHECKPOINT' },
  ): Promise<BalanceSnapshotDTO> {
    if (!UUID_REGEX.test(accountId)) {
      throw new ValidationError('accountId must be a valid UUID.');
    }
    const snapshotDate =
      params.snapshot_date === undefined
        ? toIstDateString()
        : parseCalendarDate(params.snapshot_date, 'snapshot_date');
    const snapshotType = params.snapshot_type ?? 'CHECKPOINT';
    if (snapshotType !== 'EOD' && snapshotType !== 'CHECKPOINT') {
      throw new ValidationError('snapshot_type must be EOD or CHECKPOINT.');
    }

    const res = await this.pool.query<Record<string, unknown>>(
      `INSERT INTO public.balance_snapshots (
         id, account_id, snapshot_date, snapshot_type,
         ledger_balance_paise, available_balance_paise, pending_hold_paise, posting_sequence_watermark
       )
       SELECT
         $1,
         a.id,
         $3::date,
         $4,
         a.ledger_balance_paise,
         a.available_balance_paise,
         a.pending_hold_paise,
         coalesce((SELECT max(posting_sequence) FROM public.journal_postings jp WHERE jp.account_id = a.id), 0)
       FROM public.bank_accounts a
       WHERE a.id = $2 AND a.is_system_account = FALSE
       ON CONFLICT (account_id, snapshot_date, snapshot_type) DO UPDATE
         SET ledger_balance_paise = EXCLUDED.ledger_balance_paise,
             available_balance_paise = EXCLUDED.available_balance_paise,
             pending_hold_paise = EXCLUDED.pending_hold_paise,
             posting_sequence_watermark = EXCLUDED.posting_sequence_watermark
       RETURNING *`,
      [uuidv7(), accountId, snapshotDate, snapshotType],
    );

    if (res.rowCount === 0) {
      throw new NotFoundError(`Account ${accountId} not found.`);
    }

    const row = res.rows[0];
    return {
      id: String(row.id),
      account_id: String(row.account_id),
      snapshot_date:
        row.snapshot_date instanceof Date
          ? row.snapshot_date.toISOString().slice(0, 10)
          : String(row.snapshot_date).slice(0, 10),
      snapshot_type: String(row.snapshot_type) as BalanceSnapshotDTO['snapshot_type'],
      ledger_balance_paise: serializePaise(
        parseSignedPaiseFromDb(row.ledger_balance_paise, 'ledger_balance_paise'),
      ),
      available_balance_paise: serializePaise(
        parseSignedPaiseFromDb(row.available_balance_paise, 'available_balance_paise'),
      ),
      pending_hold_paise: serializePaise(
        parseSignedPaiseFromDb(row.pending_hold_paise, 'pending_hold_paise'),
      ),
      posting_sequence_watermark: serializePaise(
        parseSignedPaiseFromDb(row.posting_sequence_watermark, 'posting_sequence_watermark'),
      ),
      created_at: new Date(String(row.created_at)).toISOString(),
    };
  }
}
