'use client';

import React, { useId } from 'react';
import { ModalDialog } from '@/components/ui/overlay';
import { ContributionForm } from './ContributionForm';
import type { GoalWithProgressDTO, RecordContributionResponse } from './types';

interface ContributionModalProps {
  goal: GoalWithProgressDTO;
  isOpen: boolean;
  onClose: () => void;
  onRecorded: (result: RecordContributionResponse) => void;
}

export function ContributionModal({
  goal,
  isOpen,
  onClose,
  onRecorded,
}: ContributionModalProps) {
  const titleId = useId();

  return (
    <ModalDialog
      isOpen={isOpen}
      onClose={onClose}
      variant="modal"
      size="md"
      ariaLabelledBy={titleId}
      backHandlerId="modal-goal-contribution"
      backPriority="modal"
      className="p-0 overflow-hidden flex flex-col max-h-[90vh]"
    >
      <div className="px-5 py-4 border-b border-[var(--border-hairline)] flex items-center justify-between gap-3 shrink-0">
        <div className="min-w-0">
          <h2 id={titleId} className="text-base font-bold text-[var(--text-primary)] truncate">
            Record Contribution
          </h2>
          <p className="text-xs text-[var(--text-muted)] truncate mt-0.5">
            {goal.name}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close contribution modal"
          className="w-8 h-8 flex items-center justify-center rounded-md text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-subtle)] cursor-pointer shrink-0"
        >
          ✕
        </button>
      </div>

      <div className="p-5 overflow-y-auto">
        <ContributionForm
          goal={goal}
          isActiveOverlay={isOpen}
          onCancel={onClose}
          onSuccess={onRecorded}
        />
      </div>
    </ModalDialog>
  );
}
