'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { StatusBanner } from '@/components/ui/StatusBanner';
import { useOptionalAuth } from '@/features/auth/AuthContext';
import { fetchGoals } from '@/lib/api-client';
import { sanitizeUserFacingError } from '@/lib/error-utils';
import { ContributionModal } from './ContributionModal';
import { GoalCard } from './GoalCard';
import { GoalDetailModal } from './GoalDetailModal';
import { GoalFormModal } from './GoalFormModal';
import { GoalSummaryStrip } from './GoalSummaryStrip';
import {
  filterGoals,
  formatPaiseStringToINR,
  type GoalStatusFilter,
} from './goal-planner-helpers';
import type {
  GoalAllocationDTO,
  GoalWithProgressDTO,
  ListGoalsResponse,
  RecordContributionResponse,
  SoftDeleteGoalResponse,
} from './types';

interface GoalPlannerPageProps {
  onBackToDashboard?: () => void;
  onOpenPurchaseSimulator?: () => void;
}

const STATUS_FILTER_OPTIONS: Array<{ value: GoalStatusFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'on_track', label: 'On Track' },
  { value: 'delayed', label: 'Delayed' },
  { value: 'unattainable', label: 'Unattainable' },
  { value: 'completed', label: 'Completed' },
  { value: 'inactive', label: 'Paused' },
];

