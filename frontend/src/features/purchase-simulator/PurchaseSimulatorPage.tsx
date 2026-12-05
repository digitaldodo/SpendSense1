'use client';

import React, { useEffect, useState } from 'react';
import { StatusBanner } from '@/components/ui/StatusBanner';
import { useOptionalAuth } from '@/features/auth/AuthContext';
import type { GoalWithProgressDTO } from '@/features/goal-planner/types';
import {
  fetchGoals,
  PlanningApiError,
  simulatePurchase,
} from '@/lib/api-client';
import { sanitizeUserFacingError } from '@/lib/error-utils';
import { PurchaseSimulationForm } from './PurchaseSimulationForm';
import { PurchaseSimulationResults } from './PurchaseSimulationResults';
import { SimulationUnavailableState } from './SimulationUnavailableState';
import {
  createInitialSimulationDraft,
  validateAndBuildPurchaseSimulatePayload,
  type PurchaseSimulationDraft,
} from './purchase-simulator-helpers';
import type {
  PurchaseSimulateRequest,
  PurchaseSimulateResponseDTO,
  PurchaseSimulateUnavailableReason,
} from './types';

interface PurchaseSimulatorPageProps {
  enableGoalPlanner?: boolean;
  onBackToDashboard?: () => void;
  onOpenGoalPlanner?: () => void;
}

interface SimulationContextSnapshot {
  result: PurchaseSimulateResponseDTO;
  request: PurchaseSimulateRequest;
  usedManualBaseline: boolean;
}

