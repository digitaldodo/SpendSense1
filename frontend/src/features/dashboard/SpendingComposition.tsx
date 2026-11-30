'use client';

import React, { useMemo, useState } from 'react';
import type { CategorySpendingDTO } from '@arth/contracts';
import { CategoryIcon } from '@/components/ui/CategoryIcon';
import { InteractiveDonutChart, type DonutSegment } from '@/components/ui/InteractiveDonutChart';
import {
  DashboardSegmentTransactions,
  type DashboardSegmentSelection,
} from './DashboardSegmentTransactions';

interface SpendingCompositionProps {
  categories: CategorySpendingDTO[];
  totalExpensesPaise: number;
  expanded: boolean;
  userId?: string;
  isPwa?: boolean;
  dateRange?: { start_date?: string; end_date?: string };
  onSelectCategory: (category: CategorySpendingDTO) => void;
  onToggleExpanded: (expanded: boolean) => void;
}

const FALLBACK_PALETTE = [
  '#0D9488',
  '#2563EB',
  '#D97706',
  '#7C3AED',
  '#E11D48',
  '#0891B2',
  '#16A34A',
  '#4F46E5',
];

function isUncategorizedEntry(cat: CategorySpendingDTO): boolean {
  return (
    cat.status === 'uncategorized' ||
    cat.category_id === 'uncategorized' ||
    cat.category_name.trim().toLowerCase() === 'uncategorized'
  );
}

