'use client';

import React from 'react';
import { Badge, type BadgeVariant } from '@/components/ui/Badge';
import { StatusBanner } from '@/components/ui/StatusBanner';
import { formatPaiseStringToINR } from '@/features/goal-planner/goal-planner-helpers';
import type {
  EmiImpactDTO,
  EmiSustainability,
  LiquidityImpactDTO,
} from './types';

interface EMIAssessmentProps {
  emiImpact: EmiImpactDTO;
  liquidityImpact: LiquidityImpactDTO;
  annualInterestRateBps?: number;
  tenureMonths?: number;
}

const SUSTAINABILITY_BADGE: Record<
  EmiSustainability,
  { label: string; variant: BadgeVariant }
> = {
  comfortable: { label: 'Comfortable EMI', variant: 'income' },
  stretched: { label: 'Stretched Cash Flow', variant: 'warning' },
  unsustainable: { label: 'Unsustainable EMI', variant: 'error' },
};

function formatBasisPointsPercent(bps: number): string {
  const whole = Math.floor(bps / 100);
  const frac = String(bps % 100).padStart(2, '0');
  return `${whole}.${frac}% p.a.`;
}

export function EMIAssessment({
  emiImpact,
  liquidityImpact,
  annualInterestRateBps,
  tenureMonths,
}: EMIAssessmentProps) {
  const badge = SUSTAINABILITY_BADGE[emiImpact.sustainability];

  return (
    <section
      aria-label="EMI affordability assessment"
      className="p-4 sm:p-5 bg-[var(--bg-surface)] border border-[var(--border-hairline)] rounded-xl space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-[var(--text-primary)]">
            Authoritative Module C EMI Assessment
          </h3>
          <p className="text-xs text-[var(--text-muted)]">
            Repayment, FOIR, and post-EMI cash flow supplied by the backend EMI engine.
          </p>
        </div>
        <Badge variant={badge.variant} size="xs" dot>
          {badge.label}
        </Badge>
      </div>

      {emiImpact.sustainability === 'unsustainable' && (
        <StatusBanner variant="error" title="Monthly obligations look unsustainable">
          Module C classified this EMI as unsustainable relative to your modeled income, essentials, and existing EMIs (FOIR{' '}
          <strong className="font-mono tabular-nums">
            {emiImpact.personalizedFoirPercent}%
          </strong>
          ).
        </StatusBanner>
      )}

      {liquidityImpact.bufferBreached && (
        <StatusBanner variant="warning" title="Down payment breaches emergency reserve">
          Upfront down payment reduces remaining liquidity by{' '}
          <strong className="font-mono tabular-nums">
            {formatPaiseStringToINR(liquidityImpact.reserveDeficitPaise)}
          </strong>{' '}
          below your emergency reserve.
        </StatusBanner>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        <div className="p-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] space-y-1 min-w-0">
          <span className="block text-[10px] uppercase tracking-wider font-semibold text-[var(--text-muted)]">
            Monthly EMI
          </span>
          <span className="block text-sm font-bold font-mono tabular-nums text-[var(--text-primary)] truncate">
            {formatPaiseStringToINR(emiImpact.monthlyEmiPaise)}/mo
          </span>
        </div>

        <div className="p-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] space-y-1 min-w-0">
          <span className="block text-[10px] uppercase tracking-wider font-semibold text-[var(--text-muted)]">
            Loan Principal
          </span>
          <span className="block text-sm font-bold font-mono tabular-nums text-[var(--text-primary)] truncate">
            {formatPaiseStringToINR(emiImpact.proposedPrincipalPaise)}
          </span>
        </div>

        <div className="p-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] space-y-1 min-w-0">
          <span className="block text-[10px] uppercase tracking-wider font-semibold text-[var(--text-muted)]">
            Total Repayment
          </span>
          <span className="block text-sm font-bold font-mono tabular-nums text-[var(--text-primary)] truncate">
            {formatPaiseStringToINR(emiImpact.totalRepaymentPaise)}
          </span>
        </div>

        <div className="p-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] space-y-1 min-w-0">
          <span className="block text-[10px] uppercase tracking-wider font-semibold text-[var(--text-muted)]">
            Total Interest Cost
          </span>
          <span className="block text-sm font-bold font-mono tabular-nums text-[var(--expense-fg)] truncate">
            {formatPaiseStringToINR(emiImpact.totalInterestPaise)}
          </span>
        </div>

        <div className="p-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] space-y-1 min-w-0">
          <span className="block text-[10px] uppercase tracking-wider font-semibold text-[var(--text-muted)]">
            Personalized FOIR
          </span>
          <span className="block text-sm font-bold font-mono tabular-nums text-[var(--text-primary)]">
            {emiImpact.personalizedFoirPercent}%
          </span>
        </div>

        <div className="p-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] space-y-1 min-w-0">
          <span className="block text-[10px] uppercase tracking-wider font-semibold text-[var(--text-muted)]">
            Remaining Monthly Cash
          </span>
          <span
            className={`block text-sm font-bold font-mono tabular-nums truncate ${
              emiImpact.remainingMonthlyCashPaise.startsWith('-')
                ? 'text-[var(--expense-fg)]'
                : 'text-[var(--income-fg)]'
            }`}
          >
            {formatPaiseStringToINR(emiImpact.remainingMonthlyCashPaise)}/mo
          </span>
        </div>

        <div className="p-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] space-y-1 min-w-0">
          <span className="block text-[10px] uppercase tracking-wider font-semibold text-[var(--text-muted)]">
            Liquidity After Down Payment
          </span>
          <span
            className={`block text-sm font-bold font-mono tabular-nums truncate ${
              liquidityImpact.insufficientLiquidity
                ? 'text-[var(--expense-fg)]'
                : 'text-[var(--text-primary)]'
            }`}
          >
            {formatPaiseStringToINR(emiImpact.downPaymentLiquidityPaise)}
          </span>
        </div>

        {annualInterestRateBps !== undefined && (
          <div className="p-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] space-y-1 min-w-0">
            <span className="block text-[10px] uppercase tracking-wider font-semibold text-[var(--text-muted)]">
              Submitted Rate
            </span>
            <span className="block text-sm font-bold font-mono tabular-nums text-[var(--text-primary)]">
              {formatBasisPointsPercent(annualInterestRateBps)}
            </span>
          </div>
        )}

        {tenureMonths !== undefined && (
          <div className="p-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] space-y-1 min-w-0">
            <span className="block text-[10px] uppercase tracking-wider font-semibold text-[var(--text-muted)]">
              Submitted Tenure
            </span>
            <span className="block text-sm font-bold font-mono tabular-nums text-[var(--text-primary)]">
              {tenureMonths} {tenureMonths === 1 ? 'month' : 'months'}
            </span>
          </div>
        )}
      </div>
    </section>
  );
}
