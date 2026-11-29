'use client';

import React from 'react';
import dynamic from 'next/dynamic';
import { ModalDialog } from '@/components/ui/overlay';

const LazyStatementImport = dynamic(
  () => import('./StatementImport').then((module) => module.StatementImport),
  {
    loading: () => (
      <div role="status" className="min-h-40 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-5 text-xs text-[var(--text-muted)]">
        Loading bank statement parser…
      </div>
    ),
  }
);

export interface StatementImportWidgetProps {
  userId: string;
  onImported: (count: number) => void;
  onManualEntry?: () => void;
}

interface StatementImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  userId: string;
  onImported: (count: number) => void;
  onManualEntry: () => void;
  StatementImportComponent?: React.ComponentType<StatementImportWidgetProps>;
}

export function StatementImportModal({
  isOpen,
  onClose,
  userId,
  onImported,
  onManualEntry,
  StatementImportComponent = LazyStatementImport,
}: StatementImportModalProps) {
  return (
    <ModalDialog
      isOpen={isOpen}
      onClose={onClose}
      variant="modal"
      size="5xl"
      ariaLabelledBy="statement-import-modal-title"
      backHandlerId="modal-statement-import"
      className="p-4 sm:p-6 overflow-x-hidden"
    >
        {/* Header with Title and Close Button */}
        <div className="flex items-center justify-between gap-3 pb-3 mb-4 border-b border-[var(--border-hairline)]">
          <div className="min-w-0">
            <h2 id="statement-import-modal-title" className="text-base sm:text-lg font-bold text-[var(--text-primary)]">
              Import Bank Statement
            </h2>
            <p className="text-xs text-[var(--text-secondary)]">
              Securely parse PDF, CSV, XLSX, or XLS statements directly on this device.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-10 min-w-10 flex items-center justify-center rounded-lg text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-subtle)] transition-colors cursor-pointer shrink-0"
            aria-label="Close statement import"
          >
            <span className="text-lg leading-none" aria-hidden="true">✕</span>
          </button>
        </div>

        {/* Embedded Shared Statement Import Engine */}
        <StatementImportComponent
          userId={userId}
          onImported={(count) => {
            onImported(count);
          }}
          onManualEntry={() => {
            onClose();
            onManualEntry();
          }}
        />
    </ModalDialog>
  );
}
