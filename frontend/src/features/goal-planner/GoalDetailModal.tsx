'use client';

import React, { useEffect, useId, useState } from 'react';
import { ModalDialog } from '@/components/ui/overlay';
import { StatusBanner } from '@/components/ui/StatusBanner';
import { useOptionalAuth } from '@/features/auth/AuthContext';
import { fetchGoalDetail } from '@/lib/api-client';
import { sanitizeUserFacingError } from '@/lib/error-utils';
import { formatDateHuman } from '@/lib/format';
import { ContributionHistory } from './ContributionHistory';
import { ContributionModal } from './ContributionModal';
import { GoalFundingBadge, GoalPriorityBadge, GoalStatusBadge } from './GoalBadges';
import { GoalEditModal } from './GoalEditForm';
import { GoalLifecycleActions } from './GoalLifecycleActions';
import { formatPaiseStringToINR } from './goal-planner-helpers';
import type {
  GoalAllocationDTO,
  GoalDetailResponse,
  GoalWithProgressDTO,
  RecordContributionResponse,
  SoftDeleteGoalResponse,
} from './types';

interface GoalDetailModalProps {
  goalId: string;
  initialGoal?: GoalWithProgressDTO;
  allocation?: GoalAllocationDTO;
  isOpen: boolean;
  onClose: () => void;
  onMutated: (feedbackMessage: string) => void;
  onDeleted: (result: SoftDeleteGoalResponse, goalName: string) => void;
}

