/**
 * Purchase Simulator — Pure Domain Calculations (Module D)
 *
 * ALL monetary arithmetic uses pure bigint.
 * No floating-point operations on monetary values.
 * EMI math is NEVER implemented here — simulateEmiPurchase strictly delegates
 * to EmiSimulatorPort (Module C) and fails closed if unavailable.
 */

import type {
  GoalInput,
  GoalAllocationResult,
} from '../../goal-planner/contracts/types.js';
import {
  MAX_PROJECTED_MONTHS,
  bigIntToSafeMonths,
  ceilDiv,
  max0,
  minB,
  addCalendarMonthsIST,
  calendarMonthsDiff,
  parseDateStr,
  todayIST,
  runPriorityWaterfall,
} from '../../goal-planner/domain/calculations.js';
import type {
  CashAccumulationFeasibility,
  CashFlowBaselineInput,
  EmiImpact,
  EmiSimulatorResult,
  GoalImpact,
  LiquidityAssessment,
  LiquidityImpact,
  PurchaseSimulateOutput,
  PurchaseSimulateResult,
  PurchaseSimulatorInput,
} from '../contracts/types.js';

// ---------------------------------------------------------------------------
// Input validation
// ---------------------------------------------------------------------------

function validateBaseline(baseline: CashFlowBaselineInput): void {
  if (baseline.avgMonthlyNetIncomePaise < 0n) {
    throw new RangeError('baseline.avgMonthlyNetIncomePaise cannot be negative');
  }
  if (baseline.essentialMonthlyBaselinePaise < 0n) {
    throw new RangeError('baseline.essentialMonthlyBaselinePaise cannot be negative');
  }
  if (baseline.currentAvailableLiquidityPaise < 0n) {
    throw new RangeError('baseline.currentAvailableLiquidityPaise cannot be negative');
  }
  if (baseline.emergencyReservePaise < 0n) {
    throw new RangeError('baseline.emergencyReservePaise cannot be negative');
  }
  if (baseline.existingEmisPaise < 0n) {
    throw new RangeError('baseline.existingEmisPaise cannot be negative');
  }
}

function validateCommonInput(input: PurchaseSimulatorInput): string {
  if (input.purchaseName.trim().length === 0) {
    throw new RangeError('purchaseName cannot be empty');
  }
  if (input.purchaseAmountPaise <= 0n) {
    throw new RangeError('purchaseAmountPaise must be > 0');
  }
  parseDateStr(input.proposedDate);
  const asOfDate = input.asOfDate ?? todayIST();
  parseDateStr(asOfDate);
  validateBaseline(input.baseline);

  if (
    input.baselineMonthlySavingsPaise !== undefined &&
    input.baselineMonthlySavingsPaise < 0n
  ) {
    throw new RangeError('baselineMonthlySavingsPaise cannot be negative');
  }

  if (input.reserveReplenishmentMonths !== undefined) {
    if (
      !Number.isInteger(input.reserveReplenishmentMonths) ||
      input.reserveReplenishmentMonths < 0 ||
      input.reserveReplenishmentMonths > 480
    ) {
      throw new RangeError(
        `reserveReplenishmentMonths must be an integer between 0 and 480, got ${input.reserveReplenishmentMonths}`
      );
    }
  }

  // Validate targetGoalIds exist in activeGoals when provided
  const knownIds = new Set(input.activeGoals.map((g) => g.id));
  for (const targetId of input.targetGoalIds) {
    if (!knownIds.has(targetId)) {
      throw new RangeError(`Target goal ID "${targetId}" not found in activeGoals`);
    }
  }

  return asOfDate;
}

// ---------------------------------------------------------------------------
// Module C EMI Provider Output Invariant Validation (Fix P3)
// ---------------------------------------------------------------------------

/**
 * Validates contract-guaranteed invariants of an EmiSimulatorResult without
 * re-implementing or independently calculating EMI formulas.
 */
