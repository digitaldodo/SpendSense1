import type { PoolClient } from 'pg';
import { v7 as uuidv7 } from 'uuid';
import {
  AccountNotOperableError,
  InsufficientFundsError,
  NotFoundError,
  UnsupportedProductError,
  ValidationError,
} from '../../shared/errors.js';
import { parseSignedPaiseFromDb } from '../../shared/money.js';
import type { ReferenceType } from './identifiers.js';

export const SYSTEM_ACCOUNTS = {
  EXTERNAL_SETTLEMENT_CLEARING: '00000000-0000-7000-8000-000000000001',
  FEE_REVENUE_CONTROL: '00000000-0000-7000-8000-000000000002',
  INTEREST_EXPENSE_CONTROL: '00000000-0000-7000-8000-000000000003',
} as const;

export type BankingOperationType =
  | 'OPENING_FUNDING'
  | 'DEPOSIT'
  | 'WITHDRAWAL'
  | 'UPI_DEBIT'
  | 'UPI_CREDIT'
  | 'NEFT_TRANSFER'
  | 'IMPS_TRANSFER'
  | 'MERCHANT_PURCHASE'
  | 'SALARY_CREDIT'
  | 'REFUND'
  | 'TRANSACTION_FEE'
  | 'INTEREST_CREDIT';

export type TransactionStatus = 'PENDING' | 'BOOKED' | 'FAILED' | 'REVERSED';
export type EntrySide = 'DEBIT' | 'CREDIT';

export interface OperationSpec {
  readonly direction: EntrySide;
  readonly rail: string;
  readonly entryType: 'OPENING_FUNDING' | 'SETTLEMENT' | 'FEE' | 'INTEREST';
  readonly controlAccountId: string;
  readonly referenceType: ReferenceType;
  readonly defaultNarration: string;
}

export const OPERATION_SPECS: Record<BankingOperationType, OperationSpec> = {
  OPENING_FUNDING: {
    direction: 'CREDIT',
    rail: 'INTERNAL',
    entryType: 'OPENING_FUNDING',
    controlAccountId: SYSTEM_ACCOUNTS.EXTERNAL_SETTLEMENT_CLEARING,
    referenceType: 'INTERNAL_REF',
    defaultNarration: 'OPENING BALANCE FUNDING',
  },
  DEPOSIT: {
    direction: 'CREDIT',
    rail: 'CASH_TELLER',
    entryType: 'SETTLEMENT',
    controlAccountId: SYSTEM_ACCOUNTS.EXTERNAL_SETTLEMENT_CLEARING,
    referenceType: 'UTR',
    defaultNarration: 'CASH DEPOSIT AT BRANCH',
  },
  WITHDRAWAL: {
    direction: 'DEBIT',
    rail: 'CASH_TELLER',
    entryType: 'SETTLEMENT',
    controlAccountId: SYSTEM_ACCOUNTS.EXTERNAL_SETTLEMENT_CLEARING,
    referenceType: 'UTR',
    defaultNarration: 'ATM/TELLER CASH WITHDRAWAL',
  },
  UPI_DEBIT: {
    direction: 'DEBIT',
    rail: 'UPI',
    entryType: 'SETTLEMENT',
    controlAccountId: SYSTEM_ACCOUNTS.EXTERNAL_SETTLEMENT_CLEARING,
    referenceType: 'UPI_RRN',
    defaultNarration: 'UPI/DR PAYMENT',
  },
  UPI_CREDIT: {
    direction: 'CREDIT',
    rail: 'UPI',
    entryType: 'SETTLEMENT',
    controlAccountId: SYSTEM_ACCOUNTS.EXTERNAL_SETTLEMENT_CLEARING,
    referenceType: 'UPI_RRN',
    defaultNarration: 'UPI/CR RECEIPT',
  },
  NEFT_TRANSFER: {
    direction: 'DEBIT',
    rail: 'NEFT',
    entryType: 'SETTLEMENT',
    controlAccountId: SYSTEM_ACCOUNTS.EXTERNAL_SETTLEMENT_CLEARING,
    referenceType: 'NEFT_UTR',
    defaultNarration: 'NEFT OUTWARD TRANSFER',
  },
  IMPS_TRANSFER: {
    direction: 'DEBIT',
    rail: 'IMPS',
    entryType: 'SETTLEMENT',
    controlAccountId: SYSTEM_ACCOUNTS.EXTERNAL_SETTLEMENT_CLEARING,
    referenceType: 'IMPS_RRN',
    defaultNarration: 'IMPS OUTWARD TRANSFER',
  },
  MERCHANT_PURCHASE: {
    direction: 'DEBIT',
    rail: 'CARD_POS',
    entryType: 'SETTLEMENT',
    controlAccountId: SYSTEM_ACCOUNTS.EXTERNAL_SETTLEMENT_CLEARING,
    referenceType: 'UTR',
    defaultNarration: 'POS/ECOM MERCHANT PURCHASE',
  },
  SALARY_CREDIT: {
    direction: 'CREDIT',
    rail: 'ACH_SALARY',
    entryType: 'SETTLEMENT',
    controlAccountId: SYSTEM_ACCOUNTS.EXTERNAL_SETTLEMENT_CLEARING,
    referenceType: 'NEFT_UTR',
    defaultNarration: 'SALARY CREDIT VIA ACH/NEFT',
  },
  REFUND: {
    direction: 'CREDIT',
    rail: 'CARD_POS',
    entryType: 'SETTLEMENT',
    controlAccountId: SYSTEM_ACCOUNTS.EXTERNAL_SETTLEMENT_CLEARING,
    referenceType: 'UTR',
    defaultNarration: 'MERCHANT REFUND CREDIT',
  },
  TRANSACTION_FEE: {
    direction: 'DEBIT',
    rail: 'BANK_FEE',
    entryType: 'FEE',
    controlAccountId: SYSTEM_ACCOUNTS.FEE_REVENUE_CONTROL,
    referenceType: 'FEE_REF',
    defaultNarration: 'BANK SERVICE CHARGE',
  },
  INTEREST_CREDIT: {
    direction: 'CREDIT',
    rail: 'BANK_INTEREST',
    entryType: 'INTEREST',
    controlAccountId: SYSTEM_ACCOUNTS.INTEREST_EXPENSE_CONTROL,
    referenceType: 'UTR',
    defaultNarration: 'SAVINGS CREDIT INTEREST',
  },
};

