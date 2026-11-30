import type { SpendingForecastResponse } from './types';

export async function fetchSpendingForecast(params?: {
  horizonDays?: number;
  asOfDate?: string;
  necessity?: 'essential' | 'all_expense';
}): Promise<SpendingForecastResponse> {
  const qs = new URLSearchParams();
  if (params?.horizonDays) qs.set('horizon_days', String(params.horizonDays));
  if (params?.asOfDate) qs.set('as_of', params.asOfDate);
  if (params?.necessity) qs.set('necessity', params.necessity);

  const query = qs.toString();
  const res = await fetch(
    `/api/backend/planning/spending-forecast${query ? `?${query}` : ''}`,
    {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    },
  );

  const payload = (await res.json().catch(() => null)) as SpendingForecastResponse | { message?: string } | null;
  if (res.status === 422 && payload && 'status' in payload) {
    return payload;
  }
  if (!res.ok) {
    const message = payload && 'message' in payload && payload.message
      ? payload.message
      : `Failed to load spending forecast (${res.status})`;
    throw new Error(message);
  }
  return payload as SpendingForecastResponse;
}
