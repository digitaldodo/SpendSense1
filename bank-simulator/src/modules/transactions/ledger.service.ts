import type { Pool, PoolClient } from 'pg';
import { v7 as uuidv7 } from 'uuid';
import {
  ConflictError,
  InvalidStateTransitionError,
  NotFoundError,
  ValidationError,
} from '../../shared/errors.js';
import { executeIdempotentTransaction, parseOptionalIdempotencyKey } from '../../shared/idempotency.js';
import { parseCalendarDate, toIstDateString } from '../../shared/ist-date.js';
import {
  formatPaiseToDecimalINR,
  parsePositivePaise,
  parseSignedPaiseFromDb,
  serializePaise,
} from '../../shared/money.js';
import {
  generateExternalTransactionId,
  generateSyntheticReference,
  type ReferenceType,
} from './identifiers.js';
import {
  appendTransactionStateHistory,
  assertAccountOperable,
  type BankingOperationType,
  lockAccountsOrdered,
  OPERATION_SPECS,
  postBalancedJournalEntry,
  type TransactionStatus,
} from './ledger-core.js';

export interface BankTransactionDTO {
  id: string;
  sequence_no: string;
  external_transaction_id: string;
  account_id: string;
  related_account_id: string | null;
  counterparty_id: string | null;
  journal_entry_id: string | null;
  reversed_transaction_id: string | null;
  operation_type: string;
  direction: 'DEBIT' | 'CREDIT';
  rail: string;
  amount_paise: string;
  amount_inr: string;
  currency: 'INR';
  status: TransactionStatus;
  narration: string;
  failure_reason: string | null;
  reference_value: string | null;
  reference_type: ReferenceType | null;
  value_date: string;
  booked_at: string | null;
  running_balance_after_paise: string | null;
  created_at: string;
  updated_at: string;
}

export interface CounterpartyInput {
  display_name: string;
  counterparty_type?: 'MERCHANT' | 'EMPLOYER' | 'UTILITY' | 'INDIVIDUAL' | 'BANK_SYSTEM' | 'SELF_INTERNAL';
  vpa_handle?: string | null;
  merchant_category?: string | null;
}

export interface PostOperationInput {
  account_id: string;
  operation_type: Exclude<BankingOperationType, 'OPENING_FUNDING'>;
  amount_paise: string;
  narration?: string;
  value_date?: string;
  initial_status?: 'BOOKED' | 'PENDING' | 'FAILED';
  failure_reason?: string;
  counterparty?: CounterpartyInput;
  idempotency_key?: string;
}

