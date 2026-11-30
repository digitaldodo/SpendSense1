'use client';

import React, { useEffect, useState } from 'react';
import type { NecessityClass, TransactionDTO } from '@arth/contracts';
import { fetchTransactions } from '@/lib/api-client';
import { getCachedTransactions } from '@/lib/offline-db';
import { formatDateHuman, formatPaiseToINR } from '@/lib/format';

export interface DashboardSegmentSelection {
  kind: 'category' | 'necessity';
  id: string;
  label: string;
  amountPaise: number;
  transactionCount?: number;
  color: string;
}

interface DashboardSegmentTransactionsProps {
  selection: DashboardSegmentSelection;
  userId?: string;
  isPwa: boolean;
  dateRange: { start_date?: string; end_date?: string };
  onClose: () => void;
  onOpenInLedger: () => void;
}

/**
 * Inline transaction breakdown for a selected Spending by Category or
 * Spending by Necessity chart segment, scoped to the active dashboard date range.
 */
export function DashboardSegmentTransactions({
  selection,
  userId,
  isPwa,
  dateRange,
  onClose,
  onOpenInLedger,
}: DashboardSegmentTransactionsProps) {
  const [items, setItems] = useState<TransactionDTO[]>([]);
  const [totalCount, setTotalCount] = useState<number>(selection.transactionCount ?? 0);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);

    const filterLocally = (txns: TransactionDTO[]) =>
      txns
        .filter((t) => {
          if (t.type !== 'expense') return false;
          if (dateRange.start_date && t.transaction_date < dateRange.start_date) return false;
          if (dateRange.end_date && t.transaction_date > dateRange.end_date) return false;
          if (selection.kind === 'category') {
            return selection.id === 'uncategorized'
              ? !t.category_id
              : t.category_id === selection.id;
          }
          return selection.id === 'not_classified'
            ? !t.necessity
            : t.necessity === (selection.id as NecessityClass);
        })
        .sort((a, b) => b.transaction_date.localeCompare(a.transaction_date));

    const load = async () => {
      if (isPwa && userId) {
        const cached = await getCachedTransactions(userId);
        const filtered = filterLocally(cached);
        if (active) {
          setItems(filtered);
          setTotalCount(filtered.length);
          setLoading(false);
        }
        return;
      }

      try {
        const res = await fetchTransactions({
          type: 'expense',
          category_id: selection.kind === 'category' ? selection.id : undefined,
          necessity:
            selection.kind === 'necessity'
              ? (selection.id as NecessityClass | 'not_classified')
              : undefined,
          start_date: dateRange.start_date,
          end_date: dateRange.end_date,
          sort_by: 'date_desc',
          page: 1,
          page_size: 100,
        });
        if (active) {
          setItems(res.items || []);
          setTotalCount(typeof res.total_count === 'number' ? res.total_count : (res.items?.length ?? 0));
          setLoading(false);
        }
      } catch {
        if (userId) {
          const cached = await getCachedTransactions(userId).catch(() => []);
          const filtered = filterLocally(cached);
          if (active && filtered.length > 0) {
            setItems(filtered);
            setTotalCount(filtered.length);
            setLoading(false);
            return;
          }
        }
        if (active) {
          setError('Unable to load transactions for this segment.');
          setLoading(false);
        }
      }
    };

    void load();
    return () => {
      active = false;
    };
  }, [selection.kind, selection.id, userId, isPwa, dateRange.start_date, dateRange.end_date]);

  const computedTotalPaise = items.reduce((sum, t) => sum + (Number(t.amount_paise) || 0), 0);
  const displayAmount =
    selection.amountPaise > 0
      ? formatPaiseToINR(selection.amountPaise)
      : formatPaiseToINR(computedTotalPaise);

  return (
    <div
      className="mt-4 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/70 p-3 space-y-2.5"
      aria-live="polite"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="w-2 h-2 rounded-full shrink-0"
            style={{ backgroundColor: selection.color }}
          />
          <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
            {selection.label}
          </span>
          <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)] shrink-0">
            {totalCount} tx · {displayAmount}
          </span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenInLedger}
            className="text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] underline-offset-2 hover:underline cursor-pointer"
          >
            Ledger &rarr;
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label={`Close ${selection.label} breakdown`}
            className="rounded px-1.5 py-0.5 text-xs text-[var(--text-muted)] hover:bg-[var(--bg-surface-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            &times;
          </button>
        </div>
      </div>

      {loading ? (
        <p className="text-[11px] text-[var(--text-muted)] py-2">Loading transactions…</p>
      ) : error ? (
        <p className="text-[11px] text-[var(--text-muted)] py-2">{error}</p>
      ) : items.length === 0 ? (
        <p className="text-[11px] text-[var(--text-muted)] py-2">
          No expense transactions in this range.
        </p>
      ) : (
        <div className="max-h-48 overflow-y-auto divide-y divide-[var(--border-hairline)] pr-1">
          {items.map((txn) => (
            <div
              key={txn.id}
              className="flex items-center justify-between gap-3 py-1.5 text-[11px]"
            >
              <div className="min-w-0">
                <p className="truncate font-medium text-[var(--text-primary)]">
                  {txn.description || txn.category_name || 'Expense'}
                </p>
                <p className="text-[10px] text-[var(--text-muted)] truncate">
                  {formatDateHuman(txn.transaction_date)}
                  {txn.category_name ? ` · ${txn.category_name}` : ''}
                </p>
              </div>
              <span className="shrink-0 font-mono tabular-nums font-semibold text-[var(--text-primary)]">
                {txn.formatted_inr}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
