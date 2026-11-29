import fs from 'node:fs';
import path from 'node:path';
import type { CategoryDTO, TransactionType } from '@arth/contracts';
import {
  categorizeTransactionHybrid,
  scorePortableLinearHead,
} from '../../../frontend/src/features/categorization/hybrid-engine';
import { extractCounterpartyAndPaymentMethod } from '../../../frontend/src/features/categorization/upi-parser';
import { classifyNecessity } from '../../../frontend/src/features/categorization/necessity-classifier';
import { SPEND_MODEL_V2 } from '../../../packages/contracts/src/categorization-model';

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
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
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

function loadCsv(filePath: string): Record<string, string>[] {
  const lines = fs.readFileSync(filePath, 'utf8').trim().split(/\r?\n/);
  const headers = parseCsvLine(lines[0]);
  return lines.slice(1).map((line) => {
    const cols = parseCsvLine(line);
    return Object.fromEntries(headers.map((h, i) => [h, cols[i] ?? '']));
  });
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p));
  return sorted[idx];
}

function computeCalibration(pairs: Array<{ conf: number; correct: boolean }>, bins = 10) {
  if (!pairs.length) return { ece: null, brier: null };
  let brier = 0;
  const buckets: Array<Array<{ conf: number; correct: boolean }>> = Array.from({ length: bins }, () => []);
  for (const p of pairs) {
    const y = p.correct ? 1 : 0;
    brier += (p.conf - y) ** 2;
    buckets[Math.min(bins - 1, Math.floor(p.conf * bins))].push(p);
  }
  let ece = 0;
  for (const b of buckets) {
    if (!b.length) continue;
    const mc = b.reduce((s, x) => s + x.conf, 0) / b.length;
    const acc = b.reduce((s, x) => s + (x.correct ? 1 : 0), 0) / b.length;
    ece += (b.length / pairs.length) * Math.abs(acc - mc);
  }
  return {
    ece: Number(ece.toFixed(4)),
    brier: Number((brier / pairs.length).toFixed(4)),
  };
}

interface EvalRow {
  narration: string;
  txType: TransactionType;
  amountInr: number;
  expectedSeeded: string;
  expectedCanonical?: string;
  expectedNecessity?: string | null;
  sourceLabel?: string;
}