export function validateEmiProviderOutput(
  emi: EmiSimulatorResult,
  proposedPrincipalPaise: bigint,
  annualInterestRateBasisPoints: number,
  baseline: CashFlowBaselineInput,
): void {
  if (emi.monthlyEmiPaise <= 0n) {
    throw new RangeError(
      `EMI provider returned non-positive monthlyEmiPaise (${emi.monthlyEmiPaise}) for positive principal`
    );
  }
  if (emi.totalInterestPaise < 0n) {
    throw new RangeError(
      `EMI provider returned negative totalInterestPaise (${emi.totalInterestPaise})`
    );
  }
  if (annualInterestRateBasisPoints === 0 && emi.totalInterestPaise !== 0n) {
    throw new RangeError(
      `EMI provider returned non-zero totalInterestPaise (${emi.totalInterestPaise}) at 0% interest rate`
    );
  }
  if (emi.totalRepaymentPaise < proposedPrincipalPaise) {
    throw new RangeError(
      `EMI provider returned totalRepaymentPaise (${emi.totalRepaymentPaise}) less than principal (${proposedPrincipalPaise})`
    );
  }
  if (emi.totalRepaymentPaise !== proposedPrincipalPaise + emi.totalInterestPaise) {
    throw new RangeError(
      `EMI provider violated identity totalRepaymentPaise === principal + totalInterestPaise ` +
      `(${emi.totalRepaymentPaise} !== ${proposedPrincipalPaise} + ${emi.totalInterestPaise})`
    );
  }
  if (!Number.isFinite(emi.personalizedFoirPercent) || emi.personalizedFoirPercent < 0) {
    throw new RangeError(
      `EMI provider returned invalid personalizedFoirPercent (${emi.personalizedFoirPercent})`
    );
  }
  if (
    emi.sustainability !== 'comfortable' &&
    emi.sustainability !== 'stretched' &&
    emi.sustainability !== 'unsustainable'
  ) {
    throw new RangeError(
      `EMI provider returned invalid sustainability value: "${String(emi.sustainability)}"`
    );
  }

  // Contract invariant (team/modules/C-emi-affordability/API_CONTRACT.md & team/integration-contracts.md):
  // remainingMonthlyCashPaise = netMonthlyIncome - essentials - existingEmis - fixedObligations - monthlyEmi.
  // With non-negative fixedObligations, remainingMonthlyCashPaise cannot exceed income - essentials - existingEmis - monthlyEmi.
  const maxPossibleRemainingCash =
    baseline.avgMonthlyNetIncomePaise -
    baseline.essentialMonthlyBaselinePaise -
    baseline.existingEmisPaise -
    emi.monthlyEmiPaise;
  if (emi.remainingMonthlyCashPaise > maxPossibleRemainingCash) {
    throw new RangeError(
      `EMI provider remainingMonthlyCashPaise (${emi.remainingMonthlyCashPaise}) exceeds ` +
      `income - essentials - existingEmis - monthlyEmi (${maxPossibleRemainingCash})`
    );
  }
}

// ---------------------------------------------------------------------------
// Shared liquidity & windowed goal impact helpers
// ---------------------------------------------------------------------------

/**
 * Computes Layer 1 (immediate cash) + Layer 2 (emergency reserve breach) impact
 * for an upfront cash outflow (`outflowPaise`).
 */
export function computeLiquidityImpact(
  availableLiquidityPaise: bigint,
  emergencyReservePaise: bigint,
  outflowPaise: bigint,
): LiquidityImpact {
  const postPurchaseAvailablePaise = availableLiquidityPaise - outflowPaise;
  const insufficientLiquidity = postPurchaseAvailablePaise < 0n;
  const bufferBreached =
    emergencyReservePaise > 0n && postPurchaseAvailablePaise < emergencyReservePaise;
  const reserveDeficitPaise = bufferBreached
    ? max0(emergencyReservePaise - max0(postPurchaseAvailablePaise))
    : 0n;

  let assessment: LiquidityAssessment;
  if (insufficientLiquidity) {
    assessment = 'insufficient_cash';
  } else if (bufferBreached) {
    assessment = 'buffer_breached';
  } else {
    assessment = 'comfortable';
  }

  return {
    availableLiquidityPaise,
    postPurchaseAvailablePaise,
    emergencyReservePaise,
    bufferBreached,
    reserveDeficitPaise,
    insufficientLiquidity,
    assessment,
  };
}

/**
 * Computes months to reach `shortfall` when contribution is temporarily reduced
 * to `adjustedMonthly` for `windowMonths`, then resumes at `baselineMonthly`.
 * Returns null if baseline rate is 0 or projected horizon exceeds MAX_PROJECTED_MONTHS.
 */
