'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { formatDateHuman, formatPaiseToINR, getTodayIST } from '@/lib/format';
import { SpendingForecastPanel } from '@/features/spending-forecast/SpendingForecastPanel';
import {
  createCommitment,
  deleteCommitment,
  fetchCommitments,
  fetchSafeToSpend,
  toggleCommitmentActive,
} from './api';
import { SafeToSpendWaterfall } from './SafeToSpendWaterfall';
import type {
  CashFlowCommitmentDTO,
  CashFlowCommitmentKind,
  CommitmentCadence,
  SafeToSpendResponse,
} from './types';
import {
  parseOptionalInrToPaiseString,
  validateCommitmentFormInput,
  type CommitmentFormDraft,
} from './validation';

const KIND_LABELS: Record<CashFlowCommitmentKind, string> = {
  recurring_bill: 'Recurring Bill',
  one_off_bill: 'One-Off Bill',
  expected_income: 'Expected Income',
  cash_buffer: 'Cash Buffer Floor',
  pay_cycle_config: 'Pay-Cycle Day',
};

const INITIAL_DRAFT: CommitmentFormDraft = {
  kind: 'recurring_bill',
  label: '',
  amountInr: '',
  cadence: 'monthly',
  dueDate: '',
  dueDayOfMonth: '',
  merchantHint: '',
  notes: '',
};

export interface SafeToSpendViewProps {
  onBack?: () => void;
  initialSafeToSpend?: SafeToSpendResponse | null;
  initialCommitments?: CashFlowCommitmentDTO[];
}

