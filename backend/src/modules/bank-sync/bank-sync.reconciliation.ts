export type ReconciliationDecision =
  | {
      kind: 'AUTO_LINK';
      relationship: 'transfer_pair' | 'card_settlement' | 'refund_of' | 'reversal_of';
      targetTransactionId: string;
      fromAccountId?: string;
      toAccountId?: string;
      explanation: string;
    }
  | {
      kind: 'FLAG_REVIEW';
      reviewType: 'AMBIGUOUS_TRANSFER' | 'AMBIGUOUS_REFUND' | 'UNMATCHED_REVERSAL' | 'AMBIGUOUS_DUPLICATE';
      candidateTransactionIds: string[];
      reason: string;
    }
  | {
      kind: 'NONE';
    };

export interface CandidateLedgerRow {
  id: string;
  account_id: string | null;
  account_type?: string | null;
  type: 'income' | 'expense';
  amount_paise: string;
  transaction_date: string;
  statement_reference: string | null;
  already_linked: boolean;
}

function absDateDiffDays(dateA: string, dateB: string): number {
  const a = new Date(`${dateA}T00:00:00.000Z`).getTime();
  const b = new Date(`${dateB}T00:00:00.000Z`).getTime();
  return Math.abs(Math.round((a - b) / 86_400_000));
}

/**
 * Evaluates conservative reconciliation rules.
 * Automatically links strictly unambiguous pairs; routes all ambiguous or
 * missing counterpart matches to the explicit review queue instead of guessing.
 */
export function evaluateReconciliationCandidates(params: {
  newTxId: string;
  newTxType: 'income' | 'expense';
  newAccountId: string;
  newAccountType: string;
  newAmountPaise: string;
  newDate: string;
  newOperationType: string;
  reversedTargetInternalId?: string | null;
  candidates: readonly CandidateLedgerRow[];
}): ReconciliationDecision {
  // 1. Direct reversal link when target internal ID is resolved unambiguously
  if (params.newOperationType === 'REVERSAL') {
    if (params.reversedTargetInternalId) {
      return {
        kind: 'AUTO_LINK',
        relationship: 'reversal_of',
        targetTransactionId: params.reversedTargetInternalId,
        explanation: 'Matched reversal entry directly to its referenced provider transaction.',
      };
    }
    return {
      kind: 'FLAG_REVIEW',
      reviewType: 'UNMATCHED_REVERSAL',
      candidateTransactionIds: [],
      reason: 'Reversal transaction could not be matched to an existing booked transaction.',
    };
  }

  // 2. Refund matching against unlinked opposite-direction debits within 30 days
  if (params.newOperationType === 'REFUND' && params.newTxType === 'income') {
    const refundMatches = params.candidates.filter(
      (c) =>
        !c.already_linked &&
        c.id !== params.newTxId &&
        c.account_id === params.newAccountId &&
        c.type === 'expense' &&
        BigInt(c.amount_paise) >= BigInt(params.newAmountPaise) &&
        absDateDiffDays(c.transaction_date, params.newDate) <= 30,
    );

    const exactAmountMatches = refundMatches.filter((c) => c.amount_paise === params.newAmountPaise);
    if (exactAmountMatches.length === 1) {
      return {
        kind: 'AUTO_LINK',
        relationship: 'refund_of',
        targetTransactionId: exactAmountMatches[0].id,
        explanation: 'Unambiguously matched refund credit to exact original purchase.',
      };
    }
    if (exactAmountMatches.length > 1 || refundMatches.length > 1) {
      return {
        kind: 'FLAG_REVIEW',
        reviewType: 'AMBIGUOUS_REFUND',
        candidateTransactionIds: (exactAmountMatches.length > 1 ? exactAmountMatches : refundMatches).map((c) => c.id),
        reason: 'Multiple prior purchases could match this refund; queued for user confirmation.',
      };
    }
    return { kind: 'NONE' };
  }

  // 3. Cross-account internal transfer / credit card settlement matching (within +/- 2 days, exact amount)
  const transferEligible =
    params.newOperationType.includes('TRANSFER') ||
    params.newOperationType === 'NEFT_TRANSFER' ||
    params.newOperationType === 'IMPS_TRANSFER' ||
    params.newOperationType === 'DEPOSIT' ||
    params.newOperationType === 'WITHDRAWAL';

  if (transferEligible) {
    const xferMatches = params.candidates.filter(
      (c) =>
        !c.already_linked &&
        c.id !== params.newTxId &&
        c.account_id !== null &&
        c.account_id !== params.newAccountId &&
        c.type !== params.newTxType &&
        c.amount_paise === params.newAmountPaise &&
        absDateDiffDays(c.transaction_date, params.newDate) <= 2,
    );

    if (xferMatches.length === 1) {
      const other = xferMatches[0];
      const isCardSettlement =
        (params.newAccountType === 'credit_card') !== (other.account_type === 'credit_card');
      return {
        kind: 'AUTO_LINK',
        relationship: isCardSettlement ? 'card_settlement' : 'transfer_pair',
        targetTransactionId: other.id,
        fromAccountId: params.newTxType === 'expense' ? params.newAccountId : other.account_id!,
        toAccountId: params.newTxType === 'income' ? params.newAccountId : other.account_id!,
        explanation: isCardSettlement
          ? 'Unambiguously linked bank payment and credit-card settlement.'
          : 'Unambiguously linked self-transfer between two owned accounts.',
      };
    }

    if (xferMatches.length > 1) {
      return {
        kind: 'FLAG_REVIEW',
        reviewType: 'AMBIGUOUS_TRANSFER',
        candidateTransactionIds: xferMatches.map((c) => c.id),
        reason: 'Multiple opposite-sign transactions on distinct accounts matched amount/date; queued for review.',
      };
    }
  }

  return { kind: 'NONE' };
}
