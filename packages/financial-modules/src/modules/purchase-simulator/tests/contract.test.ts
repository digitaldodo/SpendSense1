import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Paise } from '../../../shared/contracts.js';
import type { GoalInput } from '../../goal-planner/contracts/types.js';
import { Service } from '../application/service.js';
import {
  PurchaseSimulatorProvider,
  createPaiseEmiSimulatorPort,
  evaluatePurchaseSimulatorFromPaise,
} from '../adapters/provider.js';
import {
  computeWindowedMonthsToComplete,
  simulateCashPurchase,
  simulateEmiPurchase,
  simulatePurchase,
} from '../domain/calculations.js';
import type {
  CashFlowBaselineInput,
  EmiSimulatorPort,
  PurchaseSimulatorInput,
} from '../contracts/types.js';

function makeGoal(overrides: Partial<GoalInput> = {}): GoalInput {
  return {
    id: 'goal-1',
    name: 'House Downpayment',
    description: null,
    targetAmountPaise: 1_200_000n, // ₹12,000
    currentSavedPaise: 0n,
    monthlyContributionPaise: 200_000n, // ₹2,000 / mo -> 6 months baseline
    targetDate: '2027-06-30',
    priorityTier: 1,
    isActive: true,
    deletedAt: null,
    createdAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeBaseline(overrides: Partial<CashFlowBaselineInput> = {}): CashFlowBaselineInput {
  return {
    avgMonthlyNetIncomePaise: 1_000_000n, // ₹10,000
    essentialMonthlyBaselinePaise: 500_000n, // ₹5,000
    existingEmisPaise: 100_000n, // ₹1,000 -> ₹4,000 monthly savings surplus
    currentAvailableLiquidityPaise: 2_000_000n, // ₹20,000
    emergencyReservePaise: 800_000n, // ₹8,000 -> freeCashAboveReserve = ₹12,000
    source: 'live',
    ...overrides,
  };
}

describe('purchase-simulator scaffold', () => {
  it('stays unavailable until its owner enables the module and configures a provider', async () => {
    assert.deepEqual(await new Service().evaluate({} as never), {
      status: 'unavailable',
      reason: 'feature_disabled',
    });
  });

  it('keeps feature_disabled gate even with PurchaseSimulatorProvider configured', async () => {
    const svc = new Service(new PurchaseSimulatorProvider());
    assert.deepEqual(await svc.evaluate({} as never), {
      status: 'unavailable',
      reason: 'feature_disabled',
    });
  });
});

describe('purchase-simulator cash simulation', () => {
  it('Condition A: affordable within free cash above reserve causes zero goal delay', () => {
    // freeCashAboveReserve = 2_000_000 - 800_000 = 1_200_000; purchase = 1_000_000
    const res = simulateCashPurchase({
      purchaseName: 'Phone',
      purchaseAmountPaise: 1_000_000n,
      paymentMode: 'cash',
      proposedDate: '2026-11-30',
      asOfDate: '2026-11-30',
      baseline: makeBaseline(),
      activeGoals: [makeGoal()],
      targetGoalIds: ['goal-1'],
    });

    assert.equal(res.liquidityImpact.postPurchaseAvailablePaise, 1_000_000n);
    assert.equal(res.liquidityImpact.bufferBreached, false);
    assert.equal(res.liquidityImpact.reserveDeficitPaise, 0n);
    assert.equal(res.liquidityImpact.insufficientLiquidity, false);
    assert.equal(res.liquidityImpact.assessment, 'comfortable');

    assert.equal(res.goalImpacts.length, 1);
    assert.equal(res.goalImpacts[0]!.baselineMonthlyContributionPaise, 200_000n);
    assert.equal(res.goalImpacts[0]!.adjustedMonthlyContributionPaise, 200_000n);
    assert.equal(res.goalImpacts[0]!.delayMonths, 0);
    assert.equal(res.goalImpacts[0]!.contributionDivertedPaise, 0n);
  });

  it('Condition B: future purchase exceeding free cash diverts monthly savings and resumes after purchase', () => {
    // freeCashAboveReserve = 1_200_000; purchase = 1_800_000 in 3 months
    // accumulationNeeded = 600_000 -> monthlyDiversion = 200_000 / mo for 3 months
    // baselineSavings = 400_000 -> adjustedSavings = 200_000 / mo
    // Goal P1 (wants 200_000) stays fully funded; Goal P2 (wants 200_000) gets cut to 0 during 3 months then resumes!
    const goalP1 = makeGoal({ id: 'p1', priorityTier: 1, monthlyContributionPaise: 200_000n });
    const goalP2 = makeGoal({
      id: 'p2',
      priorityTier: 2,
      targetAmountPaise: 1_000_000n,
      monthlyContributionPaise: 200_000n, // 5 months baseline
    });

    const res = simulateCashPurchase({
      purchaseName: 'Bike Upgrade',
      purchaseAmountPaise: 1_800_000n,
      paymentMode: 'cash',
      proposedDate: '2027-02-28', // 3 months from 2026-11-30
      asOfDate: '2026-11-30',
      baseline: makeBaseline(),
      activeGoals: [goalP1, goalP2],
      targetGoalIds: ['p1', 'p2'],
    });

    assert.equal(res.goalImpacts[0]!.goalId, 'p1');
    assert.equal(res.goalImpacts[0]!.adjustedMonthlyContributionPaise, 200_000n);
    assert.equal(res.goalImpacts[0]!.delayMonths, 0);
    assert.equal(res.goalImpacts[0]!.contributionDivertedPaise, 0n);

    assert.equal(res.goalImpacts[1]!.goalId, 'p2');
    assert.equal(res.goalImpacts[1]!.baselineMonthlyContributionPaise, 200_000n);
    assert.equal(res.goalImpacts[1]!.adjustedMonthlyContributionPaise, 0n);
    assert.equal(res.goalImpacts[1]!.baselineMonthsToComplete, 5);
    assert.equal(res.goalImpacts[1]!.projectedMonthsToComplete, 8); // 3 diverted + 5 resumed
    assert.equal(res.goalImpacts[1]!.delayMonths, 3);
    assert.equal(res.goalImpacts[1]!.contributionDivertedPaise, 600_000n);
  });

  it('Condition C1: immediate purchase breaching reserve WITH replenishment plan diverts during replenishment window', () => {
    // available = 2_000_000, reserve = 800_000, purchase = 1_500_000 -> post = 500_000, reserveDeficit = 300_000
    // replenish over 3 months -> monthlyDiversion = 100_000 / mo -> adjustedSavings = 300_000
    const goalP1 = makeGoal({ id: 'p1', priorityTier: 1, monthlyContributionPaise: 200_000n });
    const goalP2 = makeGoal({
      id: 'p2',
      priorityTier: 2,
      targetAmountPaise: 600_000n, // 3 months baseline at 200_000
      monthlyContributionPaise: 200_000n,
    });

    const res = simulateCashPurchase({
      purchaseName: 'Laptop',
      purchaseAmountPaise: 1_500_000n,
      paymentMode: 'cash',
      proposedDate: '2026-11-30',
      asOfDate: '2026-11-30',
      baseline: makeBaseline(),
      activeGoals: [goalP1, goalP2],
      targetGoalIds: ['p2'],
      reserveReplenishmentMonths: 3,
    });

    assert.equal(res.liquidityImpact.bufferBreached, true);
    assert.equal(res.liquidityImpact.reserveDeficitPaise, 300_000n);
    assert.equal(res.liquidityImpact.assessment, 'buffer_breached');

    // During 3 months P2 gets 100_000/mo -> saves 300_000; after 3 months resumes at 200_000/mo -> 2 more months = 5 months total
    assert.equal(res.goalImpacts[0]!.adjustedMonthlyContributionPaise, 100_000n);
    assert.equal(res.goalImpacts[0]!.baselineMonthsToComplete, 3);
    assert.equal(res.goalImpacts[0]!.projectedMonthsToComplete, 5);
    assert.equal(res.goalImpacts[0]!.delayMonths, 2);
    assert.equal(res.goalImpacts[0]!.contributionDivertedPaise, 300_000n);
  });

  it('Condition C2: immediate purchase breaching reserve WITHOUT replenishment does not auto-cut goals', () => {
    const res = simulateCashPurchase({
      purchaseName: 'Laptop',
      purchaseAmountPaise: 1_500_000n,
      paymentMode: 'cash',
      proposedDate: '2026-11-30',
      asOfDate: '2026-11-30',
      baseline: makeBaseline(),
      activeGoals: [makeGoal()],
      targetGoalIds: ['goal-1'],
    });

    assert.equal(res.liquidityImpact.bufferBreached, true);
    assert.equal(res.liquidityImpact.assessment, 'buffer_breached');
    assert.equal(res.goalImpacts[0]!.adjustedMonthlyContributionPaise, 200_000n);
    assert.equal(res.goalImpacts[0]!.delayMonths, 0);
  });

  it('Condition C2: immediate purchase exceeding total cash flags insufficient_cash without negative goal cuts', () => {
    const res = simulateCashPurchase({
      purchaseName: 'Car',
      purchaseAmountPaise: 2_500_000n, // exceeds 2_000_000 available liquidity
      paymentMode: 'cash',
      proposedDate: '2026-11-30',
      asOfDate: '2026-11-30',
      baseline: makeBaseline(),
      activeGoals: [makeGoal()],
      targetGoalIds: ['goal-1'],
      reserveReplenishmentMonths: 6, // ignored when cash itself is insufficient (< 0)
    });

    assert.equal(res.liquidityImpact.postPurchaseAvailablePaise, -500_000n);
    assert.equal(res.liquidityImpact.insufficientLiquidity, true);
    assert.equal(res.liquidityImpact.bufferBreached, true);
    assert.equal(res.liquidityImpact.reserveDeficitPaise, 800_000n);
    assert.equal(res.liquidityImpact.assessment, 'insufficient_cash');
    assert.equal(res.goalImpacts[0]!.delayMonths, 0);
  });

  it('handles empty targetGoalIds and emergencyReserve === 0n without bufferBreached', () => {
    const res = simulateCashPurchase({
      purchaseName: 'Camera',
      purchaseAmountPaise: 1_800_000n,
      paymentMode: 'cash',
      proposedDate: '2026-11-30',
      asOfDate: '2026-11-30',
      baseline: makeBaseline({ emergencyReservePaise: 0n }),
      activeGoals: [makeGoal()],
      targetGoalIds: [],
    });

    assert.equal(res.liquidityImpact.bufferBreached, false);
    assert.equal(res.liquidityImpact.insufficientLiquidity, false);
    assert.equal(res.liquidityImpact.assessment, 'comfortable');
    assert.deepEqual(res.goalImpacts, []);
  });

  it('Condition B: reports explicit accumulation feasibility and shortfall when future purchase is infeasible (Fix P1)', () => {
    // available = 500_000, reserve = 400_000 -> freeCashAboveReserve = 100_000
    // baselineSavings = 200_000 / mo; 3 months -> accumulable = 600_000 -> maxFundable = 700_000
    // purchase = 2_000_000 -> requiredMonthly = ceil(1_900_000 / 3) = 633_334 (> 200_000) -> infeasible!
    const res = simulateCashPurchase({
      purchaseName: 'Home Renovation',
      purchaseAmountPaise: 2_000_000n,
      paymentMode: 'cash',
      proposedDate: '2027-02-28', // 3 months from 2026-11-30
      asOfDate: '2026-11-30',
      baseline: makeBaseline({
        currentAvailableLiquidityPaise: 500_000n,
        emergencyReservePaise: 400_000n,
        avgMonthlyNetIncomePaise: 800_000n,
        essentialMonthlyBaselinePaise: 500_000n,
        existingEmisPaise: 100_000n, // 200_000 savings
      }),
      activeGoals: [makeGoal()],
      targetGoalIds: ['goal-1'],
    });

    assert.ok(res.cashFeasibility);
    assert.equal(res.cashFeasibility.monthsUntilPurchase, 3);
    assert.equal(res.cashFeasibility.freeCashAboveReservePaise, 100_000n);
    assert.equal(res.cashFeasibility.accumulableBeforePurchasePaise, 600_000n);
    assert.equal(res.cashFeasibility.maxFundableWithoutReserveBreachPaise, 700_000n);
    assert.equal(res.cashFeasibility.requiredMonthlyAccumulationPaise, 633_334n);
    assert.equal(res.cashFeasibility.availableMonthlySavingsPaise, 200_000n);
    assert.equal(res.cashFeasibility.monthlyAccumulationShortfallPaise, 433_334n);
    assert.equal(res.cashFeasibility.totalAccumulationShortfallPaise, 1_300_000n);
    assert.equal(res.cashFeasibility.feasible, false);
    assert.equal(res.cashFeasibility.preservesEmergencyReserve, false);
    assert.notEqual(res.liquidityImpact.assessment, 'comfortable');
    assert.match(res.explanation.summary, /Infeasible/i);

    // Goal gets 0n during 3-month window (never negative) and resumes afterward without borrowing
    assert.equal(res.goalImpacts[0]!.adjustedMonthlyContributionPaise, 0n);
    assert.equal(res.goalImpacts[0]!.delayMonths, 3);
  });

  it('Condition B: feasible future purchase populates feasibility metrics accurately (Fix P1)', () => {
    const res = simulateCashPurchase({
      purchaseName: 'Bike',
      purchaseAmountPaise: 1_800_000n,
      paymentMode: 'cash',
      proposedDate: '2027-02-28',
      asOfDate: '2026-11-30',
      baseline: makeBaseline(), // freeCash 1_200_000, savings 400_000
      activeGoals: [makeGoal()],
      targetGoalIds: ['goal-1'],
    });

    assert.ok(res.cashFeasibility);
    assert.equal(res.cashFeasibility.accumulableBeforePurchasePaise, 1_200_000n);
    assert.equal(res.cashFeasibility.maxFundableWithoutReserveBreachPaise, 2_400_000n);
    assert.equal(res.cashFeasibility.requiredMonthlyAccumulationPaise, 200_000n);
    assert.equal(res.cashFeasibility.monthlyAccumulationShortfallPaise, 0n);
    assert.equal(res.cashFeasibility.totalAccumulationShortfallPaise, 0n);
    assert.equal(res.cashFeasibility.feasible, true);
    assert.equal(res.cashFeasibility.preservesEmergencyReserve, true);
  });
});

describe('purchase-simulator EMI delegation', () => {
  it('fails closed when emiPort is omitted or returns unavailable', async () => {
    const baseInput: PurchaseSimulatorInput = {
      purchaseName: 'MacBook Pro',
      purchaseAmountPaise: 2_000_000n,
      paymentMode: 'emi',
      downPaymentPaise: 400_000n,
      annualInterestRateBasisPoints: 1200,
      tenureMonths: 12,
      proposedDate: '2026-11-30',
      asOfDate: '2026-11-30',
      baseline: makeBaseline(),
      activeGoals: [makeGoal()],
      targetGoalIds: ['goal-1'],
    };

    const missingPort = await simulateEmiPurchase(baseInput);
    assert.deepEqual(missingPort, {
      status: 'unavailable',
      reason: 'emi_module_unavailable',
    });

    const unavailablePort: EmiSimulatorPort = {
      async evaluate() {
        return { status: 'unavailable', reason: 'feature_disabled' };
      },
    };
    const portDown = await simulatePurchase({ ...baseInput, emiPort: unavailablePort });
    assert.deepEqual(portDown, {
      status: 'unavailable',
      reason: 'emi_module_unavailable',
    });
  });

  it('rejects downPayment >= purchaseAmount (non-positive loan principal)', async () => {
    const fakePort: EmiSimulatorPort = {
      async evaluate() {
        throw new Error('Should not be called when principal <= 0');
      },
    };

    await assert.rejects(
      () =>
        simulateEmiPurchase({
          purchaseName: 'Laptop',
          purchaseAmountPaise: 1_000_000n,
          paymentMode: 'emi',
          downPaymentPaise: 1_000_000n,
          annualInterestRateBasisPoints: 1000,
          tenureMonths: 12,
          proposedDate: '2026-11-30',
          asOfDate: '2026-11-30',
          baseline: makeBaseline(),
          activeGoals: [],
          targetGoalIds: [],
          emiPort: fakePort,
        }),
      RangeError,
    );

    await assert.rejects(
      () =>
        simulateEmiPurchase({
          purchaseName: 'Laptop',
          purchaseAmountPaise: 1_000_000n,
          paymentMode: 'emi',
          downPaymentPaise: 1_200_000n,
          annualInterestRateBasisPoints: 1000,
          tenureMonths: 12,
          proposedDate: '2026-11-30',
          asOfDate: '2026-11-30',
          baseline: makeBaseline(),
          activeGoals: [],
          targetGoalIds: [],
          emiPort: fakePort,
        }),
      RangeError,
    );
  });

  it('uses authoritative Module C EMI result via Paise adapter and resumes goal contributions after tenure', async () => {
    let capturedPrincipal: Paise | null = null;
    const paiseEmiPort = createPaiseEmiSimulatorPort({
      async evaluate(input) {
        capturedPrincipal = input.proposedPrincipalPaise;
        return {
          status: 'ready',
          value: {
            monthlyEmiPaise: 300_000 as Paise, // ₹3,000 EMI leaves ₹1,000 savings out of ₹4,000
            totalRepaymentPaise: 1_800_000 as Paise,
            totalInterestPaise: 200_000 as Paise,
            sustainability: 'stretched',
            personalizedFoirPercent: 40,
            remainingMonthlyCashPaise: 100_000 as Paise,
          },
        };
      },
    });

    const res = await evaluatePurchaseSimulatorFromPaise({
      purchaseName: 'Motorcycle',
      purchaseAmountPaise: 2_000_000 as Paise,
      paymentMode: 'emi',
      downPaymentPaise: 400_000 as Paise, // principal = 1_600_000
      annualInterestRateBasisPoints: 1400,
      tenureMonths: 6,
      proposedDate: '2026-11-30',
      asOfDate: '2026-11-30',
      baseline: {
        avgMonthlyNetIncomePaise: 1_000_000 as Paise,
        essentialMonthlyBaselinePaise: 500_000 as Paise,
        existingEmisPaise: 100_000 as Paise,
        currentAvailableLiquidityPaise: 2_000_000 as Paise,
        emergencyReservePaise: 800_000 as Paise,
        source: 'live',
      },
      activeGoals: [
        {
          id: 'goal-1',
          name: 'House Downpayment',
          targetAmountPaise: 1_200_000 as Paise, // 6 months at ₹2,000 baseline
          currentSavedPaise: 0 as Paise,
          monthlyContributionPaise: 200_000 as Paise,
          targetDate: '2027-06-30',
          priorityTier: 1,
          isActive: true,
          deletedAt: null,
          createdAt: '2026-01-01T00:00:00Z',
        },
      ],
      targetGoalIds: ['goal-1'],
      emiPort: paiseEmiPort,
    });

    assert.equal(capturedPrincipal, 1_600_000 as Paise);
    assert.equal(res.status, 'ready');
    if (res.status !== 'ready') throw new Error('expected ready');

    // Only downPayment (400_000) reduces immediate liquidity: 2_000_000 - 400_000 = 1_600_000 >= 800_000
    assert.equal(res.value.liquidityImpact.postPurchaseAvailablePaise, 1_600_000 as Paise);
    assert.equal(res.value.liquidityImpact.assessment, 'comfortable');

    assert.ok(res.value.emiImpact);
    assert.equal(res.value.emiImpact.monthlyEmiPaise, 300_000 as Paise);
    assert.equal(res.value.emiImpact.sustainability, 'stretched');

    // During 6-month tenure: only 100_000/mo reaches goal-1 -> saves 600_000
    // After month 6: remaining 600_000 resumes at baseline 200_000/mo -> 3 more months -> 9 total -> delay = 3
    const impact = res.value.goalImpacts[0]!;
    assert.equal(impact.baselineMonthlyContributionPaise, 200_000 as Paise);
    assert.equal(impact.adjustedMonthlyContributionPaise, 100_000 as Paise);
    assert.equal(impact.baselineMonthsToComplete, 6);
    assert.equal(impact.projectedMonthsToComplete, 9);
    assert.equal(impact.delayMonths, 3);
    assert.equal(impact.contributionDivertedPaise, 600_000 as Paise);
    assert.equal(res.value.cashFeasibility, null);
  });

  it('reconciles Module C remainingMonthlyCashPaise with baseline savings pool (Fix P2)', async () => {
    // Module D baselineSavings = 400_000; EMI = 200_000 -> baseline - EMI = 200_000.
    // Module C returns tighter remainingMonthlyCashPaise = 100_000 (e.g. extra fixed obligations).
    // Adjusted pool must respect the tighter Module C ceiling (100_000, not 200_000).
    const stricterModuleCPort: EmiSimulatorPort = {
      async evaluate() {
        return {
          status: 'ready',
          value: {
            monthlyEmiPaise: 200_000n,
            totalRepaymentPaise: 1_200_000n,
            totalInterestPaise: 200_000n,
            sustainability: 'stretched',
            personalizedFoirPercent: 30,
            remainingMonthlyCashPaise: 100_000n,
          },
        };
      },
    };

    const resTighterC = await simulateEmiPurchase({
      purchaseName: 'Scooter',
      purchaseAmountPaise: 1_200_000n,
      paymentMode: 'emi',
      downPaymentPaise: 200_000n,
      annualInterestRateBasisPoints: 1200,
      tenureMonths: 6,
      proposedDate: '2026-11-30',
      asOfDate: '2026-11-30',
      baseline: makeBaseline(), // gross savings 400_000
      activeGoals: [makeGoal({ monthlyContributionPaise: 200_000n })],
      targetGoalIds: ['goal-1'],
      emiPort: stricterModuleCPort,
    });
    assert.equal(resTighterC.status, 'ready');
    if (resTighterC.status !== 'ready') throw new Error('expected ready');
    assert.equal(resTighterC.value.goalImpacts[0]!.adjustedMonthlyContributionPaise, 100_000n);

    // Conversely, when baselineMonthlySavingsPaise is tighter (250_000 - 200_000 = 50_000) than
    // Module C's remainingMonthlyCashPaise (200_000), Module D preserves its tighter override (50_000).
    const neutralPort: EmiSimulatorPort = {
      async evaluate() {
        return {
          status: 'ready',
          value: {
            monthlyEmiPaise: 200_000n,
            totalRepaymentPaise: 1_200_000n,
            totalInterestPaise: 200_000n,
            sustainability: 'comfortable',
            personalizedFoirPercent: 30,
            remainingMonthlyCashPaise: 200_000n,
          },
        };
      },
    };

    const resTighterBaseline = await simulateEmiPurchase({
      purchaseName: 'Scooter',
      purchaseAmountPaise: 1_200_000n,
      paymentMode: 'emi',
      downPaymentPaise: 200_000n,
      annualInterestRateBasisPoints: 1200,
      tenureMonths: 6,
      proposedDate: '2026-11-30',
      asOfDate: '2026-11-30',
      baseline: makeBaseline(),
      baselineMonthlySavingsPaise: 250_000n,
      activeGoals: [makeGoal({ monthlyContributionPaise: 200_000n })],
      targetGoalIds: ['goal-1'],
      emiPort: neutralPort,
    });
    assert.equal(resTighterBaseline.status, 'ready');
    if (resTighterBaseline.status !== 'ready') throw new Error('expected ready');
    assert.equal(resTighterBaseline.value.goalImpacts[0]!.adjustedMonthlyContributionPaise, 50_000n);
  });

  it('validates contract-guaranteed Module C output invariants (Fix P3)', async () => {
    const baseEmiInput: Omit<PurchaseSimulatorInput, 'emiPort'> = {
      purchaseName: 'Bike',
      purchaseAmountPaise: 1_200_000n,
      paymentMode: 'emi',
      downPaymentPaise: 200_000n, // principal = 1_000_000n
      annualInterestRateBasisPoints: 1200,
      tenureMonths: 6,
      proposedDate: '2026-11-30',
      asOfDate: '2026-11-30',
      baseline: makeBaseline(), // income 1_000_000 - essentials 500_000 - existingEmi 100_000 = 400_000
      activeGoals: [],
      targetGoalIds: [],
    };

    const invalidCases: EmiSimulatorPort[] = [
      // 1. Non-positive monthlyEmiPaise
      {
        async evaluate() {
          return {
            status: 'ready',
            value: {
              monthlyEmiPaise: 0n,
              totalRepaymentPaise: 1_000_000n,
              totalInterestPaise: 0n,
              sustainability: 'comfortable',
              personalizedFoirPercent: 10,
              remainingMonthlyCashPaise: 400_000n,
            },
          };
        },
      },
      // 2. totalRepaymentPaise !== principal + totalInterestPaise
      {
        async evaluate() {
          return {
            status: 'ready',
            value: {
              monthlyEmiPaise: 200_000n,
              totalRepaymentPaise: 1_200_000n,
              totalInterestPaise: 500_000n, // mismatch: 1_000_000 + 500_000 !== 1_200_000
              sustainability: 'comfortable',
              personalizedFoirPercent: 30,
              remainingMonthlyCashPaise: 200_000n,
            },
          };
        },
      },
      // 3. Invalid FOIR (NaN)
      {
        async evaluate() {
          return {
            status: 'ready',
            value: {
              monthlyEmiPaise: 200_000n,
              totalRepaymentPaise: 1_200_000n,
              totalInterestPaise: 200_000n,
              sustainability: 'comfortable',
              personalizedFoirPercent: Number.NaN,
              remainingMonthlyCashPaise: 200_000n,
            },
          };
        },
      },
      // 4. remainingMonthlyCashPaise exceeding income - essentials - existingEmis - monthlyEmi
      {
        async evaluate() {
          return {
            status: 'ready',
            value: {
              monthlyEmiPaise: 200_000n,
              totalRepaymentPaise: 1_200_000n,
              totalInterestPaise: 200_000n,
              sustainability: 'comfortable',
              personalizedFoirPercent: 30,
              remainingMonthlyCashPaise: 300_000n, // max possible is 400_000 - 200_000 = 200_000
            },
          };
        },
      },
    ];

    for (const port of invalidCases) {
      await assert.rejects(() => simulateEmiPurchase({ ...baseEmiInput, emiPort: port }), RangeError);
    }

    // 5. Non-zero totalInterestPaise at 0% interest rate rejected
    await assert.rejects(
      () =>
        simulateEmiPurchase({
          ...baseEmiInput,
          annualInterestRateBasisPoints: 0,
          emiPort: {
            async evaluate() {
              return {
                status: 'ready',
                value: {
                  monthlyEmiPaise: 170_000n,
                  totalRepaymentPaise: 1_020_000n,
                  totalInterestPaise: 20_000n,
                  sustainability: 'comfortable',
                  personalizedFoirPercent: 27,
                  remainingMonthlyCashPaise: 230_000n,
                },
              };
            },
          },
        }),
      RangeError,
    );
  });

  it('returns null instead of unsafe number conversion for oversized windowed horizons (Fix G2)', () => {
    assert.equal(computeWindowedMonthsToComplete(1_000_000n, 1n, 0n, 6), null);
    assert.equal(computeWindowedMonthsToComplete(1_000_000n, 1n, 1n, 0), null);
  });
});
