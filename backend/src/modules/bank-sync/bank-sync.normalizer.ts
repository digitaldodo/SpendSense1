import {
  extractCounterpartyAndPaymentMethod,
  type PaymentMethod,
  type TransactionIngestionSource,
  type TransactionType,
} from '@arth/contracts';
import type { CanonicalProviderTransaction } from './bank-sync.provider.js';

const IST_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function normalizeToIstDate(isoOrDate: string | null | undefined, fallbackDate: string): string {
  if (isoOrDate && /^\d{4}-\d{2}-\d{2}$/.test(isoOrDate.trim())) {
    return isoOrDate.trim();
  }
  if (isoOrDate) {
    const parsed = new Date(isoOrDate);
    if (Number.isFinite(parsed.getTime())) {
      return IST_FORMATTER.format(parsed);
    }
  }
  return fallbackDate;
}

export function parsePaiseToSafeBigInt(raw: string): bigint {
  if (!/^-?\d+$/.test(raw)) {
    throw new Error(`Invalid integer paise string: "${raw}"`);
  }
  return BigInt(raw);
}

export function toSafeLedgerNumber(paise: bigint): number {
  if (paise > BigInt(Number.MAX_SAFE_INTEGER) || paise < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new Error(`Paise value ${paise.toString()} exceeds safe integer precision.`);
  }
  return Number(paise);
}

export interface NormalizedBankTransaction {
  externalTransactionId: string;
  providerInternalId: string;
  externalAccountId: string;
  relatedExternalAccountId: string | null;
  reversedExternalTransactionId: string | null;
  changeSeq: string;
  changeType: string;
  status: 'PENDING' | 'BOOKED' | 'FAILED' | 'REVERSED';
  operationType: string;
  direction: 'DEBIT' | 'CREDIT';
  transactionType: TransactionType;
  paymentMethod: PaymentMethod;
  amountPaise: string;
  amountPaiseNum: number;
  transactionDate: string;
  recordedAtIso: string;
  bookedAtIso: string | null;
  cleanDescription: string;
  merchantKey: string;
  statementReference: string | null;
  ingestionSource: TransactionIngestionSource;
  isSimulated: boolean;
  shouldBookIntoLedger: boolean;
}

export function normalizeProviderTransaction(
  item: CanonicalProviderTransaction,
  opts: { ingestionSource: TransactionIngestionSource; isSimulated: boolean },
): NormalizedBankTransaction {
  const amountBig = parsePaiseToSafeBigInt(item.amountPaise);
  if (amountBig <= 0n) {
    throw new Error(`Transaction ${item.externalTransactionId} must have positive amount.`);
  }

  const transactionType: TransactionType = item.direction === 'CREDIT' ? 'income' : 'expense';
  const extracted = extractCounterpartyAndPaymentMethod(item.narration, transactionType);

  let paymentMethod: PaymentMethod = extracted.paymentMethod;
  if (item.rail === 'UPI' || extracted.isUpi) {
    paymentMethod = 'upi';
  } else if (item.rail === 'CASH_TELLER' && item.direction === 'DEBIT') {
    paymentMethod = 'cash';
  } else if (paymentMethod === 'cash' && item.rail !== 'CASH_TELLER') {
    paymentMethod = 'online';
  }

  const istDate = normalizeToIstDate(item.bookedAt ?? item.createdAt, item.valueDate);
  const effectiveDate = /^\d{4}-\d{2}-\d{2}$/.test(item.valueDate) ? item.valueDate : istDate;

  const statementReference = item.referenceValue
    ? item.referenceValue.trim().slice(0, 120)
    : item.externalTransactionId.trim().slice(0, 120);

  return {
    externalTransactionId: item.externalTransactionId,
    providerInternalId: item.providerInternalId,
    externalAccountId: item.externalAccountId,
    relatedExternalAccountId: item.relatedExternalAccountId,
    reversedExternalTransactionId: item.reversedExternalTransactionId,
    changeSeq: item.changeSeq,
    changeType: item.changeType,
    status: item.status,
    operationType: item.operationType,
    direction: item.direction,
    transactionType,
    paymentMethod,
    amountPaise: amountBig.toString(),
    amountPaiseNum: toSafeLedgerNumber(amountBig),
    transactionDate: effectiveDate,
    recordedAtIso: item.bookedAt ?? item.createdAt,
    bookedAtIso: item.bookedAt,
    cleanDescription: item.narration.trim().slice(0, 240) || extracted.cleanName,
    merchantKey: extracted.merchantKey,
    statementReference,
    ingestionSource: opts.ingestionSource,
    isSimulated: opts.isSimulated,
    shouldBookIntoLedger: item.status === 'BOOKED',
  };
}
