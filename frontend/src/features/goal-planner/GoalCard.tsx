'use client';

import React from 'react';
import { formatDateHuman } from '@/lib/format';
import { formatPaiseStringToINR } from './goal-planner-helpers';
import { GoalFundingBadge, GoalPriorityBadge, GoalStatusBadge } from './GoalBadges';
import type { GoalAllocationDTO, GoalWithProgressDTO } from './types';

interface GoalCardProps {
  goal: GoalWithProgressDTO;
  allocation?: GoalAllocationDTO;
  onSelectDetail?: (goal: GoalWithProgressDTO) => void;
  onRecordContribution?: (goal: GoalWithProgressDTO) => void;
}

export function GoalCard({
  goal,
  allocation,
  onSelectDetail,
  onRecordContribution,
}: GoalCardProps) {
  const isDeleted = goal.deletedAt !== null;
  const clampedPercent = Math.max(0, Math.min(100, goal.progressPercent));
  const targetHuman = formatDateHuman(goal.targetDate);
  const projectedHuman = goal.projectedCompletionDate
    ? formatDateHuman(goal.projectedCompletionDate)
    : null;

  const progressFillClass =
    goal.status === 'completed'
      ? 'bg-[var(--income-dot)]'
      : goal.status === 'delayed'
        ? 'bg-[var(--tag-optional-dot)]'
        : goal.status === 'unattainable'
          ? 'bg-[var(--expense-dot)]'
          : goal.status === 'inactive'
            ? 'bg-[var(--border-strong)]'
            : 'bg-[var(--brand-evergreen-fg)]';

  return (
    <article
      className={`p-4 sm:p-5 bg-[var(--bg-surface)] border border-[var(--border-hairline)] rounded-xl flex flex-col justify-between gap-4 min-w-0 transition-colors ${
        !goal.isActive || isDeleted ? 'opacity-80' : ''
      }`}
    >
      {/* Top identity & status badges */}
      <div className="space-y-3 min-w-0">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 space-y-1">
            <h3 className="text-sm sm:text-base font-semibold text-[var(--text-primary)] truncate">
              {goal.name}
            </h3>
            {goal.description && (
              <p className="text-xs text-[var(--text-muted)] line-clamp-2 leading-relaxed">
                {goal.description}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-1.5 shrink-0">
            <GoalPriorityBadge tier={goal.priorityTier} />
            <GoalStatusBadge status={goal.status} isDeleted={isDeleted} />
          </div>
        </div>

        {/* Saved vs Target & Remaining Shortfall */}
        <div className="space-y-1.5">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-lg font-bold font-mono text-[var(--text-primary)] tabular-nums truncate">
              {formatPaiseStringToINR(goal.currentSavedPaise)}
            </span>
            <span className="text-xs font-mono text-[var(--text-secondary)] tabular-nums shrink-0">
              / {formatPaiseStringToINR(goal.targetAmountPaise)}
            </span>
          </div>

          {/* Accessible Progress Bar */}
          <div
            role="progressbar"
            aria-label={`${goal.name} completion progress`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(clampedPercent)}
            aria-valuetext={`${goal.progressPercent.toFixed(1)}% saved`}
            className="h-2 w-full rounded-full bg-[var(--bg-surface-subtle)] overflow-hidden border border-[var(--border-hairline)]"
          >
            <div
              className={`h-full rounded-full transition-all duration-300 ${progressFillClass}`}
              style={{ width: `${clampedPercent}%` }}
            />
          </div>

          <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
            <span>{goal.progressPercent.toFixed(1)}% funded</span>
            <span>
              Shortfall:{' '}
              <span className="text-[var(--text-secondary)] font-semibold">
                {formatPaiseStringToINR(goal.shortfallPaise)}
              </span>
            </span>
          </div>
        </div>
      </div>

      {/* Schedule, Allocation & Backend Timeline Footer */}
      <div className="pt-3 border-t border-[var(--border-hairline)] space-y-2 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[var(--text-muted)]">Target date</span>
          <span className="font-mono tabular-nums text-[var(--text-primary)] font-medium">
            {targetHuman}
          </span>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-[var(--text-muted)]">Monthly plan</span>
          <span className="font-mono tabular-nums text-[var(--text-primary)] font-medium">
            {formatPaiseStringToINR(goal.monthlyContributionPaise)}/mo
          </span>
        </div>

        {allocation && (
          <div className="flex items-center justify-between gap-2">
            <span className="text-[var(--text-muted)]">Pool allocation</span>
            <div className="flex items-center gap-1.5 min-w-0">
              {allocation.fundingStatus === 'partially_funded' && (
                <span className="font-mono tabular-nums text-[11px] text-[var(--text-secondary)]">
                  {formatPaiseStringToINR(allocation.allocatedPaise)}
                </span>
              )}
              <GoalFundingBadge fundingStatus={allocation.fundingStatus} />
            </div>
          </div>
        )}

        {/* Backend-computed completion / delay note */}
        <div className="pt-1 text-[11px] text-[var(--text-secondary)]">
          {goal.status === 'completed' ? (
            <span className="text-[var(--income-fg)] font-medium">
              Target reached — no further shortfall.
            </span>
          ) : goal.status === 'inactive' || isDeleted ? (
            <span>
              {isDeleted
                ? `Deleted on ${formatDateHuman(goal.deletedAt ?? '')}.`
                : 'Goal paused — excluded from monthly allocations.'}
            </span>
          ) : goal.status === 'unattainable' ? (
            <span className="text-[var(--status-error-fg)] font-medium">
              No monthly allocation reaching target within projection horizon.
            </span>
          ) : projectedHuman ? (
            <span>
              Projected completion:{' '}
              <span className="font-mono tabular-nums text-[var(--text-primary)] font-medium">
                {projectedHuman}
              </span>
              {goal.delayMonths !== null && goal.delayMonths > 0 && (
                <span className="ml-1 text-[var(--status-warning-fg)] font-semibold">
                  (+{goal.delayMonths} mo behind target)
                </span>
              )}
            </span>
          ) : null}
        </div>
      </div>

      {/* Card Actions */}
      {(onSelectDetail || onRecordContribution) && (
        <div className="pt-2.5 border-t border-[var(--border-hairline)] flex flex-wrap items-center justify-between gap-2">
          {onSelectDetail && (
            <button
              type="button"
              onClick={() => onSelectDetail(goal)}
              className="px-3 py-1.5 text-xs font-medium rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] text-[var(--text-primary)] hover:bg-[var(--bg-canvas)] transition-colors cursor-pointer"
            >
              View Details
            </button>
          )}
          {onRecordContribution && !isDeleted && (
            <button
              type="button"
              disabled={!goal.isActive}
              title={
                goal.isActive
                  ? `Record contribution toward ${goal.name}`
                  : 'Reactivate goal to record contributions'
              }
              onClick={() => onRecordContribution(goal)}
              className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              + Contribute
            </button>
          )}
        </div>
      )}
    </article>
  );
}