function SimulationSkeleton() {
  return (
    <div
      aria-busy="true"
      aria-label="Evaluating purchase simulation"
      className="p-5 bg-[var(--bg-surface)] border border-[var(--border-hairline)] rounded-xl space-y-4"
    >
      <div className="h-5 w-48 bg-[var(--bg-surface-subtle)] rounded-xs" />
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {[0, 1, 2].map((idx) => (
          <div
            key={idx}
            className="p-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-subtle)]/50 space-y-2"
          >
            <div className="h-3 w-20 bg-[var(--bg-surface-subtle)] rounded-xs" />
            <div className="h-4 w-24 bg-[var(--bg-surface-subtle)] rounded-xs" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function PurchaseSimulatorPage({
  enableGoalPlanner = false,
  onBackToDashboard,
  onOpenGoalPlanner,
}: PurchaseSimulatorPageProps) {
  const auth = useOptionalAuth();

  const [draft, setDraft] = useState<PurchaseSimulationDraft>(() =>
    createInitialSimulationDraft(),
  );
  const [availableGoals, setAvailableGoals] = useState<GoalWithProgressDTO[]>([]);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [unavailableState, setUnavailableState] = useState<{
    reason: PurchaseSimulateUnavailableReason;
    message?: string;
  } | null>(null);
  const [simulation, setSimulation] = useState<SimulationContextSnapshot | null>(
    null,
  );

  // Only fetch goals for optional impact selection when Goal Planner feature flag is active
  useEffect(() => {
    if (!enableGoalPlanner) return;
    let isMounted = true;

    void fetchGoals(
      { include_deleted: false },
      { onSessionExpired: auth?.notifySessionExpired },
    )
      .then((res) => {
        if (!isMounted) return;
        setAvailableGoals(res.goals);
      })
      .catch(() => {
        // Optional goal selector degrades cleanly to empty without blocking simulator
      });

    return () => {
      isMounted = false;
    };
  }, [enableGoalPlanner, auth?.notifySessionExpired]);

  const executeSimulation = async (sourceDraft: PurchaseSimulationDraft) => {
    if (isSubmitting) return;

    const validation = validateAndBuildPurchaseSimulatePayload(sourceDraft);
    if (!validation.ok) {
      setValidationError(validation.error);
      return;
    }

    setValidationError(null);
    setRequestError(null);
    setUnavailableState(null);
    setIsSubmitting(true);

    try {
      const response = await simulatePurchase(validation.payload, {
        onSessionExpired: auth?.notifySessionExpired,
      });
      setSimulation({
        result: response.value,
        request: validation.payload,
        usedManualBaseline: Boolean(validation.payload.manualBaseline),
      });
    } catch (err: unknown) {
      if (
        err instanceof PlanningApiError &&
        err.statusCode === 422 &&
        (err.reason === 'cash_flow_baseline_unavailable' ||
          err.reason === 'emi_module_unavailable')
      ) {
        setSimulation(null);
        setUnavailableState({
          reason: err.reason,
          message: err.message,
        });
      } else {
        setRequestError(
          sanitizeUserFacingError(
            err,
            'Could not evaluate purchase simulation. Your inputs are preserved — please retry.',
          ),
        );
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void executeSimulation(draft);
  };

  const handleReset = () => {
    setDraft(createInitialSimulationDraft());
    setValidationError(null);
    setRequestError(null);
    setUnavailableState(null);
    setSimulation(null);
  };

  return (
    <div className="space-y-5 sm:space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-1 min-w-0">
          {onBackToDashboard && (
            <button
              type="button"
              onClick={onBackToDashboard}
              className="text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer transition-colors mb-1"
            >
              &larr; Back to Dashboard
            </button>
          )}
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[var(--text-primary)]">
            Purchase Simulator
          </h1>
          <p className="text-xs sm:text-sm text-[var(--text-muted)]">
            Evaluate how a planned Cash or EMI purchase affects liquidity, emergency reserves, and savings goals.
          </p>
        </div>

        {enableGoalPlanner && onOpenGoalPlanner && (
          <button
            type="button"
            onClick={onOpenGoalPlanner}
            className="px-3.5 py-2 text-xs font-medium rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-subtle)] transition-colors cursor-pointer shrink-0"
          >
            View Financial Goals &rarr;
          </button>
        )}
      </div>

      {/* Main Responsive Split Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-5">
          <PurchaseSimulationForm
            draft={draft}
            availableGoals={availableGoals}
            isGoalSelectorEnabled={enableGoalPlanner}
            isSubmitting={isSubmitting}
            validationError={validationError}
            onChange={setDraft}
            onSubmit={handleSubmit}
            onReset={handleReset}
          />
        </div>

        <div className="lg:col-span-7 space-y-4">
          {isSubmitting ? (
            <SimulationSkeleton />
          ) : unavailableState ? (
            <SimulationUnavailableState
              reason={unavailableState.reason}
              backendMessage={unavailableState.message}
              onRetry={() => void executeSimulation(draft)}
              onEnableManualBaseline={() => {
                setUnavailableState(null);
                setDraft((prev) => ({ ...prev, useManualBaseline: true }));
              }}
              onSwitchToCash={() => {
                const nextDraft: PurchaseSimulationDraft = {
                  ...draft,
                  paymentMode: 'cash',
                };
                setDraft(nextDraft);
                setUnavailableState(null);
                void executeSimulation(nextDraft);
              }}
            />
          ) : requestError ? (
            <StatusBanner
              variant="error"
              title="Simulation request failed"
              action={{
                label: 'Retry',
                onClick: () => void executeSimulation(draft),
              }}
            >
              {requestError}
            </StatusBanner>
          ) : simulation ? (
            <PurchaseSimulationResults
              result={simulation.result}
              submittedPurchaseAmountPaise={simulation.request.purchaseAmountPaise}
              submittedAnnualInterestRateBps={
                simulation.request.annualInterestRateBps
              }
              submittedTenureMonths={simulation.request.tenureMonths}
              usedManualBaseline={simulation.usedManualBaseline}
            />
          ) : (
            <section
              aria-label="Simulation initial instructions"
              className="p-6 sm:p-8 bg-[var(--bg-surface)] border border-[var(--border-hairline)] rounded-xl text-center space-y-2.5"
            >
              <h2 className="text-sm sm:text-base font-semibold text-[var(--text-primary)]">
                Ready to run a counterfactual check
              </h2>
              <p className="text-xs text-[var(--text-muted)] max-w-md mx-auto leading-relaxed">
                Enter purchase details and choose Cash or EMI mode to inspect authoritative liquidity, reserve, and priority-waterfall goal impact. Simulation results are never saved as transactions.
              </p>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
