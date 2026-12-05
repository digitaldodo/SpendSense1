import { getTodayIST } from '@/lib/format';
import {
  parseINRInputToPaiseString,
  parsePercentToBasisPoints,
} from '@/features/goal-planner/money-input';
import type {
  ManualCashFlowBaselineInput,
  PaymentMode,
  PurchaseSimulateRequest,
} from './types';

export interface ManualBaselineDraft {
  avgMonthlyNetIncomeInr: string;
  essentialMonthlyBaselineInr: string;
  currentAvailableLiquidityInr: string;
  emergencyReserveInr: string;
  existingEmisInr: string;
}

export interface PurchaseSimulationDraft {
  purchaseName: string;
  purchaseAmountInr: string;
  paymentMode: PaymentMode;
  proposedDate: string;
  asOfDate: string;
  targetGoalIds: string[];
  baselineMonthlySavingsInr: string;
  reserveReplenishmentMonths: string;
  downPaymentInr: string;
  annualInterestRatePercent: string;
  tenureMonths: string;
  useManualBaseline: boolean;
  manualBaseline: ManualBaselineDraft;
}

const VALID_ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isValidCalendarDateStr(dateStr: string): boolean {
  if (!VALID_ISO_DATE.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  return (
    utc.getUTCFullYear() === y &&
    utc.getUTCMonth() === m - 1 &&
    utc.getUTCDate() === d
  );
}

export function createInitialManualBaselineDraft(): ManualBaselineDraft {
  return {
    avgMonthlyNetIncomeInr: '',
    essentialMonthlyBaselineInr: '',
    currentAvailableLiquidityInr: '',
    emergencyReserveInr: '',
    existingEmisInr: '',
  };
}

export function createInitialSimulationDraft(): PurchaseSimulationDraft {
  return {
    purchaseName: '',
    purchaseAmountInr: '',
    paymentMode: 'cash',
    proposedDate: getTodayIST(),
    asOfDate: '',
    targetGoalIds: [],
    baselineMonthlySavingsInr: '',
    reserveReplenishmentMonths: '',
    downPaymentInr: '',
    annualInterestRatePercent: '',
    tenureMonths: '',
    useManualBaseline: false,
    manualBaseline: createInitialManualBaselineDraft(),
  };
}

export type SimulationValidationResult =
  | { ok: true; payload: PurchaseSimulateRequest }
  | { ok: false; error: string };

/**
 * Validates purchase simulation fields against backend contracts and converts
 * INR inputs to paise strings (BigInt) and interest rates to integer basis points.
 * Never fabricates manual baseline figures when `useManualBaseline` is false.
 */
export function validateAndBuildPurchaseSimulatePayload(
  draft: PurchaseSimulationDraft,
): SimulationValidationResult {
  const trimmedName = draft.purchaseName.trim();
  if (trimmedName.length === 0 || trimmedName.length > 120) {
    return {
      ok: false,
      error: 'Purchase name must be between 1 and 120 characters.',
    };
  }

  let purchaseAmountPaise: string;
  try {
    purchaseAmountPaise = parseINRInputToPaiseString(draft.purchaseAmountInr, {
      allowZero: false,
    });
  } catch (err: unknown) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? `Purchase amount: ${err.message}`
          : 'Enter a valid positive purchase amount.',
    };
  }

  const trimmedProposedDate = draft.proposedDate.trim();
  if (!isValidCalendarDateStr(trimmedProposedDate)) {
    return {
      ok: false,
      error: 'Please enter a valid proposed purchase date (YYYY-MM-DD).',
    };
  }

  let asOfDate: string | undefined;
  if (draft.asOfDate.trim().length > 0) {
    const trimmedAsOf = draft.asOfDate.trim();
    if (!isValidCalendarDateStr(trimmedAsOf)) {
      return {
        ok: false,
        error: 'Please enter a valid simulation reference date (YYYY-MM-DD).',
      };
    }
    asOfDate = trimmedAsOf;
  }

  if (draft.targetGoalIds.length > 50) {
    return {
      ok: false,
      error: 'You can evaluate at most 50 target goals per simulation.',
    };
  }

  let baselineMonthlySavingsPaise: string | undefined;
  if (draft.baselineMonthlySavingsInr.trim().length > 0) {
    try {
      baselineMonthlySavingsPaise = parseINRInputToPaiseString(
        draft.baselineMonthlySavingsInr,
        { allowZero: true },
      );
    } catch (err: unknown) {
      return {
        ok: false,
        error:
          err instanceof Error
            ? `Monthly savings override: ${err.message}`
            : 'Enter a valid monthly savings override.',
      };
    }
  }

  let reserveReplenishmentMonths: number | undefined;
  if (draft.reserveReplenishmentMonths.trim().length > 0) {
    const rawRep = draft.reserveReplenishmentMonths.trim();
    if (!/^(?:0|[1-9]\d*)$/.test(rawRep)) {
      return {
        ok: false,
        error: 'Reserve replenishment window must be a whole number of months (0–480).',
      };
    }
    const parsedRep = Number(rawRep);
    if (!Number.isInteger(parsedRep) || parsedRep < 0 || parsedRep > 480) {
      return {
        ok: false,
        error: 'Reserve replenishment window must be between 0 and 480 months.',
      };
    }
    reserveReplenishmentMonths = parsedRep;
  }

  let downPaymentPaise: string | undefined;
  let annualInterestRateBps: number | undefined;
  let tenureMonths: number | undefined;

  if (draft.paymentMode === 'emi') {
    if (draft.downPaymentInr.trim().length > 0) {
      try {
        downPaymentPaise = parseINRInputToPaiseString(draft.downPaymentInr, {
          allowZero: true,
        });
      } catch (err: unknown) {
        return {
          ok: false,
          error:
            err instanceof Error
              ? `Down payment: ${err.message}`
              : 'Enter a valid down payment amount.',
        };
      }
    } else {
      downPaymentPaise = '0';
    }

    if (BigInt(downPaymentPaise) >= BigInt(purchaseAmountPaise)) {
      return {
        ok: false,
        error: 'Down payment must be less than purchase amount for EMI simulation.',
      };
    }

    try {
      annualInterestRateBps = parsePercentToBasisPoints(
        draft.annualInterestRatePercent,
      );
    } catch (err: unknown) {
      return {
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : 'Enter a valid annual interest rate between 0% and 50%.',
      };
    }

    const rawTenure = draft.tenureMonths.trim();
    if (!/^[1-9]\d*$/.test(rawTenure)) {
      return {
        ok: false,
        error: 'Loan tenure must be a whole number between 1 and 480 months.',
      };
    }
    const parsedTenure = Number(rawTenure);
    if (!Number.isInteger(parsedTenure) || parsedTenure < 1 || parsedTenure > 480) {
      return {
        ok: false,
        error: 'Loan tenure must be between 1 and 480 months.',
      };
    }
    tenureMonths = parsedTenure;
  }

  let manualBaseline: ManualCashFlowBaselineInput | undefined;
  if (draft.useManualBaseline) {
    try {
      const avgMonthlyNetIncomePaise = parseINRInputToPaiseString(
        draft.manualBaseline.avgMonthlyNetIncomeInr,
        { allowZero: true },
      );
      const essentialMonthlyBaselinePaise = parseINRInputToPaiseString(
        draft.manualBaseline.essentialMonthlyBaselineInr,
        { allowZero: true },
      );
      const currentAvailableLiquidityPaise = parseINRInputToPaiseString(
        draft.manualBaseline.currentAvailableLiquidityInr,
        { allowZero: true },
      );
      const emergencyReservePaise = parseINRInputToPaiseString(
        draft.manualBaseline.emergencyReserveInr,
        { allowZero: true },
      );
      const existingEmisPaise =
        draft.manualBaseline.existingEmisInr.trim().length > 0
          ? parseINRInputToPaiseString(draft.manualBaseline.existingEmisInr, {
              allowZero: true,
            })
          : '0';

      manualBaseline = {
        avgMonthlyNetIncomePaise,
        essentialMonthlyBaselinePaise,
        currentAvailableLiquidityPaise,
        emergencyReservePaise,
        existingEmisPaise,
      };
    } catch (err: unknown) {
      return {
        ok: false,
        error:
          err instanceof Error
            ? `Manual cash-flow baseline: ${err.message}`
            : 'Fill in all required manual cash-flow baseline rupee amounts.',
      };
    }
  }

  return {
    ok: true,
    payload: {
      purchaseName: trimmedName,
      purchaseAmountPaise,
      paymentMode: draft.paymentMode,
      ...(downPaymentPaise !== undefined ? { downPaymentPaise } : {}),
      ...(annualInterestRateBps !== undefined ? { annualInterestRateBps } : {}),
      ...(tenureMonths !== undefined ? { tenureMonths } : {}),
      targetGoalIds: [...draft.targetGoalIds],
      proposedDate: trimmedProposedDate,
      ...(asOfDate !== undefined ? { asOfDate } : {}),
      ...(baselineMonthlySavingsPaise !== undefined
        ? { baselineMonthlySavingsPaise }
        : {}),
      ...(reserveReplenishmentMonths !== undefined
        ? { reserveReplenishmentMonths }
        : {}),
      ...(manualBaseline !== undefined ? { manualBaseline } : {}),
    },
  };
}
