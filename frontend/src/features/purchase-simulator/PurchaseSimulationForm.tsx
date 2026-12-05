'use client';

import React from 'react';
import { StatusBanner } from '@/components/ui/StatusBanner';
import type { GoalWithProgressDTO } from '@/features/goal-planner/types';
import type { PurchaseSimulationDraft } from './purchase-simulator-helpers';

interface PurchaseSimulationFormProps {
  draft: PurchaseSimulationDraft;
  availableGoals: readonly GoalWithProgressDTO[];
  isGoalSelectorEnabled: boolean;
  isSubmitting: boolean;
  validationError: string | null;
  onChange: (
    updater: (prev: PurchaseSimulationDraft) => PurchaseSimulationDraft,
  ) => void;
  onSubmit: (e: React.FormEvent) => void;
  onReset: () => void;
}

export function PurchaseSimulationForm({
  draft,
  availableGoals,
  isGoalSelectorEnabled,
  isSubmitting,
  validationError,
  onChange,
  onSubmit,
  onReset,
}: PurchaseSimulationFormProps) {
  const toggleGoalSelection = (goalId: string) => {
    onChange((prev) => {
      const exists = prev.targetGoalIds.includes(goalId);
      if (exists) {
        return {
          ...prev,
          targetGoalIds: prev.targetGoalIds.filter((id) => id !== goalId),
        };
      }
      if (prev.targetGoalIds.length >= 50) return prev;
      return {
        ...prev,
        targetGoalIds: [...prev.targetGoalIds, goalId],
      };
    });
  };

  return (
    <form
      onSubmit={onSubmit}
      className="p-4 sm:p-5 bg-[var(--bg-surface)] border border-[var(--border-hairline)] rounded-xl space-y-4"
    >
      <div className="space-y-1">
        <h2 className="text-sm sm:text-base font-bold text-[var(--text-primary)]">
          Scenario Parameters
        </h2>
        <p className="text-xs text-[var(--text-muted)]">
          Evaluates affordability without creating a transaction or altering account balances.
        </p>
      </div>

      {validationError && (
        <StatusBanner variant="error" title="Check simulation inputs">
          {validationError}
        </StatusBanner>
      )}

      {/* Purchase Name */}
      <div className="space-y-1">
        <label
          htmlFor="sim-purchase-name"
          className="block text-xs font-semibold text-[var(--text-primary)]"
        >
          Purchase Name <span className="text-[var(--status-error-fg)]">*</span>
        </label>
        <input
          id="sim-purchase-name"
          type="text"
          required
          maxLength={120}
          disabled={isSubmitting}
          value={draft.purchaseName}
          onChange={(e) =>
            onChange((prev) => ({ ...prev, purchaseName: e.target.value }))
          }
          placeholder="e.g. Laptop Upgrade, Motorcycle"
          className="w-full px-3 py-2 text-xs rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-50"
        />
      </div>

      {/* Purchase Amount & Date */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1">
          <label
            htmlFor="sim-purchase-amount"
            className="block text-xs font-semibold text-[var(--text-primary)]"
          >
            Purchase Amount (₹) <span className="text-[var(--status-error-fg)]">*</span>
          </label>
          <input
            id="sim-purchase-amount"
            type="text"
            inputMode="decimal"
            required
            disabled={isSubmitting}
            value={draft.purchaseAmountInr}
            onChange={(e) =>
              onChange((prev) => ({ ...prev, purchaseAmountInr: e.target.value }))
            }
            placeholder="e.g. 85000.00"
            className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-50"
          />
        </div>

        <div className="space-y-1">
          <label
            htmlFor="sim-proposed-date"
            className="block text-xs font-semibold text-[var(--text-primary)]"
          >
            Proposed Purchase Date <span className="text-[var(--status-error-fg)]">*</span>
          </label>
          <input
            id="sim-proposed-date"
            type="date"
            required
            disabled={isSubmitting}
            value={draft.proposedDate}
            onChange={(e) =>
              onChange((prev) => ({ ...prev, proposedDate: e.target.value }))
            }
            className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-50"
          />
        </div>
      </div>

      {/* Payment Mode Switcher */}
      <fieldset className="space-y-1.5">
        <legend className="text-xs font-semibold text-[var(--text-primary)]">
          Payment Mode
        </legend>
        <div className="grid grid-cols-2 gap-2">
          {(['cash', 'emi'] as const).map((mode) => {
            const active = draft.paymentMode === mode;
            return (
              <button
                key={mode}
                type="button"
                disabled={isSubmitting}
                aria-pressed={active}
                onClick={() =>
                  onChange((prev) => ({ ...prev, paymentMode: mode }))
                }
                className={`p-2.5 rounded-lg border text-left transition-colors cursor-pointer disabled:opacity-50 ${
                  active
                    ? 'bg-[var(--bg-surface-subtle)] border-[var(--border-strong)] text-[var(--text-primary)]'
                    : 'bg-[var(--bg-canvas)] border-[var(--border-hairline)] text-[var(--text-secondary)] hover:border-[var(--border-subtle)]'
                }`}
              >
                <span className="block text-xs font-semibold">
                  {mode === 'cash' ? 'Cash Purchase' : 'EMI Financing'}
                </span>
                <span className="block text-[10px] text-[var(--text-muted)]">
                  {mode === 'cash'
                    ? 'Liquidity, reserve & accumulation'
                    : 'Delegated Module C EMI & FOIR'}
                </span>
              </button>
            );
          })}
        </div>
      </fieldset>

      {/* Mode-Specific Fields */}
      {draft.paymentMode === 'cash' ? (
        <div className="space-y-1">
          <label
            htmlFor="sim-replenishment-months"
            className="block text-xs font-semibold text-[var(--text-primary)]"
          >
            Reserve Replenishment Window (months, optional)
          </label>
          <input
            id="sim-replenishment-months"
            type="text"
            inputMode="numeric"
            disabled={isSubmitting}
            value={draft.reserveReplenishmentMonths}
            onChange={(e) =>
              onChange((prev) => ({
                ...prev,
                reserveReplenishmentMonths: e.target.value,
              }))
            }
            placeholder="0 or blank keeps goal plans untouched on immediate breach"
            className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-50"
          />
        </div>
      ) : (
        <div className="p-3.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-subtle)]/50 space-y-3">
          <p className="text-[11px] text-[var(--text-muted)]">
            EMI inputs are passed directly to the backend Module C port. If Module C is unavailable, simulation fails closed cleanly.
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="space-y-1">
              <label
                htmlFor="sim-down-payment"
                className="block text-xs font-semibold text-[var(--text-primary)]"
              >
                Down Payment (₹)
              </label>
              <input
                id="sim-down-payment"
                type="text"
                inputMode="decimal"
                disabled={isSubmitting}
                value={draft.downPaymentInr}
                onChange={(e) =>
                  onChange((prev) => ({ ...prev, downPaymentInr: e.target.value }))
                }
                placeholder="0.00"
                className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-50"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="sim-interest-rate"
                className="block text-xs font-semibold text-[var(--text-primary)]"
              >
                Interest Rate (% p.a.) <span className="text-[var(--status-error-fg)]">*</span>
              </label>
              <input
                id="sim-interest-rate"
                type="text"
                inputMode="decimal"
                required
                disabled={isSubmitting}
                value={draft.annualInterestRatePercent}
                onChange={(e) =>
                  onChange((prev) => ({
                    ...prev,
                    annualInterestRatePercent: e.target.value,
                  }))
                }
                placeholder="e.g. 12.5"
                className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-50"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="sim-tenure-months"
                className="block text-xs font-semibold text-[var(--text-primary)]"
              >
                Tenure (months) <span className="text-[var(--status-error-fg)]">*</span>
              </label>
              <input
                id="sim-tenure-months"
                type="text"
                inputMode="numeric"
                required
                disabled={isSubmitting}
                value={draft.tenureMonths}
                onChange={(e) =>
                  onChange((prev) => ({ ...prev, tenureMonths: e.target.value }))
                }
                placeholder="e.g. 12"
                className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-50"
              />
            </div>
          </div>
        </div>
      )}

      {/* Optional Monthly Savings Override */}
      <div className="space-y-1">
        <label
          htmlFor="sim-savings-override"
          className="block text-xs font-semibold text-[var(--text-primary)]"
        >
          Baseline Monthly Savings Override (₹/mo, optional)
        </label>
        <input
          id="sim-savings-override"
          type="text"
          inputMode="decimal"
          disabled={isSubmitting}
          value={draft.baselineMonthlySavingsInr}
          onChange={(e) =>
            onChange((prev) => ({
              ...prev,
              baselineMonthlySavingsInr: e.target.value,
            }))
          }
          placeholder="Leave blank to derive from cash-flow baseline"
          className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-50"
        />
      </div>

      {/* Target Goals Multi-Select (shown when Goal Planner is enabled and goals exist) */}
      {isGoalSelectorEnabled && availableGoals.length > 0 && (
        <fieldset className="space-y-2">
          <legend className="text-xs font-semibold text-[var(--text-primary)]">
            Target Goals to Measure Impact ({draft.targetGoalIds.length}/50)
          </legend>
          <div className="max-h-36 overflow-y-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] divide-y divide-[var(--border-hairline)]">
            {availableGoals.map((goal) => {
              const checked = draft.targetGoalIds.includes(goal.id);
              return (
                <label
                  key={goal.id}
                  className="px-3 py-2 flex items-center justify-between gap-2 text-xs cursor-pointer hover:bg-[var(--state-hover-overlay)]"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <input
                      type="checkbox"
                      disabled={isSubmitting}
                      checked={checked}
                      onChange={() => toggleGoalSelection(goal.id)}
                      className="rounded border-[var(--border-subtle)]"
                    />
                    <span className="truncate font-medium text-[var(--text-primary)]">
                      {goal.name}
                    </span>
                  </span>
                  <span className="text-[10px] font-mono text-[var(--text-muted)] shrink-0">
                    P{goal.priorityTier} · {goal.isActive ? 'Active' : 'Paused'}
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
      )}

      {/* Explicit Manual Cash-Flow Baseline Fallback Opt-In (never pre-populated with fabricated values) */}
      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-subtle)]/50 overflow-hidden">
        <label className="px-3.5 py-2.5 flex items-center justify-between gap-3 cursor-pointer select-none">
          <span className="space-y-0.5">
            <span className="block text-xs font-semibold text-[var(--text-primary)]">
              Enter manual cash-flow baseline
            </span>
            <span className="block text-[11px] text-[var(--text-muted)]">
              Leave unchecked to require live Module B baseline (fails closed if unavailable).
            </span>
          </span>
          <input
            type="checkbox"
            disabled={isSubmitting}
            checked={draft.useManualBaseline}
            onChange={(e) =>
              onChange((prev) => ({
                ...prev,
                useManualBaseline: e.target.checked,
              }))
            }
            className="rounded border-[var(--border-subtle)] shrink-0"
          />
        </label>

        {draft.useManualBaseline && (
          <div className="p-3.5 border-t border-[var(--border-hairline)] grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label
                htmlFor="sim-manual-income"
                className="block text-xs font-semibold text-[var(--text-primary)]"
              >
                Avg Monthly Net Income (₹) <span className="text-[var(--status-error-fg)]">*</span>
              </label>
              <input
                id="sim-manual-income"
                type="text"
                inputMode="decimal"
                required
                disabled={isSubmitting}
                value={draft.manualBaseline.avgMonthlyNetIncomeInr}
                onChange={(e) =>
                  onChange((prev) => ({
                    ...prev,
                    manualBaseline: {
                      ...prev.manualBaseline,
                      avgMonthlyNetIncomeInr: e.target.value,
                    },
                  }))
                }
                placeholder="e.g. 90000.00"
                className="w-full px-3 py-1.5 text-xs font-mono rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="sim-manual-essentials"
                className="block text-xs font-semibold text-[var(--text-primary)]"
              >
                Essential Monthly Expenses (₹) <span className="text-[var(--status-error-fg)]">*</span>
              </label>
              <input
                id="sim-manual-essentials"
                type="text"
                inputMode="decimal"
                required
                disabled={isSubmitting}
                value={draft.manualBaseline.essentialMonthlyBaselineInr}
                onChange={(e) =>
                  onChange((prev) => ({
                    ...prev,
                    manualBaseline: {
                      ...prev.manualBaseline,
                      essentialMonthlyBaselineInr: e.target.value,
                    },
                  }))
                }
                placeholder="e.g. 40000.00"
                className="w-full px-3 py-1.5 text-xs font-mono rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="sim-manual-liquidity"
                className="block text-xs font-semibold text-[var(--text-primary)]"
              >
                Available Liquidity (₹) <span className="text-[var(--status-error-fg)]">*</span>
              </label>
              <input
                id="sim-manual-liquidity"
                type="text"
                inputMode="decimal"
                required
                disabled={isSubmitting}
                value={draft.manualBaseline.currentAvailableLiquidityInr}
                onChange={(e) =>
                  onChange((prev) => ({
                    ...prev,
                    manualBaseline: {
                      ...prev.manualBaseline,
                      currentAvailableLiquidityInr: e.target.value,
                    },
                  }))
                }
                placeholder="e.g. 250000.00"
                className="w-full px-3 py-1.5 text-xs font-mono rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="sim-manual-reserve"
                className="block text-xs font-semibold text-[var(--text-primary)]"
              >
                Emergency Reserve Target (₹) <span className="text-[var(--status-error-fg)]">*</span>
              </label>
              <input
                id="sim-manual-reserve"
                type="text"
                inputMode="decimal"
                required
                disabled={isSubmitting}
                value={draft.manualBaseline.emergencyReserveInr}
                onChange={(e) =>
                  onChange((prev) => ({
                    ...prev,
                    manualBaseline: {
                      ...prev.manualBaseline,
                      emergencyReserveInr: e.target.value,
                    },
                  }))
                }
                placeholder="e.g. 150000.00"
                className="w-full px-3 py-1.5 text-xs font-mono rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              />
            </div>

            <div className="space-y-1 sm:col-span-2">
              <label
                htmlFor="sim-manual-emis"
                className="block text-xs font-semibold text-[var(--text-primary)]"
              >
                Existing Monthly EMIs (₹, optional)
              </label>
              <input
                id="sim-manual-emis"
                type="text"
                inputMode="decimal"
                disabled={isSubmitting}
                value={draft.manualBaseline.existingEmisInr}
                onChange={(e) =>
                  onChange((prev) => ({
                    ...prev,
                    manualBaseline: {
                      ...prev.manualBaseline,
                      existingEmisInr: e.target.value,
                    },
                  }))
                }
                placeholder="0.00"
                className="w-full px-3 py-1.5 text-xs font-mono rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              />
            </div>
          </div>
        )}
      </div>

      {/* Form Actions */}
      <div className="pt-2 border-t border-[var(--border-hairline)] flex items-center justify-between gap-2">
        <button
          type="button"
          disabled={isSubmitting}
          onClick={onReset}
          className="px-3.5 py-2 text-xs font-medium rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-subtle)] transition-colors cursor-pointer disabled:opacity-50"
        >
          Reset
        </button>

        <button
          type="submit"
          disabled={isSubmitting}
          aria-busy={isSubmitting}
          className="px-4 py-2 text-xs font-semibold rounded-lg bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] transition-colors shadow-2xs cursor-pointer disabled:opacity-50"
        >
          {isSubmitting ? 'Simulating…' : 'Run Simulation'}
        </button>
      </div>
    </form>
  );
}
