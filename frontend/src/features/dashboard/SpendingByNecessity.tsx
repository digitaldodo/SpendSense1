'use client';

import React, { useMemo, useState } from 'react';
import type { NecessityClass, NecessitySpendingDTO, UnclassifiedNecessitySummaryDTO } from '@arth/contracts';
import { InteractiveDonutChart, type DonutSegment } from '@/components/ui/InteractiveDonutChart';

interface SpendingByNecessityProps {
  items?: NecessitySpendingDTO[];
  totalExpensesPaise: number;
  unclassified?: UnclassifiedNecessitySummaryDTO;
  onSelectNecessity: (necessity: NecessityClass, label: string, amountPaise: number) => void;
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

export function SpendingByNecessity({
  items,
  totalExpensesPaise,
  unclassified,
  onSelectNecessity,
}: SpendingByNecessityProps) {
  const [selectedSliceId, setSelectedSliceId] = useState<string | null>(null);
  const resolvedItems = items && items.length > 0 ? items : NECESSITY_TIERS;

  const classifiedPaise = resolvedItems.reduce((sum, item) => sum + item.amount_paise, 0);
  const unclassifiedPaise = unclassified ? unclassified.amount_paise : Math.max(0, totalExpensesPaise - classifiedPaise);
  const unclassifiedShare = totalExpensesPaise > 0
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
        color: '#94A3B8',
        transactionCount: unclassified?.transaction_count,
        isUncategorized: true,
      });
    }
    return segs;
  }, [resolvedItems, unclassifiedPaise, unclassifiedFormatted, unclassifiedShare, unclassified?.transaction_count]);

  const classifiedShare = totalExpensesPaise > 0
    ? Math.min(100, Math.round((classifiedPaise / totalExpensesPaise) * 1000) / 10)
    : 0;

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
          <span className="text-[11px] font-mono text-[var(--text-secondary)]">
            {totalExpensesPaise > 0 ? `${classifiedShare}% classified` : '3 tiers'}
          </span>
        </div>

        <div className="mt-4 space-y-4">
          {/* Compact Interactive Donut + Classification Ratio Summary */}
          <div className="flex items-center gap-4 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-subtle)]/35 p-3">
            <InteractiveDonutChart
              segments={donutSegments}
              centerLabel="Classified"
              centerValue={totalExpensesPaise > 0 ? `${classifiedShare}%` : '0%'}
              centerSublabel={unclassifiedPaise > 0 ? `${unclassifiedShare}% open` : 'of expenses'}
              selectedId={selectedSliceId}
              onSelectSegment={(seg) => {
                setSelectedSliceId((prev) => (prev === seg.id ? null : seg.id));
                if (seg.id === 'essential' || seg.id === 'optional' || seg.id === 'luxury') {
                  if (selectedSliceId === seg.id) {
                    onSelectNecessity(seg.id, seg.label, seg.value);
                  }
                }
              }}
              size={112}
              strokeWidth={15}
              ariaLabel="Spending by Necessity donut chart"
            />

            <div className="min-w-0 flex-1 space-y-1.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-[var(--text-muted)]">Classified</span>
                <span className="font-mono font-semibold text-[var(--text-primary)]">{classifiedShare}%</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-[var(--text-muted)]">Unclassified</span>
                <span className="font-mono text-[11px] text-[var(--text-secondary)]">{unclassifiedShare}%</span>
              </div>
              <p className="text-[10px] leading-snug text-[var(--text-muted)]">
                Hover or tap chart segments to inspect share.
              </p>
            </div>
          </div>

          {/* Full-Width Tier Progress Bars */}
          <div className="space-y-3">
            {resolvedItems.map((item) => {
              const barWidth = totalExpensesPaise > 0
                ? Math.max(item.amount_paise > 0 ? 3 : 0, Math.min(100, item.share_percentage))
                : 0;
              const style = TIER_STYLES[item.necessity] || TIER_STYLES.essential;

              return (
                <button
                  key={item.necessity}
                  type="button"
                  onClick={() => onSelectNecessity(item.necessity, item.label, item.amount_paise)}
                  aria-label={`View ${item.label} transactions, ${item.formatted_inr}, ${item.share_percentage}% of expenses`}
                  className={`group block w-full rounded-lg p-1.5 -m-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] cursor-pointer ${
                    selectedSliceId === item.necessity ? 'bg-[var(--bg-surface-subtle)]' : 'hover:bg-[var(--bg-surface-subtle)]'
                  }`}
                >
                  <div className="flex items-center justify-between text-xs mb-1.5 gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: style.color }}
                      />
                      <span className="font-semibold text-[var(--text-primary)] group-hover:underline">
                        {item.label}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0 whitespace-nowrap">
                      {typeof item.transaction_count === 'number' && item.transaction_count > 0 && (
                        <span className="text-[10px] font-mono text-[var(--text-muted)]">
                          {item.transaction_count} tx
                        </span>
                      )}
                      <span className="font-mono text-[10px] text-[var(--text-muted)]">
                        {item.share_percentage}%
                      </span>
                      <span className="font-mono font-semibold text-[var(--text-primary)]">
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
              <div
                className="rounded-lg border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)]/50 px-2.5 py-2 text-xs"
                title="Expenses with no assigned necessity yet — left unclassified rather than guessed"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="w-2.5 h-2.5 rounded-full border border-slate-400 bg-transparent shrink-0" />
                    <span className="font-medium text-[var(--text-secondary)]">
                      Not classified
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 whitespace-nowrap">
                    {typeof unclassified?.transaction_count === 'number' && (
                      <span className="text-[10px] font-mono text-[var(--text-muted)]">
                        {unclassified.transaction_count} tx
                      </span>
                    )}
                    <span className="font-mono text-[10px] text-[var(--text-muted)]">
                      {unclassifiedShare}%
                    </span>
                    <span className="font-mono font-semibold text-[var(--text-secondary)]">
                      {unclassifiedFormatted}
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>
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
