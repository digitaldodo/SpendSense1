import type {
  CashFlowCommitmentDTO,
  CreateCommitmentPayload,
  SafeToSpendResponse,
  SafeToSpendWhatIfParams,
} from './types';

export async function fetchSafeToSpend(
  params?: SafeToSpendWhatIfParams,
): Promise<SafeToSpendResponse> {
  const qs = new URLSearchParams();
  if (params?.asOfDate) qs.set('as_of', params.asOfDate);
  if (params?.extraIncomePaise) qs.set('extra_income_paise', params.extraIncomePaise);
  if (params?.extraExpensePaise) qs.set('extra_expense_paise', params.extraExpensePaise);
  if (params?.bufferOverridePaise !== undefined) {
    qs.set('buffer_override_paise', params.bufferOverridePaise);
  }
  if (params?.excludeIds && params.excludeIds.length > 0) {
    qs.set('exclude_ids', params.excludeIds.join(','));
  }

  const query = qs.toString();
  const res = await fetch(
    `/api/backend/planning/safe-to-spend${query ? `?${query}` : ''}`,
    {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    },
  );

  const payload = (await res.json().catch(() => null)) as SafeToSpendResponse | { message?: string } | null;
  if (res.status === 422 && payload && 'status' in payload) {
    return payload;
  }
  if (!res.ok) {
    const message = payload && 'message' in payload && payload.message
      ? payload.message
      : `Failed to load Safe-to-Spend (${res.status})`;
    throw new Error(message);
  }
  return payload as SafeToSpendResponse;
}

export async function fetchCommitments(): Promise<CashFlowCommitmentDTO[]> {
  const res = await fetch('/api/backend/planning/safe-to-spend/commitments', {
    method: 'GET',
    headers: { Accept: 'application/json' },
    cache: 'no-store',
  });
  const payload = (await res.json().catch(() => null)) as { commitments?: CashFlowCommitmentDTO[]; message?: string } | null;
  if (!res.ok) {
    throw new Error(payload?.message || `Failed to load commitments (${res.status})`);
  }
  return payload?.commitments ?? [];
}

export async function createCommitment(
  input: CreateCommitmentPayload,
): Promise<CashFlowCommitmentDTO> {
  const res = await fetch('/api/backend/planning/safe-to-spend/commitments', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(input),
    cache: 'no-store',
  });
  const payload = (await res.json().catch(() => null)) as { commitment?: CashFlowCommitmentDTO; message?: string } | null;
  if (!res.ok || !payload?.commitment) {
    throw new Error(payload?.message || `Failed to save commitment (${res.status})`);
  }
  return payload.commitment;
}

export async function toggleCommitmentActive(
  id: string,
  isActive: boolean,
): Promise<CashFlowCommitmentDTO> {
  const res = await fetch(`/api/backend/planning/safe-to-spend/commitments/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ is_active: isActive }),
    cache: 'no-store',
  });
  const payload = (await res.json().catch(() => null)) as { commitment?: CashFlowCommitmentDTO; message?: string } | null;
  if (!res.ok || !payload?.commitment) {
    throw new Error(payload?.message || `Failed to update commitment (${res.status})`);
  }
  return payload.commitment;
}

export async function deleteCommitment(id: string): Promise<void> {
  const res = await fetch(`/api/backend/planning/safe-to-spend/commitments/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: { Accept: 'application/json' },
    cache: 'no-store',
  });
  if (!res.ok) {
    const payload = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(payload?.message || `Failed to delete commitment (${res.status})`);
  }
}