export interface LockedAccountRow {
  id: string;
  customer_id: string | null;
  is_system_account: boolean;
  system_account_code: string | null;
  account_number: string;
  account_number_masked: string;
  ifsc_code: string;
  institution_name: string;
  product_type: string;
  balance_semantics: string;
  currency: string;
  ledger_balance_paise: string;
  available_balance_paise: string;
  pending_hold_paise: string;
  overdraft_limit_paise: string;
  credit_limit_paise: string | null;
  status: string;
  opened_business_date: string;
  created_at: string;
  updated_at: string;
}

/**
 * Locks requested accounts in deterministic UUID ascending order (`FOR UPDATE`) to
 * serialize concurrent debits and prevent AB-BA deadlocks during internal transfers.
 */
export async function lockAccountsOrdered(
  client: PoolClient,
  accountIds: readonly string[],
): Promise<Map<string, LockedAccountRow>> {
  const uniqueSorted = [...new Set(accountIds)].sort((a, b) => a.localeCompare(b));
  const res = await client.query<LockedAccountRow>(
    `SELECT * FROM public.bank_accounts
     WHERE id = ANY($1::uuid[])
     ORDER BY id ASC
     FOR UPDATE`,
    [uniqueSorted],
  );

  const map = new Map<string, LockedAccountRow>();
  for (const row of res.rows) {
    map.set(row.id, row);
  }

  for (const id of uniqueSorted) {
    if (!map.has(id)) {
      throw new NotFoundError(`Account ${id} not found.`);
    }
  }
  return map;
}

export function assertAccountOperable(
  account: LockedAccountRow,
  requiredDebitPaise: bigint = 0n,
): void {
  if (account.status !== 'ACTIVE') {
    throw new AccountNotOperableError(
      `Account ${account.account_number_masked} is ${account.status} and cannot process transactions.`,
    );
  }

  if (account.is_system_account) {
    return;
  }

  if (account.balance_semantics !== 'DEPOSIT_ASSET') {
    throw new UnsupportedProductError(account.product_type);
  }

  if (requiredDebitPaise > 0n) {
    const available = parseSignedPaiseFromDb(account.available_balance_paise, 'available_balance_paise');
    const overdraftLimit = parseSignedPaiseFromDb(account.overdraft_limit_paise, 'overdraft_limit_paise');
    if (available - requiredDebitPaise < -overdraftLimit) {
      throw new InsufficientFundsError(
        `Insufficient available funds on account ${account.account_number_masked}: available=${available.toString()} paise, overdraft=${overdraftLimit.toString()} paise, requestedDebit=${requiredDebitPaise.toString()} paise.`,
      );
    }
  }
}

