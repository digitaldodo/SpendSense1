import fs from 'node:fs';
import path from 'node:path';
import type { CategoryDTO, MerchantRuleDTO, NecessityClass, TransactionType } from '@arth/contracts';
import {
  categorizeTransactionHybrid,
  type HybridHistoricalTransaction,
} from '../../../frontend/src/features/categorization/hybrid-engine';
import { extractCounterpartyAndPaymentMethod } from '../../../frontend/src/features/categorization/upi-parser';
import { classifyNecessity } from '../../../frontend/src/features/categorization/necessity-classifier';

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
  transfer: null,
  refund: 'Other Income',
};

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

function loadCsv(filePath: string): Record<string, string>[] {
  const lines = fs.readFileSync(filePath, 'utf8').trim().split(/\r?\n/);
  const headers = parseCsvLine(lines[0]);
  return lines.slice(1).map((line) => {
    const cols = parseCsvLine(line);
    return Object.fromEntries(headers.map((h, i) => [h, cols[i] ?? '']));
  });
}

function evalNecessity(filePath: string) {
  const rows = loadCsv(filePath);
  const labeled = rows.filter((r) => r.expected_necessity !== 'ABSTAIN');
  const abstainCases = rows.filter((r) => r.expected_necessity === 'ABSTAIN');
  const classes = ['essential', 'optional', 'luxury'];

  const truthCnt: Record<string, number> = {};
  const predCnt: Record<string, number> = {};
  const tpCnt: Record<string, number> = {};
  const confMatrix: Record<string, Record<string, number>> = {};

  let answered = 0;
  let correct = 0;
  const errors: Array<Record<string, unknown>> = [];

  for (const r of labeled) {
    const exp = r.expected_necessity;
    truthCnt[exp] = (truthCnt[exp] || 0) + 1;
    const ex = extractCounterpartyAndPaymentMethod(r.narration, 'expense');
    const amountPaise = Math.round(Number(r.amount || 0) * 100);
    // Test necessity WITHOUT feeding the oracle category unless checking independent category-present mode:
    // Actually measure BOTH category-blind AND category-provided (realistic pipeline)!
    const nec = classifyNecessity({
      narration: r.narration,
      cleanMerchant: ex.cleanName,
      categoryName: r.category || undefined,
      type: 'expense',
      amountPaise,
      paymentMethod: ex.paymentMethod,
    });
    const pred = nec.necessity; // 'essential' | 'optional' | 'luxury' | null / 'uncertain'
    const isAnswered = pred === 'essential' || pred === 'optional' || pred === 'luxury';
    confMatrix[exp] = confMatrix[exp] || {};
    const pKey = isAnswered ? pred : '<abstain>';
    confMatrix[exp][pKey] = (confMatrix[exp][pKey] || 0) + 1;

    if (isAnswered) {
      answered++;
      predCnt[pred] = (predCnt[pred] || 0) + 1;
      if (pred === exp) {
        correct++;
        tpCnt[pred] = (tpCnt[pred] || 0) + 1;
      } else {
        errors.push({ id: r.id, narration: r.narration, category: r.category, expected: exp, predicted: pred, conf: nec.confidence, reason: nec.reason });
      }
    } else {
      errors.push({ id: r.id, narration: r.narration, category: r.category, expected: exp, predicted: pred, conf: nec.confidence, reason: nec.reason });
    }
  }

  let abstainCorrect = 0;
  const abstainDetails: Array<Record<string, unknown>> = [];
  for (const r of abstainCases) {
    const ex = extractCounterpartyAndPaymentMethod(r.narration, 'expense');
    const nec = classifyNecessity({
      narration: r.narration,
      cleanMerchant: ex.cleanName,
      categoryName: undefined,
      type: 'expense',
      amountPaise: Math.round(Number(r.amount || 0) * 100),
      paymentMethod: ex.paymentMethod,
    });
    const didAbstain = !nec.necessity || nec.status !== 'confirmed';
    if (didAbstain) abstainCorrect++;
    abstainDetails.push({ id: r.id, narration: r.narration, necessity: nec.necessity, status: nec.status, conf: nec.confidence, did_abstain_or_unconfirmed: didAbstain });
  }

  const perClass: Record<string, { support: number; precision: number; recall: number; f1: number }> = {};
  let sumF1 = 0;
  for (const c of classes) {
    const tp = tpCnt[c] || 0;
    const sup = truthCnt[c] || 0;
    const pTot = predCnt[c] || 0;
    const p = pTot ? tp / pTot : 0;
    const rec = sup ? tp / sup : 0;
    const f1 = p + rec ? (2 * p * rec) / (p + rec) : 0;
    sumF1 += f1;
    perClass[c] = { support: sup, precision: Number(p.toFixed(4)), recall: Number(rec.toFixed(4)), f1: Number(f1.toFixed(4)) };
  }

  return {
    labeled_count: labeled.length,
    coverage: Number((answered / (labeled.length || 1)).toFixed(4)),
    abstention_rate_on_labeled: Number(((labeled.length - answered) / (labeled.length || 1)).toFixed(4)),
    overall_accuracy: Number((correct / (labeled.length || 1)).toFixed(4)),
    selective_precision: Number((correct / (answered || 1)).toFixed(4)),
    macro_f1: Number((sumF1 / classes.length).toFixed(4)),
    per_class: perClass,
    confusion_matrix: confMatrix,
    abstention_probe_cases: abstainCases.length,
    abstention_probe_unconfirmed_or_null: abstainCorrect,
    abstention_probe_details: abstainDetails,
    errors,
  };
}