function evaluateSubset(rows: EvalRow[], topErrorsLimit = 15) {
  let answered = 0;
  let correct = 0;
  let mlHeadAnswered = 0;
  let mlHeadCorrect = 0;
  let canonicalAnswered = 0;
  let canonicalCorrect = 0;
  let canonicalEvalRows = 0;
  const methodCounts: Record<string, number> = {};
  const latenciesMs: number[] = [];
  const calPairs: Array<{ conf: number; correct: boolean }> = [];
  const perLabelTruth: Record<string, number> = {};
  const perLabelPred: Record<string, number> = {};
  const perLabelTp: Record<string, number> = {};
  const errors: Array<{ narration: string; expected: string; predicted: string | null; method: string; conf: number }> = [];

  for (const r of rows) {
    const t0 = performance.now();
    const extracted = extractCounterpartyAndPaymentMethod(r.narration, r.txType);
    const amountPaise = Math.round((r.amountInr || 0) * 100);
    const res = categorizeTransactionHybrid({
      narration: r.narration,
      categories: DEFAULT_SEEDED_CATEGORIES,
      type: r.txType,
      cleanMerchant: extracted.cleanName,
      amountPaise,
      paymentMethod: extracted.paymentMethod,
    });
    const dt = performance.now() - t0;
    latenciesMs.push(dt);

    const mlPred = scorePortableLinearHead(SPEND_MODEL_V2, `${extracted.cleanName} ${r.narration}`, {
      amountInr: r.amountInr,
      type: r.txType,
      paymentMethod: extracted.paymentMethod,
    });
    const mlAllowed =
      mlPred.wordOrVpaHits >= SPEND_MODEL_V2.thresholds.min_vocab_hits &&
      mlPred.margin >= SPEND_MODEL_V2.thresholds.min_margin &&
      mlPred.topProb >= SPEND_MODEL_V2.thresholds.suggest_review;
    if (mlAllowed) {
      mlHeadAnswered++;
      const mlCanonical = mlPred.topClass;
      const mlSeeded = CANONICAL_TO_SEEDED[mlCanonical] ?? mlCanonical;
      if (r.expectedCanonical ? mlCanonical === r.expectedCanonical : mlSeeded === r.expectedSeeded) {
        mlHeadCorrect++;
      }
    }

    if (r.expectedCanonical) {
      canonicalEvalRows++;
      if (res.categoryId && res.canonicalCategory) {
        canonicalAnswered++;
        if (res.canonicalCategory === r.expectedCanonical) canonicalCorrect++;
      }
    }

    methodCounts[res.method] = (methodCounts[res.method] || 0) + 1;
    perLabelTruth[r.expectedSeeded] = (perLabelTruth[r.expectedSeeded] || 0) + 1;

    if (res.categoryId) {
      answered++;
      const predName = DEFAULT_SEEDED_CATEGORIES.find((c) => c.id === res.categoryId)?.name ?? null;
      const isOk = predName === r.expectedSeeded;
      if (predName) perLabelPred[predName] = (perLabelPred[predName] || 0) + 1;
      if (isOk) {
        correct++;
        if (predName) perLabelTp[predName] = (perLabelTp[predName] || 0) + 1;
      } else if (errors.length < topErrorsLimit) {
        errors.push({
          narration: r.narration,
          expected: r.expectedSeeded,
          predicted: predName,
          method: res.method,
          conf: Number(res.confidence.toFixed(3)),
        });
      }
      calPairs.push({ conf: Math.min(1, Math.max(0, res.confidence)), correct: isOk });
    } else if (errors.length < topErrorsLimit) {
      errors.push({
        narration: r.narration,
        expected: r.expectedSeeded,
        predicted: null,
        method: res.method,
        conf: Number(res.confidence.toFixed(3)),
      });
    }
  }

  const labels = Object.keys(perLabelTruth).sort();
  let sumF1 = 0;
  let weightedF1Sum = 0;
  const perCategory: Record<string, { support: number; precision: number; recall: number; f1: number }> = {};
  for (const lbl of labels) {
    const tp = perLabelTp[lbl] || 0;
    const sup = perLabelTruth[lbl] || 0;
    const predCnt = perLabelPred[lbl] || 0;
    const p = predCnt ? tp / predCnt : 0;
    const rec = sup ? tp / sup : 0;
    const f1 = p + rec ? (2 * p * rec) / (p + rec) : 0;
    sumF1 += f1;
    weightedF1Sum += f1 * sup;
    perCategory[lbl] = {
      support: sup,
      precision: Number(p.toFixed(4)),
      recall: Number(rec.toFixed(4)),
      f1: Number(f1.toFixed(4)),
    };
  }

  const sortedLat = [...latenciesMs].sort((a, b) => a - b);
  const cal = computeCalibration(calPairs);

  return {
    rows: rows.length,
    answered,
    correct,
    coverage: Number((answered / (rows.length || 1)).toFixed(4)),
    uncategorized_rate: Number(((rows.length - answered) / (rows.length || 1)).toFixed(4)),
    overall_accuracy: Number((correct / (rows.length || 1)).toFixed(4)),
    selective_precision: Number((correct / (answered || 1)).toFixed(4)),
    macro_f1: Number((sumF1 / (labels.length || 1)).toFixed(4)),
    weighted_f1: Number((weightedF1Sum / (rows.length || 1)).toFixed(4)),
    ece: cal.ece,
    brier_score: cal.brier,
    ml_head_only: {
      coverage: Number((mlHeadAnswered / (rows.length || 1)).toFixed(4)),
      overall_accuracy: Number((mlHeadCorrect / (rows.length || 1)).toFixed(4)),
      selective_precision: Number((mlHeadCorrect / (mlHeadAnswered || 1)).toFixed(4)),
    },
    ...(canonicalEvalRows > 0
      ? {
          canonical_18_class: {
            rows: canonicalEvalRows,
            coverage: Number((canonicalAnswered / canonicalEvalRows).toFixed(4)),
            overall_accuracy: Number((canonicalCorrect / canonicalEvalRows).toFixed(4)),
            selective_precision: Number((canonicalCorrect / (canonicalAnswered || 1)).toFixed(4)),
          },
        }
      : {}),
    method_breakdown: methodCounts,
    latency_ms: {
      mean: Number((latenciesMs.reduce((a, b) => a + b, 0) / (latenciesMs.length || 1)).toFixed(4)),
      p50: Number(percentile(sortedLat, 0.5).toFixed(4)),
      p95: Number(percentile(sortedLat, 0.95).toFixed(4)),
    },
    per_category: perCategory,
    sample_errors: errors,
  };
}

