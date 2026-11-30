'use client';

import React, { useMemo, useState } from 'react';
import type { NecessityClass, NecessitySpendingDTO, UnclassifiedNecessitySummaryDTO } from '@arth/contracts';
import { InteractiveDonutChart, type DonutSegment } from '@/components/ui/InteractiveDonutChart';
import {
  DashboardSegmentTransactions,
  type DashboardSegmentSelection,
} from './DashboardSegmentTransactions';

interface SpendingByNecessityProps {
  items?: NecessitySpendingDTO[];
  totalExpensesPaise: number;
  unclassified?: UnclassifiedNecessitySummaryDTO;
  userId?: string;
  isPwa?: boolean;
  dateRange?: { start_date?: string; end_date?: string };
  onSelectNecessity: (
    necessity: NecessityClass | 'not_classified',
    label: string,
    amountPaise: number
  ) => void;
}

const NECESSITY_TIERS: NecessitySpendingDTO[] = [
  { necessity: 'essential', label: 'Essential', amount_paise: 0, formatted_inr: '₹0.00', share_percentage: 0 },
  { necessity: 'optional', label: 'Optional', amount_paise: 0, formatted_inr: '₹0.00', share_percentage: 0 },
  { necessity: 'luxury', label: 'Luxury', amount_paise: 0, formatted_inr: '₹0.00', share_percentage: 0 },
];

const TIER_STYLES: Record<NecessityClass, { color: string }> = {
  essential: { color: '#059669' },
  optional: { color: '#D97706' },
  luxury: { color: '#7C3AED' },
};

const NOT_CLASSIFIED_COLOR = '#94A3B8';

