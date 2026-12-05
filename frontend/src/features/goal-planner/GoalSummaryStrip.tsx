'use client';

import React, { useState } from 'react';
import { Badge } from '@/components/ui/Badge';
import { formatDateHuman } from '@/lib/format';
import { formatPaiseStringToINR, extractGoalOverviewMetrics } from './goal-planner-helpers';
import { parseINRInputToPaiseString } from './money-input';
import type { ListGoalsResponse } from './types';

interface GoalSummaryStripProps {
  data: ListGoalsResponse;
  poolOverridePaise?: string;
  onApplyPoolOverride: (poolPaise?: string) => void;
}

export function GoalSummaryStrip({
  data,
  poolOverridePaise,
  onApplyPoolOverride,
}: GoalSummaryStripProps) {
  const { commitments, summary } = data;
  const overview = extractGoalOverviewMetrics(data);

  const [isPoolEditorOpen, setIsPoolEditorOpen] = useState(false);
  const [poolInputInr, setPoolInputInr] = useState('');
  const [poolInputError, setPoolInputError] = useState<string | null>(null);

  const hasUnfunded = BigInt(summary.totalUnfundedPaise) > 0n;
  const hasRemainingCycle = BigInt(commitments.remainingUnpaidPaise) > 0n;
  const hasShortfall = BigInt(commitments.totalShortfallPaise) > 0n;

  const handleApplyPool = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = poolInputInr.trim();
    if (!trimmed) {
      setPoolInputError(null);
      onApplyPoolOverride(undefined);
      return;
    }
    try {
      const paiseStr = parseINRInputToPaiseString(trimmed, { allowZero: true });
      setPoolInputError(null);
      onApplyPoolOverride(paiseStr);
    } catch (err: unknown) {
      setPoolInputError(
        err instanceof Error ? err.message : 'Enter a valid monthly pool amount',
      );
    }
  };

  return (
    <section aria-label="Goal planning summary" className="space-y-3">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 sm:gap-5">
        {/* 1. Saved vs Target & Total Shortfall */}
        <div className="p-4 sm:p-5 bg-[var(--bg-surface)] border border-[var(--border-hairline)] rounded-xl space-y-2.5 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] sm:text-xs uppercase tracking-wider font-semibold text-[var(--text-muted)]">
              Saved vs Target
            </span>
            <Badge variant={hasShortfall ? 'essential' : 'connected'} size="xs">
              {overview.activeCount} Active
            </Badge>
          </div>
          <div className="space-y-0.5 min-w-0">
            <div className="text-xl sm:text-2xl font-bold font-mono tracking-tight text-[var(--text-primary)] truncate tabular-nums">
              {formatPaiseStringToINR(overview.totalSavedPaise)}
            </div>
            <p className="text-xs text-[var(--text-secondary)] font-mono tabular-nums truncate">
              of {formatPaiseStringToINR(overview.totalTargetPaise)} target
            </p>
          </div>
          <p className="text-[11px] sm:text-xs text-[var(--text-muted)] pt-1 border-t border-[var(--border-hairline)] font-mono tabular-nums">
            Shortfall remaining:{' '}
            <span className="text-[var(--text-primary)] font-semibold">
              {formatPaiseStringToINR(commitments.totalShortfallPaise)}
            </span>
          </p>
        </div>

        {/* 2. Monthly Cycle Commitment */}
        <div className="p-4 sm:p-5 bg-[var(--bg-surface)] border border-[var(--border-hairline)] rounded-xl space-y-2.5 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] sm:text-xs uppercase tracking-wider font-semibold text-[var(--text-muted)]">
              This Month&apos;s Cycle
            </span>
            <Badge variant={hasRemainingCycle ? 'warning' : 'success'} size="xs">
              {hasRemainingCycle ? 'Due' : 'Covered'}
            </Badge>
          </div>
          <div className="space-y-0.5 min-w-0">
            <div className="text-xl sm:text-2xl font-bold font-mono tracking-tight text-[var(--income-fg)] truncate tabular-nums">
              {formatPaiseStringToINR(commitments.paidThisCyclePaise)}
            </div>
            <p className="text-xs text-[var(--text-secondary)] font-mono tabular-nums truncate">
              paid of {formatPaiseStringToINR(commitments.totalMonthlyContributionPaise)} scheduled
            </p>
          </div>
          <p className="text-[11px] sm:text-xs text-[var(--text-muted)] pt-1 border-t border-[var(--border-hairline)] flex flex-wrap items-center justify-between gap-1 font-mono tabular-nums">
            <span>
              Remaining:{' '}
              <span className="text-[var(--text-primary)] font-semibold">
                {formatPaiseStringToINR(commitments.remainingUnpaidPaise)}
              </span>
            </span>
            <span className="text-[10px]">
              {formatDateHuman(commitments.cycleStart)} – {formatDateHuman(commitments.cycleEnd)}
            </span>
          </p>
        </div>

        {/* 3. Savings Pool Waterfall Allocation */}
        <div className="p-4 sm:p-5 bg-[var(--bg-surface)] border border-[var(--border-hairline)] rounded-xl space-y-2.5 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] sm:text-xs uppercase tracking-wider font-semibold text-[var(--text-muted)]">
              Monthly Pool Allocation
            </span>
            <button
              type="button"
              onClick={() => setIsPoolEditorOpen((open) => !open)}
              className="text-[11px] font-semibold text-[var(--brand-evergreen-fg)] hover:underline underline-offset-2 cursor-pointer"
            >
              {poolOverridePaise !== undefined
                ? 'Pool Override Active'
                : isPoolEditorOpen
                  ? 'Hide Pool Test'
                  : 'Test Pool'}
            </button>
          </div>
          <div className="space-y-0.5 min-w-0">
            <div className="text-xl sm:text-2xl font-bold font-mono tracking-tight text-[var(--text-primary)] truncate tabular-nums">
              {formatPaiseStringToINR(summary.totalAllocatedPaise)}
            </div>
            <p className="text-xs text-[var(--text-secondary)] font-mono tabular-nums truncate">
              from {formatPaiseStringToINR(summary.availableMonthlySavingsPaise)} monthly pool
            </p>
          </div>
          <div className="text-[11px] sm:text-xs text-[var(--text-muted)] pt-1 border-t border-[var(--border-hairline)] flex items-center justify-between gap-2 font-mono tabular-nums">
            <span>
              Unfunded gap:{' '}
              <span
                className={
                  hasUnfunded
                    ? 'text-[var(--status-warning-fg)] font-semibold'
                    : 'text-[var(--text-primary)] font-semibold'
                }
              >
                {formatPaiseStringToINR(summary.totalUnfundedPaise)}
              </span>
            </span>
            {poolOverridePaise !== undefined && (
              <button
                type="button"
                onClick={() => {
                  setPoolInputInr('');
                  setPoolInputError(null);
                  onApplyPoolOverride(undefined);
                }}
                className="text-[10px] underline text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer font-sans"
              >
                Reset
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Optional backend-backed waterfall pool override query */}
      {isPoolEditorOpen && (
        <form
          onSubmit={handleApplyPool}
          className="p-3.5 bg-[var(--bg-surface-subtle)] border border-[var(--border-hairline)] rounded-xl flex flex-col sm:flex-row sm:items-end gap-3"
        >
          <div className="flex-1 min-w-0 space-y-1">
            <label
              htmlFor="goal-pool-override-input"
              className="block text-xs font-semibold text-[var(--text-primary)]"
            >
              Preview priority allocation with monthly savings budget (₹)
            </label>
            <input
              id="goal-pool-override-input"
              type="text"
              inputMode="decimal"
              value={poolInputInr}
              onChange={(e) => setPoolInputInr(e.target.value)}
              placeholder="Leave blank for scheduled total, e.g. 15000.00"
              aria-describedby={poolInputError ? 'goal-pool-override-error' : undefined}
              className="w-full px-3 py-1.5 text-xs font-mono rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            />
            {poolInputError && (
              <p
                id="goal-pool-override-error"
                role="alert"
                className="text-[11px] text-[var(--status-error-fg)]"
              >
                {poolInputError}
              </p>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="submit"
              className="px-3.5 py-2 text-xs font-semibold rounded-lg bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] transition-colors cursor-pointer"
            >
              Apply Pool
            </button>
            {poolOverridePaise !== undefined && (
              <button
                type="button"
                onClick={() => {
                  setPoolInputInr('');
                  setPoolInputError(null);
                  onApplyPoolOverride(undefined);
                }}
                className="px-3 py-2 text-xs font-medium rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
              >
                Clear
              </button>
            )}
          </div>
        </form>
      )}
    </section>
  );
}
