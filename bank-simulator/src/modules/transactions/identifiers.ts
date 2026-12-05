import { randomBytes } from 'node:crypto';
import { v7 as uuidv7 } from 'uuid';

export type ReferenceType =
  | 'UTR'
  | 'UPI_RRN'
  | 'NEFT_UTR'
  | 'IMPS_RRN'
  | 'INTERNAL_REF'
  | 'FEE_REF'
  | 'REVERSAL_REF';

const REF_PREFIX: Record<ReferenceType, string> = {
  UTR: 'BSIMUTR',
  UPI_RRN: 'BSIMUPI',
  NEFT_UTR: 'BSIMNEFT',
  IMPS_RRN: 'BSIMIMPS',
  INTERNAL_REF: 'BSIMINT',
  FEE_REF: 'BSIMFEE',
  REVERSAL_REF: 'BSIMREV',
};

export function generateExternalTransactionId(): string {
  const fullUuidHex = uuidv7().replace(/-/g, '').toUpperCase();
  return `BSIM-TXN-${fullUuidHex}`;
}

export function generateSyntheticReference(
  refType: ReferenceType,
  istDate: string,
): string {
  const compactDate = istDate.replace(/-/g, '');
  const entropy = randomBytes(8).toString('hex').toUpperCase();
  return `${REF_PREFIX[refType]}${compactDate}${entropy}`;
}

export function maskAccountNumber(accountNumber: string): string {
  const cleaned = accountNumber.trim();
  const tail = cleaned.slice(-4);
  return `XXXX${tail}`;
}
