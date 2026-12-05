import type { PaymentMethod } from '../transactions.js';

export interface CounterpartyExtractionResult {
  cleanName: string;
  paymentMethod: PaymentMethod;
  rawNarration: string;
  isUpi: boolean;
  merchantKey: string;
  vpa?: string;
  reference?: string;
}

const GENERIC_SEGMENTS = new Set([
  'UPI', 'DR', 'CR', 'P2P', 'P2M', 'P2A', 'QR', 'COLLECT', 'INTENT', 'REV',
  'PAYMENT', 'TRANSFER', 'TRF', 'BILL', 'BILLDESK', 'PAYTM', 'GPAY', 'PHONEPE',
  'IMPS', 'NEFT', 'RTGS', 'POS', 'ECOM', 'NACH', 'ACH', 'CMS', 'INB', 'MB',
]);

const PRESERVED_ACRONYMS = new Set([
  'HDFC', 'ICICI', 'SBI', 'PNB', 'AXIS', 'KOTAK', 'ATM', 'POS', 'UPI', 'NEFT', 'IMPS', 'IIT', 'IIM', 'AI', 'RS', 'INR', 'USD',
]);

export function toCleanTitleCase(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';

  const words = trimmed.split(/\s+/);
  return words
    .map((word) => {
      const upper = word.toUpperCase();
      if (PRESERVED_ACRONYMS.has(upper)) {
        return upper;
      }
      if (/^[A-Za-z]$/.test(word)) {
        return word.toUpperCase();
      }
      if (/[a-z]/.test(word) && /[A-Z]/.test(word.slice(1))) {
        return word;
      }
      return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    })
    .join(' ');
}

export function extractVpaHandle(rawNarration: string): string | null {
  const match = String(rawNarration ?? '').match(/([A-Za-z0-9.\-_]+@[A-Za-z0-9.\-_]+)/i);
  return match ? match[1].toLowerCase() : null;
}

export function isLikelyP2POrAggregator(rawNarration: string, cleanName: string): boolean {
  const lower = `${rawNarration} ${cleanName}`.toLowerCase();
  const knownMerchant = /(swiggy|zomato|blinkit|zepto|dmart|bigbasket|uber|ola|rapido|namma\s*yatri|airtel|jio|bescom|msedcl|tneb|tata|adani|igl|mahanagar|apollo|pharmeasy|1mg|amazon|flipkart|ajio|myntra|netflix|spotify|sonyliv|irctc|indigo|groww|zerodha|dairy|kirana|pharmacy|clinic|medical|petrol|fuel|rent|tutor|mess|tiffin|hotel|cafe|restaurant|dudh|sabzi)/i.test(lower);
  if (knownMerchant) return false;
  if (/\b(?:upi|imps)\b/.test(lower) && /@(ok(?:sbi|icici|hdfcbank|axis)|ybl|axl|ibl|paytm)\b/i.test(lower)) {
    return true;
  }
  if (/\b(?:p2p|p2a)\b/.test(lower) && !/\b(?:rent|kiraya|landlord|loan|emi|tuition)\b/i.test(lower)) {
    return true;
  }
  return /\b(?:bharat\s*pe\s*merchant\s*qr|payu\s*aggregator|merchant\s*terminal|checkout\s*transaction)\b/i.test(lower);
}