export function SpendingByNecessity({
  items,
  totalExpensesPaise,
  unclassified,
  userId,
  isPwa = false,
  dateRange = {},
  onSelectNecessity,
}: SpendingByNecessityProps) {
  const [selectedSliceId, setSelectedSliceId] = useState<string | null>(null);
  const resolvedItems = items && items.length > 0 ? items : NECESSITY_TIERS;

  const classifiedPaise = resolvedItems.reduce((sum, item) => sum + item.amount_paise, 0);
  const unclassifiedPaise = unclassified
    ? unclassified.amount_paise
    : Math.max(0, totalExpensesPaise - classifiedPaise);
  const unclassifiedShare =
    typeof unclassified?.share_percentage === 'number'
      ? unclassified.share_percentage
      : totalExpensesPaise > 0
        ? Math.round((unclassifiedPaise / totalExpensesPaise) * 1000) / 10
        : 0;
  const unclassifiedFormatted =
    unclassified?.formatted_inr ||
    `₹${(unclassifiedPaise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  const donutSegments = useMemo<DonutSegment[]>(() => {
    const segs: DonutSegment[] = resolvedItems.map((item) => ({
      id: item.necessity,
      label: item.label,
      value: item.amount_paise,
      formattedValue: item.formatted_inr,
      percentage: item.share_percentage,
      color: TIER_STYLES[item.necessity]?.color || '#64748B',
      transactionCount: item.transaction_count,
    }));
    if (unclassifiedPaise > 0) {
      segs.push({
        id: 'not_classified',
        label: 'Not classified',
        value: unclassifiedPaise,
        formattedValue: unclassifiedFormatted,
        percentage: unclassifiedShare,
        color: NOT_CLASSIFIED_COLOR,
        transactionCount: unclassified?.transaction_count,
        isUncategorized: true,
      });
    }
    return segs;
  }, [resolvedItems, unclassifiedPaise, unclassifiedFormatted, unclassifiedShare, unclassified?.transaction_count]);

  const classifiedShare = totalExpensesPaise > 0
    ? Math.min(100, Math.round((classifiedPaise / totalExpensesPaise) * 1000) / 10)
    : 0;

  const activeSegment = donutSegments.find((s) => s.id === selectedSliceId) ?? null;

  const activeSelection: DashboardSegmentSelection | null = activeSegment
    ? {
        kind: 'necessity',
        id: activeSegment.id,
        label: activeSegment.label,
        amountPaise: activeSegment.value,
        transactionCount: activeSegment.transactionCount,
        color: activeSegment.color,
      }
    : null;

  const toggleSegment = (id: string) => {
    setSelectedSliceId((prev) => (prev === id ? null : id));
  };

  return (
    <div className="bg-[var(--bg-surface)] border border-[var(--border-hairline)] rounded-xl p-5 flex flex-col justify-between h-full">
      <div>
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-[var(--text-primary)] tracking-tight">
              Spending by Necessity
            </h2>
            <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
              Essential vs. discretionary ratio
            </p>
          </div>
          <span className="text-[11px] font-mono tabular-nums text-[var(--text-secondary)] shrink-0">
            {totalExpensesPaise > 0 ? `${classifiedShare}% classified` : '3 tiers'}
          </span>
        </div>

        <div className="mt-4 space-y-4">
          {/* Compact Interactive Donut + Classification Coverage Summary */}
          <div className="flex items-center gap-4 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-subtle)]/35 p-3">
            <InteractiveDonutChart
              segments={donutSegments}
              centerLabel="Classified"
              centerValue={totalExpensesPaise > 0 ? `${classifiedShare}%` : '0%'}
              centerSublabel={unclassifiedPaise > 0 ? `${unclassifiedShare}% open` : 'of expenses'}
              selectedId={selectedSliceId}
              onSelectSegment={(seg) => toggleSegment(seg.id)}
              size={112}
              strokeWidth={15}
              ariaLabel="Spending by Necessity donut chart"
            />

            <div className="min-w-0 flex-1 space-y-1.5 text-xs">
              {activeSegment ? (
                <>
                  <p className="font-semibold text-[var(--text-primary)] truncate">
                    {activeSegment.label}
                  </p>
                  <p className="font-mono tabular-nums text-xs font-bold text-[var(--text-primary)]">
                    {activeSegment.formattedValue}
                  </p>
                  <p className="text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                    {activeSegment.percentage}% of expenses
                    {typeof activeSegment.transactionCount === 'number' ? ` · ${activeSegment.transactionCount} tx` : ''}
                  </p>
                </>
              ) : (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-[var(--text-muted)]">Classified</span>
                    <span className="font-mono tabular-nums font-semibold text-[var(--text-primary)]">{classifiedShare}%</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-[var(--text-muted)]">Not classified</span>
                    <span className="font-mono tabular-nums text-[11px] text-[var(--text-secondary)]">{unclassifiedShare}%</span>
                  </div>
                  <p className="text-[10px] leading-snug text-[var(--text-muted)]">
                    Select a segment or tier to inspect transactions.
                  </p>
                </>
              )}
            </div>
          </div>

          {/* Aligned 3 Classified Tiers + Subtle Divider + Not classified */}
          <div className="space-y-1">
            {resolvedItems.map((item) => {
              const barWidth = totalExpensesPaise > 0
                ? Math.max(item.amount_paise > 0 ? 3 : 0, Math.min(100, item.share_percentage))
                : 0;
              const style = TIER_STYLES[item.necessity] || TIER_STYLES.essential;
              const isSelected = selectedSliceId === item.necessity;

              return (
                <button
                  key={item.necessity}
                  type="button"
                  onClick={() => toggleSegment(item.necessity)}
                  aria-label={`View ${item.label} transactions, ${item.formatted_inr}, ${item.share_percentage}% of expenses`}
                  aria-expanded={isSelected}
                  className={`group block w-full rounded-lg px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] cursor-pointer ${
                    isSelected ? 'bg-[var(--bg-surface-subtle)]' : 'hover:bg-[var(--bg-surface-subtle)]/70'
                  }`}
                >
                  <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 text-xs mb-1.5">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: style.color }}
                      />
                      <span className="font-semibold text-[var(--text-primary)] truncate group-hover:underline">
                        {item.label}
                      </span>
                    </div>
                    <div className="flex items-center gap-2.5 shrink-0 whitespace-nowrap font-mono tabular-nums">
                      {typeof item.transaction_count === 'number' && (
                        <span className="min-w-[2.75rem] text-right text-[11px] text-[var(--text-muted)]">
                          {item.transaction_count} tx
                        </span>
                      )}
                      <span className="min-w-[2.85rem] text-right text-[11px] text-[var(--text-muted)]">
                        {item.share_percentage}%
                      </span>
                      <span className="min-w-[5.25rem] text-right text-xs font-semibold text-[var(--text-primary)]">
                        {item.formatted_inr}
                      </span>
                    </div>
                  </div>
                  <div className="w-full h-1.5 bg-[var(--bg-surface-subtle)] rounded-full overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-300"
                      style={{
                        width: `${barWidth}%`,
                        backgroundColor: style.color,
                      }}
                    />
                  </div>
                </button>
              );
            })}

            {unclassifiedPaise > 0 && (
              <>
                <div className="border-t border-[var(--border-hairline)] my-1.5" />
                <button
                  type="button"
                  onClick={() => toggleSegment('not_classified')}
                  aria-label={`Review Not classified transactions, ${unclassifiedFormatted}, ${unclassifiedShare}% of expenses`}
                  aria-expanded={selectedSliceId === 'not_classified'}
                  className={`group block w-full rounded-lg px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] cursor-pointer ${
                    selectedSliceId === 'not_classified'
                      ? 'bg-[var(--bg-surface-subtle)]'
                      : 'bg-[var(--bg-surface-subtle)]/30 hover:bg-[var(--bg-surface-subtle)]/70'
                  }`}
                >
                  <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 text-xs mb-1.5">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: NOT_CLASSIFIED_COLOR }}
                      />
                      <span className="font-medium text-[var(--text-secondary)] truncate group-hover:text-[var(--text-primary)]">
                        Not classified
                      </span>
                    </div>
                    <div className="flex items-center gap-2.5 shrink-0 whitespace-nowrap font-mono tabular-nums">
                      {typeof unclassified?.transaction_count === 'number' && (
                        <span className="min-w-[2.75rem] text-right text-[11px] text-[var(--text-muted)]">
                          {unclassified.transaction_count} tx
                        </span>
                      )}
                      <span className="min-w-[2.85rem] text-right text-[11px] text-[var(--text-muted)]">
                        {unclassifiedShare}%
                      </span>
                      <span className="min-w-[5.25rem] text-right text-xs font-semibold text-[var(--text-primary)]">
                        {unclassifiedFormatted}
                      </span>
                    </div>
                  </div>
                  <div className="w-full h-1.5 bg-[var(--bg-surface-subtle)] rounded-full overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-300"
                      style={{
                        width: `${totalExpensesPaise > 0 ? Math.max(3, Math.min(100, unclassifiedShare)) : 0}%`,
                        backgroundColor: NOT_CLASSIFIED_COLOR,
                      }}
                    />
                  </div>
                  <div className="mt-1.5 flex items-center justify-between gap-2 text-[10px] text-[var(--text-muted)]">
                    <span>Necessity has not been confirmed.</span>
                    <span className="font-medium text-[var(--text-secondary)] group-hover:text-[var(--text-primary)]">
                      Review &rarr;
                    </span>
                  </div>
                </button>
              </>
            )}
          </div>

          {activeSelection && (
            <DashboardSegmentTransactions
              selection={activeSelection}
              userId={userId}
              isPwa={isPwa}
              dateRange={dateRange}
              onClose={() => setSelectedSliceId(null)}
              onOpenInLedger={() =>
                onSelectNecessity(
                  activeSelection.id as NecessityClass | 'not_classified',
                  activeSelection.label,
                  activeSelection.amountPaise
                )
              }
            />
          )}
        </div>
      </div>

      <div className="mt-4 pt-3 border-t border-[var(--border-hairline)] flex items-center justify-between gap-2">
        <span className="text-[11px] text-[var(--text-muted)]">
          Predicted independently of category
        </span>
      </div>
    </div>
  );
}
