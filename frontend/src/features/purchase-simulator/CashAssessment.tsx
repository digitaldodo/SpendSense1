'use client';

import React from 'react';
import { Badge, type BadgeVariant } from '@/components/ui/Badge';
import { StatusBanner } from '@/components/ui/StatusBanner';
import { formatPaiseStringToINR } from '@/features/goal-planner/goal-planner-helpers';
import type {
  CashAccumulationFeasibilityDTO,
  LiquidityAssessment,
  LiquidityImpactDTO,
} from './types';

interface CashAssessmentProps {
  purchaseAmountPaise?: string;
  liquidityImpact: LiquidityImpactDTO;
  cashFeasibility: CashAccumulationFeasibilityDTO | null;
}

const LIQUIDITY_BADGE: Record<
  LiquidityAssessment,
  { label: string; variant: BadgeVariant }
> = {
  comfortable: { label: 'Comfortable Reserve', variant: 'income' },
  buffer_breached: { label: 'Reserve Breached', variant: 'warning' },
  insufficient_cash: { label: 'Insufficient Cash', variant: 'error' },
};

export function CashAssessment({
  purchaseAmountPaise,
  liquidityImpact,
  cashFeasibility,
}: CashAssessmentProps) {
  const badge = LIQUIDITY_BADGE[liquidityImpact.assessment];

  return (
    <div className="space-y-4">
      {/* Liquidity & Reserve Impact Card */}
      <section
        aria-label="Cash liquidity and reserve impact"
        className="p-4 sm:p-5 bg-[var(--bg-surface)] border border-[var(--border-hairline)] rounded-xl space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-[var(--text-primary)]">
              Cash &amp; Emergency Reserve Impact
            </h3>
            <p className="text-xs text-[var(--text-muted)]">
              Immediate liquidity and buffer status reported by the backend engine.
            </p>
          </div>
          <Badge variant={badge.variant} size="xs" dot>
            {badge.label}
          </Badge>
        </div>

        {liquidityImpact.insufficientLiquidity && (
          <StatusBanner variant="error" title="Insufficient available liquidity">
            This purchase exceeds your current available liquidity; continuing without additional savings creates a cash deficit of{' '}
            <strong className="font-mono tabular-nums">
              {formatPaiseStringToINR(
                liquidityImpact.postPurchaseAvailablePaise.startsWith('-')
                  ? liquidityImpact.postPurchaseAvailablePaise.slice(1)
                  : liquidityImpact.postPurchaseAvailablePaise,
              )}
            </strong>
            .
          </StatusBanner>
        )}

        {!liquidityImpact.insufficientLiquidity && liquidityImpact.bufferBreached && (
          <StatusBanner variant="warning" title="Emergency reserve breached">
            Liquid cash drops below your emergency reserve target by{' '}
            <strong className="font-mono tabular-nums">
              {formatPaiseStringToINR(liquidityImpact.reserveDeficitPaise)}
            </strong>
            .
          </StatusBanner>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {purchaseAmountPaise && (
            <div className="p-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] space-y-1 min-w-0">
              <span className="block text-[10px] uppercase tracking-wider font-semibold text-[var(--text-muted)]">
                Purchase Amount
              </span>
              <span className="block text-sm font-bold font-mono tabular-nums text-[var(--text-primary)] truncate">
                {formatPaiseStringToINR(purchaseAmountPaise)}
              </span>
            </div>
          )}

          <div className="p-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] space-y-1 min-w-0">
            <span className="block text-[10px] uppercase tracking-wider font-semibold text-[var(--text-muted)]">
              Available Liquidity
            </span>
            <span className="block text-sm font-bold font-mono tabular-nums text-[var(--text-primary)] truncate">
              {formatPaiseStringToINR(liquidityImpact.availableLiquidityPaise)}
            </span>
          </div>

          <div className="p-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] space-y-1 min-w-0">
            <span className="block text-[10px] uppercase tracking-wider font-semibold text-[var(--text-muted)]">
              Post-Purchase Liquidity
            </span>
            <span
              className={`block text-sm font-bold font-mono tabular-nums truncate ${
                liquidityImpact.insufficientLiquidity
                  ? 'text-[var(--expense-fg)]'
                  : 'text-[var(--text-primary)]'
              }`}
            >
              {formatPaiseStringToINR(liquidityImpact.postPurchaseAvailablePaise)}
            </span>
          </div>

          <div className="p-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] space-y-1 min-w-0">
            <span className="block text-[10px] uppercase tracking-wider font-semibold text-[var(--text-muted)]">
              Emergency Reserve
            </span>
            <span className="block text-sm font-bold font-mono tabular-nums text-[var(--text-primary)] truncate">
              {formatPaiseStringToINR(liquidityImpact.emergencyReservePaise)}
            </span>
          </div>
        </div>
      </section>

      {/* Cash Accumulation Feasibility Card */}
      {cashFeasibility && (
        <section
          aria-label="Cash accumulation feasibility"
          className="p-4 sm:p-5 bg-[var(--bg-surface)] border border-[var(--border-hairline)] rounded-xl space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-[var(--text-primary)]">
                Cash Accumulation Feasibility
              </h3>
              <p className="text-xs text-[var(--text-muted)]">
                Horizon: {cashFeasibility.monthsUntilPurchase}{' '}
                {cashFeasibility.monthsUntilPurchase === 1 ? 'month' : 'months'} until proposed purchase date
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge
                variant={cashFeasibility.feasible ? 'success' : 'error'}
                size="xs"
                dot
              >
                {cashFeasibility.feasible ? 'Feasible' : 'Not Feasible'}
              </Badge>
              <Badge
                variant={
                  cashFeasibility.preservesEmergencyReserve ? 'connected' : 'warning'
                }
                size="xs"
              >
                {cashFeasibility.preservesEmergencyReserve
                  ? 'Preserves Reserve'
                  : 'Touches Reserve'}
              </Badge>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
            <div className="p-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] space-y-1">
              <span className="block text-[10px] uppercase tracking-wider font-semibold text-[var(--text-muted)]">
                Free Cash Above Reserve
              </span>
              <span className="block text-sm font-bold font-mono tabular-nums text-[var(--text-primary)]">
                {formatPaiseStringToINR(cashFeasibility.freeCashAboveReservePaise)}
              </span>
            </div>

            <div className="p-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] space-y-1">
              <span className="block text-[10px] uppercase tracking-wider font-semibold text-[var(--text-muted)]">
                Required Monthly Savings
              </span>
              <span className="block text-sm font-bold font-mono tabular-nums text-[var(--text-primary)]">
                {formatPaiseStringToINR(cashFeasibility.requiredMonthlyAccumulationPaise)}/mo
              </span>
            </div>

            <div className="p-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] space-y-1">
              <span className="block text-[10px] uppercase tracking-wider font-semibold text-[var(--text-muted)]">
                Available Monthly Savings
              </span>
              <span className="block text-sm font-bold font-mono tabular-nums text-[var(--text-primary)]">
                {formatPaiseStringToINR(cashFeasibility.availableMonthlySavingsPaise)}/mo
              </span>
            </div>

            <div className="p-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] space-y-1">
              <span className="block text-[10px] uppercase tracking-wider font-semibold text-[var(--text-muted)]">
                Max Reserve-Safe Capacity
              </span>
              <span className="block text-sm font-bold font-mono tabular-nums text-[var(--text-primary)]">
                {formatPaiseStringToINR(
                  cashFeasibility.maxFundableWithoutReserveBreachPaise,
                )}
              </span>
            </div>

            <div className="p-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] space-y-1">
              <span className="block text-[10px] uppercase tracking-wider font-semibold text-[var(--text-muted)]">
                Monthly Savings Gap
              </span>
              <span
                className={`block text-sm font-bold font-mono tabular-nums ${
                  BigInt(cashFeasibility.monthlyAccumulationShortfallPaise) > 0n
                    ? 'text-[var(--expense-fg)]'
                    : 'text-[var(--income-fg)]'
                }`}
              >
                {formatPaiseStringToINR(
                  cashFeasibility.monthlyAccumulationShortfallPaise,
                )}
                /mo
              </span>
            </div>

            <div className="p-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] space-y-1">
              <span className="block text-[10px] uppercase tracking-wider font-semibold text-[var(--text-muted)]">
                Total Reserve-Safe Gap
              </span>
              <span
                className={`block text-sm font-bold font-mono tabular-nums ${
                  BigInt(cashFeasibility.totalAccumulationShortfallPaise) > 0n
                    ? 'text-[var(--expense-fg)]'
                    : 'text-[var(--income-fg)]'
                }`}
              >
                {formatPaiseStringToINR(
                  cashFeasibility.totalAccumulationShortfallPaise,
                )}
              </span>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
