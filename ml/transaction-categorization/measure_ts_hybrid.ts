import fs from 'node:fs';
import path from 'node:path';
import type { CategoryDTO, NecessityClass, TransactionType } from '@arth/contracts';
import { extractCounterpartyAndPaymentMethod } from '../../frontend/src/features/categorization/upi-parser';
import { categorizeTransactionHybrid, type HybridHistoricalTransaction } from '../../frontend/src/features/categorization/hybrid-engine';
import { classifyNecessity } from '../../frontend/src/features/categorization/necessity-classifier';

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

const CANONICAL_TO_SEEDED: Record<string, string | null> = {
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
  transfer: null, // Unassigned unless user explicitly created Transfers category!
  refund: 'Other Income',
};

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === ',' && !inQuotes) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

function loadCsv(filePath: string) {
  const lines = fs.readFileSync(filePath, 'utf8').trim().split(/\r?\n/);
  const headers = parseCsvLine(lines[0]);
  return lines.slice(1).map((line) => {
    const cols = parseCsvLine(line);
    return Object.fromEntries(headers.map((h, i) => [h, cols[i] ?? '']));
  });
}

function main() {
  const here = path.resolve(__dirname);
  const rows = loadCsv(path.join(here, 'indian_ledger_corpus_v2.csv'));
  const episodes = loadCsv(path.join(here, 'personalization_episodes_v1.csv'));

  const knownRows = rows.filter((r) => r.category !== 'ABSTAIN' && CANONICAL_TO_SEEDED[r.category] !== null);
  const ambigRows = rows.filter((r) => r.category === 'ABSTAIN');
  const testKnown = knownRows.filter((r) => r.date >= '2026-10-16');
  const unseenKnown = knownRows.filter((r) => r.cohort === 'unseen_test');

  function evaluateSubset(subset: typeof rows) {
    let answered = 0;
    let correct = 0;
    let necTotalExp = 0;
    let necAnswered = 0;
    let necCorrect = 0;
    let totalMs = 0;
    const methodCounts: Record<string, number> = {};

    for (const r of subset) {
      const txType = r.type as TransactionType;
      const amountPaise = Math.round(Number(r.amount || 0) * 100);
      const t0 = performance.now();
      const extracted = extractCounterpartyAndPaymentMethod(r.narration, txType);
      const res = categorizeTransactionHybrid({
        narration: r.narration,
        categories: DEFAULT_SEEDED_CATEGORIES,
        type: txType,
        cleanMerchant: extracted.cleanName,
        amountPaise,
        paymentMethod: extracted.paymentMethod,
      });
      const nec = classifyNecessity({
        narration: r.narration,
        cleanMerchant: extracted.cleanName,
        categoryName: res.categoryId ? res.categoryName : null,
        type: txType,
        amountPaise,
        paymentMethod: extracted.paymentMethod,
      });
      totalMs += performance.now() - t0;

      methodCounts[res.method] = (methodCounts[res.method] ?? 0) + 1;
      const expectedSeeded = CANONICAL_TO_SEEDED[r.category];
      if (res.categoryId) {
        answered += 1;
        if (res.categoryName === expectedSeeded) {
          correct += 1;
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
      method_breakdown: methodCounts,
    };
  }

  let ambigAbstained = 0;
  for (const r of ambigRows) {
    const txType = r.type as TransactionType;
    const res = categorizeTransactionHybrid({
      narration: r.narration,
      categories: DEFAULT_SEEDED_CATEGORIES,
      type: txType,
      amountPaise: Math.round(Number(r.amount || 0) * 100),
    });
    if (!res.categoryId) ambigAbstained += 1;
  }

  // Evaluate Longitudinal Per-User Personalization Episodes
  const users = [...new Set(episodes.map((e) => e.user))];
  const episodeResults: Array<Record<string, unknown>> = [];
  let episodesPassed = 0;

  for (const user of users) {
    const userRows = episodes.filter((e) => e.user === user);
    const history: HybridHistoricalTransaction[] = userRows
      .filter((e) => e.phase === 'history')
      .map((e) => {
        const expectedCatName = CANONICAL_TO_SEEDED[e.category];
        const cat = DEFAULT_SEEDED_CATEGORIES.find((c) => c.name === expectedCatName);
        return {
          transaction_date: e.date,
          amount_paise: Math.round(Number(e.amount) * 100),
          type: e.type,
          description: e.narration,
          category_id: cat?.id ?? null,
          category_verified: e.verified === 'True' || e.verified === 'true',
          necessity: (e.necessity || null) as NecessityClass | null,
        };
      });

    for (const ev of userRows.filter((e) => e.phase === 'eval')) {
      const txType = ev.type as TransactionType;
      const amtPaise = Math.round(Number(ev.amount) * 100);
      const res = categorizeTransactionHybrid({
        narration: ev.narration,
        categories: DEFAULT_SEEDED_CATEGORIES,
        type: txType,
        amountPaise: amtPaise,
        historicalTransactions: history,
      });
      const nec = classifyNecessity({
        narration: ev.narration,
        cleanMerchant: res.cleanMerchant,
        categoryName: res.categoryId ? res.categoryName : null,
        type: txType,
        amountPaise: amtPaise,
        historicalTransactions: history,
      });
      const expectedCat = ev.category === 'ABSTAIN' ? null : CANONICAL_TO_SEEDED[ev.category] ?? null;
      const expectedNec = ev.necessity || null;
      const catPass = expectedCat === null ? res.categoryId === null : res.categoryName === expectedCat;
      const necPass = expectedNec === null ? true : nec.necessity === expectedNec;
      if (catPass && necPass) episodesPassed += 1;
      episodeResults.push({
        user,
        expected_category: expectedCat ?? 'ABSTAIN',
        predicted_category: res.categoryId ? res.categoryName : 'ABSTAIN',
        expected_necessity: expectedNec,
        predicted_necessity: nec.necessity,
        confidence: res.confidence,
        method: res.method,
        pass: catPass && necPass,
      });
    }
  }

  const out = {
    all_known_rows: evaluateSubset(knownRows),
    holdout_test_known: evaluateSubset(testKnown),
    unseen_merchants_known: evaluateSubset(unseenKnown),
    ambiguous_abstention_rate: ambigAbstained / Math.max(1, ambigRows.length),
    personalization_episodes: {
      total: episodeResults.length,
      passed: episodesPassed,
      details: episodeResults,
    },
  };

  fs.writeFileSync(path.join(here, 'ts-hybrid-report.json'), JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
}

main();