export function computeWindowedMonthsToComplete(
  shortfall: bigint,
  baselineMonthly: bigint,
  adjustedMonthly: bigint,
  windowMonths: number,
): number | null {
  if (shortfall === 0n) return 0;
  if (baselineMonthly === 0n) return null;

  if (windowMonths <= 0 || adjustedMonthly >= baselineMonthly) {
    const rate = adjustedMonthly > 0n ? adjustedMonthly : baselineMonthly;
    const months = ceilDiv(shortfall, rate);
    return months > MAX_PROJECTED_MONTHS ? null : bigIntToSafeMonths(months);
  }

  const savedInWindow = adjustedMonthly * BigInt(windowMonths);
  if (savedInWindow >= shortfall) {
    // Goal completes within the diversion window at adjustedMonthly (> 0n guaranteed)
    const months = ceilDiv(shortfall, adjustedMonthly);
    return months > MAX_PROJECTED_MONTHS ? null : bigIntToSafeMonths(months);
  }

  const remainingShortfall = shortfall - savedInWindow;
  const postWindowMonths = ceilDiv(remainingShortfall, baselineMonthly);
  const totalMonths = BigInt(windowMonths) + postWindowMonths;
  return totalMonths > MAX_PROJECTED_MONTHS ? null : bigIntToSafeMonths(totalMonths);
}

/**
 * Computes baseline savings pool if not explicitly overridden.
 */
function resolveBaselineSavingsPool(input: PurchaseSimulatorInput): bigint {
  if (input.baselineMonthlySavingsPaise !== undefined) {
    return input.baselineMonthlySavingsPaise;
  }
  return max0(
    input.baseline.avgMonthlyNetIncomePaise -
      input.baseline.essentialMonthlyBaselinePaise -
      input.baseline.existingEmisPaise,
  );
}

/**
 * Computes GoalImpact entries for `targetGoalIds` using pre- and post-diversion
 * waterfall allocations and an explicit diversion window (`diversionWindowMonths`).
 */
function buildGoalImpacts(
  goals: readonly GoalInput[],
  targetGoalIds: readonly string[],
  baselineAllocations: readonly GoalAllocationResult[],
  adjustedAllocations: readonly GoalAllocationResult[],
  diversionWindowMonths: number,
  asOfDate: string,
): GoalImpact[] {
  if (targetGoalIds.length === 0) return [];

  const goalById = new Map<string, { goal: GoalInput; idx: number }>();
  goals.forEach((goal, idx) => {
    goalById.set(goal.id, { goal, idx });
  });

  const seen = new Set<string>();
  const impacts: GoalImpact[] = [];

  for (const targetId of targetGoalIds) {
    if (seen.has(targetId)) continue;
    seen.add(targetId);

    const entry = goalById.get(targetId)!;
    const { goal, idx } = entry;
    const shortfall = max0(goal.targetAmountPaise - goal.currentSavedPaise);

    // Completed or inactive goals have no contribution impact
    if (!goal.isActive || goal.deletedAt !== null || shortfall === 0n) {
      const completed = goal.isActive && goal.deletedAt === null && shortfall === 0n;
      impacts.push({
        goalId: goal.id,
        goalName: goal.name,
        priorityTier: goal.priorityTier,
        baselineMonthlyContributionPaise: 0n,
        adjustedMonthlyContributionPaise: 0n,
        baselineMonthsToComplete: completed ? 0 : null,
        projectedMonthsToComplete: completed ? 0 : null,
        baselineCompletionDate: completed ? asOfDate : null,
        projectedCompletionDate: completed ? asOfDate : null,
        delayMonths: completed ? 0 : null,
        contributionDivertedPaise: 0n,
      });
      continue;
    }

    const baselineMonthly = baselineAllocations[idx]!.allocatedPaise;
    const adjustedMonthly = adjustedAllocations[idx]!.allocatedPaise;

    let baselineMonths: number | null = null;
    if (baselineMonthly > 0n) {
      const baselineNeeded = ceilDiv(shortfall, baselineMonthly);
      baselineMonths =
        baselineNeeded > MAX_PROJECTED_MONTHS ? null : bigIntToSafeMonths(baselineNeeded);
    }

    const projectedMonths = computeWindowedMonthsToComplete(
      shortfall,
      baselineMonthly,
      adjustedMonthly,
      diversionWindowMonths,
    );

    const baselineCompletionDate =
      baselineMonths === null ? null : addCalendarMonthsIST(asOfDate, baselineMonths);
    const projectedCompletionDate =
      projectedMonths === null ? null : addCalendarMonthsIST(asOfDate, projectedMonths);

    const delayMonths =
      baselineMonths === null || projectedMonths === null
        ? null
        : Math.max(0, projectedMonths - baselineMonths);

    let contributionDivertedPaise = 0n;
    if (
      diversionWindowMonths > 0 &&
      baselineMonths !== null &&
      adjustedMonthly < baselineMonthly
    ) {
      const effectiveWindow = BigInt(Math.min(diversionWindowMonths, baselineMonths));
      const baselineSavedInWindow = minB(shortfall, baselineMonthly * effectiveWindow);
      const adjustedSavedInWindow = minB(shortfall, adjustedMonthly * effectiveWindow);
      contributionDivertedPaise = max0(baselineSavedInWindow - adjustedSavedInWindow);
    }

    impacts.push({
      goalId: goal.id,
      goalName: goal.name,
      priorityTier: goal.priorityTier,
      baselineMonthlyContributionPaise: baselineMonthly,
      adjustedMonthlyContributionPaise: adjustedMonthly,
      baselineMonthsToComplete: baselineMonths,
      projectedMonthsToComplete: projectedMonths,
      baselineCompletionDate,
      projectedCompletionDate,
      delayMonths,
      contributionDivertedPaise,
    });
  }

  return impacts;
}