export interface PostingLeg {
  account: LockedAccountRow;
  entrySide: EntrySide;
  amountPaise: bigint;
}

/**
 * Applies a balanced two-or-more-leg journal entry inside an open transaction,
 * updating each account's ledger/available balances and appending immutable postings.
 */
export async function postBalancedJournalEntry(
  client: PoolClient,
  params: {
    entryType: 'OPENING_FUNDING' | 'SETTLEMENT' | 'COMPENSATING_REVERSAL' | 'FEE' | 'INTEREST';
    description: string;
    postedBusinessDate: string;
    legs: readonly PostingLeg[];
  },
): Promise<{ journalEntryId: string; balanceAfterByAccount: Map<string, bigint> }> {
  if (params.legs.length < 2) {
    throw new ValidationError('Double-entry journal entry requires at least two posting legs.');
  }

  let netSigned = 0n;
  for (const leg of params.legs) {
    if (leg.amountPaise <= 0n) {
      throw new ValidationError('Journal posting amount must be strictly positive.');
    }
    netSigned += leg.entrySide === 'CREDIT' ? leg.amountPaise : -leg.amountPaise;
  }

  if (netSigned !== 0n) {
    throw new ValidationError(`Journal entry is unbalanced (net=${netSigned.toString()} paise).`);
  }

  const journalEntryId = uuidv7();
  await client.query(
    `INSERT INTO public.journal_entries (id, entry_type, description, currency, posted_business_date)
     VALUES ($1, $2, $3, 'INR', $4::date)`,
    [journalEntryId, params.entryType, params.description, params.postedBusinessDate],
  );

  const runningLedgerByAccount = new Map<string, bigint>();
  for (const leg of params.legs) {
    if (!runningLedgerByAccount.has(leg.account.id)) {
      runningLedgerByAccount.set(
        leg.account.id,
        parseSignedPaiseFromDb(leg.account.ledger_balance_paise, 'ledger_balance_paise'),
      );
    }
  }

  for (const leg of params.legs) {
    const signedDelta = leg.entrySide === 'CREDIT' ? leg.amountPaise : -leg.amountPaise;
    const prevLedger = runningLedgerByAccount.get(leg.account.id)!;
    const newLedger = prevLedger + signedDelta;
    runningLedgerByAccount.set(leg.account.id, newLedger);

    const pendingHold = parseSignedPaiseFromDb(leg.account.pending_hold_paise, 'pending_hold_paise');
    const newAvailable = newLedger - pendingHold;

    await client.query(
      `UPDATE public.bank_accounts
       SET ledger_balance_paise = $2,
           available_balance_paise = $3
       WHERE id = $1`,
      [leg.account.id, newLedger.toString(), newAvailable.toString()],
    );

    // Keep locked in-memory account state synced in case multiple legs hit the same account.
    leg.account.ledger_balance_paise = newLedger.toString();
    leg.account.available_balance_paise = newAvailable.toString();

    await client.query(
      `INSERT INTO public.journal_postings (
         id, journal_entry_id, account_id, entry_side, amount_paise, signed_amount_paise, balance_after_paise
       ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        uuidv7(),
        journalEntryId,
        leg.account.id,
        leg.entrySide,
        leg.amountPaise.toString(),
        signedDelta.toString(),
        newLedger.toString(),
      ],
    );
  }

  return {
    journalEntryId,
    balanceAfterByAccount: runningLedgerByAccount,
  };
}

export async function appendTransactionStateHistory(
  client: PoolClient,
  transactionId: string,
  fromStatus: TransactionStatus | null,
  toStatus: TransactionStatus,
  reason: string | null,
): Promise<void> {
  await client.query(
    `INSERT INTO public.transaction_state_history (id, transaction_id, from_status, to_status, reason)
     VALUES ($1, $2, $3, $4, $5)`,
    [uuidv7(), transactionId, fromStatus, toStatus, reason],
  );
}
