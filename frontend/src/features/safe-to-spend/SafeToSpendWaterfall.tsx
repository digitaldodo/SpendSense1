'use client';

import React from 'react';
import { formatDateHuman, formatPaiseToINR } from '@/lib/format';
import type { SafeToSpendResponse } from './types';

function formatSignedPaise(paiseStr: string | undefined, sign: '+' | '-' | '' = ''): string {
  const raw = Number(paiseStr ?? 0);
  if (!Number.isFinite(raw)) return '₹0.00';
  if (raw === 0) return '₹0.00';
  const formatted = formatPaiseToINR(Math.abs(raw));
  if (raw < 0) return `-${formatted}`;
  return `${sign}${formatted}`;
}

export interface SafeToSpendWaterfallProps {
  data: SafeToSpendResponse;
  isSimulated?: boolean;
}

export function SafeToSpendWaterfall({ data, isSimulated = false }: SafeToSpendWaterfallProps) {
  const safePaise = Number(data.safeToSpendPaise ?? 0);
  const isDeficit = safePaise < 0;
  const isZero = safePaise === 0;

  const steps: Array<{
    key: string;
    label: string;
    detail: string;
    amountStr: string | undefined;
    sign: '+' | '-' | '';
    tone: 'positive' | 'negative' | 'neutral';
  }> = [
    {
      key: 'available',
      label: 'Available Cash & Digital Balance',
      detail: 'Consolidated starting + live ledger Cash/Online/UPI funds',
      amountStr: data.availableBalancePaise,
      sign: '',
      tone: 'positive',
    },
    {
      key: 'income',
      label: 'Expected Remaining Income',
      detail: 'Scheduled inflows due before next pay cycle (excluding already credited)',
      amountStr: data.expectedIncomePaise,
      sign: '+',
      tone: 'positive',
    },
    {
      key: 'bills',
      label: 'Unpaid Bills & Recurring Commitments',
      detail: 'Due before cycle end and not yet matched in ledger',
      amountStr: data.unpaidBillsPaise,
      sign: '-',
      tone: 'negative',
    },
    {
      key: 'essentials',
      label: 'Remaining Essential Spend Forecast',
      detail:
        data.essentialForecastLowerPaise && data.essentialForecastUpperPaise && Number(data.remainingEssentialForecastPaise ?? 0) > 0
          ? `Range: ${formatPaiseToINR(Number(data.essentialForecastLowerPaise))} – ${formatPaiseToINR(Number(data.essentialForecastUpperPaise))}`
          : 'Rolling median variable essentials until next income',
      amountStr: data.remainingEssentialForecastPaise,
      sign: '-',
      tone: 'negative',
    },
    {
      key: 'emis',
      label: 'Active Unpaid EMIs',
      detail: 'Monthly loan obligations not yet debited in current cycle',
      amountStr: data.activeEmisPaise,
      sign: '-',
      tone: 'negative',
    },
    {
      key: 'goals',
      label: 'Remaining Goal Savings Allocations',
      detail: 'Monthly goal targets minus already-recorded cycle contributions',
      amountStr: data.scheduledGoalSavingsPaise,
      sign: '-',
      tone: 'negative',
    },
    {
      key: 'buffer',
      label: 'Protected Cash Buffer',
      detail: 'Minimum reserve held back from discretionary spending',
      amountStr: data.cashBufferPaise,
      sign: '-',
      tone: 'neutral',
    },
  ];

  const excluded = data.excludedAlreadyPaid ?? [];
  const assumptions = data.assumptions ?? [];

  return (
    <div className="space-y-5">
      {/* Hero Summary Card */}
      <div
        className={`p-6 rounded-xl border space-y-3 ${
          isDeficit
            ? 'bg-[var(--expense-bg)] border-[var(--expense-border)]'
            : 'bg-[var(--bg-surface)] border-[var(--border-hairline)]'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-mono uppercase tracking-wider font-semibold px-2 py-0.5 rounded-md bg-[var(--bg-surface-subtle)] border border-[var(--border-subtle)] text-[var(--text-secondary)]">
              Cycle: {data.cycleStart ? formatDateHuman(data.cycleStart) : '—'} → {data.nextIncomeDate ? formatDateHuman(data.nextIncomeDate) : '—'}
            </span>
            {isSimulated && (
              <span className="text-[11px] font-mono uppercase tracking-wider font-semibold px-2 py-0.5 rounded-md bg-amber-500/10 border border-amber-500/20 text-amber-700 dark:text-amber-400">
                What-If Simulation
              </span>
            )}
          </div>
          <span className="text-xs font-mono text-[var(--text-muted)]">
            {data.daysRemaining ?? 0} day(s) remaining
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
          <div>
            <div className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
              {isDeficit ? 'Projected Cash-Flow Deficit' : 'Safe to Spend Headroom'}
            </div>
            <div
              className={`text-3xl font-bold font-mono tabular-nums mt-1 ${
                isDeficit
                  ? 'text-[var(--expense-fg)]'
                  : isZero
                    ? 'text-[var(--text-secondary)]'
                    : 'text-[var(--income-fg)]'
              }`}
            >
              {formatSignedPaise(data.safeToSpendPaise)}
            </div>
          </div>

          <div>
            <div className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
              Daily Discretionary Allowance
            </div>
            <div className="text-2xl font-bold font-mono tabular-nums text-[var(--text-primary)] mt-1">
              {formatPaiseToINR(Number(data.dailyAllowancePaise ?? 0))}
              <span className="text-xs font-normal text-[var(--text-muted)]"> / day</span>
            </div>
          </div>
        </div>

        {data.explanation?.summary && (
          <p className="text-xs text-[var(--text-secondary)] pt-1 border-t border-[var(--border-hairline)]">
            {data.explanation.summary}
          </p>
        )}
      </div>

      {/* Deterministic Step-by-Step Waterfall */}
      <section
        aria-label="Safe-to-Spend Waterfall Breakdown"
        className="p-5 bg-[var(--bg-surface)] border border-[var(--border-hairline)] rounded-xl space-y-3"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">
            Cash-Flow Waterfall Breakdown
          </h2>
          <span className="text-[11px] font-mono text-[var(--text-muted)]">
            Exact Integer-Paise Math
          </span>
        </div>

        <div className="divide-y divide-[var(--border-hairline)]">
          {steps.map((step) => {
            const val = Number(step.amountStr ?? 0);
            const display =
              val === 0
                ? '₹0.00'
                : step.sign === '-'
                  ? `-${formatPaiseToINR(val)}`
                  : step.sign === '+'
                    ? `+${formatPaiseToINR(val)}`
                    : formatPaiseToINR(val);

            return (
              <div key={step.key} className="py-2.5 flex items-start justify-between gap-4">
                <div>
                  <div className="text-xs font-semibold text-[var(--text-primary)]">{step.label}</div>
                  <div className="text-[11px] text-[var(--text-muted)] mt-0.5">{step.detail}</div>
                </div>
                <div
                  className={`text-xs font-mono font-semibold tabular-nums shrink-0 ${
                    val === 0
                      ? 'text-[var(--text-muted)]'
                      : step.tone === 'positive'
                        ? 'text-[var(--income-fg)]'
                        : step.tone === 'negative'
                          ? 'text-[var(--expense-fg)]'
                          : 'text-[var(--text-primary)]'
                  }`}
                >
                  {display}
                </div>
              </div>
            );
          })}

          <div className="pt-3 flex items-center justify-between gap-4 font-semibold">
            <span className="text-sm text-[var(--text-primary)]">Net Safe-to-Spend</span>
            <span
              className={`text-sm font-mono tabular-nums ${
                isDeficit ? 'text-[var(--expense-fg)]' : 'text-[var(--income-fg)]'
              }`}
            >
              {formatSignedPaise(data.safeToSpendPaise)}
            </span>
          </div>
        </div>
      </section>

      {/* Double-Counting Protection Audit */}
      <section
        aria-label="Double-Counting Protection Audit"
        className="p-5 bg-[var(--bg-surface)] border border-[var(--border-hairline)] rounded-xl space-y-2.5"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">
            Already-Settled Items Excluded (No Double-Counting)
          </h2>
          <span className="text-[11px] font-mono text-[var(--text-muted)]">
            {excluded.length} item(s)
          </span>
        </div>

        {excluded.length === 0 ? (
          <p className="text-xs text-[var(--text-muted)]">
            No bills, expected income, EMIs, or goal transfers matched ledger entries in this active cycle yet.
          </p>
        ) : (
          <ul className="space-y-2">
            {excluded.map((item) => (
              <li
                key={`${item.kind}-${item.commitmentId}`}
                className="p-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] flex items-center justify-between gap-3 text-xs"
              >
                <div>
                  <div className="font-semibold text-[var(--text-primary)]">{item.label}</div>
                  <div className="text-[11px] text-[var(--text-muted)] mt-0.5">{item.reason}</div>
                </div>
                <span className="font-mono font-semibold text-[var(--text-secondary)] shrink-0">
                  {formatPaiseToINR(Number(item.amountPaise))}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Assumptions & Evidence */}
      {assumptions.length > 0 && (
        <section
          aria-label="Calculation Assumptions"
          className="p-5 bg-[var(--bg-surface-subtle)] border border-[var(--border-hairline)] rounded-xl space-y-2"
        >
          <h2 className="text-xs font-semibold uppercase tracking-wide text-[var(--text-primary)]">
            Transparent Assumptions &amp; Guards
          </h2>
          <ul className="space-y-1 text-xs text-[var(--text-secondary)]">
            {assumptions.map((line, i) => (
              <li key={i}>• {line}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
