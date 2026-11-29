import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { CategoryDTO, TransactionType } from '@arth/contracts';
import { categorizeTransactionHybrid } from '../../../frontend/src/features/categorization/hybrid-engine';
import { classifyNecessity } from '../../../frontend/src/features/categorization/necessity-classifier';
import { extractCounterpartyAndPaymentMethod } from '../../../frontend/src/features/categorization/upi-parser';
import { SPEND_MODEL_V2 } from '../../../packages/contracts/src/categorization-model';

const CATS: CategoryDTO[] = [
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

function pct(sorted: number[], p: number) {
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))];
}

function main() {
  const repoRoot = path.resolve(__dirname, '..', '..', '..');
  const mlDir = path.join(repoRoot, 'ml', 'transaction-categorization');
  const webModelPath = path.join(mlDir, 'artifacts', 'spend_model_v2.json');
  const v3ModelPath = path.join(mlDir, 'artifacts', 'spend_model_v3.json');
  const androidModelPath = path.join(repoRoot, 'android', 'app', 'src', 'main', 'assets', 'spend_model_v2.json');
  const contractsModelPath = path.join(repoRoot, 'packages', 'contracts', 'src', 'categorization-model.ts');

  const webBuf = fs.readFileSync(webModelPath);
  const v3Buf = fs.readFileSync(v3ModelPath);
  const androidBuf = fs.readFileSync(androidModelPath);
  const contractsBuf = fs.readFileSync(contractsModelPath);

  const samplePath = path.join(mlDir, 'data', 'processed', 'internal_audited_v2.csv');
  const lines = fs.readFileSync(samplePath, 'utf8').trim().split(/\r?\n/).slice(1);
  const items = lines.map((l) => {
    const cols = l.split(',');
    return {
      narration: cols[2] || 'UPI Swiggy',
      type: (cols[3] === 'income' ? 'income' : 'expense') as TransactionType,
      amountPaise: Math.round(Number(cols[4] || 500) * 100),
    };
  });

  // Warmup
  for (let i = 0; i < 3; i++) {
    for (const it of items) {
      const ex = extractCounterpartyAndPaymentMethod(it.narration, it.type);
      const r = categorizeTransactionHybrid({
        narration: it.narration,
        categories: CATS,
        type: it.type,
        cleanMerchant: ex.cleanName,
        amountPaise: it.amountPaise,
        paymentMethod: ex.paymentMethod,
      });
      classifyNecessity({
        narration: it.narration,
        cleanMerchant: ex.cleanName,
        categoryName: r.categoryName,
        type: it.type,
        amountPaise: it.amountPaise,
        paymentMethod: ex.paymentMethod,
      });
    }
  }

  const memBefore = process.memoryUsage().heapUsed;
  const catLat: number[] = [];
  const necLat: number[] = [];
  const batchT0 = performance.now();
  let totalProcessed = 0;

  // 15 batches x ~160 txns (~2,400 txns) for stable P50/P95 and throughput
  for (let b = 0; b < 15; b++) {
    for (const it of items) {
      const t0 = performance.now();
      const ex = extractCounterpartyAndPaymentMethod(it.narration, it.type);
      const r = categorizeTransactionHybrid({
        narration: it.narration,
        categories: CATS,
        type: it.type,
        cleanMerchant: ex.cleanName,
        amountPaise: it.amountPaise,
        paymentMethod: ex.paymentMethod,
      });
      const t1 = performance.now();
      classifyNecessity({
        narration: it.narration,
        cleanMerchant: ex.cleanName,
        categoryName: r.categoryName,
        type: it.type,
        amountPaise: it.amountPaise,
        paymentMethod: ex.paymentMethod,
      });
      const t2 = performance.now();
      catLat.push(t1 - t0);
      necLat.push(t2 - t1);
      totalProcessed++;
    }
  }
  const totalBatchMs = performance.now() - batchT0;
  const memAfter = process.memoryUsage().heapUsed;

  catLat.sort((a, b) => a - b);
  necLat.sort((a, b) => a - b);

  // Measure cold JSON parse cost of spend_model_v2.json
  const rawStr = webBuf.toString('utf8');
  const parseTimes: number[] = [];
  for (let i = 0; i < 20; i++) {
    const p0 = performance.now();
    JSON.parse(rawStr);
    parseTimes.push(performance.now() - p0);
  }
  parseTimes.sort((a, b) => a - b);

  const report = {
    evaluated_at: new Date().toISOString(),
    model_metadata: {
      model_version: SPEND_MODEL_V2.model_version,
      dataset_version: SPEND_MODEL_V2.dataset_version,
      vocab_size: SPEND_MODEL_V2.vocab.length,
      classes_count: SPEND_MODEL_V2.classes.length,
    },
    artifact_sizes_bytes: {
      spend_model_v2_json: webBuf.length,
      spend_model_v2_kb: Number((webBuf.length / 1024).toFixed(2)),
      spend_model_v2_gzip_bytes: zlib.gzipSync(webBuf).length,
      spend_model_v2_gzip_kb: Number((zlib.gzipSync(webBuf).length / 1024).toFixed(2)),
      spend_model_v3_json: v3Buf.length,
      android_asset_spend_model_v2_json: androidBuf.length,
      web_android_byte_identical: Buffer.compare(webBuf, androidBuf) === 0,
      contracts_ts_bytes: contractsBuf.length,
      under_180kb_budget: webBuf.length < 180 * 1024 && androidBuf.length < 180 * 1024,
    },
    web_node_runtime: {
      cold_json_parse_p50_ms: Number(pct(parseTimes, 0.5).toFixed(4)),
      total_transactions_profiled: totalProcessed,
      total_batch_ms: Number(totalBatchMs.toFixed(2)),
      throughput_txns_per_sec: Math.round((totalProcessed * 1000) / Math.max(0.01, totalBatchMs)),
      categorization_p50_ms: Number(pct(catLat, 0.5).toFixed(4)),
      categorization_p95_ms: Number(pct(catLat, 0.95).toFixed(4)),
      necessity_p50_ms: Number(pct(necLat, 0.5).toFixed(4)),
      necessity_p95_ms: Number(pct(necLat, 0.95).toFixed(4)),
      heap_delta_kb: Number(((memAfter - memBefore) / 1024).toFixed(2)),
    },
  };

  const outPath = path.join(mlDir, 'optimized-system-latency-and-size.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log('Saved system latency & size report to:', outPath);
  console.log(JSON.stringify(report, null, 2));
}

main();
