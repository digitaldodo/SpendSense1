'use client';

import React, { useEffect, useState } from 'react';
import { formatDateHuman, formatPaiseToINR } from '@/lib/format';
import { fetchSpendingForecast } from './api';
import type { SpendingForecastResponse } from './types';

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

export interface SpendingForecastPanelProps {
  initialData?: SpendingForecastResponse | null;
  asOfDate?: string;
}

export function formatPaiseStringINR(paiseStr: string | undefined): string {
  if (!paiseStr) return '₹0.00';
  const num = Number(paiseStr);
  if (!Number.isFinite(num)) return '₹0.00';
  return formatPaiseToINR(num);
}

export function SpendingForecastPanel({
  initialData = null,
  asOfDate,
}: SpendingForecastPanelProps) {
  const [horizonDays, setHorizonDays] = useState<7 | 14 | 30>(14);
  const [necessity, setNecessity] = useState<'essential' | 'all_expense'>('essential');
  const [data, setData] = useState<SpendingForecastResponse | null>(initialData);
  const [loading, setLoading] = useState(!initialData);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (initialData) return;
    let active = true;
    fetchSpendingForecast({ horizonDays, asOfDate, necessity })
      .then((res) => {
        if (active) {
          setError(null);
          setData(res);
        }
      })
      .catch((err: unknown) => {
        if (active) {
          setError(err instanceof Error ? err.message : 'Unable to load spending forecast.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [horizonDays, asOfDate, necessity, initialData]);

  const handleNecessityChange = (mode: 'essential' | 'all_expense') => {
    if (mode === necessity) return;
    setLoading(true);
    setError(null);
    setNecessity(mode);
  };

  const handleHorizonChange = (days: 7 | 14 | 30) => {
    if (days === horizonDays) return;
    setLoading(true);
    setError(null);
    setHorizonDays(days);
  };

  const points = data?.points ?? [];
  const maxUpper = points.reduce((max, pt) => {
    const u = Number(pt.upperBoundPaise || 0);
    return u > max ? u : max;
  }, 1);

  return (
    <section
      aria-label="Spending Forecast"
      className="p-5 bg-[var(--bg-surface)] border border-[var(--border-hairline)] rounded-xl space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">
            Rolling Spending Forecast
          </h2>
          <p className="text-xs text-[var(--text-muted)] mt-0.5">
            Deterministic median &amp; day-of-week IQR range (internal transfers excluded)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-subtle)] p-0.5 text-xs">
            {(['essential', 'all_expense'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => handleNecessityChange(mode)}
                className={`px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                  necessity === mode
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                {mode === 'essential' ? 'Essential Only' : 'All Expenses'}
              </button>
            ))}
          </div>

          <div className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-subtle)] p-0.5 text-xs">
            {([7, 14, 30] as const).map((days) => (
              <button
                key={days}
                type="button"
                onClick={() => handleHorizonChange(days)}
                className={`px-2.5 py-1 rounded-md font-mono font-medium transition-colors cursor-pointer ${
                  horizonDays === days
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                {days}d
              </button>
            ))}
          </div>
        </div>
      </div>

      {loading && (
        <div className="p-4 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-xs text-[var(--text-muted)]">
          Calculating rolling spending forecast…
        </div>
      )}

      {!loading && error && (
        <div className="p-4 rounded-lg border border-[var(--expense-border)] bg-[var(--expense-bg)] text-xs text-[var(--expense-fg)]">
          {error}
        </div>
      )}

      {!loading && !error && data?.status === 'unavailable' && (
        <div className="p-4 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-subtle)] text-xs text-[var(--text-secondary)] space-y-1">
          <p className="font-semibold text-[var(--text-primary)]">Forecast Unavailable</p>
          <p>{data.message || 'At least 7 days of historical expense observations are required.'}</p>
        </div>
      )}

      {!loading && !error && data?.status === 'ready' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="p-3.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
              <div className="text-[11px] text-[var(--text-muted)] uppercase tracking-wide font-semibold">
                Projected {data.horizonDays}-Day Total
              </div>
              <div className="text-lg font-bold font-mono tabular-nums text-[var(--text-primary)] mt-1">
                {formatPaiseStringINR(data.totalPredictedPaise)}
              </div>
            </div>

            <div className="p-3.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
              <div className="text-[11px] text-[var(--text-muted)] uppercase tracking-wide font-semibold">
                Uncertainty Range
              </div>
              <div className="text-sm font-semibold font-mono tabular-nums text-[var(--text-secondary)] mt-1.5">
                {formatPaiseStringINR(data.totalLowerPaise)} – {formatPaiseStringINR(data.totalUpperPaise)}
              </div>
            </div>

            <div className="p-3.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
              <div className="text-[11px] text-[var(--text-muted)] uppercase tracking-wide font-semibold">
                Daily Median / MAD
              </div>
              <div className="text-sm font-semibold font-mono tabular-nums text-[var(--text-secondary)] mt-1.5">
                {formatPaiseStringINR(data.historicalDailyMedianPaise)} (±{formatPaiseStringINR(data.dailyMadPaise)})
              </div>
            </div>
          </div>

          {points.length > 0 && (
            <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
              {points.slice(0, 14).map((pt) => {
                const pred = Number(pt.predictedAmountPaise || 0);
                const pct = Math.min(100, Math.max(4, Math.round((pred / maxUpper) * 100)));
                return (
                  <div key={pt.date} className="grid grid-cols-[110px_1fr_140px] items-center gap-3 text-xs">
                    <span className="font-mono text-[var(--text-muted)]">
                      {formatDateHuman(pt.date)} ({DAY_NAMES[pt.dayOfWeek] ?? ''})
                    </span>
                    <div className="h-2 rounded-full bg-[var(--bg-surface-subtle)] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[var(--brand-evergreen)]"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <span className="text-right font-mono tabular-nums text-[var(--text-primary)]">
                      {formatPaiseStringINR(pt.predictedAmountPaise)}
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          {data.assumptions && data.assumptions.length > 0 && (
            <ul className="text-[11px] text-[var(--text-muted)] space-y-1 border-t border-[var(--border-hairline)] pt-3">
              {data.assumptions.map((item, idx) => (
                <li key={idx}>• {item}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
