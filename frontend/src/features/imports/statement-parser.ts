import { detectStatementAdapter, findHeaderColumn } from './statement-adapters';
import { assessPossibleDuplicate } from '../categorization/duplicates';
import type { PaymentMethod } from '@arth/contracts';
import { extractCounterpartyAndPaymentMethod } from '../categorization/upi-parser';

import {
  reconcileStatementWithLedger,
  type StatementReconciliationMatch,
  type ExistingLedgerTransaction,
} from './historical-reconciliation';
import type { RecurringPatternResult } from '../categorization/recurring-detector';

export type StatementKind = 'income' | 'expense';
export type ImportReviewState = 'new' | 'possible_duplicate' | 'ambiguous' | 'needs_review' | 'imported' | 'skipped';

export type RowClassification =
  | 'new'
  | 'already_recorded'
  | 'possible_duplicate'
  | 'internal_transfer'
  | 'income'
  | 'refund'
  | 'reversal'
  | 'credit_card_settlement'
  | 'ambiguous'
  | 'needs_review'
  | 'extraction_problem';

export interface ParsedStatementRow {
  key: string;
  date: string;
  rawDate?: string;
  valueDate?: string | null;
  description: string;
  cleanMerchant?: string;
  merchantKey?: string;
  rawNarration?: string;
  amount: string;
  amountPaise: number;
  type: StatementKind;
  paymentMethod: PaymentMethod;
  reference: string | null;
  balance: string | null;
  state: ImportReviewState;
  classification?: RowClassification;
  confidence: 'high' | 'medium' | 'low';
  ocrConfidence?: number;
  selected: boolean;
  categoryId: string;
  necessity?: 'essential' | 'optional' | 'luxury' | null;
  warning?: string;
  exclusionReason?: string;
  matchedLedger?: StatementReconciliationMatch;
  sourceFingerprint?: string;
  includedAnyway?: boolean;
  userSkipped?: boolean;
  recurringPattern?: RecurringPatternResult | null;
}

export interface StatementSummary {
  detectedCount: number;
  newCount: number;
  alreadyRecordedCount: number;
  selectedCount: number;
  skippedCount: number;
  skippedByReason: {
    possible_duplicate: number;
    ambiguous: number;
    balance_mismatch: number;
    deselected: number;
    import_error: number;
  };
  transferCount: number;
  incomeCount: number;
  refundCount: number;
  needsReviewCount: number;
  totalDebitsPaise: string;
  totalCreditsPaise: string;
  openingBalancePaise: string | null;
  closingBalancePaise: string | null;
  reconciliationDifferencePaise: string | null;
  isReconciled: boolean | null;
}

export interface StatementParseResult {
  rows: ParsedStatementRow[];
  bank: string;
  adapterId: string;
  adapterValidation: 'fixture_verified' | 'synthetic_fixture' | 'unverified';
  warnings: string[];
  period: { start: string; end: string } | null;
  ocrRequired?: boolean;
  ocrConfidence?: number;
  openingBalancePaise?: string | null;
  closingBalancePaise?: string | null;
  reconciliationDifferencePaise?: string | null;
  isReconciled?: boolean | null;
  mappingRequired?: boolean;
  sourceTable?: string[][];
  summary?: StatementSummary;
}

export type StatementColumnMapping = {
  headerIndex: number;
  date: number;
  valueDate: number | null;
  description: number;
  debit: number | null;
  credit: number | null;
  amount: number | null;
  type: number | null;
  reference: number | null;
  balance: number | null;
};

const normal = (value: unknown) => String(value ?? '').trim().replace(/\s+/g, ' ');
const keyText = (value: unknown) => normal(value).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export function parseIndianAmount(value: unknown): { amount: string; amountPaise: number } {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const isNegative = value < 0;
    const absVal = Math.abs(value);
    const fixed = absVal.toFixed(2);
    const paise = Math.round(absVal * 100);
    return { amount: `${isNegative ? '-' : ''}${fixed}`, amountPaise: paise };
  }
  let text = normal(value).replace(/₹|Rs\.?/gi, '').replace(/\s/g, '');
  const negative = /^\(.*\)$/.test(text) || text.startsWith('-');
  text = text.replace(/[(),]/g, '').replace(/^-/, '');
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) throw new Error('Amount is not a valid INR value');
  const [whole, fraction = ''] = text.split('.');
  const exactPaise = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
  const paise = Number(exactPaise);
  if (!Number.isSafeInteger(paise)) throw new Error('Amount is outside the safe paise range');
  const normalizedAmount = `${whole}.${fraction.padEnd(2, '0')}`;
  return { amount: `${negative ? '-' : ''}${normalizedAmount}`, amountPaise: paise };
}

/** Parse a statement balance value while preserving negative overdraft signs. */
function parseSignedBalancePaise(value: unknown): bigint {
  const parsed = parseIndianAmount(value);
  const mag = BigInt(parsed.amountPaise);
  return String(parsed.amount).startsWith('-') ? -mag : mag;
}

/** Extract signed opening or closing balance paise from statement metadata cells. */
function extractMetadataBalancePaise(values: unknown[]): string | null {
  for (const cell of values) {
    try {
      return parseSignedBalancePaise(cell).toString();
    } catch {}
  }
  const joined = values.filter(Boolean).map((v) => String(v).trim()).join(' ');
  const m = /(?:opening\s*bal(?:ance)?|closing\s*bal(?:ance)?|brought\s*forward|carried\s*forward|balance\s*[bc]\/?f)[:\s-]*(?:Rs\.?|INR|₹)?\s*([-+]?(?:\d{1,3}(?:,\d{2,3})+|\d+)(?:\.\d{1,2})?)/i.exec(joined);
  if (m) {
    try {
      return parseSignedBalancePaise(m[1]).toString();
    } catch {}
  }
  return null;
}

const isTimeOrMeridiemToken = (text: string): boolean => {
  const clean = text.trim();
  return /^\d{1,2}:\d{2}(?::\d{2})?(?:\s*(?:AM|PM))?$/i.test(clean) || /^(?:AM|PM)$/i.test(clean);
};

const MONTH_MAP: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

