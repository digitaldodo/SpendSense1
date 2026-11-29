import fs from 'node:fs';
import path from 'node:path';
import type { CategoryDTO, PaymentMethod, TransactionType } from '@arth/contracts';
import { categorizeTransactionHybrid } from '../../../frontend/src/features/categorization/hybrid-engine';
import { normalizeNarration } from '../../../frontend/src/features/categorization/pipeline';
import { extractCounterpartyAndPaymentMethod } from '../../../frontend/src/features/categorization/upi-parser';
import { SPEND_MODEL_V2 } from '../../../packages/contracts/src/categorization-model';

const DEFAULT_CATEGORIES: CategoryDTO[] = [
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

interface FixtureCase {
  id: string;
  narration: string;
  type: TransactionType;
  amountInr: number;
  paymentMethod: PaymentMethod;
  expectedCategoryOrNull: string | null;
}

const CASES: FixtureCase[] = [
  { id: 'p01_rs_dairy', narration: 'UPI/P2M/1234/R S DAIRY/rsdairy@okaxis', type: 'expense', amountInr: 120, paymentMethod: 'upi', expectedCategoryOrNull: 'Food & Dining' },
  { id: 'p02_spencers_possessive', narration: "POS Spencer's Retail KOLKATA", type: 'expense', amountInr: 890, paymentMethod: 'online', expectedCategoryOrNull: 'Food & Dining' },
  { id: 'p03_swiggy', narration: 'UPI-SWIGGY INSTANT FOOD-swiggy@icici Ref 554433221100', type: 'expense', amountInr: 420, paymentMethod: 'upi', expectedCategoryOrNull: 'Food & Dining' },
  { id: 'p04_goibibo_glued_city', narration: 'POS GoibiboCHENNAI Hotel Booking', type: 'expense', amountInr: 5400, paymentMethod: 'online', expectedCategoryOrNull: 'Travel' },
  { id: 'p05_sony_liv_glued_city', narration: 'UPI Sony LIVDELHI Monthly Pack', type: 'expense', amountInr: 299, paymentMethod: 'upi', expectedCategoryOrNull: 'Entertainment' },
  { id: 'p06_jiohotstar', narration: 'UPI/P2M/987654/JioHotstar Annual Plan', type: 'expense', amountInr: 1499, paymentMethod: 'upi', expectedCategoryOrNull: 'Entertainment' },
  { id: 'p07_jiofiber', narration: 'BBPS Jio Fiber Broadband Bill Payment', type: 'expense', amountInr: 999, paymentMethod: 'online', expectedCategoryOrNull: 'Utilities' },
  { id: 'p08_nobroker_emi_disambig', narration: 'home loan EMI payment to NoBroker Rent Payment', type: 'expense', amountInr: 24000, paymentMethod: 'online', expectedCategoryOrNull: 'Housing' },
  { id: 'p09_emi_bajaj_finance', narration: 'NACH DR Bajaj Finance Consumer Loan EMI', type: 'expense', amountInr: 4500, paymentMethod: 'online', expectedCategoryOrNull: 'Other Expense' },
  { id: 'p10_emi_naturals_salon', narration: 'No Cost EMI Naturals Salon Grooming Package', type: 'expense', amountInr: 3600, paymentMethod: 'online', expectedCategoryOrNull: 'Personal Care' },
  { id: 'p11_byjus_possessive', narration: "UPI BYJU'S Online Tuition Fee", type: 'expense', amountInr: 2500, paymentMethod: 'upi', expectedCategoryOrNull: 'Education' },
  { id: 'p12_neft_ifsc_practo', narration: 'NEFT/ICIC0SF0002/991122334455/Practo Healthcare Clinic', type: 'expense', amountInr: 750, paymentMethod: 'online', expectedCategoryOrNull: 'Healthcare' },
  { id: 'p13_park_plus_fastag', narration: 'UPI-Park+ FASTag Toll Recharge-parkplus@okhdfcbank', type: 'expense', amountInr: 500, paymentMethod: 'upi', expectedCategoryOrNull: 'Transport' },
  { id: 'p14_reliance_trends', narration: 'POS RELIANCE TRENDS BENGALURU Apparel', type: 'expense', amountInr: 2299, paymentMethod: 'online', expectedCategoryOrNull: 'Shopping' },
  { id: 'p15_grocery_shopping_context', narration: 'Weekly grocery shopping at neighborhood kirana', type: 'expense', amountInr: 1100, paymentMethod: 'online', expectedCategoryOrNull: 'Food & Dining' },
  { id: 'p16_hinglish_sabzi_cash', narration: 'Subah taza dudh aur sabzi kharida cash se', type: 'expense', amountInr: 180, paymentMethod: 'cash', expectedCategoryOrNull: 'Food & Dining' },
  { id: 'p17_electricity_bill_ml', narration: 'Paid monthly electricity bill online', type: 'expense', amountInr: 1850, paymentMethod: 'online', expectedCategoryOrNull: 'Utilities' },
  { id: 'p18_doctor_medicine_ml', narration: 'Paid for blood test and medicine at clinic', type: 'expense', amountInr: 1200, paymentMethod: 'online', expectedCategoryOrNull: 'Healthcare' },
  { id: 'p19_movie_tickets_ml', narration: 'Booked movie tickets and popcorn online', type: 'expense', amountInr: 680, paymentMethod: 'online', expectedCategoryOrNull: 'Entertainment' },
  { id: 'p20_p2p_ramesh_abstain', narration: 'UPI/DR/9911223344/RAMESH KUMAR/ramesh@oksbi', type: 'expense', amountInr: 1500, paymentMethod: 'upi', expectedCategoryOrNull: null },
  { id: 'p21_p2p_anita_abstain', narration: 'UPI/P2P/5522114400/ANITA VERMA/anita@ybl', type: 'expense', amountInr: 800, paymentMethod: 'upi', expectedCategoryOrNull: null },
  { id: 'p22_payu_aggregator_abstain', narration: 'POS PAYU AGGREGATOR CHECKOUT TRANSACTION', type: 'expense', amountInr: 999, paymentMethod: 'online', expectedCategoryOrNull: null },
  { id: 'p23_bharatpe_qr_abstain', narration: 'UPI BHARATPE MERCHANT QR 9123456', type: 'expense', amountInr: 350, paymentMethod: 'upi', expectedCategoryOrNull: null },
  { id: 'p24_salary_credit', narration: 'NEFT-CR-ACME CORP MONTHLY SALARY PAYROLL', type: 'income', amountInr: 85000, paymentMethod: 'online', expectedCategoryOrNull: 'Salary' },
  { id: 'p25_refund_credit', narration: 'CR-CREDIT REFUND FOR CANCELLED ORDER', type: 'income', amountInr: 1299, paymentMethod: 'online', expectedCategoryOrNull: 'Other Income' },
  { id: 'p26_dividend_credit', narration: 'NEFT Dividend credited from equity holdings', type: 'income', amountInr: 2400, paymentMethod: 'online', expectedCategoryOrNull: 'Other Income' },
  { id: 'p27_uk_oov_tesco_abstain', narration: 'TESCO STORES 4628 LONDON', type: 'expense', amountInr: 2500, paymentMethod: 'online', expectedCategoryOrNull: null },
  { id: 'p28_uk_oov_ram_park_abstain', narration: 'RAMSDALE PARK GC NOTTINGHAM', type: 'expense', amountInr: 3200, paymentMethod: 'online', expectedCategoryOrNull: null },
];

function main() {
  // Warmup JIT
  for (const c of CASES) {
    categorizeTransactionHybrid({
      narration: c.narration,
      categories: DEFAULT_CATEGORIES,
      type: c.type,
      amountPaise: Math.round(c.amountInr * 100),
      paymentMethod: c.paymentMethod,
    });
  }

  const webResults = [];
  const latenciesMs: number[] = [];
  let matchesExpected = 0;

  // Measure latency over 200 iterations x 28 cases
  for (let rep = 0; rep < 200; rep++) {
    for (const c of CASES) {
      const t0 = performance.now();
      const ex = extractCounterpartyAndPaymentMethod(c.narration, c.type);
      const res = categorizeTransactionHybrid({
        narration: c.narration,
        categories: DEFAULT_CATEGORIES,
        type: c.type,
        cleanMerchant: ex.cleanName,
        amountPaise: Math.round(c.amountInr * 100),
        paymentMethod: c.paymentMethod,
      });
      const dt = performance.now() - t0;
      latenciesMs.push(dt);
      if (rep === 0) {
        const predName = res.categoryId ? res.categoryName : null;
        if (predName === c.expectedCategoryOrNull) matchesExpected++;
        webResults.push({
          ...c,
          webNormalized: normalizeNarration(c.narration),
          webCategory: predName,
          webCanonical: res.canonicalCategory,
          webMethod: res.method,
          webConfidence: Number(res.confidence.toFixed(4)),
          webNeedsConfirmation: res.needsConfirmation,
          webAbstained: res.categoryId === null,
          matchesExpected: predName === c.expectedCategoryOrNull,
        });
      }
    }
  }

  latenciesMs.sort((a, b) => a - b);
  const p50 = latenciesMs[Math.floor((latenciesMs.length - 1) * 0.5)];
  const p95 = latenciesMs[Math.floor((latenciesMs.length - 1) * 0.95)];

  const payload = {
    generated_at: new Date().toISOString(),
    model_version: SPEND_MODEL_V2.model_version,
    dataset_version: SPEND_MODEL_V2.dataset_version,
    total_cases: CASES.length,
    web_expected_accuracy: Number((matchesExpected / CASES.length).toFixed(4)),
    web_latency_ms: { p50: Number(p50.toFixed(4)), p95: Number(p95.toFixed(4)), iterations: latenciesMs.length },
    cases: webResults,
  };

  const outPath = path.resolve(__dirname, '../data/processed/web_android_parity_fixtures_v1.json');
  fs.writeFileSync(outPath, JSON.stringify(payload, null, 2));
  console.log('Wrote Web parity fixture:', outPath);
  console.log(`Web matches expected: ${matchesExpected}/${CASES.length} | P50=${p50.toFixed(4)}ms | P95=${p95.toFixed(4)}ms`);
  for (const r of webResults) {
    if (!r.matchesExpected) console.log('  MISMATCH:', r);
  }
}

main();
