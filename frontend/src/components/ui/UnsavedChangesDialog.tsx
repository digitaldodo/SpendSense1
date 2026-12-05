'use client';

import React from 'react';
import { ModalDialog } from '@/components/ui/overlay';

export interface UnsavedChangesDialogProps {
  isOpen: boolean;
  title?: string;
  message?: string;
  onCancel: () => void;
  onDiscard: () => void;
  onSave?: () => void;
  isSaving?: boolean;
}

export function UnsavedChangesDialog({
  isOpen,
  title = 'Discard unsaved changes?',
  message = 'You have unsaved changes. If you leave now, your modifications will be lost.',
  onCancel,
  onDiscard,
  onSave,
  isSaving = false,
}: UnsavedChangesDialogProps) {
  return (
    <ModalDialog
      isOpen={isOpen}
      onClose={onCancel}
      variant="dialog"
      size="sm"
      ariaLabelledBy="unsaved-changes-title"
      closeDisabled={isSaving}
      closeOnBackdrop={false}
      backHandlerId="unsaved-changes-dialog"
      backPriority="dialog"
      className="p-5 space-y-4"
    >
        <div className="flex items-start gap-3">
          <div className="flex items-center justify-center w-9 h-9 rounded-full bg-[var(--status-warning-bg)] border border-[var(--status-warning-border)] text-[var(--status-warning-fg)] shrink-0 text-base font-semibold">
            ⚠
          </div>
          <div className="space-y-1">
            <h3
              id="unsaved-changes-title"
              className="text-sm font-semibold text-[var(--text-primary)]"
            >
              {title}
            </h3>
            <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
              {message}
            </p>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row-reverse items-stretch sm:items-center justify-end gap-2 pt-2 border-t border-[var(--border-hairline)]">
          {onSave && (
            <button
              type="button"
              disabled={isSaving}
              onClick={onSave}
              className="px-3.5 py-2 text-xs font-semibold bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)] rounded-lg hover:bg-[var(--action-primary-hover)] transition-colors cursor-pointer disabled:opacity-50"
            >
              {isSaving ? 'Saving…' : 'Save Changes'}
            </button>
          )}

          <button
            type="button"
            onClick={onDiscard}
            className="px-3.5 py-2 text-xs font-semibold text-[var(--danger-btn-fg)] bg-[var(--danger-btn-bg)] border border-[var(--danger-btn-border)] hover:bg-[var(--danger-btn-hover-bg)] rounded-lg transition-colors cursor-pointer"
          >
            Discard
          </button>

          <button
            type="button"
            onClick={onCancel}
            className="px-3.5 py-2 text-xs font-medium border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-subtle)] rounded-lg transition-colors cursor-pointer"
          >
            Cancel
          </button>
        </div>
    </ModalDialog>
  );
}