// ---------------------------------------------------------------------------
// Cash Purchase Simulation
// ---------------------------------------------------------------------------

/**
 * Deterministic 3-layer cash purchase simulation with explicit accumulation feasibility:
 * - Layer 1: Immediate liquidity reduction (`postPurchaseAvailablePaise`)
 * - Layer 2: Emergency reserve breach (`bufferBreached`, `reserveDeficitPaise`)
 * - Layer 3: Goal impact ONLY under explicitly defined conditions:
 *     - Condition A (purchase <= freeCashAboveReserve): zero goal impact, feasible
 *     - Condition B (future purchase, monthsUntilPurchase >= 1, purchase > freeCashAboveReserve):
 *         computes required monthly accumulation and explicit feasibility against baselineSavings
 *         (reports shortfall without inventing borrowing if infeasible)
 *     - Condition C1 (immediate purchase, !insufficientLiquidity && bufferBreached && replenishmentMonths > 0):
 *         divert ceil(reserveDeficit / replenishmentMonths) over replenishmentMonths
 *     - Condition C2 (immediate purchase without replenishment plan or insufficient cash):
 *         do NOT invent goal cuts; preserve goal timelines and flag breach/shortfall explicitly.
 */
export function simulateCashPurchase(input: PurchaseSimulatorInput): PurchaseSimulateOutput {
  if (input.paymentMode !== 'cash') {
    throw new RangeError(`simulateCashPurchase: expected paymentMode="cash", got "${input.paymentMode}"`);
  }

  const asOfDate = validateCommonInput(input);
  const { baseline, purchaseAmountPaise } = input;

  const liquidityImpact = computeLiquidityImpact(
    baseline.currentAvailableLiquidityPaise,
    baseline.emergencyReservePaise,
    purchaseAmountPaise,
  );

  const freeCashAboveReserve = max0(
    baseline.currentAvailableLiquidityPaise - baseline.emergencyReservePaise,
  );
  const baselineSavings = resolveBaselineSavingsPool(input);
  const monthsUntilPurchase = Math.max(0, calendarMonthsDiff(asOfDate, input.proposedDate));

  const accumulableBeforePurchasePaise =
    monthsUntilPurchase === 0 ? 0n : baselineSavings * BigInt(monthsUntilPurchase);
  const maxFundableWithoutReserveBreachPaise =
    freeCashAboveReserve + accumulableBeforePurchasePaise;
  const totalAccumulationShortfallPaise = max0(
    purchaseAmountPaise - maxFundableWithoutReserveBreachPaise,
  );

  let monthlyDiversionPaise = 0n;
  let diversionWindowMonths = 0;
  let requiredMonthlyAccumulationPaise = 0n;
  let feasible = false;
  let preservesEmergencyReserve = false;
  let conditionSummary: string;

  if (purchaseAmountPaise <= freeCashAboveReserve) {
    // Condition A: covered completely by surplus liquidity above reserve
    feasible = true;
    preservesEmergencyReserve = true;
    conditionSummary =
      'Condition A: Purchase is fully covered by liquid funds above your emergency reserve; monthly goal contributions remain unchanged.';
  } else if (monthsUntilPurchase >= 1) {
    // Condition B: future purchase requires monthly accumulation before proposedDate
    const accumulationNeeded = purchaseAmountPaise - freeCashAboveReserve;
    requiredMonthlyAccumulationPaise = ceilDiv(accumulationNeeded, BigInt(monthsUntilPurchase));
    monthlyDiversionPaise = requiredMonthlyAccumulationPaise;
    diversionWindowMonths = monthsUntilPurchase;

    if (requiredMonthlyAccumulationPaise <= baselineSavings) {
      feasible = true;
      preservesEmergencyReserve = true;
      conditionSummary =
        `Condition B: Purchase exceeds free cash above reserve by ${accumulationNeeded} paise; ` +
        `feasible by diverting ${requiredMonthlyAccumulationPaise} paise/month over ${monthsUntilPurchase} month(s).`;
    } else {
      feasible = false;
      preservesEmergencyReserve = false;
      const monthlyShortfall = requiredMonthlyAccumulationPaise - baselineSavings;
      conditionSummary =
        `Condition B (Infeasible): Purchase requires ${requiredMonthlyAccumulationPaise} paise/month over ${monthsUntilPurchase} month(s), ` +
        `exceeding available monthly savings (${baselineSavings} paise/month) by ${monthlyShortfall} paise/month ` +
        `(total reserve-preserving shortfall: ${totalAccumulationShortfallPaise} paise).`;
    }
  } else if (
    !liquidityImpact.insufficientLiquidity &&
    liquidityImpact.bufferBreached &&
    input.reserveReplenishmentMonths !== undefined &&
    input.reserveReplenishmentMonths > 0
  ) {
    // Condition C1: immediate purchase breaching reserve with explicit replenishment window
    feasible = true;
    preservesEmergencyReserve = false;
    diversionWindowMonths = input.reserveReplenishmentMonths;
    monthlyDiversionPaise = ceilDiv(
      liquidityImpact.reserveDeficitPaise,
      BigInt(diversionWindowMonths),
    );
    conditionSummary =
      `Condition C1: Immediate purchase breaches emergency reserve by ${liquidityImpact.reserveDeficitPaise} paise; ` +
      `replenishing over ${diversionWindowMonths} month(s) diverts ${monthlyDiversionPaise} paise/month.`;
  } else {
    // Condition C2: immediate one-time cash purchase does NOT automatically cut monthly goals
    feasible = !liquidityImpact.insufficientLiquidity;
    preservesEmergencyReserve = !liquidityImpact.bufferBreached && !liquidityImpact.insufficientLiquidity;
    conditionSummary = liquidityImpact.insufficientLiquidity
      ? 'Condition C2 (Infeasible): Immediate cash purchase exceeds total available liquidity; ongoing goal contributions are not automatically cut.'
      : 'Condition C2: Immediate cash purchase breaches emergency reserve without a replenishment schedule; ongoing goal contributions remain unchanged.';
  }

  const cashFeasibility: CashAccumulationFeasibility = {
    monthsUntilPurchase,
    freeCashAboveReservePaise: freeCashAboveReserve,
    accumulableBeforePurchasePaise,
    maxFundableWithoutReserveBreachPaise,
    requiredMonthlyAccumulationPaise,
    availableMonthlySavingsPaise: baselineSavings,
    monthlyAccumulationShortfallPaise: max0(requiredMonthlyAccumulationPaise - baselineSavings),
    totalAccumulationShortfallPaise,
    feasible,
    preservesEmergencyReserve,
  };

  const adjustedSavings = max0(baselineSavings - monthlyDiversionPaise);

  const baselineAllocations = runPriorityWaterfall(input.activeGoals, baselineSavings, asOfDate);
  const adjustedAllocations =
    diversionWindowMonths > 0 && adjustedSavings < baselineSavings
      ? runPriorityWaterfall(input.activeGoals, adjustedSavings, asOfDate)
      : baselineAllocations;

  const goalImpacts = buildGoalImpacts(
    input.activeGoals,
    input.targetGoalIds,
    baselineAllocations,
    adjustedAllocations,
    diversionWindowMonths,
    asOfDate,
  );

  const assumptions = [
    'All monetary values computed in exact integer paise (bigint).',
    `Baseline data source: ${baseline.source}.`,
    conditionSummary,
    'Goal reallocations follow strict P1 -> P2 -> P3 waterfall priority with post-window resumption; no implicit borrowing is assumed.',
  ];

  const evidence = [
    `Available liquidity: ${baseline.currentAvailableLiquidityPaise} paise`,
    `Emergency reserve: ${baseline.emergencyReservePaise} paise`,
    `Post-purchase liquidity: ${liquidityImpact.postPurchaseAvailablePaise} paise`,
    `Cash plan feasible: ${feasible ? 'yes' : 'no'}`,
    `Assessment: ${liquidityImpact.assessment}`,
  ];

  return {
    purchaseName: input.purchaseName,
    paymentMode: 'cash',
    liquidityImpact,
    cashFeasibility,
    emiImpact: null,
    goalImpacts,
    assumptions,
    explanation: {
      summary: conditionSummary,
      evidence,
    },
  };
}

