import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SafeToSpendWaterfall } from '../src/features/safe-to-spend/SafeToSpendWaterfall';
import { SafeToSpendView } from '../src/features/safe-to-spend/SafeToSpendView';
import { SpendingForecastPanel } from '../src/features/spending-forecast/SpendingForecastPanel';
import { validateCommitmentFormInput } from '../src/features/safe-to-spend/validation';
import type { SafeToSpendResponse } from '../src/features/safe-to-spend/types';

const sampleReadyData: SafeToSpendResponse = {
  status: 'ready',
  cycleStart: '2026-11-01',
  nextIncomeDate: '2026-11-30',
  daysRemaining: 5,
  availableBalancePaise: '4500000',
  expectedIncomePaise: '0',
  unpaidBillsPaise: '350000',
  remainingEssentialForecastPaise: '600000',
  essentialForecastLowerPaise: '480000',
  essentialForecastUpperPaise: '720000',
  activeEmisPaise: '1200000',
  scheduledGoalSavingsPaise: '500000',
  cashBufferPaise: '1000000',
  safeToSpendPaise: '850000',
  dailyAllowancePaise: '170000',
  excludedAlreadyPaid: [
    {
      commitmentId: '11111111-1111-7111-8111-111111111111',
      kind: 'bill',
      label: 'House Rent',
      amountPaise: '1500000',
      matchedTransactionId: '22222222-2222-7222-8222-222222222222',
      reason: 'Already paid on 2026-11-05',
    },
  ],
  assumptions: [
    'Active pay cycle: 2026-11-01 to 2026-11-30 (IST), 5 day(s) remaining.',
    'Double-counting guard excluded 1 already-settled item(s) in the active cycle.',
  ],
  explanation: {
    summary: 'Safe to spend ₹8,500.00 (₹1,700.00/day) until 2026-11-30.',
    evidence: [],
  },
};

describe('Module B Frontend Components & Form Validation', () => {
  it('renders Safe-to-Spend waterfall, double-counting audit list, and assumptions', () => {
    const html = renderToStaticMarkup(
      React.createElement(SafeToSpendWaterfall, { data: sampleReadyData, isSimulated: true }),
    );
    assert.match(html, /Safe to Spend Headroom/);
    assert.match(html, /₹8,500\.00/);
    assert.match(html, /₹1,700\.00/);
    assert.match(html, /What-If Simulation/);
    assert.match(html, /Cash-Flow Waterfall Breakdown/);
    assert.match(html, /Already-Settled Items Excluded/);
    assert.match(html, /House Rent/);
    assert.match(html, /Already paid on 2026-11-05/);
    assert.match(html, /Transparent Assumptions &amp; Guards/);
    assert.match(html, /Double-counting guard excluded 1 already-settled item/);
  });

  it('renders deficit state and SafeToSpendView wrapper cleanly', () => {
    const deficitData: SafeToSpendResponse = {
      ...sampleReadyData,
      safeToSpendPaise: '-250000',
      dailyAllowancePaise: '0',
      explanation: {
        summary: 'Projected deficit of ₹2,500.00 before 2026-11-30; discretionary allowance is ₹0.00.',
        evidence: [],
      },
    };
    const html = renderToStaticMarkup(
      React.createElement(SafeToSpendView, {
        initialSafeToSpend: deficitData,
        initialCommitments: [],
      }),
    );
    assert.match(html, /Projected Cash-Flow Deficit/);
    assert.match(html, /-₹2,500\.00/);
    assert.match(html, /What-If Simulation \(Non-Destructive\)/);
    assert.match(html, /Commitments, Bills, Buffer &amp; Pay Cycle/);
  });

  it('renders SpendingForecastPanel ready and unavailable states', () => {
    const readyHtml = renderToStaticMarkup(
      React.createElement(SpendingForecastPanel, {
        initialData: {
          status: 'ready',
          asOfDate: '2026-11-26',
          horizonDays: 14,
          necessityFilter: 'essential',
          totalPredictedPaise: '420000',
          totalLowerPaise: '350000',
          totalUpperPaise: '490000',
          historicalDailyMedianPaise: '30000',
          dailyMadPaise: '5000',
          points: [
            {
              date: '2026-11-27',
              dayOfWeek: 5,
              predictedAmountPaise: '30000',
              lowerBoundPaise: '25000',
              upperBoundPaise: '35000',
            },
          ],
          assumptions: ['Analyzed 21 calendar days of essential expenses.'],
        },
      }),
    );
    assert.match(readyHtml, /Projected 14-Day Total/);
    assert.match(readyHtml, /₹4,200\.00/);
    assert.match(readyHtml, /27-11-2026/);

    const unavailHtml = renderToStaticMarkup(
      React.createElement(SpendingForecastPanel, {
        initialData: {
          status: 'unavailable',
          reason: 'unsupported_input',
          message: 'At least 7 days of historical expense observations are required.',
        },
      }),
    );
    assert.match(unavailHtml, /Forecast Unavailable/);
    assert.match(unavailHtml, /At least 7 days/);
  });

  it('validates commitment form inputs strictly in integer paise without floating-point errors', () => {
    const validBill = validateCommitmentFormInput({
      kind: 'recurring_bill',
      label: 'Electricity Bill',
      amountInr: '1234.56',
      cadence: 'monthly',
      dueDate: '',
      dueDayOfMonth: '10',
      merchantHint: 'bescom',
      notes: '',
    });
    assert.equal(validBill.valid, true);
    if (validBill.valid) {
      assert.equal(validBill.payload.amount_paise, '123456');
      assert.equal(validBill.payload.due_day_of_month, 10);
    }

    const badOneOff = validateCommitmentFormInput({
      kind: 'one_off_bill',
      label: 'Flight',
      amountInr: '5000',
      cadence: 'once',
      dueDate: '',
      dueDayOfMonth: '',
      merchantHint: '',
      notes: '',
    });
    assert.equal(badOneOff.valid, false);
    if (!badOneOff.valid) {
      assert.ok(badOneOff.errors.dueDate);
    }

    const badNegative = validateCommitmentFormInput({
      kind: 'recurring_bill',
      label: 'Rent',
      amountInr: '-100',
      cadence: 'monthly',
      dueDate: '',
      dueDayOfMonth: '',
      merchantHint: '',
      notes: '',
    });
    assert.equal(badNegative.valid, false);
    if (!badNegative.valid) {
      assert.ok(badNegative.errors.amountInr);
    }
  });
});
