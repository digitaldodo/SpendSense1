import type { Pool } from 'pg';
import { ValidationError } from '../../shared/errors.js';
import { formatDbCalendarDate, parseCalendarDate, validateDateRange } from '../../shared/ist-date.js';
import { formatPaiseToDecimalINR, parseSignedPaiseFromDb, serializePaise } from '../../shared/money.js';
import type { ReferenceType } from './identifiers.js';
import type { TransactionStatus } from './ledger-core.js';

export type ChangeFeedEventType =
  | 'CREATED_PENDING'
  | 'CREATED_BOOKED'
  | 'CREATED_FAILED'
  | 'SETTLED_BOOKED'
  | 'MARKED_FAILED'
  | 'MARKED_REVERSED'
  | 'REVERSAL_BOOKED';

export interface IncrementalChangeItemDTO {
  change_seq: string;
  change_type: ChangeFeedEventType;
  status_at_change: TransactionStatus;
  change_occurred_at: string;
  transaction: {
    id: string;
    external_transaction_id: string;
    account_id: string;
    related_account_id: string | null;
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
  };
}

interface ChangeCursorPayload {
  v: 1;
  account_id: string;
  last_change_seq: string;
  from_date: string;
  to_date: string;
  include_pending: boolean;
}

function encodeChangeCursor(payload: ChangeCursorPayload): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeChangeCursor(
  raw: string,
  expectedAccountId: string,
  expectedFrom: string,
  expectedTo: string,
  expectedIncludePending: boolean,
): string {
  let parsed: Partial<ChangeCursorPayload>;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Partial<ChangeCursorPayload>;
  } catch {
    throw new ValidationError('Malformed incremental sync cursor.', 'INVALID_CURSOR');
  }

  if (
    parsed.v !== 1 ||
    parsed.account_id !== expectedAccountId ||
    typeof parsed.last_change_seq !== 'string' ||
    !/^\d+$/.test(parsed.last_change_seq) ||
    parsed.from_date !== expectedFrom ||
    parsed.to_date !== expectedTo ||
    parsed.include_pending !== expectedIncludePending
  ) {
    throw new ValidationError(
      'Incremental cursor does not match the current account, date window, or filter mode.',
      'INVALID_CURSOR',
    );
  }

  return parsed.last_change_seq;
}

export async function fetchIncrementalAccountTransactions(
  pool: Pool,
  params: {
    accountId: string;
    fromDate: string;
    toDate: string;
    cursor?: string;
    limit?: number;
    includePending?: boolean;
  },
): Promise<{
  items: IncrementalChangeItemDTO[];
  next_cursor: string | null;
  has_more: boolean;
  sync_watermark: string;
  from_date: string;
  to_date: string;
}> {
  const fromDate = parseCalendarDate(params.fromDate, 'from_date');
  const toDate = parseCalendarDate(params.toDate, 'to_date');
  validateDateRange(fromDate, toDate);

  const includePending = params.includePending ?? false;
  const limit = params.limit ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new ValidationError('limit must be an integer between 1 and 100.');
  }

  const cursorSeq = params.cursor
    ? decodeChangeCursor(params.cursor, params.accountId, fromDate, toDate, includePending)
    : null;

  const queryParams: unknown[] = [params.accountId, fromDate, toDate];
  const conditions: string[] = [
    'cf.account_id = $1',
    'cf.value_date >= $2::date',
    'cf.value_date <= $3::date',
  ];

  if (!includePending) {
    conditions.push(`cf.status_snapshot IN ('BOOKED', 'REVERSED')`);
  }

  if (cursorSeq !== null) {
    queryParams.push(cursorSeq);
    conditions.push(`cf.change_seq > $${queryParams.length}::bigint`);
  }

  queryParams.push(limit + 1);

  const sql = `
    SELECT
      cf.change_seq::text AS change_seq,
      cf.event_type AS change_type,
      cf.status_snapshot,
      cf.occurred_at AS change_occurred_at,
      t.id,
      t.external_transaction_id,
      t.account_id,
      t.related_account_id,
      t.reversed_transaction_id,
      t.operation_type,
      t.direction,
      t.rail,
      t.amount_paise::text AS amount_paise,
      t.status,
      t.narration,
      t.failure_reason,
      t.value_date,
      t.booked_at,
      t.running_balance_after_paise::text AS running_balance_after_paise,
      t.created_at,
      r.reference_value,
      r.reference_type
    FROM public.transaction_change_feed cf
    JOIN public.bank_transactions t ON t.id = cf.transaction_id
    LEFT JOIN LATERAL (
      SELECT reference_value, reference_type
      FROM public.transaction_references tr
      WHERE tr.transaction_id = t.id
      ORDER BY tr.created_at ASC
      LIMIT 1
    ) r ON TRUE
    WHERE ${conditions.join(' AND ')}
    ORDER BY cf.change_seq ASC
    LIMIT $${queryParams.length}
  `;

  const res = await pool.query<Record<string, unknown>>(sql, queryParams);
  const hasMore = res.rows.length > limit;
  const slice = hasMore ? res.rows.slice(0, limit) : res.rows;

  const items: IncrementalChangeItemDTO[] = slice.map((row) => {
    const amount = parseSignedPaiseFromDb(row.amount_paise, 'amount_paise');
    const running =
      row.running_balance_after_paise === null || row.running_balance_after_paise === undefined
        ? null
        : serializePaise(
            parseSignedPaiseFromDb(row.running_balance_after_paise, 'running_balance_after_paise'),
          );

    return {
      change_seq: String(row.change_seq),
      change_type: String(row.change_type) as ChangeFeedEventType,
      status_at_change: String(row.status_snapshot) as TransactionStatus,
      change_occurred_at: new Date(String(row.change_occurred_at)).toISOString(),
      transaction: {
        id: String(row.id),
        external_transaction_id: String(row.external_transaction_id),
        account_id: String(row.account_id),
        related_account_id: row.related_account_id ? String(row.related_account_id) : null,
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
        value_date: formatDbCalendarDate(row.value_date as string | Date),
        booked_at: row.booked_at ? new Date(String(row.booked_at)).toISOString() : null,
        running_balance_after_paise: running,
        created_at: new Date(String(row.created_at)).toISOString(),
      },
    };
  });

  const lastSeq = items.length > 0 ? items[items.length - 1].change_seq : (cursorSeq ?? '0');

  return {
    items,
    next_cursor:
      lastSeq !== '0'
        ? encodeChangeCursor({
            v: 1,
            account_id: params.accountId,
            last_change_seq: lastSeq,
            from_date: fromDate,
            to_date: toDate,
            include_pending: includePending,
          })
        : null,
    has_more: hasMore,
    sync_watermark: lastSeq,
    from_date: fromDate,
    to_date: toDate,
  };
}
