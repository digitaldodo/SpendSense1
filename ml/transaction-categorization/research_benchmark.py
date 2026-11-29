"""Comprehensive Phase 2 benchmark suite & portable hybrid model trainer.

Benchmarks on chronological non-overlapping splits (`indian_ledger_corpus_v2.csv`):
1. Existing Weak-Label Rules Baseline (`pipeline.py`)
2. Correlated Weak-Supervision Aggregator (de-duplicates overlapping lexical LFs)
3. Word N-gram (1,2) TF-IDF + L2 Logistic Regression (Calibrated)
4. Word+Char TF-IDF + Calibrated Linear SVM (Crammer-Singer Hinge)
5. Subword TF-IDF Prototype Cosine Classifier (lightweight semantic proxy)
6. Selected Hybrid Model: Word+Char TF-IDF + Structured Features + Calibrated Logistic + OOV Gate
7. Independent Necessity Classifier (`essential` | `optional` | `luxury`) using text, amount scale, and channel

Outputs:
- `baseline-report.json`: Complete reproducible evaluation & selective prediction curves
- `artifacts/spend_model_v2.json`: Compact portable JSON artifact (<160 KB) for Web, Backend, and Android parity
"""
from __future__ import annotations

import csv
import json
import math
import re
import time
from collections import Counter
from pathlib import Path
import numpy as np
from scipy.optimize import minimize

from pipeline import (
    CATEGORIES as LEGACY_CATEGORIES,
    LABELING_FUNCTIONS,
    aggregate_weak_labels,
    normalize,
)
from evaluation import classification_metrics, temporal_split

# Banking/UPI boilerplate tokens that must NEVER drive model confidence alone on ambiguous P2P names
BOILERPLATE_TOKENS = frozenset({
    "upi", "dr", "cr", "p2p", "p2m", "p2a", "imps", "neft", "rtgs", "pos", "ecom",
    "bil", "bbps", "nach", "ach", "ecs", "inft", "payment", "pay", "transfer", "trf",
    "txnid", "txn", "amount", "ref", "india", "pvt", "ltd", "hdfc", "hdfcbank", "icic",
    "icici", "sbin", "sbi", "oksbi", "okicici", "okhdfcbank", "okaxis", "axisbank", "yesb",
    "yesbank", "ybl", "axl", "ibl", "apl", "paytm", "gpay", "phonepe", "bharatpe",
    "bharat", "pe", "merchant", "enterprises", "traders", "terminal", "checkout",
    "aggregator", "payu", "mumbai", "delhi", "bangalore", "bengaluru", "chennai", "pune",
    "hyderabad", "order", "monthly", "account", "to", "from", "by", "of", "the", "and",
})


