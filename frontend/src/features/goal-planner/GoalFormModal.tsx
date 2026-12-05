'use client';

import React, { useId, useState } from 'react';
import { v7 as uuidv7 } from 'uuid';
import { ModalDialog } from '@/components/ui/overlay';
import { StatusBanner } from '@/components/ui/StatusBanner';
import { useCriticalOperation } from '@/features/pwa/critical-operation';
import { useOptionalAuth } from '@/features/auth/AuthContext';
import { createGoal } from '@/lib/api-client';
import { sanitizeUserFacingError } from '@/lib/error-utils';
import {
  createInitialGoalFormDraft,
  validateAndBuildCreateGoalPayload,
  type GoalDraftIds,
  type GoalFormDraft,
} from './goal-planner-helpers';
import type { GoalPriorityTier, GoalWithProgressDTO } from './types';

interface GoalFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCreated: (goal: GoalWithProgressDTO) => void;
}

const PRIORITY_OPTIONS: Array<{ tier: GoalPriorityTier; label: string; hint: string }> = [
  { tier: 1, label: 'P1 High', hint: 'Funded first' },
  { tier: 2, label: 'P2 Medium', hint: 'Standard' },
  { tier: 3, label: 'P3 Low', hint: 'Funded last' },
];

export function GoalFormModal({ isOpen, onClose, onCreated }: GoalFormModalProps) {
  const titleId = useId();
  const auth = useOptionalAuth();

  const [draft, setDraft] = useState<GoalFormDraft>(() => createInitialGoalFormDraft());
  const [draftIds] = useState<GoalDraftIds>(() => ({
    goalId: uuidv7(),
    initialContributionId: uuidv7(),
  }));
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useCriticalOperation(isOpen && isSubmitting);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    const validation = validateAndBuildCreateGoalPayload(draft, draftIds);
    if (!validation.ok) {
      setErrorMessage(validation.error);
      return;
    }

    setIsSubmitting(true);
    setErrorMessage(null);
    try {
      const response = await createGoal(validation.payload, {
        onSessionExpired: auth?.notifySessionExpired,
      });
      onCreated(response.goal);
    } catch (err: unknown) {
      setErrorMessage(
        sanitizeUserFacingError(err, 'Could not create goal. Please check your entries and try again.'),
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <ModalDialog
      isOpen={isOpen}
      onClose={onClose}
      variant="modal"
      size="lg"
      ariaLabelledBy={titleId}
      closeDisabled={isSubmitting}
      backHandlerId="modal-goal-create"
      backPriority="modal"
      className="p-0 overflow-hidden flex flex-col max-h-[90vh]"
    >
      {/* Modal Header */}
      <div className="px-5 py-4 border-b border-[var(--border-hairline)] flex items-center justify-between gap-3 shrink-0">
        <div>
          <h2 id={titleId} className="text-base font-bold text-[var(--text-primary)]">
            Create Financial Goal
          </h2>
          <p className="text-xs text-[var(--text-muted)] mt-0.5">
            Track a milestone target with priority-waterfall savings planning.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          disabled={isSubmitting}
          aria-label="Close create goal modal"
          className="w-8 h-8 flex items-center justify-center rounded-md text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-subtle)] cursor-pointer disabled:opacity-50"
        >
          ✕
        </button>
      </div>

      {/* Scrollable Form Body */}
      <form onSubmit={handleSubmit} className="p-5 space-y-4 overflow-y-auto">
        {errorMessage && (
          <StatusBanner variant="error" title="Could not save goal">
            {errorMessage}
          </StatusBanner>
        )}

        {/* Goal Name */}
        <div className="space-y-1">
          <label
            htmlFor="goal-create-name"
            className="block text-xs font-semibold text-[var(--text-primary)]"
          >
            Goal Name <span className="text-[var(--status-error-fg)]">*</span>
          </label>
          <input
            id="goal-create-name"
            type="text"
            required
            maxLength={120}
            value={draft.name}
            onChange={(e) => setDraft((prev) => ({ ...prev, name: e.target.value }))}
            placeholder="e.g. Emergency Reserve, Home Down Payment"
            className="w-full px-3 py-2 text-xs rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          />
        </div>

        {/* Description */}
        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <label
              htmlFor="goal-create-description"
              className="block text-xs font-semibold text-[var(--text-primary)]"
            >
              Description <span className="text-[var(--text-muted)] font-normal">(optional)</span>
            </label>
            <span className="text-[10px] font-mono text-[var(--text-muted)] tabular-nums">
              {draft.description.length}/500
            </span>
          </div>
          <textarea
            id="goal-create-description"
            rows={2}
            maxLength={500}
            value={draft.description}
            onChange={(e) =>
              setDraft((prev) => ({ ...prev, description: e.target.value }))
            }
            placeholder="Purpose or target notes"
            className="w-full px-3 py-2 text-xs rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] resize-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          />
        </div>

        {/* Target Amount & Target Date */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label
              htmlFor="goal-create-target-amount"
              className="block text-xs font-semibold text-[var(--text-primary)]"
            >
              Target Amount (₹) <span className="text-[var(--status-error-fg)]">*</span>
            </label>
            <input
              id="goal-create-target-amount"
              type="text"
              inputMode="decimal"
              required
              value={draft.targetAmountInr}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, targetAmountInr: e.target.value }))
              }
              placeholder="e.g. 150000.00"
              className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="goal-create-target-date"
              className="block text-xs font-semibold text-[var(--text-primary)]"
            >
              Target Date <span className="text-[var(--status-error-fg)]">*</span>
            </label>
            <input
              id="goal-create-target-date"
              type="date"
              required
              value={draft.targetDate}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, targetDate: e.target.value }))
              }
              className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            />
          </div>
        </div>

        {/* Monthly Contribution & Active State */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
          <div className="space-y-1">
            <label
              htmlFor="goal-create-monthly"
              className="block text-xs font-semibold text-[var(--text-primary)]"
            >
              Monthly Contribution Target (₹)
            </label>
            <input
              id="goal-create-monthly"
              type="text"
              inputMode="decimal"
              value={draft.monthlyContributionInr}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, monthlyContributionInr: e.target.value }))
              }
              placeholder="0.00"
              className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            />
            <p className="text-[10px] text-[var(--text-muted)]">
              Defaults to ₹0.00 if left blank.
            </p>
          </div>

          <div className="space-y-1.5 pt-1">
            <span className="block text-xs font-semibold text-[var(--text-primary)]">
              Goal Status
            </span>
            <label className="flex items-center gap-2.5 p-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-subtle)] cursor-pointer select-none">
              <input
                type="checkbox"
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
                  aria-pressed={selected}
                  onClick={() => setDraft((prev) => ({ ...prev, priorityTier: opt.tier }))}
                  className={`p-2.5 rounded-lg border text-left transition-colors cursor-pointer ${
                    selected
                      ? 'bg-[var(--bg-surface-subtle)] border-[var(--border-strong)] text-[var(--text-primary)]'
                      : 'bg-[var(--bg-surface)] border-[var(--border-hairline)] text-[var(--text-secondary)] hover:border-[var(--border-subtle)]'
                  }`}
                >
                  <span className="block text-xs font-semibold">{opt.label}</span>
                  <span className="block text-[10px] text-[var(--text-muted)]">
                    {opt.hint}
                  </span>
                </button>
              );
            })}
          </div>
        </fieldset>

        {/* Expandable Optional Starting Balance */}
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-subtle)]/60 overflow-hidden">
          <button
            type="button"
            aria-expanded={draft.includeOpeningBalance}
            onClick={() =>
              setDraft((prev) => ({
                ...prev,
                includeOpeningBalance: !prev.includeOpeningBalance,
              }))
            }
            className="w-full px-3.5 py-2.5 flex items-center justify-between text-left text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--state-hover-overlay)] cursor-pointer"
          >
            <span>Optional: Starting Saved Balance</span>
            <span className="text-[11px] font-mono text-[var(--text-muted)]">
              {draft.includeOpeningBalance ? 'Hide ▲' : 'Add ▼'}
            </span>
          </button>

          {draft.includeOpeningBalance && (
            <div className="px-3.5 pb-3.5 pt-2 border-t border-[var(--border-hairline)] space-y-3">
              <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                Recorded atomically as the goal&apos;s opening ledger contribution without altering Cash/Online account balances.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label
                    htmlFor="goal-create-initial-saved"
                    className="block text-xs font-semibold text-[var(--text-primary)]"
                  >
                    Initial Saved Amount (₹)
                  </label>
                  <input
                    id="goal-create-initial-saved"
                    type="text"
                    inputMode="decimal"
                    value={draft.initialSavedInr}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, initialSavedInr: e.target.value }))
                    }
                    placeholder="0.00"
                    className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                  />
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="goal-create-initial-date"
                    className="block text-xs font-semibold text-[var(--text-primary)]"
                  >
                    Opening Contribution Date
                  </label>
                  <input
                    id="goal-create-initial-date"
                    type="date"
                    value={draft.initialContributionDate}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        initialContributionDate: e.target.value,
                      }))
                    }
                    className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="goal-create-initial-notes"
                  className="block text-xs font-semibold text-[var(--text-primary)]"
                >
                  Opening Note <span className="text-[var(--text-muted)] font-normal">(optional)</span>
                </label>
                <input
                  id="goal-create-initial-notes"
                  type="text"
                  maxLength={500}
                  value={draft.initialNotes}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, initialNotes: e.target.value }))
                  }
                  placeholder="Opening saved balance"
                  className="w-full px-3 py-2 text-xs rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                />
              </div>
            </div>
          )}
        </div>

        {/* Form Footer */}
        <div className="pt-3 border-t border-[var(--border-hairline)] flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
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
            {isSubmitting ? 'Creating Goal…' : 'Create Goal'}
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}
