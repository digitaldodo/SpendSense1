import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Service } from '../application/service.js';
import { SpendingForecastProvider } from '../adapters/provider.js';
import { computeSpendingForecast } from '../domain/index.js';
import type { Paise } from '../../../shared/contracts.js';

describe('spending-forecast scaffold', () => {
  it('stays unavailable until its owner enables the module and configures a provider', async () => {
    assert.deepEqual(await new Service().evaluate({} as never), { status: 'unavailable', reason: 'feature_disabled' });
  });
});

describe('spending-forecast deterministic domain engine', () => {
  it('returns unavailable on insufficient history (< 7 days) or invalid horizon', () => {
    const shortHistory = computeSpendingForecast({
      asOfDate: '2026-11-10',
      horizonDays: 14,
      dailySeries: [
        { date: '2026-11-08', amountPaise: 50_000n },
        { date: '2026-11-09', amountPaise: 60_000n },
        { date: '2026-11-10', amountPaise: 55_000n },
      ],
    });
    assert.deepEqual(shortHistory, { status: 'unavailable', reason: 'unsupported_input' });

    const badHorizon = computeSpendingForecast({
      asOfDate: '2026-11-10',
      horizonDays: 0,
      dailySeries: [],
    });
    assert.deepEqual(badHorizon, { status: 'unavailable', reason: 'unsupported_input' });
  });

  it('produces deterministic integer-paise daily points with bounded uncertainty intervals', () => {
    const transactions = Array.from({ length: 21 }, (_, idx) => ({
      id: `tx-${idx}`,
      transactionDate: `2026-11-${String(idx + 1).padStart(2, '0')}`,
      amountPaise: idx % 7 === 0 ? 40_000n : 20_000n,
      type: 'expense' as const,
      necessity: 'essential' as const,
      isInternalTransfer: false,
    }));

    // Add a large confirmed transfer that must be excluded
    transactions.push({
      id: 'tx-transfer',
      transactionDate: '2026-11-15',
      amountPaise: 10_000_000n,
      type: 'expense',
      necessity: 'essential',
      isInternalTransfer: true,
    });

    const result = computeSpendingForecast({
      asOfDate: '2026-11-21',
      horizonDays: 7,
      transactions,
      necessityFilter: 'essential',
    });

    assert.equal(result.status, 'ready');
    assert.equal(result.value.points.length, 7);
    assert.equal(result.value.excludedTransferCount, 1);
    assert.equal(result.value.observedDaysCount, 21);

    for (const point of result.value.points) {
      assert.ok(point.lowerBoundPaise >= 0n);
      assert.ok(point.lowerBoundPaise <= point.predictedAmountPaise);
      assert.ok(point.predictedAmountPaise <= point.upperBoundPaise);
    }

    assert.equal(
      result.value.totalPredictedPaise,
      result.value.points.reduce((acc, p) => acc + p.predictedAmountPaise, 0n),
    );
  });

  it('adapts legacy SpendingForecastProvider input cleanly', async () => {
    const provider = new SpendingForecastProvider();
    const out = await provider.evaluate({
      horizonDays: 5,
      dailySeries: [
        { date: '2026-11-01', amountPaise: 10_000 as Paise },
        { date: '2026-11-02', amountPaise: 12_000 as Paise },
        { date: '2026-11-03', amountPaise: 11_000 as Paise },
        { date: '2026-11-04', amountPaise: 10_500 as Paise },
        { date: '2026-11-05', amountPaise: 13_000 as Paise },
        { date: '2026-11-06', amountPaise: 11_500 as Paise },
        { date: '2026-11-07', amountPaise: 12_500 as Paise },
      ],
    });
    assert.equal(out.points.length, 5);
    assert.ok(typeof out.errorEstimate === 'number');
  });
});
