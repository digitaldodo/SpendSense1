import { todayIST } from '@spendsense/financial-modules/goal-planner';
import type { CashFlowBaselineInput, PaymentMode } from '@spendsense/financial-modules/purchase-simulator';
import {
  GoalValidationError,
  UUID_REGEX,
  parsePaiseBigInt,
  validateCalendarDate,
} from '../goal-planner/goal-planner.validation.js';

export class PurchaseValidationError extends GoalValidationError {
  constructor(message: string) {
    super(message);
    this.name = 'PurchaseValidationError';
  }
}

export class DependencyUnavailableError extends Error {
  public readonly statusCode = 422;
  constructor(
    public readonly reason: 'cash_flow_baseline_unavailable' | 'emi_module_unavailable',
    message: string,
  ) {
    super(message);
    this.name = 'DependencyUnavailableError';
  }
}

export interface ValidatedPurchaseSimulateInput {
  purchaseName: string;
  purchaseAmountPaise: bigint;
  paymentMode: PaymentMode;
  downPaymentPaise?: bigint;
  annualInterestRateBasisPoints?: number;
  tenureMonths?: number;
  targetGoalIds: string[];
  proposedDate: string;
  asOfDate: string;
  baselineMonthlySavingsPaise?: bigint;
  reserveReplenishmentMonths?: number;
  manualBaseline?: CashFlowBaselineInput;
}

function validateManualBaseline(raw: unknown): CashFlowBaselineInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new PurchaseValidationError("Field 'manualBaseline' must be a JSON object");
  }
  const obj = raw as Record<string, unknown>;

  const avgMonthlyNetIncomePaise = parsePaiseBigInt(
    obj.avgMonthlyNetIncomePaise,
    'manualBaseline.avgMonthlyNetIncomePaise',
    { allowZero: true },
  );
  const essentialMonthlyBaselinePaise = parsePaiseBigInt(
    obj.essentialMonthlyBaselinePaise,
    'manualBaseline.essentialMonthlyBaselinePaise',
    { allowZero: true },
  );
  const currentAvailableLiquidityPaise = parsePaiseBigInt(
    obj.currentAvailableLiquidityPaise,
    'manualBaseline.currentAvailableLiquidityPaise',
    { allowZero: true },
  );
  const emergencyReservePaise = parsePaiseBigInt(
    obj.emergencyReservePaise,
    'manualBaseline.emergencyReservePaise',
    { allowZero: true },
  );
  const existingEmisPaise =
    obj.existingEmisPaise !== undefined && obj.existingEmisPaise !== null
      ? parsePaiseBigInt(obj.existingEmisPaise, 'manualBaseline.existingEmisPaise', {
          allowZero: true,
        })
      : 0n;

  return {
    avgMonthlyNetIncomePaise,
    essentialMonthlyBaselinePaise,
    currentAvailableLiquidityPaise,
    emergencyReservePaise,
    existingEmisPaise,
    source: 'manual_user_input',
  };
}

