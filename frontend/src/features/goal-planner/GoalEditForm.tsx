'use client';

import React, { useId, useState } from 'react';
import { ModalDialog } from '@/components/ui/overlay';
import { StatusBanner } from '@/components/ui/StatusBanner';
import { useOptionalAuth } from '@/features/auth/AuthContext';
import { useCriticalOperation } from '@/features/pwa/critical-operation';
import { updateGoal } from '@/lib/api-client';
import { sanitizeUserFacingError } from '@/lib/error-utils';
import {
  createGoalEditDraft,
  formatPaiseStringToINR,
  validateAndBuildUpdateGoalPayload,
  type GoalEditDraft,
} from './goal-planner-helpers';
import type { GoalPriorityTier, GoalWithProgressDTO } from './types';

interface GoalEditFormProps {
  goal: GoalWithProgressDTO;
  isActiveOverlay?: boolean;
  onCancel: () => void;
  onSaved: (updated: GoalWithProgressDTO) => void;
}

const PRIORITY_OPTIONS: Array<{ tier: GoalPriorityTier; label: string; hint: string }> = [
  { tier: 1, label: 'P1 High', hint: 'Funded first' },
  { tier: 2, label: 'P2 Medium', hint: 'Standard' },
  { tier: 3, label: 'P3 Low', hint: 'Funded last' },
];

export function GoalEditForm({
  goal,
  isActiveOverlay = true,
  onCancel,
  onSaved,
}: GoalEditFormProps) {
  const auth = useOptionalAuth();
  const [draft, setDraft] = useState<GoalEditDraft>(() => createGoalEditDraft(goal));
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useCriticalOperation(isActiveOverlay && isSubmitting);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    const validation = validateAndBuildUpdateGoalPayload(draft, goal);
    if (!validation.ok) {
      setErrorMessage(validation.error);
      return;
    }

    setIsSubmitting(true);
    setErrorMessage(null);
    try {
      const response = await updateGoal(goal.id, validation.payload, {
        onSessionExpired: auth?.notifySessionExpired,
      });
      onSaved(response.goal);
    } catch (err: unknown) {
      setErrorMessage(
        sanitizeUserFacingError(
          err,
          'Could not update goal. Please review your changes and try again.',
        ),
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {errorMessage && (
        <StatusBanner variant="error" title="Could not save changes">
          {errorMessage}
        </StatusBanner>
      )}

      {/* Read-only Protected Saved Balance */}
      <div className="p-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-subtle)]/70 flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Current Saved Balance (Read-Only)
          </span>
          <span className="text-[11px] text-[var(--text-muted)]">
            Updated strictly by recording contributions.
          </span>
        </div>
        <span className="text-sm font-bold font-mono tabular-nums text-[var(--text-primary)]">
          {formatPaiseStringToINR(goal.currentSavedPaise)}
        </span>
      </div>

      {/* Goal Name */}
      <div className="space-y-1">
        <label
          htmlFor="goal-edit-name"
          className="block text-xs font-semibold text-[var(--text-primary)]"
        >
          Goal Name <span className="text-[var(--status-error-fg)]">*</span>
        </label>
        <input
          id="goal-edit-name"
          type="text"
          required
          maxLength={120}
          disabled={isSubmitting}
          value={draft.name}
          onChange={(e) => setDraft((prev) => ({ ...prev, name: e.target.value }))}
          className="w-full px-3 py-2 text-xs rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-50"
        />
      </div>

      {/* Description */}
      <div className="space-y-1">
        <div className="flex items-center justify-between">
          <label
            htmlFor="goal-edit-description"
            className="block text-xs font-semibold text-[var(--text-primary)]"
          >
            Description <span className="text-[var(--text-muted)] font-normal">(optional)</span>
          </label>
          <span className="text-[10px] font-mono tabular-nums text-[var(--text-muted)]">
            {draft.description.length}/500
          </span>
        </div>
        <textarea
          id="goal-edit-description"
          rows={2}
          maxLength={500}
          disabled={isSubmitting}
          value={draft.description}
          onChange={(e) =>
            setDraft((prev) => ({ ...prev, description: e.target.value }))
          }
          className="w-full px-3 py-2 text-xs rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] resize-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-50"
        />
      </div>

      {/* Target Amount & Target Date */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1">
          <label
            htmlFor="goal-edit-target-amount"
            className="block text-xs font-semibold text-[var(--text-primary)]"
          >
            Target Amount (₹) <span className="text-[var(--status-error-fg)]">*</span>
          </label>
          <input
            id="goal-edit-target-amount"
            type="text"
            inputMode="decimal"
            required
            disabled={isSubmitting}
            value={draft.targetAmountInr}
            onChange={(e) =>
              setDraft((prev) => ({ ...prev, targetAmountInr: e.target.value }))
            }
            className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-50"
          />
        </div>

        <div className="space-y-1">
          <label
            htmlFor="goal-edit-target-date"
            className="block text-xs font-semibold text-[var(--text-primary)]"
          >
            Target Date <span className="text-[var(--status-error-fg)]">*</span>
          </label>
          <input
            id="goal-edit-target-date"
            type="date"
            required
            disabled={isSubmitting}
            value={draft.targetDate}
            onChange={(e) =>
              setDraft((prev) => ({ ...prev, targetDate: e.target.value }))
            }
            className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-50"
          />
        </div>
      </div>

      {/* Monthly Plan & Active Toggle */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
        <div className="space-y-1">
          <label
            htmlFor="goal-edit-monthly"
            className="block text-xs font-semibold text-[var(--text-primary)]"
          >
            Monthly Contribution Target (₹)
          </label>
          <input
            id="goal-edit-monthly"
            type="text"
            inputMode="decimal"
            disabled={isSubmitting}
            value={draft.monthlyContributionInr}
            onChange={(e) =>
              setDraft((prev) => ({ ...prev, monthlyContributionInr: e.target.value }))
            }
            className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-50"
          />
        </div>

        <div className="space-y-1.5 pt-1">
          <span className="block text-xs font-semibold text-[var(--text-primary)]">
            Goal Status
          </span>
          <label className="flex items-center gap-2.5 p-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-subtle)] cursor-pointer select-none">
            <input
              type="checkbox"
              disabled={isSubmitting}
              checked={draft.isActive}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, isActive: e.target.checked }))
              }
              className="rounded border-[var(--border-subtle)]"
            />
            <span className="text-xs text-[var(--text-primary)] font-medium">
              Active (included in monthly funding)
            </span>
          </label>
        </div>
      </div>

      {/* Priority Tier */}
      <fieldset className="space-y-1.5">
        <legend className="text-xs font-semibold text-[var(--text-primary)]">
          Priority Tier
        </legend>
        <div className="grid grid-cols-3 gap-2">
          {PRIORITY_OPTIONS.map((opt) => {
            const selected = draft.priorityTier === opt.tier;
            return (
              <button
                key={opt.tier}
                type="button"
                disabled={isSubmitting}
                aria-pressed={selected}
                onClick={() => setDraft((prev) => ({ ...prev, priorityTier: opt.tier }))}
                className={`p-2.5 rounded-lg border text-left transition-colors cursor-pointer disabled:opacity-50 ${
                  selected
                    ? 'bg-[var(--bg-surface-subtle)] border-[var(--border-strong)] text-[var(--text-primary)]'
                    : 'bg-[var(--bg-surface)] border-[var(--border-hairline)] text-[var(--text-secondary)] hover:border-[var(--border-subtle)]'
                }`}
              >
                <span className="block text-xs font-semibold">{opt.label}</span>
                <span className="block text-[10px] text-[var(--text-muted)]">{opt.hint}</span>
              </button>
            );
          })}
        </div>
      </fieldset>

      <div className="pt-3 border-t border-[var(--border-hairline)] flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          disabled={isSubmitting}
          className="px-3.5 py-2 text-xs font-medium rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-subtle)] transition-colors cursor-pointer disabled:opacity-50"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={isSubmitting}
          aria-busy={isSubmitting}
          className="px-4 py-2 text-xs font-semibold rounded-lg bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] transition-colors shadow-2xs cursor-pointer disabled:opacity-50"
        >
          {isSubmitting ? 'Saving Changes…' : 'Save Changes'}
        </button>
      </div>
    </form>
  );
}