function GoalPlannerSkeleton() {
  return (
    <div className="space-y-5" aria-busy="true" aria-label="Loading financial goals">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 sm:gap-5">
        {[0, 1, 2].map((idx) => (
          <div
            key={idx}
            className="p-4 sm:p-5 bg-[var(--bg-surface)] border border-[var(--border-hairline)] rounded-xl space-y-2.5"
          >
            <div className="h-3 w-24 bg-[var(--bg-surface-subtle)] rounded-xs" />
            <div className="h-6 w-32 bg-[var(--bg-surface-subtle)] rounded-xs" />
            <div className="h-3 w-28 bg-[var(--bg-surface-subtle)]/75 rounded-xs" />
          </div>
        ))}
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 sm:gap-5">
        {[0, 1, 2].map((idx) => (
          <div
            key={idx}
            className="p-4 sm:p-5 bg-[var(--bg-surface)] border border-[var(--border-hairline)] rounded-xl space-y-3"
          >
            <div className="flex justify-between gap-2">
              <div className="h-4 w-36 bg-[var(--bg-surface-subtle)] rounded-xs" />
              <div className="h-4 w-16 bg-[var(--bg-surface-subtle)] rounded-xs" />
            </div>
            <div className="h-2 w-full bg-[var(--bg-surface-subtle)] rounded-full" />
            <div className="h-3 w-28 bg-[var(--bg-surface-subtle)]/75 rounded-xs" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function GoalPlannerPage({
  onBackToDashboard,
  onOpenPurchaseSimulator,
}: GoalPlannerPageProps) {
  const auth = useOptionalAuth();
  const [data, setData] = useState<ListGoalsResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successBanner, setSuccessBanner] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  // Filters & query options
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<GoalStatusFilter>('all');
  const [includeDeleted, setIncludeDeleted] = useState(false);
  const [poolOverridePaise, setPoolOverridePaise] = useState<string | undefined>(undefined);

  // Modals (Create, Detail, Direct Contribution)
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [detailGoal, setDetailGoal] = useState<GoalWithProgressDTO | null>(null);
  const [contribGoal, setContribGoal] = useState<GoalWithProgressDTO | null>(null);

  useEffect(() => {
    let isMounted = true;

    void fetchGoals(
      {
        include_deleted: includeDeleted,
        available_monthly_savings_paise: poolOverridePaise,
      },
      { onSessionExpired: auth?.notifySessionExpired },
    )
      .then((res) => {
        if (!isMounted) return;
        setData(res);
        setErrorMessage(null);
        setIsLoading(false);
      })
      .catch((err: unknown) => {
        if (!isMounted) return;
        setErrorMessage(
          sanitizeUserFacingError(
            err,
            'Could not load financial goals. Please check your connection and retry.',
          ),
        );
        setIsLoading(false);
      });

    return () => {
      isMounted = false;
    };
  }, [includeDeleted, poolOverridePaise, reloadNonce, auth?.notifySessionExpired]);

  const triggerReload = () => {
    setIsLoading(true);
    setErrorMessage(null);
    setReloadNonce((n) => n + 1);
  };

  const allocationsByGoalId = useMemo(() => {
    const map = new Map<string, GoalAllocationDTO>();
    if (!data) return map;
    for (const alloc of data.allocations) {
      map.set(alloc.goalId, alloc);
    }
    return map;
  }, [data]);

  const visibleGoals = useMemo(() => {
    if (!data) return [];
    return filterGoals(data.goals, { searchQuery, statusFilter });
  }, [data, searchQuery, statusFilter]);

  const hasActiveFilters = searchQuery.trim().length > 0 || statusFilter !== 'all';

  const showFeedbackBanner = (message: string) => {
    setSuccessBanner(message);
    window.setTimeout(() => {
      setSuccessBanner(null);
    }, 4000);
  };

  const handleGoalCreated = (created: GoalWithProgressDTO) => {
    setIsCreateModalOpen(false);
    showFeedbackBanner(`Created goal "${created.name}".`);
    triggerReload();
  };

  const handleGoalMutated = (message: string) => {
    showFeedbackBanner(message);
    triggerReload();
  };

  const handleGoalDeleted = (
    _result: SoftDeleteGoalResponse,
    goalName: string,
  ) => {
    setDetailGoal(null);
    showFeedbackBanner(`Deleted goal "${goalName}".`);
    triggerReload();
  };

  const handleContributionRecorded = (res: RecordContributionResponse) => {
    setContribGoal(null);
    const amountText = formatPaiseStringToINR(res.contribution.amountPaise);
    showFeedbackBanner(
      res.replayed
        ? `Contribution of ${amountText} was already recorded (duplicate prevented).`
        : `Recorded ${amountText} toward "${res.goal.name}".`,
    );
    triggerReload();
  };

  return (
    <div className="space-y-5 sm:space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-1 min-w-0">
          {onBackToDashboard && (
            <button
              type="button"
              onClick={onBackToDashboard}
              className="text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer transition-colors mb-1"
            >
              &larr; Back to Dashboard
            </button>
          )}
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[var(--text-primary)]">
            Financial Goals
          </h1>
          <p className="text-xs sm:text-sm text-[var(--text-muted)]">
            Plan milestone savings targets, monthly cycles, and priority-waterfall funding.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onOpenPurchaseSimulator ? (
            <button
              type="button"
              onClick={onOpenPurchaseSimulator}
              className="px-3 py-2 text-xs font-medium rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-subtle)] transition-colors cursor-pointer"
            >
              Purchase Simulator &rarr;
            </button>
          ) : (
            <span
              aria-disabled="true"
              title="Purchase Simulator is disabled by feature flag"
              className="px-3 py-2 text-xs font-medium rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-subtle)] text-[var(--text-muted)] select-none"
            >
              Purchase Simulator (Gated)
            </span>
          )}
          <button
            type="button"
            onClick={() => setIsCreateModalOpen(true)}
            className="px-4 py-2 text-xs font-semibold rounded-lg bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] transition-colors shadow-2xs cursor-pointer"
          >
            + New Goal
          </button>
        </div>
      </div>

      {/* Inline Feedback Banners */}
      {successBanner && (
        <StatusBanner variant="success" onDismiss={() => setSuccessBanner(null)}>
          {successBanner}
        </StatusBanner>
      )}

      {errorMessage && (
        <StatusBanner
          variant="error"
          title="Unable to load goals"
          action={{ label: 'Retry', onClick: triggerReload }}
        >
          {errorMessage}
        </StatusBanner>
      )}

      {isLoading && !data ? (
        <GoalPlannerSkeleton />
      ) : data ? (
        <>
          {/* Authoritative Backend Summary Strip */}
          <GoalSummaryStrip
            data={data}
            poolOverridePaise={poolOverridePaise}
            onApplyPoolOverride={(nextPool) => {
              setIsLoading(true);
              setPoolOverridePaise(nextPool);
            }}
          />

          {/* Filters Bar */}
          <div className="p-3 sm:p-4 bg-[var(--bg-surface)] border border-[var(--border-hairline)] rounded-xl space-y-3">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="relative flex-1 min-w-0">
                <label htmlFor="goal-search-input" className="sr-only">
                  Search goals by name
                </label>
                <input
                  id="goal-search-input"
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search goals by name…"
                  className="w-full px-3 py-1.5 text-xs rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                />
              </div>

              <label className="inline-flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer select-none shrink-0">
                <input
                  type="checkbox"
                  checked={includeDeleted}
                  onChange={(e) => {
                    setIsLoading(true);
                    setIncludeDeleted(e.target.checked);
                  }}
                  className="rounded border-[var(--border-subtle)]"
                />
                <span>Show deleted</span>
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                role="group"
                aria-label="Filter goals by status"
                className="flex flex-wrap items-center gap-1.5"
              >
                {STATUS_FILTER_OPTIONS.map((opt) => {
                  const active = statusFilter === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setStatusFilter(opt.value)}
                      className={`px-2.5 py-1 text-xs font-medium rounded-md border transition-colors cursor-pointer ${
                        active
                          ? 'bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)] border-transparent'
                          : 'bg-[var(--bg-surface-subtle)] text-[var(--text-secondary)] border-[var(--border-hairline)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setStatusFilter('all');
                  }}
                  className="text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] underline underline-offset-2 cursor-pointer"
                >
                  Reset filters
                </button>
              )}
            </div>
          </div>

          {/* Empty States vs Goal Cards */}
          {data.goals.length === 0 ? (
            <div className="p-8 sm:p-12 bg-[var(--bg-surface)] border border-[var(--border-hairline)] rounded-xl text-center space-y-3">
              <h2 className="text-base font-semibold text-[var(--text-primary)]">
                No financial goals yet
              </h2>
              <p className="text-xs text-[var(--text-muted)] max-w-md mx-auto leading-relaxed">
                Create your first savings target to track progress, set monthly priority commitments, and see projected completion dates.
              </p>
              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => setIsCreateModalOpen(true)}
                  className="px-4 py-2 text-xs font-semibold rounded-lg bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] transition-colors shadow-2xs cursor-pointer"
                >
                  Create Your First Goal
                </button>
              </div>
            </div>
          ) : visibleGoals.length === 0 ? (
            <div className="p-8 bg-[var(--bg-surface)] border border-[var(--border-hairline)] rounded-xl text-center space-y-3">
              <p className="text-sm font-semibold text-[var(--text-primary)]">
                No goals match your current filters
              </p>
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setStatusFilter('all');
                }}
                className="px-3.5 py-1.5 text-xs font-medium rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] text-[var(--text-primary)] hover:bg-[var(--bg-surface)] transition-colors cursor-pointer"
              >
                Reset Filters
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 sm:gap-5">
              {visibleGoals.map((goal) => (
                <GoalCard
                  key={goal.id}
                  goal={goal}
                  allocation={allocationsByGoalId.get(goal.id)}
                  onSelectDetail={(selected) => setDetailGoal(selected)}
                  onRecordContribution={(selected) => setContribGoal(selected)}
                />
              ))}
            </div>
          )}
        </>
      ) : null}

      {/* Goal Creation Modal (mounted only while open for clean draft & retry ID init) */}
      {isCreateModalOpen && (
        <GoalFormModal
          isOpen={true}
          onClose={() => setIsCreateModalOpen(false)}
          onCreated={handleGoalCreated}
        />
      )}

      {/* Goal Detail Modal (Edit, Pause/Reactivate, Soft Delete & Contribution History) */}
      {detailGoal && (
        <GoalDetailModal
          goalId={detailGoal.id}
          initialGoal={detailGoal}
          allocation={allocationsByGoalId.get(detailGoal.id)}
          isOpen={true}
          onClose={() => setDetailGoal(null)}
          onMutated={handleGoalMutated}
          onDeleted={handleGoalDeleted}
        />
      )}

      {/* Direct Contribution Modal from Overview Card */}
      {contribGoal && (
        <ContributionModal
          goal={contribGoal}
          isOpen={true}
          onClose={() => setContribGoal(null)}
          onRecorded={handleContributionRecorded}
        />
      )}
    </div>
  );
}
