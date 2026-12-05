'use client';

import React, { useState } from 'react';
import { ConfirmDialog } from '@/components/ui/overlay';
import { StatusBanner } from '@/components/ui/StatusBanner';
import { useOptionalAuth } from '@/features/auth/AuthContext';
import { useCriticalOperation } from '@/features/pwa/critical-operation';
import { softDeleteGoal, updateGoal } from '@/lib/api-client';
import { sanitizeUserFacingError } from '@/lib/error-utils';
import type { GoalWithProgressDTO, SoftDeleteGoalResponse } from './types';

interface GoalLifecycleActionsProps {
  goal: GoalWithProgressDTO;
  disabled?: boolean;
  onStatusChanged: (updated: GoalWithProgressDTO) => void;
  onDeleted: (result: SoftDeleteGoalResponse, goalName: string) => void;
}

export function GoalLifecycleActions({
  goal,
  disabled = false,
  onStatusChanged,
  onDeleted,
}: GoalLifecycleActionsProps) {
  const auth = useOptionalAuth();
  const isDeleted = goal.deletedAt !== null;

  const [isTogglingActive, setIsTogglingActive] = useState(false);
  const [isDeleteConfirmOpen, setIsDeleteConfirmOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [lifecycleError, setLifecycleError] = useState<string | null>(null);

  useCriticalOperation(isTogglingActive || isDeleting);

  const isBusy = disabled || isTogglingActive || isDeleting || isDeleted;

  const handleToggleActive = async () => {
    if (isBusy) return;

    setIsTogglingActive(true);
    setLifecycleError(null);
    try {
      const response = await updateGoal(
        goal.id,
        { isActive: !goal.isActive },
        { onSessionExpired: auth?.notifySessionExpired },
      );
      onStatusChanged(response.goal);
    } catch (err: unknown) {
      setLifecycleError(
        sanitizeUserFacingError(
          err,
          goal.isActive
            ? 'Could not pause this goal. Please try again.'
            : 'Could not reactivate this goal. Please try again.',
        ),
      );
    } finally {
      setIsTogglingActive(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (isDeleting || isDeleted) return;

    setIsDeleting(true);
    setLifecycleError(null);
    try {
      const res = await softDeleteGoal(goal.id, {
        onSessionExpired: auth?.notifySessionExpired,
      });
      setIsDeleteConfirmOpen(false);
      onDeleted(res, goal.name);
    } catch (err: unknown) {
      setIsDeleteConfirmOpen(false);
      setLifecycleError(
        sanitizeUserFacingError(
          err,
          'Could not delete this goal. Please refresh and try again.',
        ),
      );
    } finally {
      setIsDeleting(false);
    }
  };

  if (isDeleted) {
    return null;
  }

  return (
    <div className="space-y-2.5">
      {lifecycleError && (
        <StatusBanner
          variant="error"
          onDismiss={() => setLifecycleError(null)}
        >
          {lifecycleError}
        </StatusBanner>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={isBusy}
          aria-busy={isTogglingActive}
          onClick={handleToggleActive}
          className="px-3 py-1.5 text-xs font-medium rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-subtle)] transition-colors cursor-pointer disabled:opacity-50"
        >
          {isTogglingActive
            ? goal.isActive
              ? 'Pausing…'
              : 'Reactivating…'
            : goal.isActive
              ? 'Pause Goal'
              : 'Reactivate Goal'}
        </button>

        <button
          type="button"
          disabled={isBusy}
          onClick={() => {
            setLifecycleError(null);
            setIsDeleteConfirmOpen(true);
          }}
          className="px-3 py-1.5 text-xs font-medium rounded-lg border border-[var(--expense-border)] bg-[var(--expense-bg)] text-[var(--expense-fg)] hover:opacity-90 transition-opacity cursor-pointer disabled:opacity-50"
        >
          Delete Goal
        </button>
      </div>

      <ConfirmDialog
        isOpen={isDeleteConfirmOpen}
        title={`Delete "${goal.name}"?`}
        message={
          <div className="space-y-1.5">
            <p>
              Deleting this goal archives it, stops future monthly savings allocations, and blocks new contributions.
            </p>
            <p className="text-[11px] text-[var(--text-muted)]">
              Past contribution records remain preserved in the immutable ledger and can be reviewed later using &ldquo;Show deleted&rdquo;.
            </p>
          </div>
        }
        confirmLabel="Delete Goal"
        cancelLabel="Keep Goal"
        tone="danger"
        isBusy={isDeleting}
        onConfirm={handleConfirmDelete}
        onCancel={() => {
          if (!isDeleting) setIsDeleteConfirmOpen(false);
        }}
        backHandlerId="dialog-goal-soft-delete"
      />
    </div>
  );
}