export function parseIndianDate(value: unknown, formatPreference: 'dmy' | 'mdy' = 'dmy'): string {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return validDate(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate());
  }

  // Handle native Excel numeric serial dates (e.g. 45245)
  if (typeof value === 'number' && Number.isFinite(value) && value >= 1000 && value <= 100000) {
    const epoch = new Date(Date.UTC(1899, 11, 30));
    const d = new Date(epoch.getTime() + Math.round(value * 86400 * 1000));
    return validDate(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  }

  let text = normal(value);
  if (!text) throw new Error('Date value is missing or empty');

  // Excel serial date passed as 5-digit string without punctuation
  if (/^\d{5}$/.test(text)) {
    const num = Number(text);
    if (num >= 20000 && num <= 90000) {
      const epoch = new Date(Date.UTC(1899, 11, 30));
      const d = new Date(epoch.getTime() + Math.round(num * 86400 * 1000));
      return validDate(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
    }
  }

  // Strip non-date prefixes like "Dt:", "Date:", "Txn Dt:", "Txn Date:", "Value Dt:"
  text = text.replace(/^(?:txn\s*date|trans(?:action)?\s*date|value\s*date|txn\s*dt|value\s*dt|date|dt)[:\s-]+/i, '').trim();

  // Strip trailing timestamps like " 14:30:25" or " 14:30"
  text = text.replace(/\s+\d{1,2}:\d{2}(?::\d{2})?(?:\s*(?:AM|PM))?$/i, '').trim();

  // Remove ordinal suffixes: 21st, 1st, 2nd, 3rd, 22nd, etc. -> 21, 1, 2, 3, 22
  text = text.replace(/\b(\d{1,2})(?:st|nd|rd|th)\b/gi, '$1');

  // OCR character cleaning on numeric segments: replace O/o with 0, and l/I with 1
  if (/[\d\/\-\.]/.test(text) && !/[a-zA-Z]{4,}/.test(text)) {
    text = text.replace(/(^|[\/\-\.\s])([OlI0-9]+)([\/\-\.\s]|$)/g, (_m, p1, token, p3) => {
      if (/^oct$/i.test(token)) return `${p1}${token}${p3}`;
      const cleaned = token
        .replace(/[Oo]/g, '0')
        .replace(/[lI]/g, '1');
      return `${p1}${cleaned}${p3}`;
    });
  }

  // 1. ISO format: YYYY-MM-DD or YYYY/MM/DD or YYYY.MM.DD
  const iso = /(?:^|[^\d])(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/.exec(text);
  if (iso) return validDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));

  // 2. Named month format: 15-Nov-2026, 15/Nov/2026, 15 Nov 2026, 15.Nov.2026, 15-Nov-26
  const named = /(?:^|[^\d])(\d{1,2})[-\s/.]?([A-Za-z]{3,})[-\s/.]?(\d{4}|\d{2})(?!\d)/i.exec(text);
  if (named) {
    const monthKey = named[2].slice(0, 3).toLowerCase();
    const month = MONTH_MAP[monthKey];
    if (month) {
      const year = Number(named[3]) < 100 ? 2000 + Number(named[3]) : Number(named[3]);
      return validDate(year, month, Number(named[1]));
    }
  }

  // 3. Named month prefix: Nov 15, 2026 or November 15 2026
  const namedPrefix = /([A-Za-z]{3,})[-\s/.]?(\d{1,2})[,\s/.-]+(\d{4}|\d{2})(?!\d)/i.exec(text);
  if (namedPrefix) {
    const monthKey = namedPrefix[1].slice(0, 3).toLowerCase();
    const month = MONTH_MAP[monthKey];
    if (month) {
      const year = Number(namedPrefix[3]) < 100 ? 2000 + Number(namedPrefix[3]) : Number(namedPrefix[3]);
      return validDate(year, month, Number(namedPrefix[2]));
    }
  }

  // 4. Numeric format: DD/MM/YYYY, DD-MM-YYYY, DD.MM.YYYY, DD MM YYYY, DD/MM/YY, etc.
  const numeric = /(?:^|[^\d])(\d{1,2})[-/.\s](\d{1,2})[-/.\s](\d{4}|\d{2})(?!\d)/.exec(text);
  if (numeric) {
    const year = Number(numeric[3]) < 100 ? 2000 + Number(numeric[3]) : Number(numeric[3]);
    let day = Number(numeric[1]);
    let month = Number(numeric[2]);

    if (formatPreference === 'mdy' || (month > 12 && day <= 12)) {
      const temp = day;
      day = month;
      month = temp;
    }

    return validDate(year, month, day);
  }

  // 5. Compact 8-digit date format: DDMMYYYY or YYYYMMDD
  const compact8 = /(?:^|[^\d])(\d{8})(?!\d)/.exec(text);
  if (compact8) {
    const dStr = compact8[1];
    const yearPrefix = Number(dStr.slice(0, 4));
    if (yearPrefix >= 1990 && yearPrefix <= 2099) {
      const y = yearPrefix;
      const m = Number(dStr.slice(4, 6));
      const d = Number(dStr.slice(6, 8));
      try {
        return validDate(y, m, d);
      } catch {}
    }
    const d = Number(dStr.slice(0, 2));
    const m = Number(dStr.slice(2, 4));
    const y = Number(dStr.slice(4, 8));
    try {
      return validDate(y, m, d);
    } catch {}
  }

  throw new Error('Date format is not recognized');
}

function validDate(year: number, month: number, day: number): string {
  if (year < 1970 || year > 2100) throw new Error('Year is outside reasonable range (1970-2100)');
  if (month < 1 || month > 12) throw new Error('Month is invalid');
  if (day < 1 || day > 31) throw new Error('Day is invalid');
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) {
    throw new Error(`Invalid calendar date: ${year}-${month.toString().padStart(2, '0')}-${day.toString().padStart(2, '0')}`);
  }
  return `${year.toString().padStart(4, '0')}-${month.toString().padStart(2, '0')}-${day.toString().padStart(2, '0')}`;
}

export function inferTableDateFormat(table: string[][], dateCol: number): 'dmy' | 'mdy' {
  if (dateCol < 0) return 'dmy';
  let hasFirstAbove12 = false;
  let hasSecondAbove12 = false;
  for (let i = 1; i < table.length; i++) {
    const row = table[i];
    if (!row || dateCol >= row.length) continue;
    const text = String(row[dateCol] ?? '').trim();
    const match = /^(\d{1,2})[-/.\s](\d{1,2})[-/.\s](\d{4}|\d{2})/.exec(text);
    if (match) {
      const n1 = Number(match[1]);
      const n2 = Number(match[2]);
      if (n1 > 12 && n2 <= 12) hasFirstAbove12 = true;
      if (n2 > 12 && n1 <= 12) hasSecondAbove12 = true;
    }
  }
  if (hasFirstAbove12 && !hasSecondAbove12) return 'dmy';
  if (hasSecondAbove12 && !hasFirstAbove12) return 'mdy';
  return 'dmy';
}