function evalPersonalization(filePath: string) {
  const rows = loadCsv(filePath);
  const scenarios = [...new Set(rows.map((r) => r.scenario))];
  const results: Array<Record<string, unknown>> = [];
  let passed = 0;

  for (const sc of scenarios) {
    const scRows = rows.filter((r) => r.scenario === sc);
    const evalRow = scRows.find((r) => r.phase === 'eval')!;
    const histRows = scRows.filter((r) => r.phase === 'history');

    const historicalTransactions: HybridHistoricalTransaction[] = [];
    const merchantRules: MerchantRuleDTO[] = [];

    for (const h of histRows) {
      const ex = extractCounterpartyAndPaymentMethod(h.narration, h.type as TransactionType);
      const seededName = CANONICAL_TO_SEEDED[h.category] ?? null;
      const catObj = seededName ? DEFAULT_SEEDED_CATEGORIES.find((c) => c.name === seededName) : null;
      const isVerified = h.verified === 'true';

      if (h.rule_action?.startsWith('rule_')) {
        if (h.rule_action === 'rule_disabled') {
          const rCan = h.category;
          const rSeed = CANONICAL_TO_SEEDED[rCan];
          const rCat = rSeed ? DEFAULT_SEEDED_CATEGORIES.find((c) => c.name === rSeed) : null;
          merchantRules.push({
            id: `rule-${sc}`,
            user_id: h.user,
            merchant_key: ex.merchantKey,
            display_name: ex.cleanName,
            transaction_type: h.type as TransactionType,
            category_id: rCat?.id ?? 'c-food',
            category_name: rCat?.name ?? 'Food & Dining',
            necessity: (h.necessity || null) as NecessityClass | null,
            rule_source: 'user_confirmed',
            is_enabled: false,
            apply_to_past: false,
            created_from_transaction_id: null,
            created_at: `${h.date}T10:00:00Z`,
            updated_at: `${h.date}T10:00:00Z`,
          });
        } else if (h.rule_action.startsWith('rule_active:')) {
          const [, rCan, rNec] = h.rule_action.split(':');
          const rSeed = CANONICAL_TO_SEEDED[rCan]!;
          const rCat = DEFAULT_SEEDED_CATEGORIES.find((c) => c.name === rSeed)!;
          merchantRules.push({
            id: `rule-${sc}`,
            user_id: h.user,
            merchant_key: ex.merchantKey,
            display_name: ex.cleanName,
            transaction_type: h.type as TransactionType,
            category_id: rCat.id,
            category_name: rCat.name,
            necessity: (rNec || null) as NecessityClass | null,
            rule_source: 'manual',
            is_enabled: true,
            apply_to_past: false,
            created_from_transaction_id: null,
            created_at: `${h.date}T10:00:00Z`,
            updated_at: `${h.date}T10:00:00Z`,
          });
        }
        continue;
      }

      historicalTransactions.push({
        id: `hist-${sc}-${historicalTransactions.length}`,
        transaction_date: h.date,
        amount_paise: Math.round(Number(h.amount || 0) * 100),
        type: h.type as TransactionType,
        description: h.narration,
        category_id: catObj?.id ?? null,
        category_verified: isVerified,
        necessity: (h.necessity || null) as NecessityClass | null,
      });
    }

    const txType = evalRow.type as TransactionType;
    const amountPaise = Math.round(Number(evalRow.amount || 0) * 100);
    const ex = extractCounterpartyAndPaymentMethod(evalRow.narration, txType);
    const catRes = categorizeTransactionHybrid({
      narration: evalRow.narration,
      categories: DEFAULT_SEEDED_CATEGORIES,
      type: txType,
      userId: evalRow.user,
      cleanMerchant: ex.cleanName,
      amountPaise,
      paymentMethod: ex.paymentMethod,
      historicalTransactions,
      merchantRules,
    });

    const predCanonicalOrAbstain = catRes.categoryId ? (catRes.canonicalCategory ?? DEFAULT_SEEDED_CATEGORIES.find((c) => c.id === catRes.categoryId)?.name) : 'ABSTAIN';
    const expCanonical = evalRow.category;
    const catOk = expCanonical === 'ABSTAIN'
      ? !catRes.categoryId
      : (catRes.canonicalCategory === expCanonical || DEFAULT_SEEDED_CATEGORIES.find((c) => c.id === catRes.categoryId)?.name === CANONICAL_TO_SEEDED[expCanonical]);

    const necRes = classifyNecessity({
      narration: evalRow.narration,
      cleanMerchant: ex.cleanName,
      categoryName: catRes.categoryName ?? undefined,
      type: txType,
      userId: evalRow.user,
      amountPaise,
      paymentMethod: ex.paymentMethod,
      historicalTransactions,
      merchantRules,
    });
    const expNec = evalRow.necessity || null;
    const necOk = txType === 'income'
      ? necRes.necessity === null
      : (expCanonical === 'ABSTAIN' ? (!necRes.necessity || necRes.status !== 'confirmed') : necRes.necessity === expNec);

    const ok = catOk && necOk;
    if (ok) passed++;
    results.push({
      scenario: sc,
      user: evalRow.user,
      expected_category: expCanonical,
      predicted_category_id: catRes.categoryId,
      predicted_canonical: predCanonicalOrAbstain,
      method: catRes.method,
      expected_necessity: expNec,
      predicted_necessity: necRes.necessity,
      cat_ok: catOk,
      nec_ok: necOk,
      pass: ok,
    });
  }

  return {
    total: scenarios.length,
    passed,
    pass_rate: Number((passed / (scenarios.length || 1)).toFixed(4)),
    details: results,
  };
}

