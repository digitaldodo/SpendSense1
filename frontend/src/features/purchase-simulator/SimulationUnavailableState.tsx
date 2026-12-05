'use client';

import React from 'react';
import { Badge } from '@/components/ui/Badge';
import { StatusBanner } from '@/components/ui/StatusBanner';
import type { PurchaseSimulateUnavailableReason } from './types';

interface SimulationUnavailableStateProps {
  reason: PurchaseSimulateUnavailableReason;
  backendMessage?: string;
  onRetry: () => void;
  onEnableManualBaseline?: () => void;
  onSwitchToCash?: () => void;
}

export function SimulationUnavailableState({
  reason,
  backendMessage,
  onRetry,
  onEnableManualBaseline,
  onSwitchToCash,
}: SimulationUnavailableStateProps) {
  const isBaselineMissing = reason === 'cash_flow_baseline_unavailable';

  return (
    <section
      aria-label={
        isBaselineMissing
          ? 'Cash-flow baseline unavailable'
          : 'EMI simulator unavailable'
      }
      className="p-5 sm:p-6 bg-[var(--bg-surface)] border border-[var(--border-hairline)] rounded-xl space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-1">
          <h2 className="text-sm sm:text-base font-bold text-[var(--text-primary)]">
            {isBaselineMissing
              ? 'Live Cash-Flow Baseline Unavailable'
              : 'EMI Simulation Engine Unavailable'}
          </h2>
          <p className="text-xs text-[var(--text-muted)]">
            {isBaselineMissing
              ? 'Module B integration required for automatic income & reserve baseline.'
              : 'Module C integration required for authoritative EMI & FOIR calculations.'}
          </p>
        </div>
        <Badge variant="warning" size="xs" dot>
          Unavailable (422)
        </Badge>
      </div>

      <StatusBanner
        variant="warning"
        title={
          isBaselineMissing
            ? 'Cannot simulate without an explicit cash-flow baseline'
            : 'EMI assessment cannot run right now'
        }
      >
        {isBaselineMissing ? (
          <div className="space-y-1.5">
            <p>
              SpendSense does not fabricate monthly income, essential spending, or cash-flow figures from raw account balances when Module B is offline.
            </p>
            {backendMessage && (
              <p className="text-[11px] opacity-90">{backendMessage}</p>
            )}
          </div>
        ) : (
          <div className="space-y-1.5">
            <p>
              Loan EMI calculation and personalized FOIR sustainability checks are delegated to Module C, which is currently unavailable. This does not indicate loan approval or rejection.
            </p>
            {backendMessage && (
              <p className="text-[11px] opacity-90">{backendMessage}</p>
            )}
          </div>
        )}
      </StatusBanner>

      <div className="flex flex-wrap items-center gap-2 pt-1">
        <button
          type="button"
          onClick={onRetry}
          className="px-3.5 py-2 text-xs font-medium rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] text-[var(--text-primary)] hover:bg-[var(--bg-surface)] transition-colors cursor-pointer"
        >
          Retry Check
        </button>

        {isBaselineMissing && onEnableManualBaseline && (
          <button
            type="button"
            onClick={onEnableManualBaseline}
            className="px-4 py-2 text-xs font-semibold rounded-lg bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] transition-colors shadow-2xs cursor-pointer"
          >
            Enter Manual Baseline
          </button>
        )}

        {!isBaselineMissing && onSwitchToCash && (
          <button
            type="button"
            onClick={onSwitchToCash}
            className="px-4 py-2 text-xs font-semibold rounded-lg bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] transition-colors shadow-2xs cursor-pointer"
          >
            Evaluate Cash Mode Instead
          </button>
        )}
      </div>
    </section>
  );
}
