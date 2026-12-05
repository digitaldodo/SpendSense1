'use client';

import React from 'react';
import { StatusBanner } from '@/components/ui/StatusBanner';
import { formatDateHuman, formatDateTimeIST } from '@/lib/format';
import {
  formatPaiseStringToINR,
  sortContributionsDeterministic,
} from './goal-planner-helpers';
import type { GoalContributionDTO } from './types';

interface ContributionHistoryProps {
  contributions: readonly GoalContributionDTO[];
  isLoading: boolean;
  errorMessage: string | null;
  onRetry: () => void;
}

export function ContributionHistory({
  contributions,
  isLoading,
  errorMessage,
  onRetry,
}: ContributionHistoryProps) {
  const ordered = sortContributionsDeterministic(contributions);

  return (
    <section aria-label="Contribution history" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-xs sm:text-sm font-semibold text-[var(--text-primary)]">
            Contribution History
          </h3>
          <p className="text-[11px] text-[var(--text-muted)]">
            Immutable goal ledger entries (tracking only; separate from bank/wallet balances).
          </p>
        </div>
        {!isLoading && !errorMessage && (
          <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
            {ordered.length} {ordered.length === 1 ? 'entry' : 'entries'}
          </span>
        )}
      </div>

      {isLoading ? (
        <div
          aria-busy="true"
          aria-label="Loading contribution history"
          className="space-y-2"
        >
          {[0, 1, 2].map((idx) => (
            <div
              key={idx}
              className="p-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-subtle)]/50 flex items-center justify-between gap-3"
            >
              <div className="space-y-1.5">
                <div className="h-3 w-24 bg-[var(--bg-surface-subtle)] rounded-xs" />
                <div className="h-2.5 w-36 bg-[var(--bg-surface-subtle)]/75 rounded-xs" />
              </div>
              <div className="h-3.5 w-20 bg-[var(--bg-surface-subtle)] rounded-xs" />
            </div>
          ))}
        </div>
      ) : errorMessage ? (
        <StatusBanner
          variant="error"
          title="Could not load contributions"
          action={{ label: 'Retry', onClick: onRetry }}
        >
          {errorMessage}
        </StatusBanner>
      ) : ordered.length === 0 ? (
        <div className="p-5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-subtle)]/40 text-center space-y-1">
          <p className="text-xs font-medium text-[var(--text-primary)]">
            No contributions recorded yet
          </p>
          <p className="text-[11px] text-[var(--text-muted)]">
            Record a contribution when you allocate savings toward this goal.
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] overflow-hidden">
          {ordered.map((entry) => (
            <li
              key={entry.id}
              className="px-3.5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 sm:gap-4"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-mono tabular-nums font-semibold text-[var(--text-primary)]">
                    {formatDateHuman(entry.contributionDate)}
                  </span>
                  <span className="text-[10px] font-mono tabular-nums text-[var(--text-muted)]">
                    Logged {formatDateTimeIST(entry.createdAt)}
                  </span>
                </div>
                {entry.notes && (
                  <p className="text-xs text-[var(--text-secondary)] break-words">
                    {entry.notes}
                  </p>
                )}
              </div>

              <span className="text-xs sm:text-sm font-bold font-mono tabular-nums text-[var(--income-fg)] shrink-0">
                +{formatPaiseStringToINR(entry.amountPaise)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