function inspectAbstentionBehavior(rows: Array<{ narration: string; txType: TransactionType; amountInr: number; tag: string }>) {
  let abstained = 0;
  const predDist: Record<string, number> = {};
  const samplePredictions: Array<{ tag: string; narration: string; predicted: string | null; method: string; conf: number }> = [];
  for (const r of rows) {
    const extracted = extractCounterpartyAndPaymentMethod(r.narration, r.txType);
    const res = categorizeTransactionHybrid({
      narration: r.narration,
      categories: DEFAULT_SEEDED_CATEGORIES,
      type: r.txType,
      cleanMerchant: extracted.cleanName,
      amountPaise: Math.round((r.amountInr || 0) * 100),
      paymentMethod: extracted.paymentMethod,
    });
    if (!res.categoryId) {
      abstained++;
    } else {
      const name = DEFAULT_SEEDED_CATEGORIES.find((c) => c.id === res.categoryId)?.name ?? 'UNKNOWN';
      predDist[name] = (predDist[name] || 0) + 1;
    }
    if (samplePredictions.length < 15) {
      samplePredictions.push({
        tag: r.tag,
        narration: r.narration,
        predicted: res.categoryId ? (DEFAULT_SEEDED_CATEGORIES.find((c) => c.id === res.categoryId)?.name ?? null) : null,
        method: res.method,
        conf: Number(res.confidence.toFixed(3)),
      });
    }
  }
  return {
    rows: rows.length,
    abstained,
    abstention_rate: Number((abstained / (rows.length || 1)).toFixed(4)),
    predicted_distribution: predDist,
    samples: samplePredictions,
  };
}