export function validatePurchaseSimulateRequest(
  body: unknown,
): ValidatedPurchaseSimulateInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new PurchaseValidationError('Request body must be a valid JSON object');
  }
  const payload = body as Record<string, unknown>;

  if (typeof payload.purchaseName !== 'string') {
    throw new PurchaseValidationError("Field 'purchaseName' is required and must be a string");
  }
  const purchaseName = payload.purchaseName.trim();
  if (purchaseName.length === 0 || purchaseName.length > 120) {
    throw new PurchaseValidationError(
      "Field 'purchaseName' must be between 1 and 120 non-whitespace characters",
    );
  }

  const purchaseAmountPaise = parsePaiseBigInt(
    payload.purchaseAmountPaise,
    'purchaseAmountPaise',
    { allowZero: false },
  );

  if (payload.paymentMode !== 'cash' && payload.paymentMode !== 'emi') {
    throw new PurchaseValidationError("Field 'paymentMode' must be 'cash' or 'emi'");
  }
  const paymentMode: PaymentMode = payload.paymentMode;

  const proposedDate = validateCalendarDate(payload.proposedDate, 'proposedDate');
  const asOfDate =
    payload.asOfDate !== undefined && payload.asOfDate !== null
      ? validateCalendarDate(payload.asOfDate, 'asOfDate')
      : todayIST();

  if (!Array.isArray(payload.targetGoalIds)) {
    throw new PurchaseValidationError("Field 'targetGoalIds' must be an array of goal UUIDs");
  }
  if (payload.targetGoalIds.length > 50) {
    throw new PurchaseValidationError("Field 'targetGoalIds' cannot exceed 50 goals");
  }
  const targetGoalIds: string[] = [];
  const seen = new Set<string>();
  for (const rawId of payload.targetGoalIds) {
    if (typeof rawId !== 'string' || !UUID_REGEX.test(rawId)) {
      throw new PurchaseValidationError(
        `Each entry in 'targetGoalIds' must be a valid UUID. Received: '${String(rawId)}'`,
      );
    }
    const lower = rawId.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      targetGoalIds.push(lower);
    }
  }

  const baselineMonthlySavingsPaise =
    payload.baselineMonthlySavingsPaise !== undefined &&
    payload.baselineMonthlySavingsPaise !== null
      ? parsePaiseBigInt(
          payload.baselineMonthlySavingsPaise,
          'baselineMonthlySavingsPaise',
          { allowZero: true },
        )
      : undefined;

  let reserveReplenishmentMonths: number | undefined;
  if (
    payload.reserveReplenishmentMonths !== undefined &&
    payload.reserveReplenishmentMonths !== null
  ) {
    const r = payload.reserveReplenishmentMonths;
    if (typeof r !== 'number' || !Number.isInteger(r) || r < 0 || r > 480) {
      throw new PurchaseValidationError(
        "Field 'reserveReplenishmentMonths' must be an integer between 0 and 480",
      );
    }
    reserveReplenishmentMonths = r;
  }

  let downPaymentPaise: bigint | undefined;
  let annualInterestRateBasisPoints: number | undefined;
  let tenureMonths: number | undefined;

  if (paymentMode === 'emi') {
    downPaymentPaise =
      payload.downPaymentPaise !== undefined && payload.downPaymentPaise !== null
        ? parsePaiseBigInt(payload.downPaymentPaise, 'downPaymentPaise', { allowZero: true })
        : 0n;

    if (downPaymentPaise >= purchaseAmountPaise) {
      throw new PurchaseValidationError(
        "Field 'downPaymentPaise' must be less than 'purchaseAmountPaise' for EMI simulation",
      );
    }

    const rawRate = payload.annualInterestRateBasisPoints ?? payload.annualInterestRateBps;
    if (
      typeof rawRate !== 'number' ||
      !Number.isInteger(rawRate) ||
      rawRate < 0 ||
      rawRate > 5000
    ) {
      throw new PurchaseValidationError(
        "Field 'annualInterestRateBps' must be an integer between 0 and 5000",
      );
    }
    annualInterestRateBasisPoints = rawRate;

    const rawTenure = payload.tenureMonths;
    if (
      typeof rawTenure !== 'number' ||
      !Number.isInteger(rawTenure) ||
      rawTenure < 1 ||
      rawTenure > 480
    ) {
      throw new PurchaseValidationError(
        "Field 'tenureMonths' must be an integer between 1 and 480",
      );
    }
    tenureMonths = rawTenure;
  } else {
    // Cash mode optionally accepts inert downPaymentPaise / 0 rate / 0 tenure per API contract
    if (payload.downPaymentPaise !== undefined && payload.downPaymentPaise !== null) {
      downPaymentPaise = parsePaiseBigInt(payload.downPaymentPaise, 'downPaymentPaise', {
        allowZero: true,
      });
    }
    const rawRate = payload.annualInterestRateBasisPoints ?? payload.annualInterestRateBps;
    if (rawRate !== undefined && rawRate !== null) {
      if (typeof rawRate !== 'number' || !Number.isInteger(rawRate) || rawRate < 0 || rawRate > 5000) {
        throw new PurchaseValidationError(
          "Field 'annualInterestRateBps' must be an integer between 0 and 5000",
        );
      }
      annualInterestRateBasisPoints = rawRate;
    }
    if (payload.tenureMonths !== undefined && payload.tenureMonths !== null) {
      if (
        typeof payload.tenureMonths !== 'number' ||
        !Number.isInteger(payload.tenureMonths) ||
        payload.tenureMonths < 0 ||
        payload.tenureMonths > 480
      ) {
        throw new PurchaseValidationError(
          "Field 'tenureMonths' must be an integer between 0 and 480",
        );
      }
      tenureMonths = payload.tenureMonths;
    }
  }

  const manualBaseline =
    payload.manualBaseline !== undefined && payload.manualBaseline !== null
      ? validateManualBaseline(payload.manualBaseline)
      : undefined;

  return {
    purchaseName,
    purchaseAmountPaise,
    paymentMode,
    downPaymentPaise,
    annualInterestRateBasisPoints,
    tenureMonths,
    targetGoalIds,
    proposedDate,
    asOfDate,
    baselineMonthlySavingsPaise,
    reserveReplenishmentMonths,
    manualBaseline,
  };
}
