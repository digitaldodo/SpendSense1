import { parseNonNegativeINRToPaise } from '@arth/contracts';
import type {
  CashFlowCommitmentKind,
  CommitmentCadence,
  CreateCommitmentPayload,
} from './types';

export interface CommitmentFormDraft {
  kind: CashFlowCommitmentKind;
  label: string;
  amountInr: string;
  cadence: CommitmentCadence;
  dueDate: string;
  dueDayOfMonth: string;
  merchantHint: string;
  notes: string;
}

export type CommitmentFormValidationResult =
  | { valid: true; payload: CreateCommitmentPayload }
  | { valid: false; errors: Record<string, string> };

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidIsoDate(val: string): boolean {
  if (!ISO_DATE_RE.test(val)) return false;
  const d = new Date(`${val}T00:00:00.000Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === val;
}

export function parseOptionalInrToPaiseString(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return parseNonNegativeINRToPaise(trimmed).toString();
  } catch {
    return null;
  }
}

export function validateCommitmentFormInput(
  draft: CommitmentFormDraft,
): CommitmentFormValidationResult {
  const errors: Record<string, string> = {};

  const label = draft.label.trim();
  if (label.length < 1 || label.length > 120) {
    errors.label = 'Label must be between 1 and 120 characters.';
  }

  let amountPaise = '0';
  if (draft.kind !== 'pay_cycle_config' || draft.amountInr.trim().length > 0) {
    try {
      const parsed = parseNonNegativeINRToPaise(draft.amountInr);
      if (draft.kind !== 'cash_buffer' && draft.kind !== 'pay_cycle_config' && parsed <= 0n) {
        errors.amountInr = 'Amount must be greater than ₹0.00.';
      }
      amountPaise = parsed.toString();
    } catch (err: unknown) {
      errors.amountInr = err instanceof Error ? err.message : 'Enter a valid non-negative INR amount.';
    }
  }

  let dueDate: string | null = null;
  if (draft.dueDate.trim()) {
    if (!isValidIsoDate(draft.dueDate.trim())) {
      errors.dueDate = 'Enter a valid YYYY-MM-DD date.';
    } else {
      dueDate = draft.dueDate.trim();
    }
  }
  if (draft.kind === 'one_off_bill' && !dueDate) {
    errors.dueDate = 'Due date is required for a one-off bill.';
  }

  let dueDayOfMonth: number | null = null;
  if (draft.dueDayOfMonth.trim()) {
    const num = Number(draft.dueDayOfMonth.trim());
    if (!Number.isInteger(num) || num < 1 || num > 31) {
      errors.dueDayOfMonth = 'Day of month must be between 1 and 31.';
    } else {
      dueDayOfMonth = num;
    }
  }
  if (draft.kind === 'pay_cycle_config' && dueDayOfMonth === null) {
    errors.dueDayOfMonth = 'Salary / cycle start day (1–31) is required.';
  }

  const merchantHint = draft.merchantHint.trim() || null;
  if (merchantHint && merchantHint.length > 120) {
    errors.merchantHint = 'Merchant hint cannot exceed 120 characters.';
  }

  const notes = draft.notes.trim() || null;
  if (notes && notes.length > 500) {
    errors.notes = 'Notes cannot exceed 500 characters.';
  }

  if (Object.keys(errors).length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    payload: {
      kind: draft.kind,
      label,
      amount_paise: amountPaise,
      cadence: draft.kind === 'one_off_bill' ? 'once' : draft.cadence,
      due_date: dueDate,
      due_day_of_month: dueDayOfMonth,
      merchant_hint: merchantHint,
      notes,
    },
  };
}
