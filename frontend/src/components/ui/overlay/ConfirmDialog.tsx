'use client';

import React, { useId } from 'react';
import { ModalDialog } from './ModalDialog';

export interface ConfirmDialogProps {
  isOpen: boolean;
  title: string;
  message: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'primary' | 'warning' | 'danger';
  isBusy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  backHandlerId?: string;
}

export function ConfirmDialog({
  isOpen,
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'primary',
  isBusy = false,
  onConfirm,
  onCancel,
  backHandlerId,
}: ConfirmDialogProps) {
  const titleId = useId();

  const confirmToneClass =
    tone === 'danger'
      ? 'bg-[var(--danger-solid-bg)] hover:bg-[var(--danger-solid-hover)] text-[var(--danger-solid-fg)]'
      : tone === 'warning'
        ? 'bg-amber-800 hover:bg-amber-900 text-white'
        : 'bg-[var(--action-primary-bg)] hover:bg-[var(--action-primary-hover)] text-[var(--action-primary-fg)]';

  return (
    <ModalDialog
      isOpen={isOpen}
      onClose={onCancel}
      variant="dialog"
      size="sm"
      ariaLabelledBy={titleId}
      closeDisabled={isBusy}
      backHandlerId={backHandlerId}
      backPriority="dialog"
      className="p-5 space-y-4"
    >
      <div className="space-y-1.5">
        <h3 id={titleId} className="text-sm font-semibold text-[var(--text-primary)]">
          {title}
        </h3>
        <div className="text-xs text-[var(--text-secondary)] leading-relaxed">{message}</div>
      </div>

      <div className="flex items-center justify-end gap-2 pt-3 border-t border-[var(--border-hairline)]">
        <button
          type="button"
          onClick={onCancel}
          disabled={isBusy}
          className="px-3.5 py-2 text-xs font-medium border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-subtle)] rounded-lg transition-colors cursor-pointer disabled:opacity-50"
        >
          {cancelLabel}
        </button>
        <button
          type="button"
          onClick={onConfirm}
          disabled={isBusy}
          aria-busy={isBusy}
          className={`px-4 py-2 text-xs font-semibold rounded-lg transition-colors shadow-xs cursor-pointer disabled:opacity-50 ${confirmToneClass}`}
        >
          {isBusy ? 'Working…' : confirmLabel}
        </button>
      </div>
    </ModalDialog>
  );
}