// ---------------------------------------------------------------------------
// EMI Purchase Simulation (delegated to EmiSimulatorPort / Module C)
// ---------------------------------------------------------------------------

/**
 * Simulates an EMI-backed purchase by delegating loan/FOIR math to `EmiSimulatorPort`
 * (Module C). Fails closed with `{ status: 'unavailable', reason: 'emi_module_unavailable' }`
 * whenever the EMI port is omitted or returns unavailable.
 */
export async function simulateEmiPurchase(
  input: PurchaseSimulatorInput,
): Promise<PurchaseSimulateResult> {
  if (input.paymentMode !== 'emi') {
    throw new RangeError(`simulateEmiPurchase: expected paymentMode="emi", got "${input.paymentMode}"`);
  }

  const asOfDate = validateCommonInput(input);
  const downPaymentPaise = input.downPaymentPaise ?? 0n;
  if (downPaymentPaise < 0n) {
    throw new RangeError('downPaymentPaise cannot be negative');
  }

  const proposedPrincipalPaise = input.purchaseAmountPaise - downPaymentPaise;
  if (proposedPrincipalPaise <= 0n) {
    throw new RangeError(
      'proposedPrincipalPaise must be > 0 for EMI simulation; downPaymentPaise must be less than purchaseAmountPaise'
    );
  }

  const rateBps = input.annualInterestRateBasisPoints;
  if (rateBps === undefined || !Number.isInteger(rateBps) || rateBps < 0 || rateBps > 5000) {
    throw new RangeError(
      `annualInterestRateBasisPoints must be an integer between 0 and 5000, got ${rateBps}`
    );
  }

  const tenureMonths = input.tenureMonths;
  if (
    tenureMonths === undefined ||
    !Number.isInteger(tenureMonths) ||
    tenureMonths < 1 ||
    tenureMonths > 480
  ) {
    throw new RangeError(
      `tenureMonths must be an integer between 1 and 480, got ${tenureMonths}`
    );
  }

  // Fail closed when Module C is not wired
  if (!input.emiPort) {
    return { status: 'unavailable', reason: 'emi_module_unavailable' };
  }

  const { baseline } = input;
  const emiPortResult = await input.emiPort.evaluate({
    netMonthlyIncomePaise: baseline.avgMonthlyNetIncomePaise,
    existingEmisPaise: baseline.existingEmisPaise,
    essentialsPaise: baseline.essentialMonthlyBaselinePaise,
    proposedPrincipalPaise,
    annualInterestRateBasisPoints: rateBps,
    tenureMonths,
    emergencyFundPaise: baseline.emergencyReservePaise,
  });

  if (emiPortResult.status === 'unavailable') {
    return { status: 'unavailable', reason: 'emi_module_unavailable' };
  }

  const emi = emiPortResult.value;
  validateEmiProviderOutput(emi, proposedPrincipalPaise, rateBps, baseline);

  const liquidityImpact = computeLiquidityImpact(
    baseline.currentAvailableLiquidityPaise,
    baseline.emergencyReservePaise,
    downPaymentPaise,
  );

  const emiImpact: EmiImpact = {
    proposedPrincipalPaise,
    monthlyEmiPaise: emi.monthlyEmiPaise,
    totalRepaymentPaise: emi.totalRepaymentPaise,
    totalInterestPaise: emi.totalInterestPaise,
    sustainability: emi.sustainability,
    personalizedFoirPercent: emi.personalizedFoirPercent,
    remainingMonthlyCashPaise: emi.remainingMonthlyCashPaise,
    downPaymentLiquidityPaise: liquidityImpact.postPurchaseAvailablePaise,
  };

  /**
   * Reconcile Module D's modeled baseline savings pool with Module C's remainingMonthlyCashPaise:
   * - In Module C's draft/API contract, remainingMonthlyCashPaise =
   *     netMonthlyIncome - essentials - existingEmis - fixedObligations - monthlyEmi.
   * - When baselineMonthlySavingsPaise is not overridden, baselineSavings - monthlyEmiPaise equals
   *   remainingMonthlyCashPaise (when fixedObligations = 0). If Module C deducted additional obligations
   *   OR if baselineMonthlySavingsPaise already excluded discretionary commitments, taking the minimum
   *   of both ensures goal allocations never exceed either Module D's baseline or Module C's cash cap.
   */
  const baselineSavings = resolveBaselineSavingsPool(input);
  const adjustedSavingsFromBaseline = max0(baselineSavings - emi.monthlyEmiPaise);
  const moduleCCashCeiling = max0(emi.remainingMonthlyCashPaise);
  const adjustedSavings = minB(adjustedSavingsFromBaseline, moduleCCashCeiling);

  const baselineAllocations = runPriorityWaterfall(input.activeGoals, baselineSavings, asOfDate);
  const adjustedAllocations =
    adjustedSavings < baselineSavings
      ? runPriorityWaterfall(input.activeGoals, adjustedSavings, asOfDate)
      : baselineAllocations;

  const goalImpacts = buildGoalImpacts(
    input.activeGoals,
    input.targetGoalIds,
    baselineAllocations,
    adjustedAllocations,
    tenureMonths,
    asOfDate,
  );

  const summary =
    `EMI of ${emi.monthlyEmiPaise} paise/month for ${tenureMonths} month(s) ` +
    `(sustainability: ${emi.sustainability}, FOIR: ${emi.personalizedFoirPercent}%).`;

  const assumptions = [
    'EMI repayment, FOIR, and remainingMonthlyCashPaise sourced authoritatively from Module C (EmiSimulatorPort).',
    'Adjusted monthly goal pool is bounded by min(baselineSavings - monthlyEmi, max(0, remainingMonthlyCashPaise)).',
    'Upfront liquidity reflects down payment outflow only.',
    'Goal reallocations run over loan tenure via priority waterfall with post-tenure baseline resumption.',
    `Baseline data source: ${baseline.source}.`,
  ];

  const evidence = [
    `Loan principal: ${proposedPrincipalPaise} paise`,
    `Monthly EMI: ${emi.monthlyEmiPaise} paise for ${tenureMonths} months`,
    `Module C remaining monthly cash: ${emi.remainingMonthlyCashPaise} paise`,
    `Adjusted monthly goal pool: ${adjustedSavings} paise`,
    `Down-payment liquidity impact: ${liquidityImpact.assessment}`,
    `EMI sustainability: ${emi.sustainability}`,
  ];

  return {
    status: 'ready',
    value: {
      purchaseName: input.purchaseName,
      paymentMode: 'emi',
      liquidityImpact,
      cashFeasibility: null,
      emiImpact,
      goalImpacts,
      assumptions,
      explanation: {
        summary,
        evidence,
      },
    },
  };
}

/**
 * Unified purchase simulation dispatcher ('cash' | 'emi').
 */
export async function simulatePurchase(
  input: PurchaseSimulatorInput,
): Promise<PurchaseSimulateResult> {
  if (input.paymentMode === 'cash') {
    return { status: 'ready', value: simulateCashPurchase(input) };
  }
  return simulateEmiPurchase(input);
}
