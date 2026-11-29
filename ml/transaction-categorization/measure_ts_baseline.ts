import fs from 'node:fs';
import path from 'node:path';
import type { CategoryDTO } from '@arth/contracts';
import { extractCounterpartyAndPaymentMethod } from '../../frontend/src/features/categorization/upi-parser';
import { categorizeTransactionWithLayers } from '../../frontend/src/features/categorization/layered-categorization';
import { classifyNecessity } from '../../frontend/src/features/categorization/necessity-classifier';

// Default categories seeded by fn_seed_default_categories (0006_auth_trigger.sql)
const DEFAULT_SEEDED_CATEGORIES: CategoryDTO[] = [
  { id: 'c-food', name: 'Food & Dining', type: 'expense', icon: 'help-circle', color: '#0d9488', sort_order: 1, is_default: true, archived_at: null },
  { id: 'c-trans', name: 'Transport', type: 'expense', icon: 'help-circle', color: '#0284c7', sort_order: 2, is_default: true, archived_at: null },
  { id: 'c-house', name: 'Housing', type: 'expense', icon: 'help-circle', color: '#64748b', sort_order: 3, is_default: true, archived_at: null },
  { id: 'c-util', name: 'Utilities', type: 'expense', icon: 'help-circle', color: '#d97706', sort_order: 4, is_default: true, archived_at: null },
  { id: 'c-health', name: 'Healthcare', type: 'expense', icon: 'help-circle', color: '#e11d48', sort_order: 5, is_default: true, archived_at: null },
  { id: 'c-ent', name: 'Entertainment', type: 'expense', icon: 'help-circle', color: '#9333ea', sort_order: 6, is_default: true, archived_at: null },
  { id: 'c-shop', name: 'Shopping', type: 'expense', icon: 'help-circle', color: '#2563eb', sort_order: 7, is_default: true, archived_at: null },
  { id: 'c-edu', name: 'Education', type: 'expense', icon: 'help-circle', color: '#16a34a', sort_order: 8, is_default: true, archived_at: null },
  { id: 'c-pc', name: 'Personal Care', type: 'expense', icon: 'help-circle', color: '#db2777', sort_order: 9, is_default: true, archived_at: null },
  { id: 'c-travel', name: 'Travel', type: 'expense', icon: 'help-circle', color: '#0891b2', sort_order: 10, is_default: true, archived_at: null },
  { id: 'c-other-exp', name: 'Other Expense', type: 'expense', icon: 'help-circle', color: '#64748b', sort_order: 11, is_default: true, archived_at: null },
  { id: 'c-sal', name: 'Salary', type: 'income', icon: 'help-circle', color: '#059669', sort_order: 1, is_default: true, archived_at: null },
  { id: 'c-free', name: 'Freelance', type: 'income', icon: 'help-circle', color: '#0d9488', sort_order: 2, is_default: true, archived_at: null },
  { id: 'c-inv', name: 'Investments', type: 'income', icon: 'help-circle', color: '#2563eb', sort_order: 3, is_default: true, archived_at: null },
  { id: 'c-other-inc', name: 'Other Income', type: 'income', icon: 'help-circle', color: '#64748b', sort_order: 4, is_default: true, archived_at: null },
];