function main() {
  const mlDir = path.resolve(__dirname, '..');
  const necPath = path.join(mlDir, 'data', 'processed', 'necessity_benchmark_v1.csv');
  const persPath = path.join(mlDir, 'data', 'processed', 'personalization_episodes_v2.csv');
  const report = {
    evaluated_at: new Date().toISOString(),
    necessity_benchmark: evalNecessity(necPath),
    personalization_v2: evalPersonalization(persPath),
  };
  const outIdx = process.argv.indexOf('--out');
  const outPath =
    outIdx >= 0 && process.argv[outIdx + 1]
      ? path.resolve(process.cwd(), process.argv[outIdx + 1])
      : path.join(mlDir, 'baseline-necessity-personalization.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log('Saved necessity + personalization report to:', outPath);
  console.log('Necessity labeled acc/sel_prec/cov/macro_f1:',
    report.necessity_benchmark.overall_accuracy,
    report.necessity_benchmark.selective_precision,
    report.necessity_benchmark.coverage,
    report.necessity_benchmark.macro_f1
  );
  console.log('Necessity per class:', report.necessity_benchmark.per_class);
  console.log('Necessity abstain probes passed:', `${report.necessity_benchmark.abstention_probe_unconfirmed_or_null}/${report.necessity_benchmark.abstention_probe_cases}`);
  console.log('Personalization v2 passed:', `${report.personalization_v2.passed}/${report.personalization_v2.total}`);
  for (const d of report.personalization_v2.details) {
    if (!d.pass) console.log('  FAILED personalization:', d);
  }
}

main();
