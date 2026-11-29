import fs from 'node:fs';
import path from 'node:path';
import type { CategoryDTO, TransactionType } from '@arth/contracts';
import { categorizeTransactionHybrid } from '../../../frontend/src/features/categorization/hybrid-engine';
import { extractCounterpartyAndPaymentMethod } from '../../../frontend/src/features/categorization/upi-parser';

const DEFAULT_SEEDED_CATEGORIES: CategoryDTO[] = [
  { id: 'c-food', name: 'Food & Dining', type: 'expense', icon: 'utensils', color: '#0d9488', sort_order: 1, is_default: true, archived_at: null },
  { id: 'c-trans', name: 'Transport', type: 'expense', icon: 'car', color: '#0284c7', sort_order: 2, is_default: true, archived_at: null },
  { id: 'c-house', name: 'Housing', type: 'expense', icon: 'home', color: '#64748b', sort_order: 3, is_default: true, archived_at: null },
  { id: 'c-util', name: 'Utilities', type: 'expense', icon: 'zap', color: '#d97706', sort_order: 4, is_default: true, archived_at: null },
  { id: 'c-health', name: 'Healthcare', type: 'expense', icon: 'heart-pulse', color: '#e11d48', sort_order: 5, is_default: true, archived_at: null },
  { id: 'c-ent', name: 'Entertainment', type: 'expense', icon: 'film', color: '#9333ea', sort_order: 6, is_default: true, archived_at: null },
  { id: 'c-shop', name: 'Shopping', type: 'expense', icon: 'shopping-bag', color: '#2563eb', sort_order: 7, is_default: true, archived_at: null },
  { id: 'c-edu', name: 'Education', type: 'expense', icon: 'graduation-cap', color: '#16a34a', sort_order: 8, is_default: true, archived_at: null },
  { id: 'c-pc', name: 'Personal Care', type: 'expense', icon: 'sparkles', color: '#db2777', sort_order: 9, is_default: true, archived_at: null },
  { id: 'c-travel', name: 'Travel', type: 'expense', icon: 'plane', color: '#0891b2', sort_order: 10, is_default: true, archived_at: null },
  { id: 'c-other-exp', name: 'Other Expense', type: 'expense', icon: 'more-horizontal', color: '#64748b', sort_order: 11, is_default: true, archived_at: null },
  { id: 'c-sal', name: 'Salary', type: 'income', icon: 'briefcase', color: '#059669', sort_order: 1, is_default: true, archived_at: null },
  { id: 'c-free', name: 'Freelance', type: 'income', icon: 'laptop', color: '#0d9488', sort_order: 2, is_default: true, archived_at: null },
  { id: 'c-inv', name: 'Investments', type: 'income', icon: 'trending-up', color: '#2563eb', sort_order: 3, is_default: true, archived_at: null },
  { id: 'c-other-inc', name: 'Other Income', type: 'income', icon: 'coins', color: '#64748b', sort_order: 4, is_default: true, archived_at: null },
];

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') { cur += '"'; i++; }
      else inQuotes = !inQuotes;
    } else if (ch === ',' && !inQuotes) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

const csvPath = path.resolve(__dirname, '..', 'data', 'processed', 'indian_synthetic_external.csv');
const lines = fs.readFileSync(csvPath, 'utf8').trim().split(/\r?\n/);
const hdr = parseCsvLine(lines[0]);
const idx = (k: string) => hdr.indexOf(k);

const missedByCat: Record<string, number> = {};
const wrongByCat: Record<string, number> = {};
const samples: Array<Record<string, unknown>> = [];

for (const l of lines.slice(1)) {
  const c = parseCsvLine(l);
  const get = (k: string) => c[idx(k)] ?? '';
  if (get('group_split') !== 'ext_adapt' || get('is_exact_duplicate') !== 'false' || get('included_primary') !== 'true') continue;
  const txt = get('raw_text');
  const tp = get('tx_type') as TransactionType;
  const expCan = get('spendsense_canonical');
  const ex = extractCounterpartyAndPaymentMethod(txt, tp);
  const r = categorizeTransactionHybrid({
    narration: txt,
    categories: DEFAULT_SEEDED_CATEGORIES,
    type: tp,
    cleanMerchant: ex.cleanName,
    amountPaise: 50000,
    paymentMethod: ex.paymentMethod,
  });
  if (!r.categoryId) {
    missedByCat[expCan] = (missedByCat[expCan] || 0) + 1;
    if (samples.length < 35) samples.push({ kind: 'abstained', expCan, clean: ex.cleanName, txt });
  } else if (r.canonicalCategory !== expCan) {
    wrongByCat[`${expCan} -> ${r.canonicalCategory}`] = (wrongByCat[`${expCan} -> ${r.canonicalCategory}`] || 0) + 1;
    samples.push({ kind: 'wrong', expCan, predCan: r.canonicalCategory, method: r.method, clean: ex.cleanName, txt });
  }
}

console.log('ext_adapt abstained by canonical:', missedByCat);
console.log('ext_adapt wrong predictions:', wrongByCat);
console.log('samples:');
for (const s of samples) console.log(JSON.stringify(s));
