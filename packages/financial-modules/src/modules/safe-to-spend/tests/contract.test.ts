import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Service } from '../application/service.js';
import { SafeToSpendProvider } from '../adapters/provider.js';
import {
  computeCashFlowBaseline,
  computeSafeToSpend,
  resolvePayCycleWindow,
  toSafeToSpendResult,
} from '../domain/index.js';
import type { Paise } from '../../../shared/contracts.js';
import type { CashFlowCommitmentRecord } from '../contracts/types.js';

function makeCommitment(overrides: Partial<CashFlowCommitmentRecord> & { id: string; kind: CashFlowCommitmentRecord['kind']; label: string; amount_paise: string }): CashFlowCommitmentRecord {
  return {
    user_id: '11111111-1111-7111-8111-111111111111',
    cadence: 'monthly',
    due_date: null,
    due_day_of_month: null,
    category_id: null,
    merchant_hint: null,
    is_active: true,
    notes: null,
    created_at: '2026-11-01T00:00:00.000Z',
    updated_at: '2026-11-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('safe-to-spend scaffold', () => {
  it('stays unavailable until its owner enables the module and configures a provider', async () => {
    assert.deepEqual(await new Service().evaluate({} as never), { status: 'unavailable', reason: 'feature_disabled' });
  });
});