export function GoalDetailModal({
  goalId,
  initialGoal,
  allocation,
  isOpen,
  onClose,
  onMutated,
  onDeleted,
}: GoalDetailModalProps) {
  const titleId = useId();
  const auth = useOptionalAuth();

  const [detail, setDetail] = useState<GoalDetailResponse | null>(() =>
    initialGoal ? { goal: initialGoal, contributions: [] } : null,
  );
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [inlineNotice, setInlineNotice] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [isEditOpen, setIsEditOpen] = useState(false);
  const [isContribOpen, setIsContribOpen] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    let isMounted = true;

    void fetchGoalDetail(goalId, { onSessionExpired: auth?.notifySessionExpired })
      .then((res) => {
        if (!isMounted) return;
        setDetail(res);
        setErrorMessage(null);
        setIsLoading(false);
      })
      .catch((err: unknown) => {
        if (!isMounted) return;
        setErrorMessage(
          sanitizeUserFacingError(
            err,
            'Could not load goal details. Please try again.',
          ),
        );
        setIsLoading(false);
      });

    return () => {
      isMounted = false;
    };
  }, [goalId, isOpen, reloadNonce, auth?.notifySessionExpired]);

  const handleRetry = () => {
    setIsLoading(true);
    setErrorMessage(null);
    setReloadNonce((n) => n + 1);
  };

  const activeGoal = detail?.goal ?? initialGoal;
  const isDeleted = Boolean(activeGoal?.deletedAt);
  const canContribute = Boolean(activeGoal && activeGoal.isActive && !isDeleted);

  const handleEditSaved = (updated: GoalWithProgressDTO) => {
    setIsEditOpen(false);
    setErrorMessage(null);
    setDetail((prev) =>
      prev ? { ...prev, goal: updated } : { goal: updated, contributions: [] },
    );
    setInlineNotice(`Updated "${updated.name}".`);
    onMutated(`Updated goal "${updated.name}".`);
  };

  const handleLifecycleUpdated = (updated: GoalWithProgressDTO) => {
    setErrorMessage(null);
    setDetail((prev) =>
      prev ? { ...prev, goal: updated } : { goal: updated, contributions: [] },
    );
    const msg = updated.isActive
      ? `Reactivated goal "${updated.name}".`
      : `Paused goal "${updated.name}".`;
    setInlineNotice(msg);
    onMutated(msg);
  };

  const handleContributionRecorded = (res: RecordContributionResponse) => {
    setIsContribOpen(false);
    setErrorMessage(null);
    setDetail((prev) => ({
      goal: res.goal,
      contributions: prev
        ? [
            res.contribution,
            ...prev.contributions.filter((c) => c.id !== res.contribution.id),
          ]
        : [res.contribution],
    }));

    const amountText = formatPaiseStringToINR(res.contribution.amountPaise);
    const msg = res.replayed
      ? `Contribution of ${amountText} was already recorded (duplicate prevented).`
      : `Recorded ${amountText} toward "${res.goal.name}".`;

    setInlineNotice(msg);
    onMutated(msg);
  };

  const clampedPercent = activeGoal
    ? Math.max(0, Math.min(100, activeGoal.progressPercent))
    : 0;

  return (
    <>
      <ModalDialog
        isOpen={isOpen}
        onClose={onClose}
        variant="modal"
        size="2xl"
        ariaLabelledBy={titleId}
        closeDisabled={isEditOpen || isContribOpen}
        backHandlerId="modal-goal-detail"
        backPriority="modal"
        className="p-0 overflow-hidden flex flex-col max-h-[90vh]"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-[var(--border-hairline)] flex flex-wrap items-start justify-between gap-3 shrink-0 bg-[var(--bg-surface)]">
          <div className="min-w-0 space-y-1 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-2 py-1 text-xs font-medium border border-[var(--border-hairline)] bg-[var(--bg-surface-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] rounded-md cursor-pointer"
              >
                &larr; Back
              </button>
              <h2
                id={titleId}
                className="text-base sm:text-lg font-bold text-[var(--text-primary)] truncate"
              >
                {activeGoal ? activeGoal.name : 'Goal Details'}
              </h2>
              {activeGoal && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <GoalPriorityBadge tier={activeGoal.priorityTier} />
                  <GoalStatusBadge status={activeGoal.status} isDeleted={isDeleted} />
                </div>
              )}
            </div>
            {activeGoal?.description && (
              <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                {activeGoal.description}
              </p>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close goal detail"
            className="w-8 h-8 flex items-center justify-center rounded-md text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-subtle)] cursor-pointer shrink-0"
          >
            ✕
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-5 overflow-y-auto">
          {inlineNotice && (
            <StatusBanner variant="success" onDismiss={() => setInlineNotice(null)}>
              {inlineNotice}
            </StatusBanner>
          )}

          {errorMessage && (
            <StatusBanner
              variant="error"
              title="Unable to refresh goal details"
              action={{ label: 'Retry', onClick: handleRetry }}
            >
              {errorMessage}
            </StatusBanner>
          )}

          {!activeGoal && isLoading ? (
            <div aria-busy="true" aria-label="Loading goal details" className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {[0, 1, 2, 3].map((idx) => (
                  <div
                    key={idx}
                    className="p-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-subtle)]/50 space-y-2"
                  >
                    <div className="h-2.5 w-16 bg-[var(--bg-surface-subtle)] rounded-xs" />
                    <div className="h-4 w-24 bg-[var(--bg-surface-subtle)] rounded-xs" />
                  </div>
                ))}
              </div>
            </div>
          ) : activeGoal ? (
            <>
              {/* Action Toolbar */}
              {!isDeleted && (
                <div className="p-3.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-subtle)]/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={!canContribute}
                      onClick={() => setIsContribOpen(true)}
                      className="px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] transition-colors shadow-2xs cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      + Record Contribution
                    </button>
                    <button
                      type="button"
                      onClick={() => setIsEditOpen(true)}
                      className="px-3 py-1.5 text-xs font-medium rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-subtle)] transition-colors cursor-pointer"
                    >
                      Edit Goal
                    </button>
                  </div>

                  <GoalLifecycleActions
                    goal={activeGoal}
                    disabled={isEditOpen || isContribOpen}
                    onStatusChanged={handleLifecycleUpdated}
                    onDeleted={onDeleted}
                  />
                </div>
              )}

              {/* Financial KPI Summary Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="p-3.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] space-y-1 min-w-0">
                  <span className="block text-[10px] uppercase tracking-wider font-semibold text-[var(--text-muted)]">
                    Saved / Target
                  </span>
                  <div className="text-sm font-bold font-mono tabular-nums text-[var(--text-primary)] truncate">
                    {formatPaiseStringToINR(activeGoal.currentSavedPaise)}
                  </div>
                  <div className="text-[11px] font-mono tabular-nums text-[var(--text-secondary)] truncate">
                    of {formatPaiseStringToINR(activeGoal.targetAmountPaise)}
                  </div>
                </div>

                <div className="p-3.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] space-y-1 min-w-0">
                  <span className="block text-[10px] uppercase tracking-wider font-semibold text-[var(--text-muted)]">
                    Remaining Shortfall
                  </span>
                  <div className="text-sm font-bold font-mono tabular-nums text-[var(--text-primary)] truncate">
                    {formatPaiseStringToINR(activeGoal.shortfallPaise)}
                  </div>
                  <div className="text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                    {activeGoal.progressPercent.toFixed(1)}% completed
                  </div>
                </div>

                <div className="p-3.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] space-y-1 min-w-0">
                  <span className="block text-[10px] uppercase tracking-wider font-semibold text-[var(--text-muted)]">
                    Monthly Plan
                  </span>
                  <div className="text-sm font-bold font-mono tabular-nums text-[var(--text-primary)] truncate">
                    {formatPaiseStringToINR(activeGoal.monthlyContributionPaise)}/mo
                  </div>
                  {allocation && (
                    <div className="flex items-center gap-1.5 pt-0.5">
                      <GoalFundingBadge fundingStatus={allocation.fundingStatus} />
                      <span className="text-[10px] font-mono tabular-nums text-[var(--text-muted)]">
                        {formatPaiseStringToINR(allocation.allocatedPaise)}
                      </span>
                    </div>
                  )}
                </div>

                <div className="p-3.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] space-y-1 min-w-0">
                  <span className="block text-[10px] uppercase tracking-wider font-semibold text-[var(--text-muted)]">
                    Target &amp; Projection
                  </span>
                  <div className="text-sm font-bold font-mono tabular-nums text-[var(--text-primary)]">
                    {formatDateHuman(activeGoal.targetDate)}
                  </div>
                  <div className="text-[11px] font-mono tabular-nums text-[var(--text-secondary)]">
                    {activeGoal.projectedCompletionDate
                      ? `Proj: ${formatDateHuman(activeGoal.projectedCompletionDate)}`
                      : activeGoal.status === 'unattainable'
                        ? 'Unattainable'
                        : activeGoal.status === 'inactive'
                          ? 'Paused'
                          : 'Completed'}
                  </div>
                </div>
              </div>

              {/* Progress Bar */}
              <div className="space-y-1.5">
                <div
                  role="progressbar"
                  aria-label={`${activeGoal.name} savings progress`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(clampedPercent)}
                  aria-valuetext={`${activeGoal.progressPercent.toFixed(1)}% funded`}
                  className="h-2.5 w-full rounded-full bg-[var(--bg-surface-subtle)] border border-[var(--border-hairline)] overflow-hidden"
                >
                  <div
                    className="h-full rounded-full bg-[var(--brand-evergreen-fg)] transition-all duration-300"
                    style={{ width: `${clampedPercent}%` }}
                  />
                </div>

                {/* Authoritative Backend Feasibility / Warning Callout */}
                {activeGoal.status === 'delayed' && activeGoal.delayMonths !== null && activeGoal.delayMonths > 0 && (
                  <StatusBanner variant="warning" title="Behind target timeline">
                    At {formatPaiseStringToINR(activeGoal.monthlyContributionPaise)}/month, this goal is projected to complete {activeGoal.delayMonths} month(s) after its target calendar month ({formatDateHuman(activeGoal.projectedCompletionDate ?? '')}).
                  </StatusBanner>
                )}
                {activeGoal.status === 'unattainable' && (
                  <StatusBanner variant="error" title="Target currently unattainable">
                    Set a positive monthly contribution target (or adjust your timeline) so this goal can reach its target within supported projection bounds.
                  </StatusBanner>
                )}
                {!activeGoal.isActive && !isDeleted && (
                  <StatusBanner variant="info" title="Goal is paused">
                    Monthly funding allocations and new contributions are suspended until you reactivate this goal.
                  </StatusBanner>
                )}
              </div>

              {/* Immutable Contribution History */}
              <ContributionHistory
                contributions={detail?.contributions ?? []}
                isLoading={isLoading}
                errorMessage={null}
                onRetry={handleRetry}
              />
            </>
          ) : null}
        </div>
      </ModalDialog>

      {/* Nested Edit Goal Modal */}
      {isEditOpen && activeGoal && !isDeleted && (
        <GoalEditModal
          goal={activeGoal}
          isOpen={true}
          onClose={() => setIsEditOpen(false)}
          onSaved={handleEditSaved}
        />
      )}

      {/* Nested Record Contribution Modal */}
      {isContribOpen && activeGoal && !isDeleted && (
        <ContributionModal
          goal={activeGoal}
          isOpen={true}
          onClose={() => setIsContribOpen(false)}
          onRecorded={handleContributionRecorded}
        />
      )}
    </>
  );
}
