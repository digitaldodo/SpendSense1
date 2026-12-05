'use client';

import React, { useRef, useState } from 'react';
import { v7 as uuidv7 } from 'uuid';
import { StatusBanner } from '@/components/ui/StatusBanner';
import { useOptionalAuth } from '@/features/auth/AuthContext';
import { useCriticalOperation } from '@/features/pwa/critical-operation';
import { PlanningApiError, recordGoalContribution } from '@/lib/api-client';
import { sanitizeUserFacingError } from '@/lib/error-utils';
import {
  createInitialContributionDraft,
  validateAndBuildContributionPayload,
  type ContributionAttemptTokens,
  type ContributionDraft,
} from './goal-planner-helpers';
import type { GoalWithProgressDTO, RecordContributionResponse } from './types';

interface ContributionFormProps {
  goal: GoalWithProgressDTO;
  isActiveOverlay?: boolean;
  onCancel: () => void;
  onSuccess: (result: RecordContributionResponse) => void;
}

export function createContributionAttemptTokens(): ContributionAttemptTokens {
  return {
    contributionId: uuidv7(),
    idempotencyKey: uuidv7(),
  };
}

export function ContributionForm({
  goal,
  isActiveOverlay = true,
  onCancel,
  onSuccess,
}: ContributionFormProps) {
  const auth = useOptionalAuth();
  const isGoalEligible = goal.isActive && goal.deletedAt === null;

  const [draft, setDraft] = useState<ContributionDraft>(() =>
    createInitialContributionDraft(),
  );
  const [attemptTokens, setAttemptTokens] = useState<ContributionAttemptTokens>(() =>
    createContributionAttemptTokens(),
  );
  // Tracks whether the current attemptTokens were sent over the network for the current payload;
  // retained verbatim across retries, rotated only if the user edits inputs after a failed submit
  // or after an accepted submission when starting a genuinely new contribution.
  const sentCurrentTokensRef = useRef(false);
  const lastSubmittedSignatureRef = useRef<string | null>(null);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useCriticalOperation(isActiveOverlay && isSubmitting);

  const updateDraftField = <K extends keyof ContributionDraft>(
    key: K,
    value: ContributionDraft[K],
  ) => {
    setDraft((prev) => {
      const next = { ...prev, [key]: value };
      const nextSignature = JSON.stringify(next);
      if (
        sentCurrentTokensRef.current &&
        lastSubmittedSignatureRef.current !== null &&
        nextSignature !== lastSubmittedSignatureRef.current
      ) {
        sentCurrentTokensRef.current = false;
        lastSubmittedSignatureRef.current = null;
        setAttemptTokens(createContributionAttemptTokens());
      }
      return next;
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting || !isGoalEligible) return;

    const validation = validateAndBuildContributionPayload(draft, attemptTokens);
    if (!validation.ok) {
      setErrorMessage(validation.error);
      return;
    }

    sentCurrentTokensRef.current = true;
    lastSubmittedSignatureRef.current = JSON.stringify(draft);
    setIsSubmitting(true);
    setErrorMessage(null);

    try {
      const result = await recordGoalContribution(goal.id, validation.payload, {
        onSessionExpired: auth?.notifySessionExpired,
        idempotencyKey: validation.idempotencyKey,
      });

      // Reset tokens only after successful commit so any future entry gets fresh tokens
      sentCurrentTokensRef.current = false;
      lastSubmittedSignatureRef.current = null;
      setAttemptTokens(createContributionAttemptTokens());
      onSuccess(result);
    } catch (err: unknown) {
      if (err instanceof PlanningApiError && err.statusCode === 409) {
        // Conflicting attributes/key or non-active goal: rotate tokens only if user modifies
        // inputs next, while surfacing conflict guidance clearly.
      }
      setErrorMessage(
        sanitizeUserFacingError(
          err,
          'Could not record contribution. Your entry and retry key were preserved — you can safely retry.',
        ),
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <StatusBanner variant="info">
        This logs savings progress toward <strong>{goal.name}</strong> only. It does not debit your Cash/Online balances or create a ledger transaction.
      </StatusBanner>

      {!isGoalEligible && (
        <StatusBanner variant="warning" title="Contributions paused">
          Reactivate this goal before recording new contributions.
        </StatusBanner>
      )}

      {errorMessage && (
        <StatusBanner variant="error" title="Contribution not confirmed">
          {errorMessage}
        </StatusBanner>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1">
          <label
            htmlFor="goal-contrib-amount"
            className="block text-xs font-semibold text-[var(--text-primary)]"
          >
            Contribution Amount (₹) <span className="text-[var(--status-error-fg)]">*</span>
          </label>
          <input
            id="goal-contrib-amount"
            type="text"
            inputMode="decimal"
            required
            disabled={!isGoalEligible || isSubmitting}
            value={draft.amountInr}
            onChange={(e) => updateDraftField('amountInr', e.target.value)}
            placeholder="e.g. 5000.00"
            className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-50"
          />
        </div>

        <div className="space-y-1">
          <label
            htmlFor="goal-contrib-date"
            className="block text-xs font-semibold text-[var(--text-primary)]"
          >
            Contribution Date <span className="text-[var(--status-error-fg)]">*</span>
          </label>
          <input
            id="goal-contrib-date"
            type="date"
            required
            disabled={!isGoalEligible || isSubmitting}
            value={draft.contributionDate}
            onChange={(e) => updateDraftField('contributionDate', e.target.value)}
            className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-50"
          />
        </div>
      </div>

      <div className="space-y-1">
        <div className="flex items-center justify-between">
          <label
            htmlFor="goal-contrib-notes"
            className="block text-xs font-semibold text-[var(--text-primary)]"
          >
            Notes <span className="text-[var(--text-muted)] font-normal">(optional)</span>
          </label>
          <span className="text-[10px] font-mono tabular-nums text-[var(--text-muted)]">
            {draft.notes.length}/500
          </span>
        </div>
        <textarea
          id="goal-contrib-notes"
          rows={2}
          maxLength={500}
          disabled={!isGoalEligible || isSubmitting}
          value={draft.notes}
          onChange={(e) => updateDraftField('notes', e.target.value)}
          placeholder="e.g. Monthly savings transfer"
          className="w-full px-3 py-2 text-xs rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] resize-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-50"
        />
      </div>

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
          disabled={!isGoalEligible || isSubmitting}
          aria-busy={isSubmitting}
          className="px-4 py-2 text-xs font-semibold rounded-lg bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] transition-colors shadow-2xs cursor-pointer disabled:opacity-50"
        >
          {isSubmitting
            ? 'Recording…'
            : errorMessage
              ? 'Retry Contribution'
              : 'Record Contribution'}
        </button>
      </div>
    </form>
  );
}