export function SpendingComposition({
  categories,
  totalExpensesPaise,
  expanded,
  userId,
  isPwa = false,
  dateRange = {},
  onSelectCategory,
  onToggleExpanded,
}: SpendingCompositionProps) {
  const [selectedSliceId, setSelectedSliceId] = useState<string | null>(null);
  const visibleCategories = categories.slice(0, 3);
  const hasMore = categories.length > 3;

  const donutSegments = useMemo<DonutSegment[]>(() => {
    const top = categories.slice(0, 6);
    const tail = categories.slice(6);
    const segments: DonutSegment[] = top.map((cat, index) => {
      const uncat = isUncategorizedEntry(cat);
      return {
        id: cat.category_id,
        label: uncat ? 'Uncategorized' : cat.category_name,
        value: cat.amount_paise,
        formattedValue: cat.formatted_inr,
        percentage: cat.share_percentage,
        color: uncat ? '#94A3B8' : cat.category_color || FALLBACK_PALETTE[index % FALLBACK_PALETTE.length],
        transactionCount: cat.transaction_count,
        isUncategorized: uncat,
      };
    });
    if (tail.length > 0) {
      const tailPaise = tail.reduce((s, c) => s + c.amount_paise, 0);
      const tailCount = tail.reduce((s, c) => s + (c.transaction_count ?? 0), 0);
      const tailShare = totalExpensesPaise > 0 ? Math.round((tailPaise / totalExpensesPaise) * 1000) / 10 : 0;
      const tailRupees = (tailPaise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      segments.push({
        id: '__other_tail__',
        label: `${tail.length} more categories`,
        value: tailPaise,
        formattedValue: `₹${tailRupees}`,
        percentage: tailShare,
        color: '#64748B',
        transactionCount: tailCount > 0 ? tailCount : undefined,
      });
    }
    return segments;
  }, [categories, totalExpensesPaise]);

  const uncategorizedItem = categories.find(isUncategorizedEntry);
  const activeFocusSegment = donutSegments.find((s) => s.id === selectedSliceId) ?? null;
  const selectedCategory =
    selectedSliceId && selectedSliceId !== '__other_tail__'
      ? categories.find((c) => c.category_id === selectedSliceId) ?? null
      : null;

  const openCategoryInLedger = (cat: CategorySpendingDTO) => {
    onSelectCategory(cat);
  };

  const activeSelection: DashboardSegmentSelection | null = selectedCategory
    ? {
        kind: 'category',
        id: selectedCategory.category_id,
        label: isUncategorizedEntry(selectedCategory) ? 'Uncategorized' : selectedCategory.category_name,
        amountPaise: selectedCategory.amount_paise,
        transactionCount: selectedCategory.transaction_count,
        color: isUncategorizedEntry(selectedCategory)
          ? '#94A3B8'
          : selectedCategory.category_color || FALLBACK_PALETTE[0],
      }
    : null;

  return (
    <div className="bg-[var(--bg-surface)] border border-[var(--border-hairline)] rounded-xl p-5 flex flex-col justify-between h-full">
      <div>
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-[var(--text-primary)] tracking-tight">
              Spending by Category
            </h2>
            <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
              Share of total expenses
            </p>
          </div>
          <span className="text-[11px] font-mono text-[var(--text-secondary)]">
            {categories.length} {categories.length === 1 ? 'group' : 'groups'}
          </span>
        </div>

        {categories.length === 0 ? (
          <div className="mt-8 py-8 text-center border border-dashed border-[var(--border-subtle)] rounded-lg bg-[var(--bg-canvas)]/50">
            <p className="text-xs text-[var(--text-muted)]">No expenses categorized in this period.</p>
          </div>
        ) : (
          <div className="mt-4 space-y-4">
            {/* Compact Interactive SVG Donut + Summary KPI Strip */}
            <div className="flex items-center gap-4 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-subtle)]/35 p-3">
              <InteractiveDonutChart
                segments={donutSegments}
                centerLabel="Expenses"
                centerValue={totalExpensesPaise > 0 ? `₹${(totalExpensesPaise / 100).toLocaleString('en-IN', { maximumFractionDigits: 0 })}` : '₹0'}
                centerSublabel={`${categories.length} active`}
                selectedId={selectedSliceId}
                onSelectSegment={(seg) => {
                  if (seg.id === '__other_tail__') {
                    onToggleExpanded(!expanded);
                    return;
                  }
                  setSelectedSliceId((prev) => (prev === seg.id ? null : seg.id));
                }}
                size={112}
                strokeWidth={15}
                ariaLabel="Spending by Category donut chart"
              />

              <div className="min-w-0 flex-1 space-y-1.5 text-xs">
                {activeFocusSegment ? (
                  <>
                    <p className="font-semibold text-[var(--text-primary)] truncate">
                      {activeFocusSegment.label}
                    </p>
                    <p className="font-mono tabular-nums text-xs font-bold text-[var(--text-primary)]">
                      {activeFocusSegment.formattedValue}
                    </p>
                    <p className="text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                      {activeFocusSegment.percentage}% of expenses
                      {typeof activeFocusSegment.transactionCount === 'number' ? ` · ${activeFocusSegment.transactionCount} tx` : ''}
                    </p>
                  </>
                ) : (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] text-[var(--text-muted)]">Top group</span>
                      <span className="truncate font-semibold text-[var(--text-primary)]">
                        {categories[0]?.category_name}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] text-[var(--text-muted)]">Categorized</span>
                      <span className="font-mono tabular-nums font-semibold text-[var(--text-primary)]">
                        {uncategorizedItem ? `${Math.max(0, Math.round((100 - uncategorizedItem.share_percentage) * 10) / 10)}%` : '100%'}
                      </span>
                    </div>
                    {uncategorizedItem && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] text-[var(--text-muted)]">Uncategorized</span>
                        <span className="font-mono tabular-nums text-[11px] text-[var(--text-secondary)]">
                          {uncategorizedItem.share_percentage}%
                        </span>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>

            {/* Full-Width Readable Category Progress List */}
            <div className="space-y-1">
              {visibleCategories.map((cat, idx) => {
                const uncat = isUncategorizedEntry(cat);
                const barColor = uncat
                  ? '#94A3B8'
                  : cat.category_color || FALLBACK_PALETTE[idx % FALLBACK_PALETTE.length];
                const barWidth = totalExpensesPaise > 0
                  ? Math.max(2, Math.min(100, cat.share_percentage))
                  : 0;
                const isHighlighted = selectedSliceId === cat.category_id;

                return (
                  <button
                    key={cat.category_id}
                    type="button"
                    onClick={() => setSelectedSliceId((prev) => (prev === cat.category_id ? null : cat.category_id))}
                    aria-label={`View ${cat.category_name} transactions, ${cat.formatted_inr}, ${cat.share_percentage}% of expenses`}
                    aria-expanded={isHighlighted}
                    className={`group block w-full rounded-lg px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] cursor-pointer ${
                      isHighlighted ? 'bg-[var(--bg-surface-subtle)]' : 'hover:bg-[var(--bg-surface-subtle)]/70'
                    }`}
                  >
                    <div className="flex items-center justify-between text-xs mb-1.5 gap-2">
                      <div className="flex items-center gap-2 min-w-0 flex-1">
                        <CategoryIcon
                          icon={cat.category_icon}
                          name={cat.category_name}
                          type="expense"
                          color={barColor}
                          size={15}
                        />
                        <span className="truncate font-medium text-[var(--text-primary)] group-hover:underline">
                          {cat.category_name}
                        </span>
                        {uncat && (
                          <span className="shrink-0 rounded px-1.5 py-0.5 text-[9px] font-medium bg-[var(--bg-surface-subtle)] text-[var(--text-secondary)] border border-[var(--border-hairline)]">
                            Needs review
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2.5 shrink-0 whitespace-nowrap font-mono tabular-nums">
                        {typeof cat.transaction_count === 'number' && (
                          <span className="text-[11px] text-[var(--text-muted)]">
                            {cat.transaction_count} tx
                          </span>
                        )}
                        <span className="text-[11px] text-[var(--text-muted)]">
                          {cat.share_percentage}%
                        </span>
                        <span className="text-xs font-semibold text-[var(--text-primary)]">
                          {cat.formatted_inr}
                        </span>
                      </div>
                    </div>

                    <div className="w-full h-1.5 bg-[var(--bg-surface-subtle)] rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${uncat ? 'opacity-70' : ''}`}
                        style={{
                          width: `${barWidth}%`,
                          backgroundColor: barColor,
                        }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>

            {activeSelection && selectedCategory && (
              <DashboardSegmentTransactions
                selection={activeSelection}
                userId={userId}
                isPwa={isPwa}
                dateRange={dateRange}
                onClose={() => setSelectedSliceId(null)}
                onOpenInLedger={() => openCategoryInLedger(selectedCategory)}
              />
            )}
          </div>
        )}
      </div>

      {hasMore && (
        <div className="mt-4 pt-3 border-t border-[var(--border-hairline)] flex items-center justify-between gap-2">
          <span className="text-[11px] text-[var(--text-muted)]">
            Showing 3 of {categories.length}
          </span>
          <button
            type="button"
            onClick={() => onToggleExpanded(!expanded)}
            aria-expanded={expanded}
            className="min-h-10 rounded-md px-3 text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--bg-surface-subtle)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] cursor-pointer"
          >
            {expanded ? 'View less' : 'View more'}
          </button>
        </div>
      )}
    </div>
  );
}
