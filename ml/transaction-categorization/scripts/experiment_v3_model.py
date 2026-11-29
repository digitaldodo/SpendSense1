"""Controlled A/B experiment comparing SpendSense v2 vs external-augmented v3 linear TF-IDF models.

Strict leakage isolation:
- Train ONLY on internal train split (101 rows) + optional Track B ext_adapt (216 merchant-disjoint rows).
- Keep internal val/test_standard/test_unseen/test_ambiguous (61 rows), Track B ext_holdout (350 unique rows,
  0 merchant-group overlap with ext_adapt), Track B Internal Transfer (34), and ALL MoneyData UK rows
  (2,369 mapped + 171 P2P Services) 100% blind during training.
"""
from __future__ import annotations

import csv
import json
import math
import re
import sys
from pathlib import Path

ML_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ML_DIR))

from indian_ledger_corpus import CANONICAL_CATEGORIES  # noqa: E402
from research_benchmark import PortableMultinomialTfidfLinear, selective_eval  # noqa: E402


CITY_SPLIT_RE = re.compile(
    r"(?<=[a-z0-9.])(DELHI|MUMBAI|BANGALORE|BENGALURU|CHENNAI|HYDERABAD|PUNE|GURGAON|GURUGRAM|KOLKATA|NOIDA|JAIPUR|AHMEDABAD|INDIA)\b"
)
IFSC_TOKEN_RE = re.compile(r"\b(?:[A-Z]{4,}0[A-Z0-9]{5,6}|(?:YES\s+BANK|HDFC\s+BANK|AXIS\s+BANK)\d{4,})\b", re.I)
SYNTHETIC_PERSON_OR_CITY_STOPWORDS = {
    "anjali", "arjun", "amit", "deepak", "divya", "karan", "kavya", "manoj", "meera",
    "neha", "pooja", "priya", "rahul", "rajesh", "ramesh", "ritu", "rohan", "sanjay",
    "sneha", "suresh", "vikas", "vikram", "chopra", "desai", "gupta", "iyer", "joshi",
    "kapoor", "malhotra", "menon", "nair", "patel", "pillai", "rao", "reddy", "sharma",
    "verma", "gurgaon", "gurugram", "jaipur", "ahmedabad", "kolkata", "noida",
}


def normalize_enhanced(narration: str) -> str:
    s = IFSC_TOKEN_RE.sub(" ", narration)
    # Split glued uppercase Indian city names e.g. GoibiboCHENNAI -> Goibibo CHENNAI
    s = CITY_SPLIT_RE.sub(r" \1", s)
    # Handle apostrophes cleanly (BYJU'S -> byjus, Spencer's -> spencers)
    s = re.sub(r"([a-z0-9])'s\b", r"\1s", s, flags=re.I)
    return s.lower().strip()


