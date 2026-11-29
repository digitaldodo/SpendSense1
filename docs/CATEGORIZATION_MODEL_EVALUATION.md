# SpendSense Categorization & Necessity Model Evaluation

All metrics below are measured directly against the deterministic, non-overlapping evaluation suite in `ml/transaction-categorization/`:
- **Corpus**: `indian_ledger_corpus_v2.csv` (`162` rows: `101` train `<= 2026-09-20`, `19` validation `2026-09-21..2026-10-15`, `22` standard holdout test `>= 2026-10-16`, `12` completely unseen merchants never present in training, and `8` ambiguous P2P/payment-aggregator narrations expected to abstain).
- **Personalization benchmark**: `personalization_episodes_v1.csv` (`4` evaluation episodes across conflicting and unconfirmed user histories).
- **Data provenance**: `personal_data_uploaded = false`. No personal financial transactions were used for training or evaluation.

## 1. Python Global Model Comparison (Held-Out Test Set)

| Model | Coverage | Selective Precision | Overall Acc. | Macro F1 | ECE | Ambiguous Abstention |
|---|---:|---:|---:|---:|---:|---:|
| Weak-Label Rules Baseline | 73.53% | 100.00% | — | 0.8855 | 0.3200 | 100.00% |
| Correlated Weak Supervision | 73.53% | 100.00% | — | 0.8855 | 0.3592 | 100.00% |
| Word TF-IDF + Logistic | 97.06% | 100.00% | 97.06% | 0.9921 | 0.0778 | 75.00% |
| Word+Char Linear SVM (Hinge) | 88.24% | 96.67% | 85.29% | 0.9398 | 0.1516 | 87.50% |
| Subword Centroid Prototype | 61.76% | 100.00% | 61.76% | 0.7630 | 0.5712 | 100.00% |
| **Word+Char+Structured Logistic (`spend_model_v2`, T=0.3491)** | **97.06%** | **96.97%** | **94.12%** | **0.9753** | **0.0243** | **62.50% (87.50% at T=0.78)** |

- **Unseen merchants (12 zero-overlap narrations, `word_char_structured_logistic`)**: 100.00% coverage, 91.67% accuracy/selective precision, 0.9407 macro F1, 0.0359 ECE.
- **Portable artifact footprint**: `164.5 KB` (`artifacts/spend_model_v2.json`, Android asset & TypeScript bundle), `0.053 ms` mean Python inference latency.
- **Independent Necessity ML Head (28 held-out known expenses)**: 100.00% coverage, 85.71% accuracy, 0.7785 macro F1, 0.1286 ECE.

## 2. Production TypeScript Engine: Baseline vs. Upgraded Hybrid Pipeline

Evaluated end-to-end against SpendSense's seeded default categories (`fn_seed_default_categories`) via `measure_ts_baseline.ts` and `measure_ts_hybrid.ts`:

| Metric | Previous TS Baseline (`ts-baseline-report.json`) | Upgraded TS Hybrid (`ts-hybrid-report.json`) |
|---|---:|---:|
| Category Coverage (All Known) | 50.65% | **97.32%** |
| Uncategorized Rate on Known Merchants | 49.35% | **2.68%** |
| Category Overall Accuracy (All Known) | 45.45% | **91.28%** |
| Category Selective Precision | 89.74% | **93.79%** |
| Holdout Test Category Coverage | 52.94% | **96.97%** |
| Holdout Test Category Accuracy | 50.00% | **90.91%** |
| Holdout Test Selective Precision | 94.44% | **93.75%** |
| Unseen Merchants Accuracy | 66.67% (8/12) | **91.67% (11/12)** |
| Ambiguous P2P Abstention Rate | 100.00% | **100.00%** |
| Necessity Coverage (Expenses) | 86.61% | **100.00%** |
| Necessity Accuracy (All Known / Holdout) | 79.53% / 85.71% | **96.06% / 96.43%** |
| Personalization Benchmark (`personalization_episodes_v1`) | Not supported | **4/4 passed** |
| Mean End-to-End TypeScript Latency | 0.048 ms/tx | **0.131 ms/tx (0.096 ms holdout)** |