function main() {
  const mlDir = path.resolve(__dirname, '..');
  const processedDir = path.join(mlDir, 'data', 'processed');

  // Track A: Internal audited corpus
  const internalRows = loadCsv(path.join(processedDir, 'internal_audited_v2.csv'));
  const trackAKnown = internalRows
    .filter((r) => r.category !== 'ABSTAIN' && CANONICAL_TO_SEEDED[r.category] !== null)
    .map<EvalRow>((r) => ({
      narration: r.narration,
      txType: r.type as TransactionType,
      amountInr: Number(r.amount || 0),
      expectedSeeded: CANONICAL_TO_SEEDED[r.category]!,
      expectedCanonical: r.category,
      expectedNecessity: r.necessity || null,
    }));
  const trackAHoldout = internalRows
    .filter((r) => r.category !== 'ABSTAIN' && CANONICAL_TO_SEEDED[r.category] !== null && r.date >= '2026-10-16')
    .map<EvalRow>((r) => ({
      narration: r.narration,
      txType: r.type as TransactionType,
      amountInr: Number(r.amount || 0),
      expectedSeeded: CANONICAL_TO_SEEDED[r.category]!,
    }));
  const trackAAmbig = internalRows
    .filter((r) => r.category === 'ABSTAIN')
    .map((r) => ({ narration: r.narration, txType: r.type as TransactionType, amountInr: Number(r.amount || 0), tag: 'ABSTAIN' }));

  // Track B: Sumeetgpt Indian synthetic (deduplicated unique exact included, plus ext_holdout subset)
  const ds1Rows = loadCsv(path.join(processedDir, 'indian_synthetic_external.csv'));
  const ds1DedupInc = ds1Rows
    .filter((r) => r.is_exact_duplicate === 'false' && r.included_primary === 'true')
    .map<EvalRow>((r) => ({
      narration: r.raw_text,
      txType: r.tx_type as TransactionType,
      amountInr: 500, // Note: Sumeetgpt dataset has no amount column; pass neutral 500 INR
      expectedSeeded: r.spendsense_seeded,
      expectedCanonical: r.spendsense_canonical,
      sourceLabel: r.external_category,
    }));
  const ds1Holdout = ds1Rows
    .filter((r) => r.is_exact_duplicate === 'false' && r.included_primary === 'true' && r.group_split === 'ext_holdout')
    .map<EvalRow>((r) => ({
      narration: r.raw_text,
      txType: r.tx_type as TransactionType,
      amountInr: 500,
      expectedSeeded: r.spendsense_seeded,
    }));
  const ds1Transfer = ds1Rows
    .filter((r) => r.is_exact_duplicate === 'false' && r.external_category === 'Internal Transfer')
    .map((r) => ({ narration: r.raw_text, txType: r.tx_type as TransactionType, amountInr: 500, tag: 'Internal Transfer' }));
  const ds1Excluded = ds1Rows
    .filter((r) => r.is_exact_duplicate === 'false' && r.included_primary === 'false' && r.external_category !== 'Internal Transfer')
    .map((r) => ({ narration: r.raw_text, txType: r.tx_type as TransactionType, amountInr: 500, tag: r.external_category }));

  // Track C: MoneyData UK real anonymised
  const moneyRows = loadCsv(path.join(processedDir, 'moneydata_uk_cleaned.csv'));
  const ukIncluded = moneyRows
    .filter((r) => r.included_primary === 'true')
    .map<EvalRow>((r) => ({
      narration: r.description,
      txType: r.direction as TransactionType,
      // Keep native magnitude small/realistic without distorting INR buckets — pass GBP->INR ~105x or note zero INR? Passing actual GBP*105 as rough INR magnitude or 500 INR? Let's test raw GBP*105!
      amountInr: Number(r.amount_gbp || 0) * 105,
      expectedSeeded: r.spendsense_seeded,
      sourceLabel: r.uk_category_trimmed,
    }));
  const ukRecentUnseen = moneyRows
    .filter((r) => r.included_primary === 'true' && r.chrono_split === 'recent_20pct' && r.recurring_merchant_in_earlier_80pct === 'false')
    .map<EvalRow>((r) => ({
      narration: r.description,
      txType: r.direction as TransactionType,
      amountInr: Number(r.amount_gbp || 0) * 105,
      expectedSeeded: r.spendsense_seeded,
    }));
  const ukUnlabeled = moneyRows
    .filter((r) => r.uk_category_trimmed === '')
    .map((r) => ({ narration: r.description, txType: r.direction as TransactionType, amountInr: Number(r.amount_gbp || 0) * 105, tag: 'UK_UNLABELED' }));
  const ukP2PServices = moneyRows
    .filter((r) => r.uk_category_trimmed === 'Services')
    .map((r) => ({ narration: r.description, txType: r.direction as TransactionType, amountInr: Number(r.amount_gbp || 0) * 105, tag: 'UK_Services_P2P' }));

  const report = {
    model_version: SPEND_MODEL_V2.model_version,
    tracks: {
      track_a_internal: {
        all_known: evaluateSubset(trackAKnown),
        holdout_known: evaluateSubset(trackAHoldout),
        ambiguous_p2p: inspectAbstentionBehavior(trackAAmbig),
      },
      track_b_indian_synthetic_zero_shot: {
        note: 'Sumeetgpt dataset lacks numeric amount; amountInr set to neutral 500 INR (INR amount buckets mildly affected). Evaluated strictly zero-shot without training.',
        unique_included_566: evaluateSubset(ds1DedupInc, 25),
        ext_holdout_group_split_350: evaluateSubset(ds1Holdout, 20),
        internal_transfer_abstention_check: inspectAbstentionBehavior(ds1Transfer),
        excluded_ontology_mismatch_check: inspectAbstentionBehavior(ds1Excluded),
      },
      track_c_moneydata_uk_real_anonymised_out_of_domain: {
        note: 'Real anonymised UK retail bank transactions (EuroVis 2023). Evaluated strictly zero-shot out-of-domain using 1 GBP ~ 105 INR amount proxy.',
        included_mapped_2369: evaluateSubset(ukIncluded, 25),
        recent_20pct_unseen_merchants: evaluateSubset(ukRecentUnseen, 20),
        uk_unlabeled_24_check: inspectAbstentionBehavior(ukUnlabeled),
        uk_services_p2p_171_check: inspectAbstentionBehavior(ukP2PServices),
      },
    },
  };

  const outIdx = process.argv.indexOf('--out');
  const outPath =
    outIdx >= 0 && process.argv[outIdx + 1]
      ? path.resolve(process.cwd(), process.argv[outIdx + 1])
      : path.join(mlDir, 'baseline-external-tracks-abc.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log('Saved Tracks A/B/C report to:', outPath);
  console.log('Track A all_known acc/sel_prec/cov/ece:', report.tracks.track_a_internal.all_known.overall_accuracy, report.tracks.track_a_internal.all_known.selective_precision, report.tracks.track_a_internal.all_known.coverage, report.tracks.track_a_internal.all_known.ece);
  console.log('Track A ambig abstention:', report.tracks.track_a_internal.ambiguous_p2p.abstention_rate);
  console.log('Track B unseen holdout (350) acc/sel_prec/cov/ece:', report.tracks.track_b_indian_synthetic_zero_shot.ext_holdout_group_split_350.overall_accuracy, report.tracks.track_b_indian_synthetic_zero_shot.ext_holdout_group_split_350.selective_precision, report.tracks.track_b_indian_synthetic_zero_shot.ext_holdout_group_split_350.coverage, report.tracks.track_b_indian_synthetic_zero_shot.ext_holdout_group_split_350.ece);
  console.log('Track B unseen holdout ML-only:', report.tracks.track_b_indian_synthetic_zero_shot.ext_holdout_group_split_350.ml_head_only);
  console.log('Track B Transfer abstention:', report.tracks.track_b_indian_synthetic_zero_shot.internal_transfer_abstention_check.abstention_rate);
  console.log('Track C (2369 UK mapped) acc/sel_prec/cov/ece:', report.tracks.track_c_moneydata_uk_real_anonymised_out_of_domain.included_mapped_2369.overall_accuracy, report.tracks.track_c_moneydata_uk_real_anonymised_out_of_domain.included_mapped_2369.selective_precision, report.tracks.track_c_moneydata_uk_real_anonymised_out_of_domain.included_mapped_2369.coverage, report.tracks.track_c_moneydata_uk_real_anonymised_out_of_domain.included_mapped_2369.ece);
  console.log('Track C UK Services P2P abstention:', report.tracks.track_c_moneydata_uk_real_anonymised_out_of_domain.uk_services_p2p_171_check.abstention_rate);
  console.log('Track C UK unlabeled abstention:', report.tracks.track_c_moneydata_uk_real_anonymised_out_of_domain.uk_unlabeled_24_check.abstention_rate);
  console.log('Track C UK unseen-merchant slice:', report.tracks.track_c_moneydata_uk_real_anonymised_out_of_domain.recent_20pct_unseen_merchants.overall_accuracy, report.tracks.track_c_moneydata_uk_real_anonymised_out_of_domain.recent_20pct_unseen_merchants.selective_precision, report.tracks.track_c_moneydata_uk_real_anonymised_out_of_domain.recent_20pct_unseen_merchants.coverage);
}

main();