export function normalizeMerchantKey(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractCounterpartyAndPaymentMethod(
  rawNarration: string,
  _type: 'income' | 'expense' = 'expense',
): CounterpartyExtractionResult {
  const raw = (rawNarration || '').trim();
  if (!raw) {
    return {
      cleanName: 'Uncategorized',
      paymentMethod: 'online',
      rawNarration: '',
      isUpi: false,
      merchantKey: '',
    };
  }

  const cleaned = raw
    .replace(/\b(?:closing\s*bal(?:ance)?\s*includes|funds?\s*(?:on\s*hold|held)|unclear(?:ed)?\s*funds?|registered\s*office|corporate\s*office|branch\s*(?:address|phone|email)).*$/i, '')
    .replace(/https?:\/\/[^\s]+|www\.[^\s]+/gi, '')
    .replace(/\b\d{2}[A-Z]{5}\d{4}[A-Z]{1}[A-Z\d]{1}[Z]{1}[A-Z\d]{1}\b/gi, '')
    .replace(/\d*[\*xX]{3,}\d*/g, '')
    .replace(/\b(?:Txn Ref|Ref No|Reference No|UTR|URN|RRN|Chq No|Cheque No)[:\s]*[A-Za-z0-9]+/gi, '')
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, '')
    .replace(/[-_]{2,}/g, '-')
    .replace(/\s{2,}/g, ' ')
    .trim();

  const upperRaw = raw.toUpperCase();
  const isUpi = /\bUPI\b|UPI[-/_]/.test(upperRaw);
  const isCash = /\b(?:ATM|CASH WDL|CWDR|CASH WITHDRAWAL|ATM WDL|SELF WDL)\b/.test(upperRaw);
  const paymentMethod: PaymentMethod = isUpi ? 'upi' : (isCash ? 'cash' : 'online');

  let extractedName = '';
  let vpaFound: string | undefined;
  let refFound: string | undefined;

  const vpaMatch = raw.match(/([a-zA-Z0-9.\-_]{2,}@[a-zA-Z0-9.\-_]{2,})/);
  if (vpaMatch) {
    vpaFound = vpaMatch[1];
  }

  const rrnMatch = raw.match(/\b(\d{12})\b/);
  if (rrnMatch) {
    refFound = rrnMatch[1];
  }

  if (isUpi) {
    const segments = cleaned
      .split(/[\/\-–—|]/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    const candidates = segments.filter((seg) => {
      const up = seg.toUpperCase();
      if (GENERIC_SEGMENTS.has(up)) return false;
      if (/^\d+$/.test(seg)) return false;
      if (/^\d{2}[-/.]?\d{2}[-/.]?\d{2,4}$/.test(seg)) return false;
      if (seg.includes('@')) return false;
      if (!/[A-Za-z]/.test(seg)) return false;
      if (/[\*xX]{2,}/.test(seg)) return false;
      if (/(?:closing\s*bal|funds?\s*(?:on\s*hold|held)|unclear|gstin|regd|office|branch|disclaimer|http|www\.)/i.test(seg)) return false;
      if (/^(?:HDFC|ICIC|SBIN|UTIB|KKBK|PUNB|CNRB|YESB|BARB|MAHB|IDIB|UBIN)$/i.test(seg)) return false;
      return true;
    });

    if (candidates.length > 0) {
      extractedName = candidates[0];
    } else if (vpaFound) {
      const vpaPrefix = vpaFound.split('@')[0]
        .replace(/[._\-]+/g, ' ')
        .replace(/\d+$/, '')
        .trim();
      if (vpaPrefix.length >= 2) {
        extractedName = vpaPrefix;
      }
    }
  } else if (isCash) {
    extractedName = 'Cash Withdrawal / ATM';
  } else {
    const posMatch = cleaned.match(/\bPOS\b\s+(?:[\*xX\d]+\s+)?([A-Za-z0-9\s]+?)(?:\s+(?:IN|MUMBAI|DELHI|BANGALORE|HYDERABAD|CHENNAI|PUNE|KOLKATA))?$/i);
    if (posMatch && posMatch[1].trim()) {
      extractedName = posMatch[1].trim();
    } else {
      const isRoutingOrRefCode = (seg: string): boolean =>
        /^(?:[A-Z]{4,}0[A-Z0-9]{5,6}|(?:YES\s+BANK|HDFC\s+BANK|ICICI\s+BANK|AXIS\s+BANK|KOTAK\s+BANK)\d{4,}|CHASH\d+|ICICR\d+|CNRBR\d+|\d{5,}|CR|DR|P2A|NONE|URGENT|PAYMENT|SELF)$/i.test(seg.trim());

      const neftSegmented = /^(?:NEFT|RTGS|IMPS)(?:\s+(?:CR|DR))?[-/]/i.test(cleaned);
      if (neftSegmented) {
        const rawSegments = cleaned
          .replace(/^(?:NEFT|RTGS|IMPS)(?:\s+(?:CR|DR))?[-/]/i, '')
          .split(/[\/\-|]+/)
          .map((p) => p.replace(/^(?:CR|DR|P2A)\b/i, '').trim())
          .filter((p) => p.length > 0 && !isRoutingOrRefCode(p));
        const candidateSegments = rawSegments.filter((p) => /[A-Za-z]{3,}/.test(p) && !GENERIC_SEGMENTS.has(p.toUpperCase()));
        if (candidateSegments.length >= 2) {
          extractedName = candidateSegments[candidateSegments.length - 1];
        } else if (candidateSegments.length === 1) {
          extractedName = candidateSegments[0];
        }
      }

      if (!extractedName) {
        const fallback = cleaned
          .replace(/^(?:ACH|BIL|INF|INB|MB|OB|FT|TRF|TRANSFER|RTGS|NEFT|IMPS)[\/\-\s]+/i, '')
          .replace(/^(?:CR|DR|DEP|WDL|ONL|SALARY|INTEREST)[\/\-\s]+/i, '')
          .trim();

        const parts = fallback.split(/[\/\-|]/).map((p) => p.trim()).filter((p) => p.length > 0);
        const namePart = parts.find((p) => /[A-Za-z]{3,}/.test(p) && !/^\d+$/.test(p) && !isRoutingOrRefCode(p) && !GENERIC_SEGMENTS.has(p.toUpperCase()));
        extractedName = namePart || parts[0] || raw;
      }
    }
  }

  if (!extractedName || extractedName.trim().length === 0) {
    extractedName = raw.slice(0, 40).trim();
  }

  extractedName = extractedName
    .replace(/\s+(?:IN|IND)$/i, '')
    .replace(/^[-_\s.,/]+|[-_\s.,/]+$/g, '')
    .trim();

  const cleanName = toCleanTitleCase(extractedName) || 'Uncategorized Transaction';
  const merchantKey = normalizeMerchantKey(cleanName);

  return {
    cleanName,
    paymentMethod,
    rawNarration: raw,
    isUpi,
    merchantKey,
    vpa: vpaFound,
    reference: refFound,
  };
}