// Map canonical v2 corpus labels onto user's seeded category taxonomy (or nearest parent)
const CANONICAL_TO_SEEDED: Record<string, string> = {
  groceries: 'Food & Dining',
  food_dining: 'Food & Dining',
  shopping: 'Shopping',
  utilities: 'Utilities',
  housing_rent: 'Housing',
  transport: 'Transport',
  travel: 'Travel',
  education: 'Education',
  emi_loan: 'Other Expense',
  healthcare: 'Healthcare',
  entertainment: 'Entertainment',
  personal_care: 'Personal Care',
  salary: 'Salary',
  freelance: 'Freelance',
  investments: 'Investments',
  other_income: 'Other Income',
  transfer: 'Other Expense',
  refund: 'Other Income',
};

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === ',' && !inQuotes) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function main() {
  const here = path.resolve(__dirname);
  const csvText = fs.readFileSync(path.join(here, 'indian_ledger_corpus_v2.csv'), 'utf8').trim();
  const lines = csvText.split(/\r?\n/);
  const headers = parseCsvLine(lines[0]);
  const rows = lines.slice(1).map((line) => {
    const cols = parseCsvLine(line);
    return Object.fromEntries(headers.map((h, i) => [h, cols[i] ?? '']));
  });

  const knownRows = rows.filter((r) => r.category !== 'ABSTAIN');
  const ambigRows = rows.filter((r) => r.category === 'ABSTAIN');
  const testRows = rows.filter((r) => r.date >= '2026-10-16');
  const testKnown = testRows.filter((r) => r.category !== 'ABSTAIN');
  const testAmbig = testRows.filter((r) => r.category === 'ABSTAIN');

  function evaluateSubset(subset: typeof rows) {
    let answered = 0;
    let correct = 0;
    let necTotalExp = 0;
    let necAnswered = 0;
    let necCorrect = 0;
    let totalMs = 0;
    const perSource: Record<string, { total: number; answered: number; correct: number }> = {};

    for (const r of subset) {
      const txType = r.type as 'income' | 'expense';
      const t0 = performance.now();
      const extracted = extractCounterpartyAndPaymentMethod(r.narration, txType);
      const res = categorizeTransactionWithLayers(
        r.narration,
        DEFAULT_SEEDED_CATEGORIES,
        txType,
        undefined,
        extracted.cleanName
      );
      const nec = classifyNecessity({
        narration: r.narration,
        cleanMerchant: extracted.cleanName,
        categoryName: res.categoryName,
        type: txType,
      });
      totalMs += performance.now() - t0;

      const src = r.cohort || 'unknown';
      perSource[src] = perSource[src] || { total: 0, answered: 0, correct: 0 };
      perSource[src].total += 1;

      const expectedSeeded = CANONICAL_TO_SEEDED[r.category];
      if (res.categoryId) {
        answered += 1;
        perSource[src].answered += 1;
        if (res.categoryName === expectedSeeded) {
          correct += 1;
          perSource[src].correct += 1;
        }
      }

      if (txType === 'expense' && r.necessity) {
        necTotalExp += 1;
        if (nec.necessity) {
          necAnswered += 1;
          if (nec.necessity === r.necessity) necCorrect += 1;
        }
      }
    }

    return {
      rows: subset.length,
      category_coverage: answered / Math.max(1, subset.length),
      uncategorized_rate: 1 - answered / Math.max(1, subset.length),
      category_overall_accuracy: correct / Math.max(1, subset.length),
      category_selective_precision: answered ? correct / answered : 0,
      necessity_coverage: necTotalExp ? necAnswered / necTotalExp : 0,
      necessity_selective_precision: necAnswered ? necCorrect / necAnswered : 0,
      necessity_overall_accuracy: necTotalExp ? necCorrect / necTotalExp : 0,
      mean_latency_ms: totalMs / Math.max(1, subset.length),
      by_cohort: perSource,
    };
  }

  let ambigAbstained = 0;
  for (const r of ambigRows) {
    const txType = r.type as 'income' | 'expense';
    const extracted = extractCounterpartyAndPaymentMethod(r.narration, txType);
    const res = categorizeTransactionWithLayers(
      r.narration,
      DEFAULT_SEEDED_CATEGORIES,
      txType,
      undefined,
      extracted.cleanName
    );
    if (!res.categoryId) ambigAbstained += 1;
  }

  const out = {
    seeded_taxonomy_note: 'Measured against exact production fn_seed_default_categories (11 expense + 4 income defaults)',
    all_known_rows: evaluateSubset(knownRows),
    holdout_test_known: evaluateSubset(testKnown),
    ambiguous_abstention_rate: ambigAbstained / Math.max(1, ambigRows.length),
    holdout_ambiguous_count: testAmbig.length,
  };

  fs.writeFileSync(path.join(here, 'ts-baseline-report.json'), JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
}

main();