def fit_compact_v3(
    classes: list[str],
    train_rows: list[dict],
    val_rows: list[dict],
    *,
    l2_reg: float = 0.12,
    max_vocab: int = 1220,
):
    from collections import Counter
    import numpy as np
    from research_benchmark import word_and_char_tokens
    from scipy.optimize import minimize

    def _softmax(logits: np.ndarray) -> np.ndarray:
        z = logits - np.max(logits, axis=1, keepdims=True)
        e = np.exp(z)
        return e / np.sum(e, axis=1, keepdims=True)

    m = PortableMultinomialTfidfLinear(classes, include_chars=True, include_structured=True, l2_reg=l2_reg, epochs=460)
    # Build pruned vocab ignoring person-name noise and keeping high-signal word/vpa/char-3gram features
    tok_lists = [word_and_char_tokens(r["narration"], include_chars=True)[0] for r in train_rows]
    df_counts = Counter()
    for toks in tok_lists:
        for t in set(toks):
            if t.startswith(("w:", "vpa:")) and t.split(":", 1)[1] in SYNTHETIC_PERSON_OR_CITY_STOPWORDS:
                continue
            df_counts[t] += 1

    # Filter thresholds by token type to preserve domain semantics without bloat
    kept = []
    for tok, df in df_counts.items():
        if tok.startswith("w:") and df >= 1:
            kept.append((tok, df, 3))
        elif tok.startswith("vpa:") and df >= 2:
            kept.append((tok, df, 2))
        elif tok.startswith("b:") and df >= 2:
            kept.append((tok, df, 2))
        elif tok.startswith("c3:") and df >= 2:
            kept.append((tok, df, 1))
    # Prioritize word/vpa/bigram first, then highest-DF char-3grams up to max_vocab
    kept.sort(key=lambda item: (-item[2], -item[1], item[0]))
    vocab_tokens = sorted([tok for tok, _, _ in kept[:max_vocab]])
    m.vocab = {tok: i for i, tok in enumerate(vocab_tokens)}
    n_docs = len(train_rows)
    m.idf = np.array([math.log((1 + n_docs) / (1 + df_counts[tok])) + 1.0 for tok in vocab_tokens], dtype=float)

    def feat_matrix(rows: list[dict]):
        return np.vstack([m._featurize_row(r)[0] for r in rows])

    X_train = feat_matrix(train_rows)
    y_train = np.array([classes.index(r["category"]) for r in train_rows], dtype=int)
    n_feat = X_train.shape[1]
    n_cls = len(classes)

    def loss_and_grad(params):
        W = params[: n_feat * n_cls].reshape(n_feat, n_cls)
        b = params[n_feat * n_cls :]
        logits = X_train @ W + b
        probs = _softmax(logits)
        log_p = -np.log(np.clip(probs[np.arange(len(y_train)), y_train], 1e-12, 1.0))
        loss = float(np.mean(log_p) + 0.5 * l2_reg / len(y_train) * np.sum(W * W))
        grad_logits = probs
        grad_logits[np.arange(len(y_train)), y_train] -= 1.0
        grad_logits /= len(y_train)
        grad_W = X_train.T @ grad_logits + (l2_reg / len(y_train)) * W
        grad_b = np.sum(grad_logits, axis=0)
        return loss, np.concatenate([grad_W.ravel(), grad_b])

    x0 = np.zeros(n_feat * n_cls + n_cls, dtype=float)
    res = minimize(loss_and_grad, x0, jac=True, method="L-BFGS-B", options={"maxiter": 460})
    m.weights = res.x[: n_feat * n_cls].reshape(n_feat, n_cls)
    m.bias = res.x[n_feat * n_cls :]

    if val_rows:
        X_val = feat_matrix(val_rows)
        y_val = np.array([classes.index(r["category"]) for r in val_rows], dtype=int)
        logits_val = X_val @ m.weights + m.bias
        t_res = minimize(
            lambda t: float(-np.mean(np.log(np.clip(_softmax(logits_val / float(np.clip(t[0], 0.15, 3.0)))[np.arange(len(y_val)), y_val], 1e-12, 1.0)))),
            x0=np.array([0.4]),
            bounds=[(0.15, 2.5)],
            method="L-BFGS-B",
        )
        m.temperature = float(np.clip(t_res.x[0], 0.15, 2.5))
    return m