export function parseCsv(text: unknown): string[][] {
  const content = typeof text === 'string' ? text : String(text ?? '');
  if (!content.trim()) return [];
  const firstLine = content.split('\n')[0] || '';
  const delimiter = [',', '\t', ';'].sort((a, b) => (firstLine.split(b).length - firstLine.split(a).length))[0];
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < content.length; i++) {
    const char = content[i];
    if (char === '"') {
      if (quoted && content[i + 1] === '"') { cell += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && char === delimiter) { row.push(cell); cell = ''; }
    else if (!quoted && (char === '\n' || char === '\r')) {
      if (char === '\r' && content[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((v) => Boolean(v && typeof v === 'string' && v.trim()))) rows.push(row);
      row = [];
    } else cell += char;
  }
  if (quoted) throw new Error('CSV file has an unmatched quotation mark. Export the statement again and retry.');
  if (cell || row.length) {
    row.push(cell);
    if (row.some((v) => Boolean(v && typeof v === 'string' && v.trim()))) rows.push(row);
  }
  return rows;
}

export function computeStatementSummary(
  rows: ParsedStatementRow[],
  openingPaise: string | null,
  closingPaise: string | null,
  accountType: 'bank' | 'credit_card' = 'bank',
): StatementSummary {
  let debits = 0n;
  let credits = 0n;
  let newCount = 0;
  let alreadyRecorded = 0;
  let selectedCount = 0;
  let transferCount = 0;
  let incomeCount = 0;
  let refundCount = 0;
  let needsReviewCount = 0;

  const skippedReasons = {
    possible_duplicate: 0,
    ambiguous: 0,
    balance_mismatch: 0,
    deselected: 0,
    import_error: 0,
  };

  for (const row of rows) {
    if (row.type === 'expense') debits += BigInt(row.amountPaise);
    else credits += BigInt(row.amountPaise);

    if (row.classification === 'new') newCount++;
    if (row.classification === 'already_recorded') alreadyRecorded++;
    if (row.classification === 'internal_transfer' || row.classification === 'credit_card_settlement') transferCount++;
    if (row.classification === 'income') incomeCount++;
    if (row.classification === 'refund' || row.classification === 'reversal') refundCount++;
    if (row.classification === 'needs_review' || row.classification === 'extraction_problem') needsReviewCount++;

    if (row.selected) {
      selectedCount++;
    } else {
      if (row.state === 'possible_duplicate' || row.classification === 'possible_duplicate' || row.classification === 'already_recorded') {
        skippedReasons.possible_duplicate++;
      } else if (row.state === 'ambiguous' || row.classification === 'internal_transfer' || row.classification === 'refund' || row.classification === 'credit_card_settlement') {
        skippedReasons.ambiguous++;
      } else if (row.state === 'needs_review' || row.classification === 'needs_review') {
        skippedReasons.balance_mismatch++;
      } else {
        skippedReasons.deselected++;
      }
    }
  }

  let reconciliationDiff: string | null = null;
  let isReconciled: boolean | null = null;
  if (openingPaise !== null && closingPaise !== null) {
    try {
      const open = BigInt(openingPaise);
      const close = BigInt(closingPaise);
      // For bank account: expected closing = opening + credits - debits
      // For credit card liability account: expected closing = opening + debits (charges) - credits (payments)
      const expectedClose = accountType === 'credit_card'
        ? open + debits - credits
        : open + credits - debits;
      const diff = close - expectedClose;
      reconciliationDiff = diff.toString();
      isReconciled = diff === 0n;
    } catch {
      reconciliationDiff = null;
      isReconciled = null;
    }
  }

  return {
    detectedCount: rows.length,
    newCount,
    alreadyRecordedCount: alreadyRecorded,
    selectedCount,
    skippedCount: rows.length - selectedCount,
    skippedByReason: skippedReasons,
    transferCount,
    incomeCount,
    refundCount,
    needsReviewCount,
    totalDebitsPaise: debits.toString(),
    totalCreditsPaise: credits.toString(),
    openingBalancePaise: openingPaise,
    closingBalancePaise: closingPaise,
    reconciliationDifferencePaise: reconciliationDiff,
    isReconciled,
  };
}

export function isBankFooterOrDisclaimer(text: unknown): boolean {
  if (text == null) return false;
  const clean = String(text).trim();
  if (!clean) return false;
  const isBankTxnNarration = /^(?:neft|rtgs|imps|upi|nach|ach|ecs|chq|pos|atm|bil)\b/i.test(clean) && !/\b(?:registered\s*office|corporate\s*office|computer\s*generated|unless\s+the\s+constituent|beware\s+of\s+phishing|end\s*of\s*(?:this\s*)?statement)\b/i.test(clean);
  if (isBankTxnNarration) return false;
  return /(?:closing\s*bal(?:ance)?\s*includes|funds?\s*(?:on\s*hold|held)|unclear(?:ed)?\s*funds?|lien\b|(?:^|bank\s+|our\s+)gstin\b|gstin\s*:|registered\s*office|corporate\s*office|branch\s*(?:address|phone|email|code)|https?:\/\/|www\.|contents\s*of\s*this\s*statement|computer\s*generated|unless\s+the\s+constituent\s+brings|beware\s+of\s+phishing|important\s*(?:notice|information)|disclaimer\b|nomination\s*registered|end\s*of\s*(?:this\s*)?statement|statement\s*summary|total\s*(?:withdrawal|deposit|debit|credit)s?)/i.test(clean);
}

export function stripDisclaimerText(text: string): string {
  if (!text) return '';
  const idx = text.search(/(?:closing\s*bal(?:ance)?\s*includes|funds?\s*(?:on\s*hold|held)|unclear(?:ed)?\s*funds?|registered\s*office|corporate\s*office|www\.|https?:\/\/|computer\s*generated|unless\s+the\s+constituent\s+brings|beware\s+of\s+phishing|end\s*of\s*statement|statement\s*summary)/i);
  if (idx >= 0) {
    return text.slice(0, idx).trim();
  }
  return text.trim();
}

export const STATEMENT_METADATA_REGEX =
  /^(?:opening\s*bal(?:ance)?|closing\s*bal(?:ance)?|balance\s*b\/?f|balance\s*c\/?f|brought\s*forward|carried\s*forward|available\s*balance|running\s*balance|balance\s*summary|total\s*withdrawal[s]?|total\s*deposit[s]?|total\s*debit[s]?|total\s*credit[s]?|statement\s*summary|account\s*summary|od\s*limit|overdraft\s*limit|statement\s*of\s*account|account\s*statement|customer\s*id|account\s*no|nomination\s*registered|page\s*\d+\s*(?:of|\/)\s*\d+|computer\s*generated|registered\s*office|gstin|ifsc|micr|branch\s*details|end\s*of\s*(?:statement|personal))/i;

export function isStatementMetadataOrSummary(text: unknown): boolean {
  if (text == null) return false;
  const clean = String(text).trim();
  if (!clean) return false;
  return STATEMENT_METADATA_REGEX.test(clean) ||
    /^(?:page\s*\d+|statement\s*period|generated\s*on|downloaded\s*on|rtgs\/neft\s*ifsc)/i.test(clean) ||
    isBankFooterOrDisclaimer(clean);
}

export interface PdfTextItem {
  text: string;
  x: number;
  y: number;
  width?: number;
}

const MERGEABLE_HEADER_MODIFIERS = new Set([
  'txn', 'trans', 'transaction', 'value', 'val', 'post', 'posted', 'posting',
  'cheque', 'chq', 'branch', 'available', 'avail', 'closing', 'opening',
  'running', 'withdrawal', 'deposit', 'debit', 'credit', 'ref', 'reference',
  'account', 'net', 'card', 'serial', 'sr',
]);

const KNOWN_COMPOUND_HEADERS = new Set([
  'txn date', 'transaction date', 'value date', 'val date', 'txn posted date',
  'posted date', 'posting date', 'post date', 'cheque no', 'cheque no.',
  'chq no', 'chq no.', 'chq ref no', 'branch code', 'transaction id', 'txn id',
  'transaction amount', 'txn amount', 'available balance', 'avail balance',
  'closing balance', 'opening balance', 'running balance', 'withdrawal amt',
  'withdrawal amt.', 'withdrawal amount', 'deposit amt', 'deposit amt.',
  'deposit amount', 'debit amount', 'credit amount', 'ref no', 'ref no.',
  'reference no', 'reference number', 'sr no', 'serial no', 'sl no',
]);

function shouldMergeHeaderTokens(prevText: string, nextText: string, gapPx: number): boolean {
  if (gapPx > 10) return false;
  const prevClean = prevText.toLowerCase().replace(/[^a-z0-9/.\s]+/g, ' ').trim();
  const nextClean = nextText.toLowerCase().replace(/[^a-z0-9/.\s]+/g, ' ').trim();
  const combined = `${prevClean} ${nextClean}`.replace(/\./g, '').trim();
  if (KNOWN_COMPOUND_HEADERS.has(combined) || KNOWN_COMPOUND_HEADERS.has(`${prevClean} ${nextClean}`)) {
    return true;
  }
  const prevWords = prevClean.split(/\s+/);
  // Only glue when the previous token is a single dangling modifier (e.g. "Branch" + "Code")
  // and NOT already a complete header column like "Value Date" or "Cr/Dr".
  return prevWords.length === 1 && MERGEABLE_HEADER_MODIFIERS.has(prevWords[0]) && gapPx <= 8;
}

/**
 * Spatial table extractor that maps PDF text items into columns using header bounding boxes.
 * Ensures empty cells (e.g. empty withdrawal on deposit, or empty deposit on withdrawal)
 * do not cause rightward columns (like Closing Balance) to shift into amount columns.
 */
export function extractTableFromPdfItems(pages: PdfTextItem[][]): string[][] {
  const table: string[][] = [];
  let columnBoundaries: number[] = [];
  let numColumns = 0;

  for (const pageItems of pages) {
    if (!pageItems || !pageItems.length) continue;

    // Group items into lines by Y coordinate (within 3pt clustering tolerance)
    const lineMap = new Map<number, PdfTextItem[]>();
    for (const item of pageItems) {
      if (!item || !item.text) continue;
      const itemText = String(item.text).trim();
      if (!itemText) continue;
      const roundedY = Math.round(item.y / 3) * 3;
      const list = lineMap.get(roundedY) || [];
      list.push(item);
      lineMap.set(roundedY, list);
    }

    // Sort lines top to bottom (descending Y coordinate)
    const sortedY = [...lineMap.keys()].sort((a, b) => b - a);
    interface PageRowBuffer {
      y: number;
      cells: string[];
      isFixedRow: boolean;
      populatedCols: number;
    }
    const pageRows: PageRowBuffer[] = [];

    for (const y of sortedY) {
      const items = lineMap.get(y)!.sort((a, b) => a.x - b.x);
      const lineText = items.map((it) => String(it.text ?? '').trim()).filter(Boolean).join(' ');
      if (!lineText) continue;

      const lower = lineText.toLowerCase();
      const hasDateHeader = /(?:txn\s*date|trans(?:action)?\s*date|txn\s*posted\s*date|\bdate\b)/i.test(lower);
      const hasDescHeader = /(?:narration|description|particulars|details)/i.test(lower);
      const hasAmountOrBalHeader = /(?:withdrawal|deposit|debit|credit|balance|amount)/i.test(lower);

      if (hasDateHeader && hasDescHeader && hasAmountOrBalHeader && items.length >= 3) {
        // Merge only genuine compound column labels (never distinct adjacent headers like Cr/Dr + Amount)
        const mergedHeaderItems: Array<{ x: number; endX: number; text: string }> = [];
        for (const it of items) {
          const itText = String(it.text ?? '').trim();
          const width = it.width || (itText.length * 6);
          const endX = it.x + width;
          const prev = mergedHeaderItems.at(-1);
          if (prev && shouldMergeHeaderTokens(prev.text, itText, it.x - prev.endX)) {
            prev.text = `${prev.text} ${itText}`;
            prev.endX = Math.max(prev.endX, endX);
          } else {
            mergedHeaderItems.push({ x: it.x, endX, text: itText });
          }
        }

        numColumns = mergedHeaderItems.length;
        columnBoundaries = [];
        for (let i = 0; i < mergedHeaderItems.length - 1; i++) {
          const current = mergedHeaderItems[i];
          const next = mergedHeaderItems[i + 1];
          columnBoundaries.push((current.endX + next.x) / 2);
        }

        pageRows.push({
          y,
          cells: mergedHeaderItems.map((h) => String(h.text ?? '').trim()),
          isFixedRow: true,
          populatedCols: numColumns,
        });
        continue;
      }

      // Map line items into established column boundaries
      if (columnBoundaries.length > 0 && numColumns > 0) {
        if (isStatementMetadataOrSummary(lineText) && items.length <= 2) {
          pageRows.push({ y, cells: [lineText], isFixedRow: true, populatedCols: 1 });
          continue;
        }

        const rowCells: string[] = Array(numColumns).fill('');
        for (const it of items) {
          const itText = String(it.text ?? '').trim();
          const midX = it.x + ((it.width || 0) / 2);
          let colIdx = 0;
          while (colIdx < columnBoundaries.length && midX > columnBoundaries[colIdx]) {
            colIdx++;
          }
          if (colIdx < numColumns) {
            rowCells[colIdx] = rowCells[colIdx] ? `${rowCells[colIdx]} ${itText}` : itText;
          }
        }
        const trimmed = rowCells.map((c) => String(c ?? '').trim());
        const populatedCols = trimmed.filter(Boolean).length;
        pageRows.push({ y, cells: trimmed, isFixedRow: false, populatedCols });
      } else {
        const splitCells = lineText.split(/\s{2,}/).map((v) => String(v ?? '').trim());
        pageRows.push({ y, cells: splitCells, isFixedRow: true, populatedCols: splitCells.length });
      }
    }

    // Reattach vertically-offset single-column fragments (e.g. centered multi-line PDF cells)
    // to their nearest multi-column transaction anchor row within +/- 7.5pt.
    const anchorIndices = pageRows
      .map((r, idx) => ({ r, idx }))
      .filter(({ r }) => !r.isFixedRow && r.populatedCols >= 3 && r.cells.length === numColumns);
    const attachedCellParts = new Map<number, Map<number, Array<{ y: number; text: string }>>>();
    const skippedFragments = new Set<number>();

    for (let idx = 0; idx < pageRows.length; idx++) {
      const row = pageRows[idx];
      if (row.isFixedRow || row.populatedCols !== 1 || row.cells.length !== numColumns) continue;
      const nonEmptyCol = row.cells.findIndex(Boolean);
      if (nonEmptyCol < 0) continue;

      let bestAnchorIdx = -1;
      let bestDist = Infinity;
      let secondDist = Infinity;
      for (const a of anchorIndices) {
        const dist = Math.abs(row.y - a.r.y);
        if (dist < bestDist) {
          secondDist = bestDist;
          bestDist = dist;
          bestAnchorIdx = a.idx;
        } else if (dist < secondDist) {
          secondDist = dist;
        }
      }

      if (bestAnchorIdx >= 0 && bestDist <= 7.5 && secondDist >= bestDist * 1.4) {
        const colMap = attachedCellParts.get(bestAnchorIdx) ?? new Map<number, Array<{ y: number; text: string }>>();
        const parts = colMap.get(nonEmptyCol) ?? [];
        parts.push({ y: row.y, text: row.cells[nonEmptyCol] });
        colMap.set(nonEmptyCol, parts);
        attachedCellParts.set(bestAnchorIdx, colMap);
        skippedFragments.add(idx);
      }
    }

    for (let idx = 0; idx < pageRows.length; idx++) {
      if (skippedFragments.has(idx)) continue;
      const row = pageRows[idx];
      const colMap = attachedCellParts.get(idx);
      if (!colMap) {
        table.push(row.cells);
        continue;
      }
      const merged = [...row.cells];
      for (const [colIdx, parts] of colMap.entries()) {
        if (merged[colIdx]) parts.push({ y: row.y, text: merged[colIdx] });
        parts.sort((a, b) => b.y - a.y);
        merged[colIdx] = parts.map((p) => p.text).join(' ').replace(/\s+/g, ' ').trim();
      }
      table.push(merged);
    }
  }

  return table;
}

export function normalizeStatementTable(
  table: unknown[][],
  fullText = '',
  mapping?: StatementColumnMapping,
): StatementParseResult {
  const safeTable = (Array.isArray(table) ? table : [])
    .filter((row): row is unknown[] => Array.isArray(row))
    .map((row) => Array.from(row).map(normal));
  const adapter = detectStatementAdapter(`${fullText} ${safeTable.slice(0, 12).flat().join(' ')}`);
  const bank = adapter.label;
  const warnings: string[] = [];
  if (adapter.id === 'generic') warnings.push('Bank format was not identified. Rows use generic statement column matching; review each row.');
  if (adapter.validation !== 'fixture_verified' && adapter.validation !== 'synthetic_fixture') {
    warnings.push('This format has no verified fixture validation. Check every extracted field before importing.');
  }
  const detectedHeaderIndex = safeTable.findIndex((row) => {
    const headers = row.map(keyText);
    return findHeaderColumn(headers, adapter.dateHeaders) >= 0 && findHeaderColumn(headers, adapter.descriptionHeaders) >= 0;
  });
  const headerIndex = mapping?.headerIndex ?? detectedHeaderIndex;
  if (headerIndex < 0 || headerIndex >= safeTable.length) {
    return {
      rows: [],
      bank,
      adapterId: adapter.id,
      adapterValidation: adapter.validation,
      warnings: [...warnings, 'Could not find a transaction date and narration header row. Try a CSV export or map columns manually.'],
      period: null,
      mappingRequired: true,
      sourceTable: safeTable,
    };
  }
  const headers = safeTable[headerIndex].map(keyText);
  const col = (candidates: string[]) => findHeaderColumn(headers, candidates);
  const mapped = (key: keyof StatementColumnMapping, fallback: number) => mapping ? mapping[key] as number | null : fallback;
  const explicitDateCol = mapped('date', col(adapter.dateHeaders)) ?? -1;
  const valueDateCol = mapped('valueDate', col(['value date', 'value dt', 'val date'])) ?? -1;
  const isValueDateFallback = (explicitDateCol < 0 && valueDateCol >= 0) ||
    (explicitDateCol >= 0 && /value\s*d/i.test(headers[explicitDateCol] ?? ''));
  const dateCol = isValueDateFallback ? (explicitDateCol >= 0 ? explicitDateCol : valueDateCol) : explicitDateCol;
  const descCol = mapped('description', col(adapter.descriptionHeaders)) ?? -1;
  const debitCol = mapped('debit', col(adapter.debitHeaders)) ?? -1, creditCol = mapped('credit', col(adapter.creditHeaders)) ?? -1;
  const amountCol = mapped('amount', col(['amount', 'amount inr', 'amount (inr)', 'transaction amount', 'txn amount', 'spends', 'net amount'])) ?? -1;
  const typeCol = mapped('type', col(['type', 'dr cr', 'transaction type', 'cr dr', 'txn type'])) ?? -1;
  const refCol = mapped('reference', col(adapter.referenceHeaders)) ?? -1, balanceCol = mapped('balance', col(adapter.balanceHeaders)) ?? -1;
  const categoryCol = col(['category', 'category name']);
  const necessityCol = col(['necessity', 'necessity class']);
  if (dateCol < 0 || descCol < 0) {
    return {
      rows: [],
      bank,
      adapterId: adapter.id,
      adapterValidation: adapter.validation,
      warnings: [...warnings, 'Choose both transaction date and description columns before parsing.'],
      period: null,
      mappingRequired: true,
      sourceTable: safeTable,
    };
  }
  if (debitCol < 0 && creditCol < 0 && amountCol < 0) warnings.push('No debit, credit, or amount column was found. Rows will need manual review.');
  const dateFormatPreference = inferTableDateFormat(safeTable, dateCol);
  const rows: ParsedStatementRow[] = [];
  let prior: ParsedStatementRow | null = null;
  let explicitOpeningBalancePaise: string | null = null;
  let explicitClosingBalancePaise: string | null = null;

  // Scan pre-header summary block for explicit opening/closing statement balances
  for (let index = 0; index < headerIndex; index++) {
    const preValues = safeTable[index];
    if (!preValues || !Array.isArray(preValues) || !preValues.some(Boolean)) continue;
    const preText = preValues.filter(Boolean).map((v) => String(v).trim()).join(' ');
    if (/opening\s*bal|brought\s*forward|balance\s*b\/?f/i.test(preText)) {
      const bal = extractMetadataBalancePaise(preValues);
      if (bal !== null) explicitOpeningBalancePaise = bal;
    }
    if (/closing\s*bal|carried\s*forward|balance\s*c\/?f/i.test(preText)) {
      const bal = extractMetadataBalancePaise(preValues);
      if (bal !== null) explicitClosingBalancePaise = bal;
    }
  }

  for (let index = headerIndex + 1; index < safeTable.length; index++) {
    const values = safeTable[index];
    if (!values || !Array.isArray(values) || !values.some(Boolean)) continue;

    // Check if this row is a repeated table header row
    if (values.reduce((matches, value, column) => matches + Number(Boolean(value && column < headers.length && keyText(value) === headers[column])), 0) >= 2) continue;

    const cellStr = (col: number): string => {
      if (col < 0 || col >= values.length) return '';
      const v = values[col];
      return v != null ? String(v).trim() : '';
    };

    const fullRowText = values.filter(Boolean).map((v) => String(v).trim()).filter(Boolean).join(' ');
    const rawDate = cellStr(dateCol);
    const rawValueDate = cellStr(valueDateCol);
    const rawDescription = stripDisclaimerText(cellStr(descCol));
    const hasNumericCell = (debitCol >= 0 && /\d/.test(cellStr(debitCol))) ||
      (creditCol >= 0 && /\d/.test(cellStr(creditCol))) ||
      (amountCol >= 0 && /\d/.test(cellStr(amountCol)));
    const hasRealDateOrTimeToken = Boolean(rawDate && !isTimeOrMeridiemToken(rawDate));
    const isExplicitSummary = STATEMENT_METADATA_REGEX.test(fullRowText) ||
      (rawDescription ? STATEMENT_METADATA_REGEX.test(rawDescription) : false) ||
      /^(?:page\s*\d+|statement\s*period|generated\s*on|downloaded\s*on)/i.test(fullRowText);
    const isMetadata = isExplicitSummary ||
      (!hasRealDateOrTimeToken && !hasNumericCell && (isBankFooterOrDisclaimer(fullRowText) || (rawDescription ? isBankFooterOrDisclaimer(rawDescription) : false)));

    // If row contains opening or closing balance metadata, extract statement-level balances and never import as transaction
    if (isMetadata) {
      prior = null;
      if (/opening\s*bal|brought\s*forward|balance\s*b\/?f/i.test(fullRowText)) {
        const bal = extractMetadataBalancePaise(values);
        if (bal !== null) explicitOpeningBalancePaise = bal;
      }
      if (/closing\s*bal|carried\s*forward|balance\s*c\/?f/i.test(fullRowText)) {
        const bal = extractMetadataBalancePaise(values);
        if (bal !== null) explicitClosingBalancePaise = bal;
      }
      // Never treat summary / metadata / balance rows as transactions or continuation lines
      continue;
    }

    // Multi-line continuation: row has no date (or only wrapped timestamp/AM/PM) AND no amounts, following an active transaction
    const dateIsEmptyOrTime = !rawDate || isTimeOrMeridiemToken(rawDate);
    const valueDateIsEmptyOrTime = !rawValueDate || isTimeOrMeridiemToken(rawValueDate);
    if (dateIsEmptyOrTime && valueDateIsEmptyOrTime && prior) {
      const hasDebit = debitCol >= 0 && Boolean(cellStr(debitCol));
      const hasCredit = creditCol >= 0 && Boolean(cellStr(creditCol));
      const hasAmt = amountCol >= 0 && Boolean(cellStr(amountCol));
      if (!hasDebit && !hasCredit && !hasAmt) {
        const descOnlyText = rawDescription;
        const continuationText = descOnlyText || values
          .map((v, colIdx) => (colIdx === dateCol || colIdx === valueDateCol) && isTimeOrMeridiemToken(String(v ?? '')) ? '' : String(v ?? '').trim())
          .filter(Boolean)
          .join(' ');
        if (!continuationText || isStatementMetadataOrSummary(continuationText) || isBankFooterOrDisclaimer(continuationText)) {
          prior = null;
          continue;
        }
        const cleanContinuation = stripDisclaimerText(continuationText);
        if (cleanContinuation) {
          prior.description = `${prior.description || ''} ${cleanContinuation}`.trim();
          prior.confidence = 'medium';
          // Extract reference/UTR from continuation text if prior row is missing reference
          if (!prior.reference) {
            const refMatch = /(?:(?:ref(?:erence)?|utr|rrn|chq|cheque)[:\s/=-]+|upi\/(?:cr|dr)\/)([a-zA-Z0-9]{6,30})/i.exec(cleanContinuation);
            if (refMatch) prior.reference = refMatch[1];
          }
        }
        if (cleanContinuation !== continuationText) {
          prior = null;
        }
        continue;
      }
    }

    try {
      let date = '';
      let dateProblem = false;
      let usedValueDateFallback = isValueDateFallback;
      const rawDateCandidate = rawDate || rawValueDate || '';

      if (!isValueDateFallback && rawDate) {
        try {
          date = parseIndianDate(rawDate, dateFormatPreference);
        } catch {
          if (rawValueDate) {
            try {
              date = parseIndianDate(rawValueDate, dateFormatPreference);
              usedValueDateFallback = true;
            } catch {
              dateProblem = true;
            }
          } else {
            dateProblem = true;
          }
        }
      } else if (rawValueDate) {
        try {
          date = parseIndianDate(rawValueDate, dateFormatPreference);
          usedValueDateFallback = true;
        } catch {
          dateProblem = true;
        }
      } else if (rawDate) {
        try {
          date = parseIndianDate(rawDate, dateFormatPreference);
        } catch {
          dateProblem = true;
        }
      } else {
        dateProblem = true;
      }

      if (dateProblem) {
        warnings.push(`Row ${index + 1}: date could not be read ("${rawDateCandidate || 'empty'}"); flagged for manual entry.`);
      }

      let valueDate: string | null = null;
      let valueDateProblem = false;
      if (rawValueDate) {
        try { valueDate = parseIndianDate(rawValueDate, dateFormatPreference); }
        catch { valueDateProblem = true; warnings.push(`Row ${index + 1}: value date could not be read; the transaction is flagged for review.`); }
      }

      let description = rawDescription;
      if (!description) {
        description = values
          .filter((_, i) => i !== dateCol && i !== balanceCol && i !== debitCol && i !== creditCol && i !== amountCol && i !== refCol && i !== valueDateCol)
          .filter(Boolean)
          .map((v) => String(v).trim())
          .filter(Boolean)
          .join(' ');
      }
      let missingDescription = false;
      if (!description) {
        description = 'Unspecified Transaction';
        missingDescription = true;
      } else if (isStatementMetadataOrSummary(description)) {
        // Not a genuine transaction description (summary or empty)
        continue;
      }

      const debit = cellStr(debitCol);
      const credit = cellStr(creditCol);

      let debitPresent = false;
      let creditPresent = false;
      let debitAmount = { amount: '', amountPaise: 0 };
      let creditAmount = { amount: '', amountPaise: 0 };

      if (debit && !/^[-—]$/.test(debit)) {
        try {
          const d = parseIndianAmount(debit);
          if (d.amountPaise > 0) {
            debitPresent = true;
            debitAmount = d;
          }
        } catch {}
      }

      if (credit && !/^[-—]$/.test(credit)) {
        try {
          const c = parseIndianAmount(credit);
          if (c.amountPaise > 0) {
            creditPresent = true;
            creditAmount = c;
          }
        } catch {}
      }

      const conflictingColumns = debitPresent && creditPresent;
      let rawAmount = '';
      let type: StatementKind = 'expense';
      let parsedAmountPaise = 0;
      let isReversalEntry = false;

      if (conflictingColumns) {
        // Both columns populated: flag for user review
        rawAmount = debitAmount.amount || creditAmount.amount;
        parsedAmountPaise = debitAmount.amountPaise || creditAmount.amountPaise;
        type = 'expense';
      } else if (creditPresent) {
        rawAmount = creditAmount.amount;
        parsedAmountPaise = creditAmount.amountPaise;
        if (rawAmount.startsWith('-')) {
          // Negative credit/deposit decreases balance -> expense reversal
          type = 'expense';
          isReversalEntry = true;
        } else {
          type = 'income';
        }
      } else if (debitPresent) {
        rawAmount = debitAmount.amount;
        parsedAmountPaise = debitAmount.amountPaise;
        if (rawAmount.startsWith('-')) {
          // Negative withdrawal/debit increases balance -> income reversal (e.g. HDFC -101.86)
          type = 'income';
          isReversalEntry = true;
        } else {
          type = 'expense';
        }
      } else if (amountCol >= 0 && amountCol !== balanceCol) {
        // Single signed or CR/DR-annotated amount column (never closing balance)
        const rawCandidate = cellStr(amountCol);
        const crDrInCell = /\b(CR|DR)\b/i.exec(rawCandidate)?.[1]?.toUpperCase() ?? null;
        const candidate = rawCandidate.replace(/\b(?:CR|DR)\b/gi, '').trim();
        if (candidate && !/^[-—]$/.test(candidate)) {
          const parsed = parseIndianAmount(candidate);
          if (parsed.amountPaise > 0) {
            rawAmount = parsed.amount;
            parsedAmountPaise = parsed.amountPaise;
            const isNegative = String(rawAmount || '').trim().startsWith('-');
            const typeVal = cellStr(typeCol) || (crDrInCell ?? '');
            if ((typeCol >= 0 || crDrInCell) && /\b(?:credit|deposit|income|cr)\b/i.test(typeVal)) {
              if (isNegative) {
                type = 'expense';
                isReversalEntry = true;
              } else {
                type = 'income';
              }
            } else if ((typeCol >= 0 || crDrInCell) && /\b(?:debit|withdrawal|expense|dr)\b/i.test(typeVal)) {
              if (isNegative) {
                type = 'income';
                isReversalEntry = true;
              } else {
                type = 'expense';
              }
            } else if (/[+-]/.test(rawAmount)) {
              type = isNegative ? 'expense' : 'income';
            } else {
              type = /salary|interest|refund|cashback|dividend/i.test(description) ? 'income' : 'expense';
            }
          }
        }
      }

      // If both debit and credit are empty/zero (or no transaction amount), this is NOT a transaction! Skip it!
      if (!rawAmount || parsedAmountPaise === 0) {
        prior = null;
        continue;
      }

      const isCardSettlement = /CREDIT CARD PAYMENT|CARD PAYMENT|CC PAYMENT|CREDIT CARD BILL/i.test(description);
      const isReversal = isReversalEntry || /REVERSAL|CHARGEBACK/i.test(description);
      const isRefund = /REFUND|CASHBACK/i.test(description) && !isReversal;
      const isTransfer = /SELF TRANSFER|TRANSFER TO OWN|OWN ACCOUNT|LOAN DISBURS|LOAN CREDIT/i.test(description);

      let classification: RowClassification = 'new';
      let state: ImportReviewState = 'new';
      let warning: string | undefined;
      let exclusionReason: string | undefined;
      let shouldSelect = true;

      if (dateProblem) {
        classification = 'extraction_problem';
        state = 'needs_review';
        warning = `Date could not be recognized ("${rawDateCandidate || 'empty'}"). Enter a valid date before importing.`;
        exclusionReason = 'Ambiguous transaction date';
        shouldSelect = false;
      } else if (missingDescription) {
        classification = 'needs_review';
        state = 'needs_review';
        warning = 'Transaction narration is missing in statement row. Verify details before importing.';
        exclusionReason = 'Missing transaction description';
        shouldSelect = false;
      } else if (valueDateProblem) {
        classification = 'needs_review';
        state = 'needs_review';
        warning = 'Value date could not be parsed. Verify it before importing.';
        exclusionReason = 'Uncertain value date';
        shouldSelect = false;
      } else if (conflictingColumns) {
        classification = 'extraction_problem';
        state = 'ambiguous';
        warning = 'Both debit and credit columns contain non-zero values. Review the row before importing.';
        exclusionReason = 'Conflicting debit/credit columns';
        shouldSelect = false;
      } else if (isCardSettlement) {
        classification = 'credit_card_settlement';
        state = 'ambiguous';
        warning = 'May be a credit card payment. Excluded from automatic import to avoid duplicate expense tracking.';
        exclusionReason = 'Candidate card settlement pair';
        shouldSelect = false;
      } else if (isTransfer) {
        classification = 'internal_transfer';
        state = 'ambiguous';
        warning = 'May be an internal transfer or loan disbursement. Excluded from automatic import to avoid double-counting.';
        exclusionReason = 'Candidate cross-account transfer';
        shouldSelect = false;
      } else if (isReversal) {
        classification = 'reversal';
        state = 'ambiguous';
        warning = isReversalEntry
          ? 'Reversal transaction with signed negative amount. Direction verified against statement balance.'
          : 'Possible reversal or chargeback. Review and link to original transaction.';
        exclusionReason = 'Candidate reversal';
        shouldSelect = false;
      } else if (isRefund) {
        classification = 'refund';
        state = 'ambiguous';
        warning = 'Possible refund or cashback. Review manually to avoid treating it as salary or income.';
        exclusionReason = 'Candidate refund';
        shouldSelect = false;
      } else if (type === 'income') {
        classification = 'income';
        state = 'new';
        shouldSelect = true;
      }

      // Check if reference is present in reference column or description
      let reference: string | null = cellStr(refCol) || null;
      if (!reference) {
        const refMatch = /(?:(?:ref(?:erence)?|utr|rrn|chq|cheque)[:\s/=-]+|upi\/(?:cr|dr)\/)([a-zA-Z0-9]{6,30})/i.exec(description);
        if (refMatch) reference = refMatch[1];
      }

      const balanceValue = cellStr(balanceCol) || null;
      const rawNecessity = cellStr(necessityCol).toLowerCase();
      const parsedNecessity = type === 'expense' && (rawNecessity === 'essential' || rawNecessity === 'optional' || rawNecessity === 'luxury')
        ? rawNecessity
        : null;
      const rawCategory = cellStr(categoryCol);

      const { cleanName, paymentMethod: detectedMethod, merchantKey } = extractCounterpartyAndPaymentMethod(description, type);

      const row: ParsedStatementRow = {
        key: `${index}-${date || 'nodate'}-${parsedAmountPaise}`,
        date,
        rawDate: rawDateCandidate,
        valueDate,
        description,
        cleanMerchant: cleanName,
        merchantKey,
        rawNarration: description,
        amount: String(rawAmount || '').replace(/^-/, ''),
        amountPaise: parsedAmountPaise,
        type,
        paymentMethod: detectedMethod,
        reference,
        balance: balanceValue,
        state,
        classification,
        confidence: (debitCol >= 0 || creditCol >= 0) && !usedValueDateFallback && !dateProblem ? 'high' : 'medium',
        selected: shouldSelect,
        categoryId: rawCategory,
        necessity: parsedNecessity,
        ...(warning ? { warning } : {}),
        ...(exclusionReason ? { exclusionReason } : {}),
      };
      rows.push(row);
      prior = row;
    } catch (error) {
      warnings.push(`Row ${index + 1}: ${error instanceof Error ? error.message : 'Could not parse this row'}`);
    }
  }

  // Running balance check across sequential rows
  const isCreditCard = adapter.accountType === 'credit_card';
  for (let index = 1; index < rows.length; index++) {
    const previous = rows[index - 1];
    const current = rows[index];
    if (!previous.balance || !current.balance) continue;
    try {
      const previousBalance = parseSignedBalancePaise(previous.balance);
      const currentBalance = parseSignedBalancePaise(current.balance);
      const delta = (row: ParsedStatementRow) => isCreditCard
        ? BigInt(row.type === 'expense' ? row.amountPaise : -row.amountPaise)
        : BigInt(row.type === 'income' ? row.amountPaise : -row.amountPaise);
      const matchesAscending = currentBalance - previousBalance === delta(current);
      const matchesDescending = previousBalance - currentBalance === delta(previous);
      if (!matchesAscending && !matchesDescending) {
        current.state = 'needs_review';
        current.classification = 'needs_review';
        current.selected = false;
        current.confidence = 'low';
        current.warning = 'Running balance does not reconcile with the adjacent transaction. Check statement ordering, amount sign, and balance.';
        current.exclusionReason = 'Running balance discrepancy';
      }
    } catch {
      current.state = 'needs_review';
      current.classification = 'needs_review';
      current.selected = false;
      current.confidence = 'low';
      current.warning = 'Running balance could not be validated from the statement values.';
      current.exclusionReason = 'Invalid running balance';
    }
  }

  let openingBalancePaise: string | null = explicitOpeningBalancePaise;
  let closingBalancePaise: string | null = explicitClosingBalancePaise;
  const balanceRows = rows.map((row, index) => ({ row, index })).filter(({ row }) => row.balance).sort((a, b) => a.row.date.localeCompare(b.row.date) || a.index - b.index);
  if (balanceRows.length) {
    try {
      const oldest = balanceRows[0].row;
      const newest = balanceRows.at(-1)!.row;
      if (!openingBalancePaise) {
        const balanceBeforeFirstRow = isCreditCard
          ? parseSignedBalancePaise(oldest.balance) - (oldest.type === 'expense' ? BigInt(oldest.amountPaise) : -BigInt(oldest.amountPaise))
          : parseSignedBalancePaise(oldest.balance) - (oldest.type === 'income' ? BigInt(oldest.amountPaise) : -BigInt(oldest.amountPaise));
        openingBalancePaise = balanceBeforeFirstRow.toString();
      }
      if (!closingBalancePaise) {
        closingBalancePaise = parseSignedBalancePaise(newest.balance).toString();
      }
    } catch {
      warnings.push('Statement opening/closing balances could not be derived from the running balance column.');
    }
  }

  const dates = rows.map((row) => row.date).sort();
  const summary = computeStatementSummary(rows, openingBalancePaise, closingBalancePaise, adapter.accountType);

  return {
    rows,
    bank,
    adapterId: adapter.id,
    adapterValidation: adapter.validation,
    warnings,
    period: dates.length ? { start: dates[0], end: dates.at(-1)! } : null,
    openingBalancePaise,
    closingBalancePaise,
    reconciliationDifferencePaise: summary.reconciliationDifferencePaise,
    isReconciled: summary.isReconciled,
    summary,
    ...(rows.length === 0 ? { mappingRequired: true, sourceTable: safeTable } : {}),
  };
}

export function tagDuplicates(
  rows: ParsedStatementRow[],
  existing: Array<{
    id?: string;
    transaction_date: string;
    amount_paise: number;
    type: string;
    description: string | null;
    cleanMerchant?: string;
    account_id?: string | null;
    statement_reference?: string | null;
    category_id?: string | null;
    category_name?: string | null;
    necessity?: string | null;
    source_fingerprint?: string | null;
  }>,
  accountId: string | null = null,
  userId?: string,
): ParsedStatementRow[] {
  const normalizeDescription = (value: unknown) => keyText(value).replace(/\b(?:upi|neft|imps|rtgs)\b/g, '').trim();
  const duplicateIndexes = new Set<number>();
  const referenceGroup = new Map<string, number[]>();
  const exactGroup = new Map<string, Array<{ index: number; reference: string }>>();
  const identity = (date: string, amount: number, type: string, description: unknown) =>
    JSON.stringify([date, amount, type, normalizeDescription(description)]);
  const append = <T,>(map: Map<string, T[]>, key: string, value: T) => {
    const group = map.get(key);
    if (group) group.push(value);
    else map.set(key, [value]);
  };

  rows.forEach((row, index) => {
    const reference = typeof row.reference === 'string' ? row.reference.trim().toLowerCase() : '';
    if (reference) {
      const key = JSON.stringify([reference, row.amountPaise, row.type]);
      append(referenceGroup, key, index);
    }
    const key = identity(row.date, row.amountPaise, row.type, row.description);
    append(exactGroup, key, { index, reference });
  });

  for (const indexes of referenceGroup.values()) {
    if (indexes.length > 1) indexes.forEach((index) => duplicateIndexes.add(index));
  }
  for (const group of exactGroup.values()) {
    const missingReference = group.filter((item) => !item.reference);
    if (missingReference.length && group.length > 1) group.forEach(({ index }) => duplicateIndexes.add(index));
  }

  // Run authoritative 4-tier historical reconciliation
  const candidateRows = rows.map((r) => ({
    key: r.key,
    id: undefined,
    date: r.date,
    amountPaise: r.amountPaise,
    type: r.type,
    description: r.description,
    cleanMerchant: r.cleanMerchant,
    reference: r.reference,
    sourceFingerprint: r.sourceFingerprint,
  }));

  const reconciliationOutcomes = reconcileStatementWithLedger(candidateRows, existing, { userId, accountId });
  const outcomeByRowKey = new Map(reconciliationOutcomes.map((o) => [o.rowKey, o]));
  const appendWarning = (existingWarning: string | null | undefined, note: string) => {
    const cleanExisting = typeof existingWarning === 'string' ? existingWarning.trim() : '';
    if (!cleanExisting) return note;
    if (cleanExisting.includes(note)) return cleanExisting;
    return `${cleanExisting} ${note}`;
  };

  return rows.map((row, rowIndex) => {
    if (row.state === 'imported') return row;

    const preserveReviewState = row.state === 'ambiguous' || row.state === 'needs_review';
    const outcome = outcomeByRowKey.get(row.key);
    if (outcome && outcome.match) {
      const matchWarning = `Possible duplicate: matching ledger row exists (${outcome.match.matchMethod}).`;
      if (outcome.status === 'confirmed_match' || outcome.status === 'likely_match') {
        return {
          ...row,
          state: preserveReviewState ? row.state : 'possible_duplicate',
          classification: preserveReviewState ? row.classification : 'already_recorded',
          selected: false,
          matchedLedger: outcome.match,
          warning: preserveReviewState ? appendWarning(row.warning, matchWarning) : outcome.match.matchMethod,
          exclusionReason: preserveReviewState ? row.exclusionReason : 'Already recorded in active ledger',
        };
      }
      if (outcome.status === 'possible_duplicate') {
        return {
          ...row,
          state: preserveReviewState ? row.state : 'possible_duplicate',
          classification: preserveReviewState ? row.classification : 'possible_duplicate',
          selected: false,
          matchedLedger: outcome.match,
          warning: preserveReviewState ? appendWarning(row.warning, matchWarning) : matchWarning,
          exclusionReason: preserveReviewState ? row.exclusionReason : 'Possible duplicate — review required',
        };
      }
    }

    // Intra-statement duplicate check
    if (duplicateIndexes.has(rowIndex)) {
      const intraWarning =
        'Another row in this statement has the same reference or exact date, amount, direction and narration; repeated purchases may still be separate events.';
      return {
        ...row,
        state: preserveReviewState ? row.state : 'possible_duplicate',
        classification: preserveReviewState ? row.classification : 'possible_duplicate',
        selected: false,
        warning: appendWarning(row.warning, intraWarning),
        exclusionReason: preserveReviewState ? row.exclusionReason : 'Identical statement transaction exists',
      };
    }

    return row;
  });
}