export function SafeToSpendView({
  onBack,
  initialSafeToSpend = null,
  initialCommitments = [],
}: SafeToSpendViewProps) {
  const [asOfDate] = useState<string>(() => getTodayIST());
  const [data, setData] = useState<SafeToSpendResponse | null>(initialSafeToSpend);
  const [commitments, setCommitments] = useState<CashFlowCommitmentDTO[]>(initialCommitments);
  const [loading, setLoading] = useState(!initialSafeToSpend);
  const [error, setError] = useState<string | null>(null);

  // What-if simulator controls (strictly non-destructive)
  const [whatIfExtraIncome, setWhatIfExtraIncome] = useState('');
  const [whatIfExtraExpense, setWhatIfExtraExpense] = useState('');
  const [whatIfBuffer, setWhatIfBuffer] = useState('');
  const [whatIfActive, setWhatIfActive] = useState(false);

  // Add commitment form
  const [draft, setDraft] = useState<CommitmentFormDraft>(INITIAL_DRAFT);
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const loadAll = useCallback(async (simulated: boolean) => {
    setLoading(true);
    setError(null);
    try {
      const extraIncomePaise = simulated ? parseOptionalInrToPaiseString(whatIfExtraIncome) ?? undefined : undefined;
      const extraExpensePaise = simulated ? parseOptionalInrToPaiseString(whatIfExtraExpense) ?? undefined : undefined;
      const bufferOverridePaise = simulated ? parseOptionalInrToPaiseString(whatIfBuffer) ?? undefined : undefined;

      const [stsRes, listRes] = await Promise.all([
        fetchSafeToSpend({
          asOfDate,
          extraIncomePaise,
          extraExpensePaise,
          bufferOverridePaise,
        }),
        fetchCommitments(),
      ]);
      setData(stsRes);
      setCommitments(listRes);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load Safe-to-Spend data.');
    } finally {
      setLoading(false);
    }
  }, [asOfDate, whatIfBuffer, whatIfExtraExpense, whatIfExtraIncome]);

  useEffect(() => {
    if (initialSafeToSpend) return;
    let active = true;
    Promise.all([
      fetchSafeToSpend({ asOfDate }),
      fetchCommitments(),
    ])
      .then(([stsRes, listRes]) => {
        if (!active) return;
        setError(null);
        setData(stsRes);
        setCommitments(listRes);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to load Safe-to-Spend data.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [initialSafeToSpend, asOfDate]);

  const handleApplyWhatIf = (e: React.FormEvent) => {
    e.preventDefault();
    const hasAny =
      whatIfExtraIncome.trim() !== '' ||
      whatIfExtraExpense.trim() !== '' ||
      whatIfBuffer.trim() !== '';
    setWhatIfActive(hasAny);
    loadAll(hasAny);
  };

  const handleResetWhatIf = () => {
    setWhatIfExtraIncome('');
    setWhatIfExtraExpense('');
    setWhatIfBuffer('');
    setWhatIfActive(false);
    loadAll(false);
  };

  const handleAddCommitment = async (e: React.FormEvent) => {
    e.preventDefault();
    setActionError(null);
    const validation = validateCommitmentFormInput(draft);
    if (!validation.valid) {
      setFormErrors(validation.errors);
      return;
    }
    setFormErrors({});
    setSubmitting(true);
    try {
      await createCommitment(validation.payload);
      setDraft(INITIAL_DRAFT);
      await loadAll(whatIfActive);
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Failed to save commitment.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleCommitment = async (item: CashFlowCommitmentDTO) => {
    setActionError(null);
    try {
      await toggleCommitmentActive(item.id, !item.is_active);
      await loadAll(whatIfActive);
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Failed to update commitment.');
    }
  };

  const handleDeleteCommitment = async (id: string) => {
    setActionError(null);
    try {
      await deleteCommitment(id);
      await loadAll(whatIfActive);
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Failed to delete commitment.');
    }
  };

  return (
    <div className="space-y-6 max-w-5xl mx-auto py-2">
      {onBack && (
        <button
          type="button"
          onClick={onBack}
          className="text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center gap-1 cursor-pointer transition-colors"
        >
          &larr; Back to Dashboard
        </button>
      )}

      <header className="p-5 bg-[var(--bg-surface)] border border-[var(--border-hairline)] rounded-xl flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-[var(--text-primary)]">
            Safe to Spend &amp; Cash-Flow Engine
          </h1>
          <p className="text-xs text-[var(--text-muted)] mt-0.5">
            Deterministic integer-paise headroom until your next expected income ({formatDateHuman(asOfDate)} IST)
          </p>
        </div>
        <button
          type="button"
          onClick={() => loadAll(whatIfActive)}
          className="px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-surface-subtle)] cursor-pointer transition-colors"
        >
          Recalculate
        </button>
      </header>

      {loading && (
        <div className="p-6 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-xs text-[var(--text-muted)]">
          Loading cash-flow balances, commitments, and essential forecast…
        </div>
      )}

      {!loading && error && (
        <div className="p-4 rounded-xl border border-[var(--expense-border)] bg-[var(--expense-bg)] text-xs text-[var(--expense-fg)]">
          {error}
        </div>
      )}

      {!loading && !error && data?.status === 'unavailable' && (
        <div className="p-6 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-subtle)] space-y-2">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">
            Safe-to-Spend Unavailable
          </h2>
          <p className="text-xs text-[var(--text-secondary)]">
            {data.message || 'Please configure starting Cash & Online balances on your Dashboard first.'}
          </p>
        </div>
      )}

      {!loading && !error && data?.status === 'ready' && (
        <SafeToSpendWaterfall data={data} isSimulated={whatIfActive} />
      )}

      {/* Non-destructive What-If Simulator */}
      <section
        aria-label="What-If Simulator"
        className="p-5 bg-[var(--bg-surface)] border border-[var(--border-hairline)] rounded-xl space-y-4"
      >
        <div>
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">
            What-If Simulation (Non-Destructive)
          </h2>
          <p className="text-xs text-[var(--text-muted)] mt-0.5">
            Test temporary changes in INR without modifying saved commitments or your ledger.
          </p>
        </div>

        <form onSubmit={handleApplyWhatIf} className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-[var(--text-secondary)]">Extra Income (₹)</span>
            <input
              type="text"
              inputMode="decimal"
              placeholder="e.g. 5000"
              value={whatIfExtraIncome}
              onChange={(e) => setWhatIfExtraIncome(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs text-[var(--text-primary)]"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-[var(--text-secondary)]">Extra Expense (₹)</span>
            <input
              type="text"
              inputMode="decimal"
              placeholder="e.g. 1500"
              value={whatIfExtraExpense}
              onChange={(e) => setWhatIfExtraExpense(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs text-[var(--text-primary)]"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-[var(--text-secondary)]">Buffer Override (₹)</span>
            <input
              type="text"
              inputMode="decimal"
              placeholder="Leave blank for saved"
              value={whatIfBuffer}
              onChange={(e) => setWhatIfBuffer(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs text-[var(--text-primary)]"
            />
          </label>
          <div className="flex gap-2">
            <button
              type="submit"
              className="flex-1 px-3 py-2 rounded-lg bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)] text-xs font-semibold cursor-pointer"
            >
              Simulate
            </button>
            {whatIfActive && (
              <button
                type="button"
                onClick={handleResetWhatIf}
                className="px-3 py-2 rounded-lg border border-[var(--border-subtle)] text-xs font-semibold text-[var(--text-secondary)] cursor-pointer"
              >
                Reset
              </button>
            )}
          </div>
        </form>
      </section>

      {/* Cash-Flow Commitments & Pay Cycle Manager */}
      <section
        aria-label="Commitments and Pay Cycle"
        className="p-5 bg-[var(--bg-surface)] border border-[var(--border-hairline)] rounded-xl space-y-4"
      >
        <div>
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">
            Commitments, Bills, Buffer &amp; Pay Cycle
          </h2>
          <p className="text-xs text-[var(--text-muted)] mt-0.5">
            Add merchant hints so bills paid in your ledger are automatically excluded from double-counting.
          </p>
        </div>

        {actionError && (
          <div className="p-3 rounded-lg border border-[var(--expense-border)] bg-[var(--expense-bg)] text-xs text-[var(--expense-fg)]">
            {actionError}
          </div>
        )}

        <form onSubmit={handleAddCommitment} className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-[var(--text-secondary)]">Type</span>
            <select
              value={draft.kind}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, kind: e.target.value as CashFlowCommitmentKind }))
              }
              className="w-full px-3 py-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs text-[var(--text-primary)]"
            >
              <option value="recurring_bill">Recurring Bill</option>
              <option value="one_off_bill">One-Off Bill</option>
              <option value="expected_income">Expected Income</option>
              <option value="cash_buffer">Cash Buffer Floor</option>
              <option value="pay_cycle_config">Pay-Cycle Start Day</option>
            </select>
          </label>

          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-[var(--text-secondary)]">Label</span>
            <input
              type="text"
              placeholder={draft.kind === 'pay_cycle_config' ? 'Monthly Salary Day' : 'e.g. House Rent'}
              value={draft.label}
              onChange={(e) => setDraft((prev) => ({ ...prev, label: e.target.value }))}
              className="w-full px-3 py-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs text-[var(--text-primary)]"
            />
            {formErrors.label && <span className="text-[11px] text-[var(--expense-fg)]">{formErrors.label}</span>}
          </label>

          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-[var(--text-secondary)]">
              Amount (INR) {draft.kind === 'pay_cycle_config' ? '(optional)' : ''}
            </span>
            <input
              type="text"
              inputMode="decimal"
              placeholder="e.g. 15000.00"
              value={draft.amountInr}
              onChange={(e) => setDraft((prev) => ({ ...prev, amountInr: e.target.value }))}
              className="w-full px-3 py-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs text-[var(--text-primary)]"
            />
            {formErrors.amountInr && (
              <span className="text-[11px] text-[var(--expense-fg)]">{formErrors.amountInr}</span>
            )}
          </label>

          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-[var(--text-secondary)]">Cadence</span>
            <select
              value={draft.cadence}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, cadence: e.target.value as CommitmentCadence }))
              }
              className="w-full px-3 py-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs text-[var(--text-primary)]"
            >
              <option value="monthly">Monthly</option>
              <option value="weekly">Weekly</option>
              <option value="biweekly">Biweekly</option>
              <option value="once">Once</option>
              <option value="quarterly">Quarterly</option>
              <option value="annual">Annual</option>
            </select>
          </label>

          {draft.kind === 'one_off_bill' || draft.kind === 'expected_income' ? (
            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                Due Date {draft.kind === 'one_off_bill' ? '(required)' : '(optional)'}
              </span>
              <input
                type="date"
                value={draft.dueDate}
                onChange={(e) => setDraft((prev) => ({ ...prev, dueDate: e.target.value }))}
                className="w-full px-3 py-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs text-[var(--text-primary)]"
              />
              {formErrors.dueDate && (
                <span className="text-[11px] text-[var(--expense-fg)]">{formErrors.dueDate}</span>
              )}
            </label>
          ) : (
            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                Day of Month (1–31)
              </span>
              <input
                type="number"
                min={1}
                max={31}
                placeholder="e.g. 1"
                value={draft.dueDayOfMonth}
                onChange={(e) => setDraft((prev) => ({ ...prev, dueDayOfMonth: e.target.value }))}
                className="w-full px-3 py-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs text-[var(--text-primary)]"
              />
              {formErrors.dueDayOfMonth && (
                <span className="text-[11px] text-[var(--expense-fg)]">{formErrors.dueDayOfMonth}</span>
              )}
            </label>
          )}

          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-[var(--text-secondary)]">
              Merchant Hint (for auto-matching)
            </span>
            <input
              type="text"
              placeholder="e.g. bescom, landlord"
              value={draft.merchantHint}
              onChange={(e) => setDraft((prev) => ({ ...prev, merchantHint: e.target.value }))}
              className="w-full px-3 py-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs text-[var(--text-primary)]"
            />
          </label>

          <div className="sm:col-span-3 flex justify-end">
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 rounded-lg bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)] text-xs font-semibold cursor-pointer disabled:opacity-60"
            >
              {submitting ? 'Saving…' : 'Add Commitment'}
            </button>
          </div>
        </form>

        {commitments.length > 0 && (
          <div className="divide-y divide-[var(--border-hairline)] border-t border-[var(--border-hairline)] pt-2">
            {commitments.map((item) => (
              <div key={item.id} className="py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-[var(--text-primary)]">{item.label}</span>
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--bg-surface-subtle)] text-[var(--text-secondary)]">
                      {KIND_LABELS[item.kind]}
                    </span>
                    {!item.is_active && (
                      <span className="text-[10px] font-mono text-[var(--text-muted)]">(Paused)</span>
                    )}
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)] mt-0.5">
                    {item.cadence}
                    {item.due_date ? ` • Due ${formatDateHuman(item.due_date)}` : ''}
                    {item.due_day_of_month ? ` • Day ${item.due_day_of_month}` : ''}
                    {item.merchant_hint ? ` • Hint: ${item.merchant_hint}` : ''}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <span className="font-mono font-semibold text-[var(--text-primary)]">
                    {formatPaiseToINR(Number(item.amount_paise))}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleToggleCommitment(item)}
                    className="px-2 py-1 rounded border border-[var(--border-subtle)] text-[11px] text-[var(--text-secondary)] cursor-pointer"
                  >
                    {item.is_active ? 'Pause' : 'Resume'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteCommitment(item.id)}
                    className="px-2 py-1 rounded border border-[var(--expense-border)] text-[11px] text-[var(--expense-fg)] cursor-pointer"
                  >
                    Delete
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Embedded Rolling Spending Forecast Panel */}
      <SpendingForecastPanel asOfDate={asOfDate} />
    </div>
  );
}