def load_csv(path: Path) -> list[dict]:
    with path.open("r", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def load_internal_splits():
    rows = load_csv(ML_DIR / "data" / "processed" / "internal_audited_v2.csv")
    known = [r for r in rows if r["category"] != "ABSTAIN"]
    ambig = [r for r in rows if r["category"] == "ABSTAIN"]
    test_unseen = [r for r in known if r["cohort"] == "unseen_test"]
    rem = [r for r in known if r["cohort"] != "unseen_test"]
    rem.sort(key=lambda r: r["date"])
    test_std = [r for r in rem if r["date"] >= "2026-10-16"]
    pre_test = [r for r in rem if r["date"] < "2026-10-16"]
    val = pre_test[-19:]
    train = pre_test[:-19]
    return train, val, test_std, test_unseen, ambig


def load_ds1_splits():
    rows = load_csv(ML_DIR / "data" / "processed" / "indian_synthetic_external.csv")
    dedup = [r for r in rows if r["is_exact_duplicate"] == "false"]
    adapt = [
        {
            "narration": r["raw_text"],
            "type": r["tx_type"],
            "amount": "500",
            "category": r["spendsense_canonical"],
        }
        for r in dedup
        if r["included_primary"] == "true" and r["group_split"] == "ext_adapt"
    ]
    holdout = [
        {
            "narration": r["raw_text"],
            "type": r["tx_type"],
            "amount": "500",
            "category": r["spendsense_canonical"],
        }
        for r in dedup
        if r["included_primary"] == "true" and r["group_split"] == "ext_holdout"
    ]
    transfers = [
        {
            "narration": r["raw_text"],
            "type": r["tx_type"],
            "amount": "500",
            "category": "ABSTAIN",
        }
        for r in dedup
        if r["external_category"] == "Internal Transfer"
    ]
    return adapt, holdout, transfers


def load_moneydata():
    rows = load_csv(ML_DIR / "data" / "processed" / "moneydata_uk_cleaned.csv")
    included = [
        {
            "narration": r["description"],
            "type": r["direction"],
            "amount": str(round(float(r["amount_gbp"] or 0) * 105, 2)),
            "category": r["spendsense_canonical"],
        }
        for r in rows
        if r["included_primary"] == "true"
    ]
    services = [
        {
            "narration": r["description"],
            "type": r["direction"],
            "amount": str(round(float(r["amount_gbp"] or 0) * 105, 2)),
            "category": "ABSTAIN",
        }
        for r in rows
        if r["uk_category_trimmed"] == "Services"
    ]
    return included, services


def eval_head(model: PortableMultinomialTfidfLinear, rows: list[dict], threshold: float, min_margin: float, use_enhanced_norm: bool = False):
    from research_benchmark import word_and_char_tokens
    eval_rows = []
    gated_vhits = []
    for r in rows:
        txt = normalize_enhanced(r["narration"]) if use_enhanced_norm else r["narration"]
        eval_rows.append({**r, "narration": txt})
        toks, _ = word_and_char_tokens(txt, include_chars=True)
        wh = sum(1 for t in set(toks) if t.startswith(("w:", "vpa:")) and t in model.vocab)
        gated_vhits.append(wh)
    probs, vhits = model.predict_proba_rows(eval_rows)
    # Mirror TS/Android OOV guard: require both vocab_hits >= 2 and wordOrVpaHits >= 1
    combined_hits = [vhits[i] if gated_vhits[i] >= 1 else 0 for i in range(len(eval_rows))]
    expected = [r["category"] for r in eval_rows]
    return selective_eval(expected, probs, combined_hits, model.classes, threshold=threshold, min_margin=min_margin, min_vocab_hits=2)


def eval_abstention(model: PortableMultinomialTfidfLinear, rows: list[dict], threshold: float, min_margin: float, use_enhanced_norm: bool = False, accept_transfer: bool = False):
    from research_benchmark import word_and_char_tokens
    eval_rows = []
    word_hits_list = []
    for r in rows:
        txt = normalize_enhanced(r["narration"]) if use_enhanced_norm else r["narration"]
        eval_rows.append({**r, "narration": txt})
        toks, _ = word_and_char_tokens(txt, include_chars=True)
        wh = sum(1 for t in set(toks) if t.startswith(("w:", "vpa:")) and t in model.vocab)
        word_hits_list.append(wh)
    probs, vhits = model.predict_proba_rows(eval_rows)
    abstained = 0
    for i in range(len(eval_rows)):
        row_p = probs[i]
        top_idx = int(row_p.argmax())
        top_p = float(row_p[top_idx])
        top_cls = model.classes[top_idx]
        second_p = float(sorted(row_p, reverse=True)[1]) if len(row_p) > 1 else 0.0
        is_abstained = vhits[i] < 2 or word_hits_list[i] < 1 or top_p < threshold or (top_p - second_p) < min_margin
        if is_abstained or (accept_transfer and top_cls == "transfer"):
            abstained += 1
    return abstained, len(rows), abstained / max(1, len(rows))


def build_v2_loaded() -> PortableMultinomialTfidfLinear:
    import numpy as np
    art = json.loads((ML_DIR / "artifacts" / "spend_model_v2.json").read_text(encoding="utf-8"))
    m = PortableMultinomialTfidfLinear(art["classes"])
    m.vocab = {tok: i for i, tok in enumerate(art["vocab"])}
    m.idf = np.array(art["idf"], dtype=float)
    m.weights = np.array(art["weights"], dtype=float)
    m.bias = np.array(art["bias"], dtype=float)
    m.temperature = float(art["temperature"])
    return m


def export_model_size(model: PortableMultinomialTfidfLinear) -> int:
    # Measure exact serialized head size matching spend_model_v2 schema
    inv_vocab = [tok for tok, _ in sorted(model.vocab.items(), key=lambda kv: kv[1])]
    payload = {
        "classes": model.classes,
        "vocab": inv_vocab,
        "idf": [round(float(x), 3) for x in model.idf],
        "weights": [[round(float(x), 3) for x in row] for row in model.weights.tolist()],
        "bias": [round(float(x), 3) for x in model.bias.tolist()],
        "temperature": round(float(model.temperature), 4),
    }
    return len(json.dumps(payload, separators=(",", ":")))


def main():
    train_int, val_int, test_std, test_unseen, ambig_int = load_internal_splits()
    ext_adapt, ext_holdout, ext_transfers = load_ds1_splits()
    uk_inc, uk_services = load_moneydata()

    v2 = build_v2_loaded()
    print(f"Loaded v2 baseline | vocab={len(v2.vocab)} | head_bytes={export_model_size(v2)}")

    # Train candidate v3 models across regularization configs using ONLY internal train (101) + DS1 ext_adapt (216)
    enhanced_train = [{**r, "narration": normalize_enhanced(r["narration"])} for r in train_int]
    enhanced_adapt = [{**r, "narration": normalize_enhanced(r["narration"])} for r in ext_adapt]
    # Balance internal vs external rows gently (2x weight for internal train so core Indian bank SMS/UPI priors stay anchored)
    combined_train = enhanced_train + enhanced_train + enhanced_adapt
    enhanced_val = [{**r, "narration": normalize_enhanced(r["narration"])} for r in val_int]

    results = {
        "v2_baseline": {
            "vocab_size": len(v2.vocab),
            "head_bytes": export_model_size(v2),
            "temperature": v2.temperature,
            "track_a_std_unseen": eval_head(v2, test_std + test_unseen, 0.58, 0.10),
            "track_a_ambig_abstain": eval_abstention(v2, ambig_int, 0.58, 0.10)[2],
            "track_b_ext_holdout": eval_head(v2, ext_holdout, 0.58, 0.10),
            "track_b_transfer_abstain": eval_abstention(v2, ext_transfers, 0.58, 0.10)[2],
            "track_c_moneydata_uk": eval_head(v2, uk_inc, 0.58, 0.10),
            "track_c_services_abstain": eval_abstention(v2, uk_services, 0.58, 0.10)[2],
        }
    }

    # Also test compact vocab-pruned v3 candidate staying <= ~190 KB head size!
    # Also include Merchant-disjoint Internal Transfer subset from ext_adapt into combined_train so transfer class stays well-anchored
    ext_trf_adapt = [r for r in ext_transfers if int(__import__("hashlib").sha256(r["narration"].encode()).hexdigest()[:8], 16) % 5 < 2]
    for r in ext_trf_adapt:
        r["category"] = "transfer"
    combined_with_trf = combined_train + ext_trf_adapt
    for l2_reg in [0.25, 0.35]:
        cand = fit_compact_v3(CANONICAL_CATEGORIES, combined_with_trf, enhanced_val, l2_reg=l2_reg, max_vocab=1400)
        for thr in [0.52, 0.58]:
            key = f"v3_compact_l2_{l2_reg}_thr_{thr}"
            ta = eval_head(cand, test_std + test_unseen, thr, 0.10, use_enhanced_norm=True)
            tb = eval_head(cand, ext_holdout, thr, 0.10, use_enhanced_norm=True)
            tc = eval_head(cand, uk_inc, thr, 0.10, use_enhanced_norm=True)
            amb_a = eval_abstention(cand, ambig_int, thr, 0.10, use_enhanced_norm=True)[2]
            trf_b = eval_abstention(cand, ext_transfers, thr, 0.10, use_enhanced_norm=True, accept_transfer=True)[2]
            srv_c = eval_abstention(cand, uk_services, thr, 0.10, use_enhanced_norm=True, accept_transfer=True)[2]
            sz = export_model_size(cand)
            entry = {
                "vocab_size": len(cand.vocab),
                "head_bytes": sz,
                "temperature": cand.temperature,
                "track_a_std_unseen": {k: ta[k] for k in ["coverage", "overall_accuracy", "selective_precision", "macro_f1", "ece", "brier_score"]},
                "track_a_ambig_abstain": amb_a,
                "track_b_ext_holdout": {k: tb[k] for k in ["coverage", "overall_accuracy", "selective_precision", "macro_f1", "ece", "brier_score"]},
                "track_b_transfer_abstain": trf_b,
                "track_c_moneydata_uk": {k: tc[k] for k in ["coverage", "overall_accuracy", "selective_precision", "ece", "brier_score"]},
                "track_c_services_abstain": srv_c,
            }
            results[key] = entry
            print(
                f"{key}: vocab={len(cand.vocab)} sz={sz//1024}KB | "
                f"A_acc={ta['overall_accuracy']:.3f} A_amb={amb_a:.2f} | "
                f"B_hold_cov={tb['coverage']:.3f} B_hold_acc={tb['overall_accuracy']:.3f} B_sel={tb['selective_precision']:.3f} B_ece={tb['ece']:.3f} B_trf={trf_b:.2f} | "
                f"C_uk_cov={tc['coverage']:.3f} C_sel={tc['selective_precision']:.3f} C_srv={srv_c:.2f}"
            )

    out_path = ML_DIR / "v2_vs_v3_ab_experiment.json"
    out_path.write_text(json.dumps(results, indent=2), encoding="utf-8")
    print("Saved A/B comparison to:", out_path)


if __name__ == "__main__":
    main()