interface GoalEditModalProps {
  goal: GoalWithProgressDTO;
  isOpen: boolean;
  onClose: () => void;
  onSaved: (updated: GoalWithProgressDTO) => void;
}

export function GoalEditModal({
  goal,
  isOpen,
  onClose,
  onSaved,
}: GoalEditModalProps) {
  const titleId = useId();

  return (
    <ModalDialog
      isOpen={isOpen}
      onClose={onClose}
      variant="modal"
      size="lg"
      ariaLabelledBy={titleId}
      backHandlerId="modal-goal-edit"
      backPriority="modal"
      className="p-0 overflow-hidden flex flex-col max-h-[90vh]"
    >
      <div className="px-5 py-4 border-b border-[var(--border-hairline)] flex items-center justify-between gap-3 shrink-0">
        <div className="min-w-0">
          <h2 id={titleId} className="text-base font-bold text-[var(--text-primary)] truncate">
            Edit Goal
          </h2>
          <p className="text-xs text-[var(--text-muted)] truncate mt-0.5">
            {goal.name}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close edit goal modal"
          className="w-8 h-8 flex items-center justify-center rounded-md text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-subtle)] cursor-pointer shrink-0"
        >
          ✕
        </button>
      </div>

      <div className="p-5 overflow-y-auto">
        <GoalEditForm
          goal={goal}
          isActiveOverlay={isOpen}
          onCancel={onClose}
          onSaved={onSaved}
        />
      </div>
    </ModalDialog>
  );
}
