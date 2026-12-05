'use client';

import React from 'react';
import { Badge } from '@/components/ui/Badge';
import { StatusBanner } from '@/components/ui/StatusBanner';
import { GoalPriorityBadge } from '@/features/goal-planner/GoalBadges';
import { formatPaiseStringToINR } from '@/features/goal-planner/goal-planner-helpers';
import { formatDateHuman } from '@/lib/format';
import { CashAssessment } from './CashAssessment';
import { EMIAssessment } from './EMIAssessment';
import type { PurchaseSimulateResponseDTO } from './types';

interface PurchaseSimulationResultsProps {
  result: PurchaseSimulateResponseDTO;
  submittedPurchaseAmountPaise?: string;
  submittedAnnualInterestRateBps?: number;
  submittedTenureMonths?: number;
  usedManualBaseline: boolean;
}

export function PurchaseSimulationResults({
  result,
  submittedPurchaseAmountPaise,
  submittedAnnualInterestRateBps,
  submittedTenureMonths,
  usedManualBaseline,
}: PurchaseSimulationResultsProps) {
  return (
    <div className="space-y-4">
      {/* Authoritative Scenario Summary */}
      <section
        aria-label="Simulation summary"
        className="p-4 sm:p-5 bg-[var(--bg-surface)] border border-[var(--border-hairline)] rounded-xl space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-sm sm:text-base font-bold text-[var(--text-primary)] truncate">
              {result.purchaseName}
            </h2>
            <p className="text-xs text-[var(--text-muted)]">
              Mode:{' '}
              <span className="font-semibold text-[var(--text-primary)]">
                {result.paymentMode === 'emi' ? 'EMI Loan' : 'Cash Outflow'}
              </span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <Badge variant={usedManualBaseline ? 'online' : 'connected'} size="xs">
              {usedManualBaseline ? 'Manual Baseline' : 'Live Baseline'}
            </Badge>
            <Badge variant="neutral" size="xs">
              Simulation Only
            </Badge>
          </div>
        </div>

        <StatusBanner variant="info" title="Counterfactual Simulation Only">
          {result.explanation.summary} No transaction, liability, or goal deduction was recorded.
        </StatusBanner>
      </section>

      {/* Cash or Authoritative Module C EMI Assessment */}
      {result.paymentMode === 'cash' ? (
        <CashAssessment
          purchaseAmountPaise={submittedPurchaseAmountPaise}
          liquidityImpact={result.liquidityImpact}
          cashFeasibility={result.cashFeasibility}
        />
      ) : result.emiImpact ? (
        <EMIAssessment
          emiImpact={result.emiImpact}
          liquidityImpact={result.liquidityImpact}
          annualInterestRateBps={submittedAnnualInterestRateBps}
          tenureMonths={submittedTenureMonths}
        />
      ) : null}

      {/* Priority-Waterfall Goal Impact */}
      <section
        aria-label="Goal impact projection"
        className="p-4 sm:p-5 bg-[var(--bg-surface)] border border-[var(--border-hairline)] rounded-xl space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-[var(--text-primary)]">
              Impact on Target Financial Goals
            </h3>
            <p className="text-xs text-[var(--text-muted)]">
              Priority-waterfall timeline comparison under this simulation.
            </p>
          </div>
          <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
            {result.goalImpacts.length}{' '}
            {result.goalImpacts.length === 1 ? 'goal' : 'goals'}
          </span>
        </div>

        {result.goalImpacts.length === 0 ? (
          <p className="text-xs text-[var(--text-muted)] py-2">
            No target goals were selected for this simulation.
          </p>
        ) : (
          <div className="space-y-2.5">
            {result.goalImpacts.map((impact) => (
              <div
                key={impact.goalId}
                className="p-3.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className="text-xs sm:text-sm font-semibold text-[var(--text-primary)] truncate">
                      {impact.goalName}
                    </span>
                    <GoalPriorityBadge tier={impact.priorityTier} />
                  </div>
                  {impact.delayMonths === null ? (
                    <Badge variant="neutral" size="xs">
                      Paused / Unprojected
                    </Badge>
                  ) : impact.delayMonths === 0 ? (
                    <Badge variant="income" size="xs">
                      No Delay
                    </Badge>
                  ) : (
                    <Badge variant="warning" size="xs">
                      +{impact.delayMonths} mo delay
                    </Badge>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] font-mono tabular-nums text-[var(--text-secondary)]">
                  <div>
                    <span className="block text-[10px] font-sans uppercase text-[var(--text-muted)]">
                      Monthly Funding
                    </span>
                    <span>
                      {formatPaiseStringToINR(impact.baselineMonthlyContributionPaise)} &rarr;{' '}
                      <strong className="text-[var(--text-primary)]">
                        {formatPaiseStringToINR(impact.adjustedMonthlyContributionPaise)}
                      </strong>
                    </span>
                  </div>
                  <div>
                    <span className="block text-[10px] font-sans uppercase text-[var(--text-muted)]">
                      Total Diverted
                    </span>
                    <strong className="text-[var(--text-primary)]">
                      {formatPaiseStringToINR(impact.contributionDivertedPaise)}
                    </strong>
                  </div>
                  <div>
                    <span className="block text-[10px] font-sans uppercase text-[var(--text-muted)]">
                      Completion Date
                    </span>
                    <span>
                      {impact.baselineCompletionDate
                        ? formatDateHuman(impact.baselineCompletionDate)
                        : '—'}{' '}
                      &rarr;{' '}
                      <strong className="text-[var(--text-primary)]">
                        {impact.projectedCompletionDate
                          ? formatDateHuman(impact.projectedCompletionDate)
                          : '—'}
                      </strong>
                    </span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Authoritative Assumptions & Evidence */}
      {(result.assumptions.length > 0 || result.explanation.evidence.length > 0) && (
        <section
          aria-label="Assumptions and evidence"
          className="p-4 sm:p-5 bg-[var(--bg-surface-subtle)]/60 border border-[var(--border-hairline)] rounded-xl space-y-3"
        >
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
            Assumptions &amp; Calculation Evidence
          </h3>

          {result.explanation.evidence.length > 0 && (
            <ul className="space-y-1 text-xs text-[var(--text-secondary)] list-disc pl-4">
              {result.explanation.evidence.map((item, idx) => (
                <li key={idx}>{item}</li>
              ))}
            </ul>
          )}

          {result.assumptions.length > 0 && (
            <div className="pt-2 border-t border-[var(--border-hairline)] space-y-1">
              <span className="block text-[10px] font-mono uppercase tracking-wider text-[var(--text-muted)]">
                Model Assumptions
              </span>
              <ul className="space-y-1 text-[11px] text-[var(--text-muted)] list-disc pl-4">
                {result.assumptions.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