export interface InternalTransferInput {
  source_account_id: string;
  destination_account_id: string;
  amount_paise: string;
  narration?: string;
  value_date?: string;
  idempotency_key?: string;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PUBLIC_OPERATIONS = new Set<string>(
  Object.keys(OPERATION_SPECS).filter((op) => op !== 'OPENING_FUNDING'),
);

function mapTransactionRow(row: Record<string, unknown>): BankTransactionDTO {
  const amount = parseSignedPaiseFromDb(row.amount_paise, 'amount_paise');
  const runningAfter =
    row.running_balance_after_paise === null || row.running_balance_after_paise === undefined
      ? null
      : serializePaise(parseSignedPaiseFromDb(row.running_balance_after_paise, 'running_balance_after_paise'));

  return {
    id: String(row.id),
    sequence_no: String(row.sequence_no),
    external_transaction_id: String(row.external_transaction_id),
    account_id: String(row.account_id),
    related_account_id: row.related_account_id ? String(row.related_account_id) : null,
    counterparty_id: row.counterparty_id ? String(row.counterparty_id) : null,
    journal_entry_id: row.journal_entry_id ? String(row.journal_entry_id) : null,
    reversed_transaction_id: row.reversed_transaction_id ? String(row.reversed_transaction_id) : null,
    operation_type: String(row.operation_type),
    direction: String(row.direction) as 'DEBIT' | 'CREDIT',
    rail: String(row.rail),
    amount_paise: serializePaise(amount),
    amount_inr: formatPaiseToDecimalINR(amount),
    currency: 'INR',
    status: String(row.status) as TransactionStatus,
    narration: String(row.narration),
    failure_reason: row.failure_reason ? String(row.failure_reason) : null,
    reference_value: row.reference_value ? String(row.reference_value) : null,
    reference_type: row.reference_type ? (String(row.reference_type) as ReferenceType) : null,
    value_date:
      row.value_date instanceof Date
        ? row.value_date.toISOString().slice(0, 10)
        : String(row.value_date).slice(0, 10),
    booked_at: row.booked_at ? new Date(String(row.booked_at)).toISOString() : null,
    running_balance_after_paise: runningAfter,
    created_at: new Date(String(row.created_at)).toISOString(),
    updated_at: new Date(String(row.updated_at)).toISOString(),
  };
}

async function fetchTransactionWithRef(
  client: PoolClient,
  txnId: string,
): Promise<BankTransactionDTO> {
  const res = await client.query<Record<string, unknown>>(
    `SELECT t.*, r.reference_value, r.reference_type
     FROM public.bank_transactions t
     LEFT JOIN LATERAL (
       SELECT reference_value, reference_type
       FROM public.transaction_references tr
       WHERE tr.transaction_id = t.id
       ORDER BY tr.created_at ASC
       LIMIT 1
     ) r ON TRUE
     WHERE t.id = $1`,
    [txnId],
  );
  if (res.rowCount === 0) {
    throw new NotFoundError(`Transaction ${txnId} not found.`);
  }
  return mapTransactionRow(res.rows[0]);
}

async function resolveOptionalCounterparty(
  client: PoolClient,
  customerId: string | null,
  input: CounterpartyInput | undefined,
): Promise<string | null> {
  if (!input) {
    return null;
  }
  const displayName = typeof input.display_name === 'string' ? input.display_name.trim() : '';
  if (!displayName || displayName.length > 160) {
    throw new ValidationError('counterparty.display_name must be 1..160 characters.');
  }
  const cpType = input.counterparty_type ?? 'MERCHANT';
  if (!['MERCHANT', 'EMPLOYER', 'UTILITY', 'INDIVIDUAL', 'BANK_SYSTEM', 'SELF_INTERNAL'].includes(cpType)) {
    throw new ValidationError(`Invalid counterparty_type "${cpType}".`);
  }

  const counterpartyId = uuidv7();
  await client.query(
    `INSERT INTO public.counterparties (
       id, customer_id, counterparty_type, display_name, vpa_handle, merchant_category
     ) VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      counterpartyId,
      customerId,
      cpType,
      displayName,
      input.vpa_handle ?? null,
      input.merchant_category ?? null,
    ],
  );
  return counterpartyId;
}

function encodeCursor(seqNo: string, id: string): string {
  return Buffer.from(JSON.stringify({ seq: seqNo, id }), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): { seq: string; id: string } {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as {
      seq?: unknown;
      id?: unknown;
    };
    if (
      typeof parsed.seq !== 'string' ||
      !/^\d+$/.test(parsed.seq) ||
      typeof parsed.id !== 'string' ||
      !UUID_REGEX.test(parsed.id)
    ) {
      throw new Error('Malformed cursor payload');
    }
    return { seq: parsed.seq, id: parsed.id };
  } catch {
    throw new ValidationError('Invalid cursor token.');
  }
}

export class BankLedgerService {
  constructor(private readonly pool: Pool) {}

  async postOperation(input: unknown): Promise<{
    transaction: BankTransactionDTO;
    idempotentReplay: boolean;
  }> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new ValidationError('Request body must be a JSON object.');
    }
    const payload = input as Record<string, unknown>;
    const accountId = typeof payload.account_id === 'string' ? payload.account_id.trim() : '';
    if (!UUID_REGEX.test(accountId)) {
      throw new ValidationError('account_id must be a valid UUID.');
    }

    const opTypeRaw = String(payload.operation_type ?? '').trim().toUpperCase();
    if (!PUBLIC_OPERATIONS.has(opTypeRaw)) {
      throw new ValidationError(`Unsupported operation_type "${opTypeRaw}".`);
    }
    const operationType = opTypeRaw as Exclude<BankingOperationType, 'OPENING_FUNDING'>;
    const spec = OPERATION_SPECS[operationType];

    let amountPaise: bigint;
    try {
      amountPaise = parsePositivePaise(payload.amount_paise, 'amount_paise');
    } catch (err) {
      throw new ValidationError(err instanceof Error ? err.message : 'Invalid amount_paise.');
    }

    const initialStatus = String(payload.initial_status ?? 'BOOKED').trim().toUpperCase();
    if (initialStatus !== 'BOOKED' && initialStatus !== 'PENDING' && initialStatus !== 'FAILED') {
      throw new ValidationError('initial_status must be BOOKED, PENDING, or FAILED.');
    }

    const failureReason =
      typeof payload.failure_reason === 'string' ? payload.failure_reason.trim() : undefined;
    if (initialStatus === 'FAILED' && (!failureReason || failureReason.length === 0)) {
      throw new ValidationError('failure_reason is required when initial_status is FAILED.');
    }

    const narrationRaw = typeof payload.narration === 'string' ? payload.narration.trim() : '';
    const narration = narrationRaw.length > 0 ? narrationRaw : spec.defaultNarration;
    if (narration.length > 300) {
      throw new ValidationError('narration cannot exceed 300 characters.');
    }

    const valueDate =
      payload.value_date === undefined
        ? toIstDateString()
        : parseCalendarDate(payload.value_date, 'value_date');

    const counterpartyInput = payload.counterparty as CounterpartyInput | undefined;
    const idempotencyKey = parseOptionalIdempotencyKey(payload.idempotency_key);

    const exec = await executeIdempotentTransaction<{ transaction: BankTransactionDTO }>(
      this.pool,
      'account_operation',
      idempotencyKey,
      {
        account_id: accountId,
        operation_type: operationType,
        amount_paise: amountPaise.toString(),
        narration,
        value_date: valueDate,
        initial_status: initialStatus,
        failure_reason: failureReason ?? null,
        counterparty: counterpartyInput ?? null,
      },
      async (client) => {
        const lockedMap = await lockAccountsOrdered(client, [accountId, spec.controlAccountId]);
        const account = lockedMap.get(accountId)!;
        const controlAccount = lockedMap.get(spec.controlAccountId)!;

        if (account.is_system_account) {
          throw new ValidationError('Cannot execute customer operations directly on system clearing accounts.');
        }

        const counterpartyId = await resolveOptionalCounterparty(
          client,
          account.customer_id,
          counterpartyInput,
        );

        const txnId = uuidv7();
        const extTxnId = generateExternalTransactionId();
        const refValue = generateSyntheticReference(spec.referenceType, valueDate);

        if (initialStatus === 'FAILED') {
          assertAccountOperable(account, 0n);

          await client.query(
            `INSERT INTO public.bank_transactions (
               id, external_transaction_id, account_id, counterparty_id, journal_entry_id,
               operation_type, direction, rail, amount_paise, currency, status,
               narration, failure_reason, value_date, booked_at, running_balance_after_paise
             ) VALUES (
               $1, $2, $3, $4, NULL,
               $5, $6, $7, $8, 'INR', 'FAILED',
               $9, $10, $11::date, NULL, NULL
             )`,
            [
              txnId,
              extTxnId,
              accountId,
              counterpartyId,
              operationType,
              spec.direction,
              spec.rail,
              amountPaise.toString(),
              narration,
              failureReason,
              valueDate,
            ],
          );

          await appendTransactionStateHistory(client, txnId, null, 'FAILED', failureReason ?? 'Failed');
          await client.query(
            `INSERT INTO public.transaction_references (id, transaction_id, reference_type, reference_value)
             VALUES ($1, $2, $3, $4)`,
            [uuidv7(), txnId, spec.referenceType, refValue],
          );

          return {
            statusCode: 201,
            body: { transaction: await fetchTransactionWithRef(client, txnId) },
          };
        }

        const debitRequired = spec.direction === 'DEBIT' ? amountPaise : 0n;
        assertAccountOperable(account, debitRequired);

        if (initialStatus === 'PENDING') {
          if (spec.direction === 'DEBIT') {
            const newHold =
              parseSignedPaiseFromDb(account.pending_hold_paise, 'pending_hold_paise') + amountPaise;
            const ledger = parseSignedPaiseFromDb(account.ledger_balance_paise, 'ledger_balance_paise');
            const newAvailable = ledger - newHold;

            await client.query(
              `UPDATE public.bank_accounts
               SET pending_hold_paise = $2,
                   available_balance_paise = $3
               WHERE id = $1`,
              [accountId, newHold.toString(), newAvailable.toString()],
            );
          }

          await client.query(
            `INSERT INTO public.bank_transactions (
               id, external_transaction_id, account_id, counterparty_id, journal_entry_id,
               operation_type, direction, rail, amount_paise, currency, status,
               narration, value_date, booked_at, running_balance_after_paise
             ) VALUES (
               $1, $2, $3, $4, NULL,
               $5, $6, $7, $8, 'INR', 'PENDING',
               $9, $10::date, NULL, NULL
             )`,
            [
              txnId,
              extTxnId,
              accountId,
              counterpartyId,
              operationType,
              spec.direction,
              spec.rail,
              amountPaise.toString(),
              narration,
              valueDate,
            ],
          );

          if (spec.direction === 'DEBIT') {
            await client.query(
              `INSERT INTO public.pending_holds (id, transaction_id, account_id, amount_paise, status)
               VALUES ($1, $2, $3, $4, 'ACTIVE')`,
              [uuidv7(), txnId, accountId, amountPaise.toString()],
            );
          }

          await appendTransactionStateHistory(
            client,
            txnId,
            null,
            'PENDING',
            'Transaction initiated in PENDING state',
          );
          await client.query(
            `INSERT INTO public.transaction_references (id, transaction_id, reference_type, reference_value)
             VALUES ($1, $2, $3, $4)`,
            [uuidv7(), txnId, spec.referenceType, refValue],
          );

          return {
            statusCode: 201,
            body: { transaction: await fetchTransactionWithRef(client, txnId) },
          };
        }

        // Immediate BOOKED path: append double-entry journal postings + update account balances
        const customerLegSide = spec.direction;
        const controlLegSide = spec.direction === 'CREDIT' ? 'DEBIT' : 'CREDIT';

        const journal = await postBalancedJournalEntry(client, {
          entryType: spec.entryType,
          description: narration,
          postedBusinessDate: valueDate,
          legs: [
            { account, entrySide: customerLegSide, amountPaise },
            { account: controlAccount, entrySide: controlLegSide, amountPaise },
          ],
        });

        const runningAfter = journal.balanceAfterByAccount.get(accountId)!;

        await client.query(
          `INSERT INTO public.bank_transactions (
             id, external_transaction_id, account_id, counterparty_id, journal_entry_id,
             operation_type, direction, rail, amount_paise, currency, status,
             narration, value_date, booked_at, running_balance_after_paise
           ) VALUES (
             $1, $2, $3, $4, $5,
             $6, $7, $8, $9, 'INR', 'BOOKED',
             $10, $11::date, now(), $12
           )`,
          [
            txnId,
            extTxnId,
            accountId,
            counterpartyId,
            journal.journalEntryId,
            operationType,
            spec.direction,
            spec.rail,
            amountPaise.toString(),
            narration,
            valueDate,
            runningAfter.toString(),
          ],
        );

        await appendTransactionStateHistory(client, txnId, null, 'BOOKED', 'Booked immediately');
        await client.query(
          `INSERT INTO public.transaction_references (id, transaction_id, reference_type, reference_value)
           VALUES ($1, $2, $3, $4)`,
          [uuidv7(), txnId, spec.referenceType, refValue],
        );

        return {
          statusCode: 201,
          body: { transaction: await fetchTransactionWithRef(client, txnId) },
        };
      },
    );

    return {
      transaction: exec.body.transaction,
      idempotentReplay: exec.idempotentReplay,
    };
  }

  async transferInternal(input: unknown): Promise<{
    debit_transaction: BankTransactionDTO;
    credit_transaction: BankTransactionDTO;
    journal_entry_id: string;
    idempotentReplay: boolean;
  }> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new ValidationError('Request body must be a JSON object.');
    }
    const payload = input as Record<string, unknown>;
    const sourceId =
      typeof payload.source_account_id === 'string' ? payload.source_account_id.trim() : '';
    const destId =
      typeof payload.destination_account_id === 'string' ? payload.destination_account_id.trim() : '';

    if (!UUID_REGEX.test(sourceId) || !UUID_REGEX.test(destId)) {
      throw new ValidationError('source_account_id and destination_account_id must be valid UUIDs.');
    }
    if (sourceId === destId) {
      throw new ValidationError('source_account_id and destination_account_id must be distinct.');
    }

    let amountPaise: bigint;
    try {
      amountPaise = parsePositivePaise(payload.amount_paise, 'amount_paise');
    } catch (err) {
      throw new ValidationError(err instanceof Error ? err.message : 'Invalid amount_paise.');
    }

    const narrationRaw = typeof payload.narration === 'string' ? payload.narration.trim() : '';
    const narration = narrationRaw.length > 0 ? narrationRaw : 'INTERNAL ACCOUNT TRANSFER';
    const valueDate =
      payload.value_date === undefined
        ? toIstDateString()
        : parseCalendarDate(payload.value_date, 'value_date');
    const idempotencyKey = parseOptionalIdempotencyKey(payload.idempotency_key);

    const exec = await executeIdempotentTransaction<{
      debit_transaction: BankTransactionDTO;
      credit_transaction: BankTransactionDTO;
      journal_entry_id: string;
    }>(
      this.pool,
      'internal_transfer',
      idempotencyKey,
      {
        source_account_id: sourceId,
        destination_account_id: destId,
        amount_paise: amountPaise.toString(),
        narration,
        value_date: valueDate,
      },
      async (client) => {
        const lockedMap = await lockAccountsOrdered(client, [sourceId, destId]);
        const sourceAcc = lockedMap.get(sourceId)!;
        const destAcc = lockedMap.get(destId)!;

        if (sourceAcc.is_system_account || destAcc.is_system_account) {
          throw new ValidationError('Internal transfers are only permitted between customer deposit accounts.');
        }

        assertAccountOperable(sourceAcc, amountPaise);
        assertAccountOperable(destAcc, 0n);

        const journal = await postBalancedJournalEntry(client, {
          entryType: 'SETTLEMENT',
          description: narration,
          postedBusinessDate: valueDate,
          legs: [
            { account: sourceAcc, entrySide: 'DEBIT', amountPaise },
            { account: destAcc, entrySide: 'CREDIT', amountPaise },
          ],
        });

        const debitTxnId = uuidv7();
        const creditTxnId = uuidv7();
        const baseRef = generateSyntheticReference('INTERNAL_REF', valueDate);

        await client.query(
          `INSERT INTO public.bank_transactions (
             id, external_transaction_id, account_id, related_account_id, journal_entry_id,
             operation_type, direction, rail, amount_paise, currency, status,
             narration, value_date, booked_at, running_balance_after_paise
           ) VALUES
           ($1, $2, $3, $4, $5, 'INTERNAL_TRANSFER', 'DEBIT', 'INTERNAL', $6, 'INR', 'BOOKED', $7, $8::date, now(), $9),
           ($10, $11, $4, $3, $5, 'INTERNAL_TRANSFER', 'CREDIT', 'INTERNAL', $6, 'INR', 'BOOKED', $12, $8::date, now(), $13)`,
          [
            debitTxnId,
            generateExternalTransactionId(),
            sourceId,
            destId,
            journal.journalEntryId,
            amountPaise.toString(),
            `${narration} TO ${destAcc.account_number_masked}`,
            valueDate,
            journal.balanceAfterByAccount.get(sourceId)!.toString(),
            creditTxnId,
            generateExternalTransactionId(),
            `${narration} FROM ${sourceAcc.account_number_masked}`,
            journal.balanceAfterByAccount.get(destId)!.toString(),
          ],
        );

        await appendTransactionStateHistory(client, debitTxnId, null, 'BOOKED', 'Atomic internal transfer debit');
        await appendTransactionStateHistory(client, creditTxnId, null, 'BOOKED', 'Atomic internal transfer credit');

        await client.query(
          `INSERT INTO public.transaction_references (id, transaction_id, reference_type, reference_value)
           VALUES ($1, $2, 'INTERNAL_REF', $3), ($4, $5, 'INTERNAL_REF', $6)`,
          [uuidv7(), debitTxnId, `${baseRef}-DR`, uuidv7(), creditTxnId, `${baseRef}-CR`],
        );

        return {
          statusCode: 201,
          body: {
            debit_transaction: await fetchTransactionWithRef(client, debitTxnId),
            credit_transaction: await fetchTransactionWithRef(client, creditTxnId),
            journal_entry_id: journal.journalEntryId,
          },
        };
      },
    );

    return {
      ...exec.body,
      idempotentReplay: exec.idempotentReplay,
    };
  }

  async settlePendingTransaction(
    transactionId: string,
    idempotencyKey?: string,
  ): Promise<{ transaction: BankTransactionDTO; idempotentReplay: boolean }> {
    if (!UUID_REGEX.test(transactionId)) {
      throw new ValidationError('transactionId must be a valid UUID.');
    }

    const exec = await executeIdempotentTransaction<{ transaction: BankTransactionDTO }>(
      this.pool,
      'settle_pending',
      parseOptionalIdempotencyKey(idempotencyKey),
      { transaction_id: transactionId },
      async (client) => {
        const txnRes = await client.query<Record<string, unknown>>(
          'SELECT * FROM public.bank_transactions WHERE id = $1 FOR UPDATE',
          [transactionId],
        );
        if (txnRes.rowCount === 0) {
          throw new NotFoundError(`Transaction ${transactionId} not found.`);
        }
        const txn = txnRes.rows[0];
        const status = String(txn.status) as TransactionStatus;
        if (status !== 'PENDING') {
          throw new InvalidStateTransitionError(status, 'BOOKED');
        }

        const opType = String(txn.operation_type) as Exclude<BankingOperationType, 'OPENING_FUNDING'>;
        const spec = OPERATION_SPECS[opType];
        if (!spec) {
          throw new ConflictError(`Cannot settle unsupported operation type ${opType}.`);
        }

        const accountId = String(txn.account_id);
        const amountPaise = parseSignedPaiseFromDb(txn.amount_paise, 'amount_paise');
        const direction = String(txn.direction) as 'DEBIT' | 'CREDIT';
        const valueDate =
          txn.value_date instanceof Date
            ? txn.value_date.toISOString().slice(0, 10)
            : String(txn.value_date).slice(0, 10);

        const lockedMap = await lockAccountsOrdered(client, [accountId, spec.controlAccountId]);
        const account = lockedMap.get(accountId)!;
        const controlAccount = lockedMap.get(spec.controlAccountId)!;

        // Release reserved hold first before asserting available debit capacity and booking ledger delta.
        if (direction === 'DEBIT') {
          const holdRes = await client.query<{ id: string; amount_paise: string; status: string }>(
            'SELECT id, amount_paise, status FROM public.pending_holds WHERE transaction_id = $1 FOR UPDATE',
            [transactionId],
          );
          if (holdRes.rowCount && holdRes.rows[0].status === 'ACTIVE') {
            const heldPaise = parseSignedPaiseFromDb(holdRes.rows[0].amount_paise, 'hold.amount_paise');
            const nextHold =
              parseSignedPaiseFromDb(account.pending_hold_paise, 'pending_hold_paise') - heldPaise;
            const ledger = parseSignedPaiseFromDb(account.ledger_balance_paise, 'ledger_balance_paise');
            const nextAvailable = ledger - nextHold;

            await client.query(
              `UPDATE public.pending_holds
               SET status = 'CAPTURED', released_at = now()
               WHERE id = $1`,
              [holdRes.rows[0].id],
            );
            await client.query(
              `UPDATE public.bank_accounts
               SET pending_hold_paise = $2,
                   available_balance_paise = $3
               WHERE id = $1`,
              [accountId, nextHold.toString(), nextAvailable.toString()],
            );
            account.pending_hold_paise = nextHold.toString();
            account.available_balance_paise = nextAvailable.toString();
          }
        }

        assertAccountOperable(account, direction === 'DEBIT' ? amountPaise : 0n);

        const journal = await postBalancedJournalEntry(client, {
          entryType: spec.entryType,
          description: String(txn.narration),
          postedBusinessDate: valueDate,
          legs: [
            { account, entrySide: direction, amountPaise },
            { account: controlAccount, entrySide: direction === 'CREDIT' ? 'DEBIT' : 'CREDIT', amountPaise },
          ],
        });

        const runningAfter = journal.balanceAfterByAccount.get(accountId)!;

        await client.query(
          `UPDATE public.bank_transactions
           SET status = 'BOOKED',
               journal_entry_id = $2,
               booked_at = now(),
               running_balance_after_paise = $3
           WHERE id = $1`,
          [transactionId, journal.journalEntryId, runningAfter.toString()],
        );

        await appendTransactionStateHistory(
          client,
          transactionId,
          'PENDING',
          'BOOKED',
          'Pending transaction settled cleanly',
        );

        return {
          statusCode: 200,
          body: { transaction: await fetchTransactionWithRef(client, transactionId) },
        };
      },
    );

    return {
      transaction: exec.body.transaction,
      idempotentReplay: exec.idempotentReplay,
    };
  }

  async failPendingTransaction(
    transactionId: string,
    reason: string,
    idempotencyKey?: string,
  ): Promise<{ transaction: BankTransactionDTO; idempotentReplay: boolean }> {
    if (!UUID_REGEX.test(transactionId)) {
      throw new ValidationError('transactionId must be a valid UUID.');
    }
    const cleanReason = reason.trim();
    if (!cleanReason) {
      throw new ValidationError('failure_reason is required when failing a pending transaction.');
    }

    const exec = await executeIdempotentTransaction<{ transaction: BankTransactionDTO }>(
      this.pool,
      'fail_pending',
      parseOptionalIdempotencyKey(idempotencyKey),
      { transaction_id: transactionId, reason: cleanReason },
      async (client) => {
        const txnRes = await client.query<Record<string, unknown>>(
          'SELECT * FROM public.bank_transactions WHERE id = $1 FOR UPDATE',
          [transactionId],
        );
        if (txnRes.rowCount === 0) {
          throw new NotFoundError(`Transaction ${transactionId} not found.`);
        }
        const txn = txnRes.rows[0];
        const status = String(txn.status) as TransactionStatus;
        if (status !== 'PENDING') {
          throw new InvalidStateTransitionError(status, 'FAILED');
        }

        const accountId = String(txn.account_id);
        const lockedMap = await lockAccountsOrdered(client, [accountId]);
        const account = lockedMap.get(accountId)!;

        if (String(txn.direction) === 'DEBIT') {
          const holdRes = await client.query<{ id: string; amount_paise: string; status: string }>(
            'SELECT id, amount_paise, status FROM public.pending_holds WHERE transaction_id = $1 FOR UPDATE',
            [transactionId],
          );
          if (holdRes.rowCount && holdRes.rows[0].status === 'ACTIVE') {
            const heldPaise = parseSignedPaiseFromDb(holdRes.rows[0].amount_paise, 'hold.amount_paise');
            const nextHold =
              parseSignedPaiseFromDb(account.pending_hold_paise, 'pending_hold_paise') - heldPaise;
            const ledger = parseSignedPaiseFromDb(account.ledger_balance_paise, 'ledger_balance_paise');
            const nextAvailable = ledger - nextHold;

            await client.query(
              `UPDATE public.pending_holds
               SET status = 'RELEASED', released_at = now()
               WHERE id = $1`,
              [holdRes.rows[0].id],
            );
            await client.query(
              `UPDATE public.bank_accounts
               SET pending_hold_paise = $2,
                   available_balance_paise = $3
               WHERE id = $1`,
              [accountId, nextHold.toString(), nextAvailable.toString()],
            );
          }
        }

        await client.query(
          `UPDATE public.bank_transactions
           SET status = 'FAILED',
               failure_reason = $2
           WHERE id = $1`,
          [transactionId, cleanReason],
        );

        await appendTransactionStateHistory(client, transactionId, 'PENDING', 'FAILED', cleanReason);

        return {
          statusCode: 200,
          body: { transaction: await fetchTransactionWithRef(client, transactionId) },
        };
      },
    );

    return {
      transaction: exec.body.transaction,
      idempotentReplay: exec.idempotentReplay,
    };
  }

  async reverseBookedTransaction(
    transactionId: string,
    reason?: string,
    valueDateOverride?: string,
    idempotencyKey?: string,
  ): Promise<{
    reversed_transactions: BankTransactionDTO[];
    compensating_transactions: BankTransactionDTO[];
    idempotentReplay: boolean;
  }> {
    if (!UUID_REGEX.test(transactionId)) {
      throw new ValidationError('transactionId must be a valid UUID.');
    }
    const cleanReason = (reason || 'Transaction reversed').trim();
    const reversalDate =
      valueDateOverride === undefined
        ? toIstDateString()
        : parseCalendarDate(valueDateOverride, 'value_date');

    const exec = await executeIdempotentTransaction<{
      reversed_transactions: BankTransactionDTO[];
      compensating_transactions: BankTransactionDTO[];
    }>(
      this.pool,
      'reverse_transaction',
      parseOptionalIdempotencyKey(idempotencyKey),
      { transaction_id: transactionId, reason: cleanReason, value_date: reversalDate },
      async (client) => {
        const targetRes = await client.query<Record<string, unknown>>(
          'SELECT * FROM public.bank_transactions WHERE id = $1 FOR UPDATE',
          [transactionId],
        );
        if (targetRes.rowCount === 0) {
          throw new NotFoundError(`Transaction ${transactionId} not found.`);
        }

        const primary = targetRes.rows[0];
        const currentStatus = String(primary.status) as TransactionStatus;
        if (currentStatus !== 'BOOKED') {
          throw new InvalidStateTransitionError(currentStatus, 'REVERSED');
        }
        if (String(primary.operation_type) === 'REVERSAL') {
          throw new ConflictError('Compensating REVERSAL entries cannot themselves be reversed.');
        }

        const originalJournalId = String(primary.journal_entry_id);
        const siblingTxnsRes = await client.query<Record<string, unknown>>(
          `SELECT * FROM public.bank_transactions
           WHERE journal_entry_id = $1
           ORDER BY sequence_no ASC
           FOR UPDATE`,
          [originalJournalId],
        );

        const postingsRes = await client.query<{
          account_id: string;
          entry_side: 'DEBIT' | 'CREDIT';
          amount_paise: string;
        }>(
          `SELECT account_id, entry_side, amount_paise
           FROM public.journal_postings
           WHERE journal_entry_id = $1
           ORDER BY posting_sequence ASC`,
          [originalJournalId],
        );

        const involvedAccountIds = postingsRes.rows.map((p) => p.account_id);
        const lockedAccounts = await lockAccountsOrdered(client, involvedAccountIds);

        // If any compensating leg debits a customer deposit account, verify funds sufficiency first.
        for (const posting of postingsRes.rows) {
          const compensatingSide = posting.entry_side === 'CREDIT' ? 'DEBIT' : 'CREDIT';
          const account = lockedAccounts.get(posting.account_id)!;
          const amount = parseSignedPaiseFromDb(posting.amount_paise, 'amount_paise');
          assertAccountOperable(account, compensatingSide === 'DEBIT' ? amount : 0n);
        }

        const compensatingJournal = await postBalancedJournalEntry(client, {
          entryType: 'COMPENSATING_REVERSAL',
          description: `REVERSAL: ${cleanReason} (${String(primary.external_transaction_id)})`,
          postedBusinessDate: reversalDate,
          legs: postingsRes.rows.map((p) => ({
            account: lockedAccounts.get(p.account_id)!,
            entrySide: p.entry_side === 'CREDIT' ? 'DEBIT' : 'CREDIT',
            amountPaise: parseSignedPaiseFromDb(p.amount_paise, 'amount_paise'),
          })),
        });

        const baseRevRef = generateSyntheticReference('REVERSAL_REF', reversalDate);
        const compensatingIds: string[] = [];
        const reversedIds: string[] = [];

        for (let i = 0; i < siblingTxnsRes.rows.length; i++) {
          const orig = siblingTxnsRes.rows[i];
          const origId = String(orig.id);
          const origAccId = String(orig.account_id);
          const origDirection = String(orig.direction) as 'DEBIT' | 'CREDIT';
          const revDirection = origDirection === 'CREDIT' ? 'DEBIT' : 'CREDIT';
          const revTxnId = uuidv7();
          const revRef = siblingTxnsRes.rows.length === 1 ? baseRevRef : `${baseRevRef}-${i + 1}`;
          const runningAfter = compensatingJournal.balanceAfterByAccount.get(origAccId)!;

          await client.query(
            `UPDATE public.bank_transactions
             SET status = 'REVERSED'
             WHERE id = $1`,
            [origId],
          );
          await appendTransactionStateHistory(client, origId, 'BOOKED', 'REVERSED', cleanReason);

          await client.query(
            `INSERT INTO public.bank_transactions (
               id, external_transaction_id, account_id, related_account_id, counterparty_id,
               journal_entry_id, reversed_transaction_id, operation_type, direction, rail,
               amount_paise, currency, status, narration, value_date, booked_at, running_balance_after_paise
             ) VALUES (
               $1, $2, $3, $4, $5,
               $6, $7, 'REVERSAL', $8, $9,
               $10, 'INR', 'BOOKED', $11, $12::date, now(), $13
             )`,
            [
              revTxnId,
              generateExternalTransactionId(),
              origAccId,
              orig.related_account_id ?? null,
              orig.counterparty_id ?? null,
              compensatingJournal.journalEntryId,
              origId,
              revDirection,
              String(orig.rail),
              String(orig.amount_paise),
              `REV: ${String(orig.narration)} (${cleanReason})`.slice(0, 300),
              reversalDate,
              runningAfter.toString(),
            ],
          );

          await appendTransactionStateHistory(
            client,
            revTxnId,
            null,
            'BOOKED',
            `Compensating reversal for ${String(orig.external_transaction_id)}`,
          );
          await client.query(
            `INSERT INTO public.transaction_references (id, transaction_id, reference_type, reference_value)
             VALUES ($1, $2, 'REVERSAL_REF', $3)`,
            [uuidv7(), revTxnId, revRef],
          );

          reversedIds.push(origId);
          compensatingIds.push(revTxnId);
        }

        const reversedTransactions = await Promise.all(
          reversedIds.map((id) => fetchTransactionWithRef(client, id)),
        );
        const compensatingTransactions = await Promise.all(
          compensatingIds.map((id) => fetchTransactionWithRef(client, id)),
        );

        return {
          statusCode: 200,
          body: {
            reversed_transactions: reversedTransactions,
            compensating_transactions: compensatingTransactions,
          },
        };
      },
    );

    return {
      ...exec.body,
      idempotentReplay: exec.idempotentReplay,
    };
  }

  async listAccountTransactions(
    accountId: string,
    query: { cursor?: string; limit?: number; status?: TransactionStatus },
  ): Promise<{
    items: BankTransactionDTO[];
    next_cursor: string | null;
    has_more: boolean;
  }> {
    if (!UUID_REGEX.test(accountId)) {
      throw new ValidationError('accountId must be a valid UUID.');
    }

    const accExists = await this.pool.query(
      'SELECT 1 FROM public.bank_accounts WHERE id = $1 AND is_system_account = FALSE',
      [accountId],
    );
    if (accExists.rowCount === 0) {
      throw new NotFoundError(`Account ${accountId} not found.`);
    }

    const limit = Math.min(100, Math.max(1, Number.isInteger(query.limit) ? Number(query.limit) : 50));
    const decodedCursor = query.cursor ? decodeCursor(query.cursor) : null;

    if (query.status && !['PENDING', 'BOOKED', 'FAILED', 'REVERSED'].includes(query.status)) {
      throw new ValidationError(`Invalid status filter "${query.status}".`);
    }

    const params: unknown[] = [accountId];
    const conditions: string[] = ['t.account_id = $1'];

    if (decodedCursor) {
      params.push(decodedCursor.seq, decodedCursor.id);
      conditions.push(`(t.sequence_no, t.id) > ($${params.length - 1}::bigint, $${params.length}::uuid)`);
    }
    if (query.status) {
      params.push(query.status);
      conditions.push(`t.status = $${params.length}`);
    }

    params.push(limit + 1);

    const sql = `
      SELECT t.*, r.reference_value, r.reference_type
      FROM public.bank_transactions t
      LEFT JOIN LATERAL (
        SELECT reference_value, reference_type
        FROM public.transaction_references tr
        WHERE tr.transaction_id = t.id
        ORDER BY tr.created_at ASC
        LIMIT 1
      ) r ON TRUE
      WHERE ${conditions.join(' AND ')}
      ORDER BY t.sequence_no ASC, t.id ASC
      LIMIT $${params.length}
    `;

    const res = await this.pool.query<Record<string, unknown>>(sql, params);
    const hasMore = res.rows.length > limit;
    const slice = hasMore ? res.rows.slice(0, limit) : res.rows;
    const items = slice.map(mapTransactionRow);
    const last = items.length > 0 ? items[items.length - 1] : null;

    return {
      items,
      next_cursor: hasMore && last ? encodeCursor(last.sequence_no, last.id) : null,
      has_more: hasMore,
    };
  }
}