def load_csv(path: Path) -> list[dict]:
    with path.open(encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def word_and_char_tokens(narration: str, include_chars: bool = True) -> tuple[list[str], int]:
    """Extracts domain-informative word, bigram, VPA-merchant, and character n-gram tokens.
    Returns (tokens, informative_word_count) so OOV ambiguous narrations can abstain safely.
    """
    norm = normalize(narration)
    raw_words = [w for w in re.split(r"[\s/._-]+", norm.text) if w and not w.isdigit()]
    informative_words = [
        w for w in raw_words
        if len(w) >= 3
        and w not in BOILERPLATE_TOKENS
        and not re.fullmatch(r"[a-z]{0,3}\d+[a-z]*", w)
        and "xxxx" not in w
    ]

    feats: list[str] = []
    for w in informative_words:
        feats.append(f"w:{w}")
    for i in range(len(informative_words) - 1):
        feats.append(f"b:{informative_words[i]}_{informative_words[i + 1]}")

    if norm.merchant_handle:
        local = re.sub(r"\d+", "", norm.merchant_handle.partition("@")[0])
        for part in re.split(r"[._-]+", local):
            if len(part) >= 3 and part not in BOILERPLATE_TOKENS:
                feats.append(f"vpa:{part}")

    if include_chars:
        for w in informative_words:
            if len(w) < 4:
                continue
            padded = f"<{w}>"
            for i in range(len(padded) - 3 + 1):
                feats.append(f"c3:{padded[i:i + 3]}")

    return feats, len(informative_words)


class PortableMultinomialTfidfLinear:
    """Compact regularized linear/logistic text+structured classifier with held-out
    temperature scaling and explicit OOV abstention gate."""

    def __init__(
        self,
        classes: list[str],
        *,
        include_chars: bool = True,
        include_structured: bool = True,
        l2_reg: float = 0.45,
        epochs: int = 360,
        loss_type: str = "logistic",
        target_key: str = "category",
    ):
        self.classes = classes
        self.class_to_idx = {c: i for i, c in enumerate(classes)}
        self.include_chars = include_chars
        self.include_structured = include_structured
        self.l2_reg = l2_reg
        self.epochs = epochs
        self.loss_type = loss_type
        self.target_key = target_key
        self.vocab: dict[str, int] = {}
        self.idf: np.ndarray = np.zeros(0, dtype=np.float64)
        self.weights: np.ndarray = np.zeros((0, 0), dtype=np.float64)
        self.bias: np.ndarray = np.zeros(len(classes), dtype=np.float64)
        self.temperature: float = 1.0

    def _featurize_row(self, row: dict) -> tuple[np.ndarray, int]:
        dim_text = len(self.vocab)
        dim_struct = 6 if self.include_structured else 0
        vec = np.zeros(dim_text + dim_struct, dtype=np.float64)
        tokens, info_count = word_and_char_tokens(row["narration"], include_chars=self.include_chars)
        counts = Counter(tokens)
        vocab_hits = 0
        for tok, tf in counts.items():
            idx = self.vocab.get(tok)
            if idx is not None:
                vocab_hits += 1
                # Upweight exact word/VPA tokens gently vs subword chars
                tf_weight = 1.35 if tok.startswith(("w:", "vpa:", "b:")) else 0.75
                vec[idx] = tf_weight * (1.0 + math.log(tf)) * self.idf[idx]
        text_norm = np.linalg.norm(vec[:dim_text])
        if text_norm > 0:
            vec[:dim_text] /= text_norm
        if self.include_structured:
            amt = max(1.0, float(row.get("amount") or 100.0))
            log_amt = min(1.0, math.log10(amt) / 5.0)
            tx_type = (row.get("type") or "expense").lower()
            method = (row.get("method") or "online").lower()
            vec[dim_text + 0] = log_amt
            vec[dim_text + 1] = 1.0 if tx_type == "income" else 0.0
            vec[dim_text + 2] = 1.0 if method == "upi" else 0.0
            vec[dim_text + 3] = 1.0 if method == "online" else 0.0
            vec[dim_text + 4] = 1.0 if method == "cash" else 0.0
            vec[dim_text + 5] = 1.0 if vocab_hits == 0 or info_count == 0 else 0.0
        return vec, vocab_hits

    def fit(self, train_rows: list[dict], val_rows: list[dict] | None = None):
        valid_train = [r for r in train_rows if r.get(self.target_key) in self.class_to_idx]
        doc_freq: Counter[str] = Counter()
        for row in valid_train:
            tokens, _ = word_and_char_tokens(row["narration"], include_chars=self.include_chars)
            doc_freq.update(set(tokens))

        kept = sorted(
            tok for tok, df in doc_freq.items()
            if tok.startswith(("w:", "vpa:")) or df >= 2
        )
        self.vocab = {tok: i for i, tok in enumerate(kept)}
        n_docs = len(valid_train)
        self.idf = np.array([math.log((1.0 + n_docs) / (1.0 + doc_freq[t])) + 1.0 for t in kept], dtype=np.float64)

        X = np.vstack([self._featurize_row(r)[0] for r in valid_train])
        y = np.array([self.class_to_idx[r[self.target_key]] for r in valid_train], dtype=np.int64)
        n_samples, n_feats = X.shape
        n_cls = len(self.classes)

        class_counts = np.maximum(np.bincount(y, minlength=n_cls).astype(np.float64), 1.0)
        sample_weights = np.clip((n_samples / (n_cls * class_counts))[y], 0.5, 3.0)
        sample_weights /= sample_weights.mean()

        W = np.zeros((n_feats, n_cls), dtype=np.float64)
        b = np.zeros(n_cls, dtype=np.float64)
        Y_onehot = np.eye(n_cls, dtype=np.float64)[y]
        mW = np.zeros_like(W)
        vW = np.zeros_like(W)
        mb = np.zeros_like(b)
        vb = np.zeros_like(b)
        lr = 0.075

        for epoch in range(1, self.epochs + 1):
            logits = X @ W + b
            if self.loss_type == "svm_hinge":
                true_scores = logits[np.arange(n_samples), y][:, None]
                margins = logits - true_scores + 1.0
                margins[np.arange(n_samples), y] = 0.0
                violations = (margins > 0).astype(np.float64) * sample_weights[:, None]
                row_sums = violations.sum(axis=1)
                G_logits = violations.copy()
                G_logits[np.arange(n_samples), y] = -row_sums
                G_logits /= n_samples
            else:
                shifted = logits - logits.max(axis=1, keepdims=True)
                exp_s = np.exp(shifted)
                probs = exp_s / exp_s.sum(axis=1, keepdims=True)
                G_logits = ((probs - Y_onehot) * sample_weights[:, None]) / n_samples

            gW = X.T @ G_logits + (self.l2_reg / n_samples) * W
            gb = G_logits.sum(axis=0)
            b1, b2, eps = 0.9, 0.999, 1e-8
            mW = b1 * mW + (1 - b1) * gW
            vW = b2 * vW + (1 - b2) * (gW * gW)
            mb = b1 * mb + (1 - b1) * gb
            vb = b2 * vb + (1 - b2) * (gb * gb)
            W -= lr * (mW / (1 - b1 ** epoch)) / (np.sqrt(vW / (1 - b2 ** epoch)) + eps)
            b -= lr * (mb / (1 - b1 ** epoch)) / (np.sqrt(vb / (1 - b2 ** epoch)) + eps)

        self.weights = W
        self.bias = b

        if val_rows:
            val_valid = [r for r in val_rows if r.get(self.target_key) in self.class_to_idx]
            if len(val_valid) >= 4:
                V = np.vstack([self._featurize_row(r)[0] for r in val_valid])
                v_logits = V @ self.weights + self.bias
                v_y = np.array([self.class_to_idx[r[self.target_key]] for r in val_valid], dtype=np.int64)

                def nll(log_t: np.ndarray) -> float:
                    temp = float(min(max(math.exp(float(log_t[0])), 0.22), 4.0))
                    scaled = v_logits / temp
                    scaled -= scaled.max(axis=1, keepdims=True)
                    log_probs = scaled - np.log(np.exp(scaled).sum(axis=1, keepdims=True))
                    return float(-log_probs[np.arange(len(v_y)), v_y].mean())

                res = minimize(nll, x0=np.array([-0.5]), method="Nelder-Mead")
                self.temperature = float(min(max(math.exp(float(res.x[0])), 0.22), 4.0))
        return self

    def predict_proba_rows(self, rows: list[dict]) -> tuple[np.ndarray, list[int]]:
        feats = [self._featurize_row(r) for r in rows]
        X = np.vstack([f[0] for f in feats])
        hits = [f[1] for f in feats]
        logits = (X @ self.weights + self.bias) / self.temperature
        shifted = logits - logits.max(axis=1, keepdims=True)
        exp_s = np.exp(shifted)
        return exp_s / exp_s.sum(axis=1, keepdims=True), hits


class CentroidPrototypeClassifier:
    """Lightweight subword TF-IDF cosine nearest-prototype classifier (embedding-free proxy)."""

    def __init__(self, classes: list[str]):
        self.classes = classes
        self.vocab: dict[str, int] = {}
        self.idf = np.zeros(0)
        self.centroids = np.zeros((0, 0))

    def fit(self, train_rows: list[dict]):
        doc_freq: Counter[str] = Counter()
        for row in train_rows:
            toks, _ = word_and_char_tokens(row["narration"], include_chars=True)
            doc_freq.update(set(toks))
        kept = sorted(t for t, df in doc_freq.items() if t.startswith(("w:", "vpa:")) or df >= 2)
        self.vocab = {t: i for i, t in enumerate(kept)}
        n_docs = len(train_rows)
        self.idf = np.array([math.log((1.0 + n_docs) / (1.0 + doc_freq[t])) + 1.0 for t in kept], dtype=np.float64)

        centroids = []
        for cls in self.classes:
            cls_vecs = []
            for r in train_rows:
                if r["category"] == cls:
                    vec = self._embed(r["narration"])
                    cls_vecs.append(vec)
            mean = np.mean(cls_vecs, axis=0) if cls_vecs else np.zeros(len(kept))
            norm = np.linalg.norm(mean)
            centroids.append(mean / norm if norm > 0 else mean)
        self.centroids = np.vstack(centroids)
        return self

    def _embed(self, narration: str) -> np.ndarray:
        vec = np.zeros(len(self.vocab), dtype=np.float64)
        toks, _ = word_and_char_tokens(narration, include_chars=True)
        for t, tf in Counter(toks).items():
            idx = self.vocab.get(t)
            if idx is not None:
                vec[idx] = (1.0 + math.log(tf)) * self.idf[idx]
        n = np.linalg.norm(vec)
        return vec / n if n > 0 else vec

    def predict_proba_rows(self, rows: list[dict]) -> tuple[np.ndarray, list[int]]:
        probs = []
        hits = []
        for r in rows:
            toks, _ = word_and_char_tokens(r["narration"], include_chars=True)
            hits.append(sum(1 for t in set(toks) if t in self.vocab))
            emb = self._embed(r["narration"])
            sims = (self.centroids @ emb) * 5.0
            shifted = sims - sims.max()
            ex = np.exp(shifted)
            probs.append(ex / ex.sum())
        return np.vstack(probs), hits


def selective_eval(
    expected: list[str],
    probs: np.ndarray,
    vocab_hits: list[int],
    classes: list[str],
    *,
    threshold: float,
    min_margin: float = 0.08,
    min_vocab_hits: int = 2,
) -> dict:
    predicted: list[str | None] = []
    confs: list[float | None] = []
    for row, hit in zip(probs, vocab_hits):
        order = np.argsort(row)[::-1]
        p1 = float(row[order[0]])
        p2 = float(row[order[1]]) if len(order) > 1 else 0.0
        if hit >= min_vocab_hits and p1 >= threshold and (p1 - p2) >= min_margin:
            predicted.append(classes[int(order[0])])
            confs.append(p1)
        else:
            predicted.append(None)
            confs.append(None)

    known_idx = [i for i, e in enumerate(expected) if e != "ABSTAIN"]
    ambig_idx = [i for i, e in enumerate(expected) if e == "ABSTAIN"]
    known_exp = [expected[i] for i in known_idx]
    known_pred = [predicted[i] for i in known_idx]
    known_conf = [confs[i] for i in known_idx]
    cm = classification_metrics(known_exp, known_pred, sorted(set(known_exp)), known_conf)

    answered = sum(1 for p in known_pred if p is not None)
    correct = sum(1 for t, p in zip(known_exp, known_pred) if p == t)
    brier = 0.0
    c_to_i = {c: idx for idx, c in enumerate(classes)}
    for i in known_idx:
        yv = np.zeros(len(classes))
        yv[c_to_i[expected[i]]] = 1.0
        brier += float(np.sum((probs[i] - yv) ** 2))
    brier /= max(1, len(known_idx))
    ambig_abstained = sum(1 for i in ambig_idx if predicted[i] is None)
    return {
        "threshold": threshold,
        "min_margin": min_margin,
        "known_count": len(known_idx),
        "coverage": answered / max(1, len(known_idx)),
        "uncategorized_rate": 1.0 - answered / max(1, len(known_idx)),
        "overall_accuracy": correct / max(1, len(known_idx)),
        "selective_precision": correct / max(1, answered) if answered else 0.0,
        "macro_f1": cm["macro_f1"],
        "weighted_f1": cm["weighted_f1"],
        "ece": cm["confidence_calibration"]["expected_calibration_error"],
        "brier_score": round(brier, 4),
        "ambiguous_abstention_rate": ambig_abstained / max(1, len(ambig_idx)),
    }


def correlated_weak_supervision(narration: str) -> tuple[str | None, float]:
    norm = normalize(narration)
    families: dict[str, str] = {}
    for name, fn in LABELING_FUNCTIONS:
        cat = fn(norm)
        if not cat:
            continue
        fam = "lexical_merchant" if name in ("merchant_keywords", "upi_handle_patterns") else name
        families[fam] = cat
    if not families:
        return None, 0.0
    counts = Counter(families.values())
    ranked = counts.most_common()
    top, cnt = ranked[0]
    if len(ranked) > 1 and ranked[1][1] == cnt:
        return None, 0.0
    conf = 0.58 if len(families) == 1 else min(0.90, 0.66 + 0.12 * (cnt - 1))
    return top, conf


def main():
    here = Path(__file__).resolve().parent
    corpus = load_csv(here / "indian_ledger_corpus_v2.csv")
    standard = [r for r in corpus if r["cohort"] == "standard"]
    unseen = [r for r in corpus if r["cohort"] == "unseen_test"]
    ambig = [r for r in corpus if r["cohort"] == "ambiguous_holdout"]

    train_rows = [r for r in standard if r["date"] <= "2026-09-20"]
    val_rows = [r for r in standard if "2026-09-21" <= r["date"] <= "2026-10-15"]
    std_test = [r for r in standard if r["date"] >= "2026-10-16"]
    full_test = std_test + unseen + ambig

    classes = sorted(set(r["category"] for r in train_rows))
    test_expected = [r["category"] for r in full_test]

    # Legacy mapping for weak_label_rules comparison
    v2_to_leg = {
        "groceries": "shopping", "housing_rent": "rent", "travel": "transport",
        "personal_care": "shopping", "freelance": "other_income", "investments": "other_income",
    }
    known_idx = [i for i, e in enumerate(test_expected) if e != "ABSTAIN"]
    leg_exp = [v2_to_leg.get(test_expected[i], test_expected[i]) for i in known_idx]

    weak_preds, weak_confs = [], []
    t0 = time.perf_counter()
    for r in full_test:
        res = aggregate_weak_labels((n, fn(normalize(r["narration"]))) for n, fn in LABELING_FUNCTIONS)
        weak_preds.append(res.category)
        weak_confs.append(res.confidence if res.category else None)
    weak_ms = ((time.perf_counter() - t0) * 1000) / len(full_test)
    w_ans = sum(1 for i in known_idx if weak_preds[i] is not None)
    w_cor = sum(1 for j, i in enumerate(known_idx) if weak_preds[i] == leg_exp[j])
    w_cm = classification_metrics(leg_exp, [weak_preds[i] for i in known_idx], sorted(set(leg_exp)), [weak_confs[i] for i in known_idx])

    corr_preds, corr_confs = [], []
    for r in full_test:
        p, c = correlated_weak_supervision(r["narration"])
        corr_preds.append(p)
        corr_confs.append(c if p else None)
    c_ans = sum(1 for i in known_idx if corr_preds[i] is not None)
    c_cor = sum(1 for j, i in enumerate(known_idx) if corr_preds[i] == leg_exp[j])
    c_cm = classification_metrics(leg_exp, [corr_preds[i] for i in known_idx], sorted(set(leg_exp)), [corr_confs[i] for i in known_idx])

    # Fit candidate global models
    m_word = PortableMultinomialTfidfLinear(classes, include_chars=False, include_structured=False, l2_reg=0.40).fit(train_rows, val_rows)
    p_word, h_word = m_word.predict_proba_rows(full_test)

    m_svm = PortableMultinomialTfidfLinear(classes, include_chars=True, include_structured=True, l2_reg=0.35, loss_type="svm_hinge").fit(train_rows, val_rows)
    p_svm, h_svm = m_svm.predict_proba_rows(full_test)

    m_proto = CentroidPrototypeClassifier(classes).fit(train_rows)
    p_proto, h_proto = m_proto.predict_proba_rows(full_test)

    m_hybrid = PortableMultinomialTfidfLinear(classes, include_chars=True, include_structured=True, l2_reg=0.06, epochs=460, loss_type="logistic").fit(train_rows, val_rows)
    t0 = time.perf_counter()
    p_hybrid, h_hybrid = m_hybrid.predict_proba_rows(full_test)
    hyb_ms = ((time.perf_counter() - t0) * 1000) / len(full_test)

    # Independent Necessity Model (no category string in text; learns purely from text + amount scale + method!)
    nec_classes = ["essential", "optional", "luxury"]
    m_nec = PortableMultinomialTfidfLinear(nec_classes, include_chars=True, include_structured=True, l2_reg=0.08, epochs=420, target_key="necessity").fit(train_rows, val_rows)
    nec_test = [r for r in (std_test + unseen) if r["type"] == "expense" and r["necessity"] in nec_classes]
    p_nec, h_nec = m_nec.predict_proba_rows(nec_test)
    nec_eval = selective_eval([r["necessity"] for r in nec_test], p_nec, h_nec, nec_classes, threshold=0.58, min_margin=0.08, min_vocab_hits=2)

    p_unseen, h_unseen = m_hybrid.predict_proba_rows(unseen)

    report = {
        "corpus": {
            "total": len(corpus), "train": len(train_rows), "val": len(val_rows),
            "test_standard": len(std_test), "test_unseen": len(unseen), "test_ambiguous": len(ambig),
            "personal_data_uploaded": False,
        },
        "models": {
            "weak_label_rules_baseline": {
                "coverage": w_ans / len(known_idx), "selective_precision": w_cor / max(1, w_ans),
                "macro_f1": w_cm["macro_f1"], "weighted_f1": w_cm["weighted_f1"],
                "ece": w_cm["confidence_calibration"]["expected_calibration_error"],
                "ambiguous_abstention_rate": sum(1 for i, e in enumerate(test_expected) if e == "ABSTAIN" and weak_preds[i] is None) / len(ambig),
                "mean_latency_ms": round(weak_ms, 4),
            },
            "correlated_weak_supervision": {
                "coverage": c_ans / len(known_idx), "selective_precision": c_cor / max(1, c_ans),
                "macro_f1": c_cm["macro_f1"], "weighted_f1": c_cm["weighted_f1"],
                "ece": c_cm["confidence_calibration"]["expected_calibration_error"],
                "ambiguous_abstention_rate": sum(1 for i, e in enumerate(test_expected) if e == "ABSTAIN" and corr_preds[i] is None) / len(ambig),
            },
            "word_tfidf_logistic": selective_eval(test_expected, p_word, h_word, classes, threshold=0.35, min_margin=0.06, min_vocab_hits=1),
            "word_char_svm_calibrated": selective_eval(test_expected, p_svm, h_svm, classes, threshold=0.32, min_margin=0.05, min_vocab_hits=2),
            "subword_centroid_prototype": selective_eval(test_expected, p_proto, h_proto, classes, threshold=0.20, min_margin=0.04, min_vocab_hits=2),
            "word_char_structured_logistic": {
                **selective_eval(test_expected, p_hybrid, h_hybrid, classes, threshold=0.58, min_margin=0.10, min_vocab_hits=2),
                "temperature": round(m_hybrid.temperature, 4),
                "mean_latency_ms": round(hyb_ms, 4),
                "vocab_size": len(m_hybrid.vocab),
                "unseen_merchant_eval": selective_eval([r["category"] for r in unseen], p_unseen, h_unseen, classes, threshold=0.58, min_margin=0.10, min_vocab_hits=2),
                "selective_curve": [
                    selective_eval(test_expected, p_hybrid, h_hybrid, classes, threshold=th, min_margin=0.10, min_vocab_hits=2)
                    for th in (0.35, 0.45, 0.58, 0.68, 0.78)
                ],
            },
            "independent_necessity_logistic": nec_eval,
        },
    }

    (here / "research-comparison-report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")

    # Prune near-zero char weights so compact multi-client JSON fits cleanly (< 150 KB)
    active_vocab = []
    active_idf = []
    active_weights = []
    dim_text = len(m_hybrid.vocab)
    inv_vocab = [""] * dim_text
    for tok, idx in m_hybrid.vocab.items():
        inv_vocab[idx] = tok

    for idx in range(dim_text):
        row_w = m_hybrid.weights[idx]
        if inv_vocab[idx].startswith(("w:", "vpa:")) or float(np.max(np.abs(row_w))) >= 0.25:
            active_vocab.append(inv_vocab[idx])
            active_idf.append(round(float(m_hybrid.idf[idx]), 3))
            active_weights.append([round(float(v), 3) for v in row_w])

    struct_weights = [[round(float(v), 3) for v in m_hybrid.weights[dim_text + k]] for k in range(6)]

    # Compact necessity weights reusing identical token extraction!
    nec_dim = len(m_nec.vocab)
    nec_inv = [""] * nec_dim
    for tok, idx in m_nec.vocab.items():
        nec_inv[idx] = tok
    nec_vocab, nec_idf, nec_weights = [], [], []
    for idx in range(nec_dim):
        rw = m_nec.weights[idx]
        if nec_inv[idx].startswith(("w:", "vpa:")) or float(np.max(np.abs(rw))) >= 0.20:
            nec_vocab.append(nec_inv[idx])
            nec_idf.append(round(float(m_nec.idf[idx]), 3))
            nec_weights.append([round(float(v), 3) for v in rw])
    nec_struct_weights = [[round(float(v), 3) for v in m_nec.weights[nec_dim + k]] for k in range(6)]

    artifact = {
        "model_version": "spend_hybrid_linear_v2",
        "dataset_version": "indian_ledger_corpus_v2",
        "trained_at": "2026-11-29T00:00:00Z",
        "classes": classes,
        "vocab": active_vocab,
        "idf": active_idf,
        "weights": active_weights + struct_weights,
        "bias": [round(float(v), 3) for v in m_hybrid.bias],
        "temperature": round(m_hybrid.temperature, 4),
        "thresholds": {
            "auto_assign": 0.78,
            "suggest_review": 0.58,
            "min_margin": 0.10,
            "min_vocab_hits": 2,
        },
        "necessity_model": {
            "classes": nec_classes,
            "vocab": nec_vocab,
            "idf": nec_idf,
            "weights": nec_weights + nec_struct_weights,
            "bias": [round(float(v), 3) for v in m_nec.bias],
            "temperature": round(m_nec.temperature, 4),
            "threshold": 0.58,
            "min_margin": 0.08,
        },
    }

    art_dir = here / "artifacts"
    art_dir.mkdir(exist_ok=True)
    raw_art = json.dumps(artifact, separators=(",", ":"))
    (art_dir / "spend_model_v2.json").write_text(raw_art, encoding="utf-8")

    # Sync compact portable artifact directly into shared contracts TS module & Android assets
    repo_root = here.parent.parent
    ts_dest = repo_root / "packages" / "contracts" / "src" / "categorization-model.ts"
    ts_header = (
        "// Auto-generated by ml/transaction-categorization/research_benchmark.py from synthetic/curated corpus.\n"
        "// Never includes user-private financial data.\n"
        "export interface PortableLinearModelHead {\n"
        "  readonly classes: readonly string[];\n"
        "  readonly vocab: readonly string[];\n"
        "  readonly idf: readonly number[];\n"
        "  readonly weights: readonly (readonly number[])[];\n"
        "  readonly bias: readonly number[];\n"
        "  readonly temperature: number;\n"
        "}\n\n"
        "export interface SpendModelV2Artifact extends PortableLinearModelHead {\n"
        "  readonly model_version: string;\n"
        "  readonly dataset_version: string;\n"
        "  readonly trained_at: string;\n"
        "  readonly thresholds: {\n"
        "    readonly auto_assign: number;\n"
        "    readonly suggest_review: number;\n"
        "    readonly min_margin: number;\n"
        "    readonly min_vocab_hits: number;\n"
        "  };\n"
        "  readonly necessity_model: PortableLinearModelHead & {\n"
        "    readonly threshold: number;\n"
        "    readonly min_margin: number;\n"
        "  };\n"
        "}\n\n"
    )
    ts_dest.write_text(f"{ts_header}export const SPEND_MODEL_V2: SpendModelV2Artifact = {raw_art};\n", encoding="utf-8")

    android_assets = repo_root / "android" / "app" / "src" / "main" / "assets"
    android_assets.mkdir(parents=True, exist_ok=True)
    (android_assets / "spend_model_v2.json").write_text(raw_art, encoding="utf-8")

    print(json.dumps({"artifact_kb": round(len(raw_art) / 1024, 1), "report": report}, indent=2))


if __name__ == "__main__":
    main()