describe('safe-to-spend deterministic domain engine', () => {
  it('resolves IST pay-cycle window and clamps day 31 in shorter months', () => {
    const winFeb = resolvePayCycleWindow('2026-02-15', 31);
    assert.deepEqual(winFeb, {
      cycleStart: '2026-01-31',
      nextIncomeDate: '2026-02-28',
      daysRemaining: 13,
    });

    const winSameDay = resolvePayCycleWindow('2026-11-01', 1);
    assert.deepEqual(winSameDay, {
      cycleStart: '2026-11-01',
      nextIncomeDate: '2026-12-01',
      daysRemaining: 30,
    });
  });

  it('computes exact integer-paise Safe-to-Spend across positive, zero, and deficit scenarios', () => {
    const commitments = [
      makeCommitment({ id: 'cfg-1', kind: 'pay_cycle_config', label: 'Salary Day', amount_paise: '0', due_day_of_month: 1 }),
      makeCommitment({ id: 'bill-1', kind: 'recurring_bill', label: 'Electricity Bill', amount_paise: '350000', merchant_hint: 'bescom' }),
      makeCommitment({ id: 'buf-1', kind: 'cash_buffer', label: 'Emergency Floor', amount_paise: '1000000' }),
    ];

    // Positive headroom: 45,000 - 3,500 (bill) - 12,000 (EMI) - 5,000 (goal) - 10,000 (buffer) = 14,500 (1450000 paise)
    const positive = computeSafeToSpend({
      asOfDate: '2026-11-26',
      balancesConfigured: true,
      availableBalancePaise: 4_500_000n,
      commitments,
      transactions: [],
      activeEmis: [{ id: 'emi-1', lender: 'HDFC Home Loan', monthlyEmiPaise: 1_200_000 as Paise, dueDayOfMonth: 5, remainingMonths: 24 }],
      scheduledGoals: [{ id: 'goal-1', name: 'Emergency Goal', priorityTier: 1, monthlyContributionPaise: 500_000 as Paise, targetDate: '2027-06-01' }],
    });
    assert.equal(positive.status, 'ready');
    assert.equal(positive.value.safeToSpendPaise, 1_450_000n);
    assert.equal(positive.value.daysRemaining, 5);
    assert.equal(positive.value.dailyAllowancePaise, 290_000n);

    // Exact zero headroom
    const zero = computeSafeToSpend({
      asOfDate: '2026-11-26',
      balancesConfigured: true,
      availableBalancePaise: 3_050_000n,
      commitments,
      transactions: [],
      activeEmis: [{ id: 'emi-1', lender: 'HDFC Home Loan', monthlyEmiPaise: 1_200_000 as Paise, dueDayOfMonth: 5, remainingMonths: 24 }],
      scheduledGoals: [{ id: 'goal-1', name: 'Emergency Goal', priorityTier: 1, monthlyContributionPaise: 500_000 as Paise, targetDate: '2027-06-01' }],
    });
    assert.equal(zero.status, 'ready');
    assert.equal(zero.value.safeToSpendPaise, 0n);
    assert.equal(zero.value.dailyAllowancePaise, 0n);

    // Deficit (< 0) headroom
    const deficit = computeSafeToSpend({
      asOfDate: '2026-11-26',
      balancesConfigured: true,
      availableBalancePaise: 2_000_000n,
      commitments,
      transactions: [],
      activeEmis: [{ id: 'emi-1', lender: 'HDFC Home Loan', monthlyEmiPaise: 1_200_000 as Paise, dueDayOfMonth: 5, remainingMonths: 24 }],
      scheduledGoals: [{ id: 'goal-1', name: 'Emergency Goal', priorityTier: 1, monthlyContributionPaise: 500_000 as Paise, targetDate: '2027-06-01' }],
    });
    assert.equal(deficit.status, 'ready');
    assert.equal(deficit.value.safeToSpendPaise, -1_050_000n);
    assert.equal(deficit.value.dailyAllowancePaise, 0n);
  });

  it('prevents double-counting for already-paid bills, EMIs, expected income, and goal contributions (1-to-1)', () => {
    const commitments = [
      makeCommitment({ id: 'inc-1', kind: 'expected_income', label: 'Freelance Retainer', amount_paise: '1500000', merchant_hint: 'acme corp' }),
      makeCommitment({ id: 'bill-rent', kind: 'recurring_bill', label: 'Rent', amount_paise: '1500000', merchant_hint: 'landlord rent' }),
      makeCommitment({ id: 'bill-net-1', kind: 'recurring_bill', label: 'Broadband', amount_paise: '100000', merchant_hint: 'airtel' }),
      makeCommitment({ id: 'bill-net-2', kind: 'recurring_bill', label: 'Backup Broadband', amount_paise: '100000', merchant_hint: 'airtel' }),
      makeCommitment({ id: 'buf-1', kind: 'cash_buffer', label: 'Floor', amount_paise: '500000' }),
    ];

    const res = computeSafeToSpend({
      asOfDate: '2026-11-20',
      balancesConfigured: true,
      availableBalancePaise: 3_000_000n,
      commitments,
      transactions: [
        {
          id: 'tx-income-1',
          type: 'income',
          amountPaise: 1_500_000n,
          transactionDate: '2026-11-10',
          necessity: null,
          description: 'ACME CORP retainer payout',
        },
        {
          id: 'tx-rent-1',
          type: 'expense',
          amountPaise: 1_500_000n,
          transactionDate: '2026-11-05',
          necessity: 'essential',
          description: 'NEFT Landlord Rent November',
        },
        {
          id: 'tx-airtel-1',
          type: 'expense',
          amountPaise: 100_000n,
          transactionDate: '2026-11-08',
          necessity: 'essential',
          description: 'Airtel Fiber Bill',
        },
        {
          id: 'tx-emi-1',
          type: 'expense',
          amountPaise: 800_000n,
          transactionDate: '2026-11-07',
          necessity: 'essential',
          description: 'ICICI Car Loan AutoDebit',
        },
      ],
      activeEmis: [
        { id: 'emi-1', lender: 'ICICI Car Loan', monthlyEmiPaise: 800_000 as Paise, dueDayOfMonth: 7, remainingMonths: 18 },
      ],
      scheduledGoals: [
        {
          id: 'goal-1',
          name: 'House Downpayment',
          priorityTier: 1,
          monthlyContributionPaise: 500_000 as Paise,
          targetDate: '2028-01-01',
          recordedThisCyclePaise: 200_000 as Paise,
        },
      ],
    });

    assert.equal(res.status, 'ready');
    // Expected income already received -> 0n
    assert.equal(res.value.expectedIncomePaise, 0n);
    // Rent paid, only ONE Airtel bill paid (1-to-1) -> 100000n unpaid
    assert.equal(res.value.unpaidBillsPaise, 100_000n);
    // EMI already paid -> 0n
    assert.equal(res.value.activeEmisPaise, 0n);
    // Goal: 500000 - 200000 already recorded = 300000n
    assert.equal(res.value.scheduledGoalSavingsPaise, 300_000n);
    // Excluded list captures all 5 matched settlements (income, rent, one broadband bill, EMI, goal partial)
    assert.equal(res.value.excludedAlreadyPaid.length, 5);
    // Safe-to-spend = 3000000 + 0 - 100000 - 0 (insufficient history) - 0 - 300000 - 500000 = 2100000n
    assert.equal(res.value.safeToSpendPaise, 2_100_000n);

    const dtoResult = toSafeToSpendResult(res.value);
    assert.equal(dtoResult.safeToSpendPaise, 2_100_000);
    assert.equal(dtoResult.excludedAlreadyPaidItems.length, 5);
  });

  it('excludes confirmed internal transfers from essential spending forecast and supports what-if overrides', () => {
    const txs = Array.from({ length: 10 }, (_, idx) => ({
      id: `tx-ess-${idx}`,
      type: 'expense' as const,
      amountPaise: 20_000n,
      transactionDate: `2026-11-${String(idx + 1).padStart(2, '0')}`,
      necessity: 'essential' as const,
      description: 'Groceries',
      isInternalTransfer: false,
    }));
    // Large confirmed internal transfer that must NOT inflate essential spending forecast
    txs.push({
      id: 'tx-transfer-1',
      type: 'expense',
      amountPaise: 5_000_000n,
      transactionDate: '2026-11-11',
      necessity: 'essential',
      description: 'Self bank transfer',
      isInternalTransfer: true,
    });

    const base = computeSafeToSpend({
      asOfDate: '2026-11-21',
      balancesConfigured: true,
      availableBalancePaise: 2_000_000n,
      commitments: [makeCommitment({ id: 'buf', kind: 'cash_buffer', label: 'Buffer', amount_paise: '300000' })],
      transactions: txs,
    });
    assert.equal(base.status, 'ready');
    // Essential forecast should reflect ~200 INR/day, NOT 50,000 INR transfer spike
    assert.ok(base.value.remainingEssentialForecastPaise < 500_000n);

    const whatIf = computeSafeToSpend({
      asOfDate: '2026-11-21',
      balancesConfigured: true,
      availableBalancePaise: 2_000_000n,
      commitments: [makeCommitment({ id: 'buf', kind: 'cash_buffer', label: 'Buffer', amount_paise: '300000' })],
      transactions: txs,
      whatIf: { extraIncomePaise: 500_000n, bufferOverridePaise: 100_000n },
    });
    assert.equal(whatIf.status, 'ready');
    assert.equal(whatIf.value.safeToSpendPaise, base.value.safeToSpendPaise + 700_000n);
  });

  it('returns unavailable when balances are unconfigured and computes CashFlowBaseline & legacy Provider cleanly', async () => {
    const unavailable = computeSafeToSpend({
      asOfDate: '2026-11-20',
      balancesConfigured: false,
      availableBalancePaise: 0n,
      commitments: [],
      transactions: [],
    });
    assert.deepEqual(unavailable, { status: 'unavailable', reason: 'unsupported_input' });

    const baseline = computeCashFlowBaseline({
      availableBalancePaise: 2_500_000n,
      emergencyReservePaise: 1_000_000n,
      transactions: [
        { id: '1', type: 'income', amountPaise: 8_000_000n, transactionDate: '2026-10-01', necessity: null },
        { id: '2', type: 'expense', amountPaise: 2_000_000n, transactionDate: '2026-10-05', necessity: 'essential' },
        { id: '3', type: 'income', amountPaise: 8_000_000n, transactionDate: '2026-11-01', necessity: null },
        { id: '4', type: 'expense', amountPaise: 2_200_000n, transactionDate: '2026-11-05', necessity: 'essential' },
      ],
    });
    assert.equal(baseline.monthsObserved, 2);
    assert.equal(baseline.avgMonthlyNetIncomePaise, 8_000_000);
    assert.equal(baseline.essentialMonthlyBaselinePaise, 2_100_000);
    assert.equal(baseline.currentAvailableLiquidityPaise, 2_500_000);
    assert.equal(baseline.emergencyReservePaise, 1_000_000);

    const provider = new SafeToSpendProvider();
    const legacyOut = await provider.evaluate({
      balancePaise: 100_000 as Paise,
      fixedCommitmentsPaise: [20_000 as Paise],
      essentialsPaise: [15_000 as Paise],
      goalAllocationsPaise: [10_000 as Paise],
      discretionaryForecastPaise: 5_000 as Paise,
      forecastUncertainty: 0.1,
      riskTolerance: 0.5,
    });
    assert.equal(legacyOut.safeToSpendPaise, 50_000);
  });
});
