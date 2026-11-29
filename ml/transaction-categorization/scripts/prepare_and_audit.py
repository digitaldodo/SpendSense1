"""Reproducible dataset acquisition audit, MoneyData repair, canonical mappings, and leakage checks.

Produces:
- ml/transaction-categorization/data/internal/* (verbatim copies of internal CSVs)
- ml/transaction-categorization/data/external/moneydata/laramee26_transactions_raw.csv
- ml/transaction-categorization/data/external/moneydata/laramee26_metadata_raw.csv
- ml/transaction-categorization/data/manifests/dataset_manifest.json (Report 1)
- ml/transaction-categorization/data/manifests/mappings_indian_synthetic.json
- ml/transaction-categorization/data/manifests/mappings_moneydata_uk.json (Report 2 machine output)
- ml/transaction-categorization/data/manifests/leakage_and_preprocessing_report.json
- ml/transaction-categorization/data/processed/{internal_audited_v2,indian_synthetic_external,moneydata_uk_cleaned}.csv
"""
from __future__ import annotations

import csv
import hashlib
import json
import os
import re
import shutil
import zipfile
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict
from datetime import datetime, timedelta
from pathlib import Path

ML_DIR = Path(__file__).resolve().parents[1]
DATA_DIR = ML_DIR / "data"
INTERNAL_DIR = DATA_DIR / "internal"
EXTERNAL_DIR = DATA_DIR / "external"
PROCESSED_DIR = DATA_DIR / "processed"
MANIFEST_DIR = DATA_DIR / "manifests"

for d in [INTERNAL_DIR, PROCESSED_DIR, MANIFEST_DIR, EXTERNAL_DIR / "moneydata"]:
    d.mkdir(parents=True, exist_ok=True)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def normalize_text(text: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9\s]", " ", text.lower())).strip()


def template_signature(text: str) -> str:
    s = text.lower()
    s = re.sub(r"[a-z0-9._-]+@[a-z0-9]+", "<vpa>", s)
    s = re.sub(r"\b[a-z]{4}0[a-z0-9]{6}\b", "<ifsc>", s)
    s = re.sub(r"\d+", "<n>", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def merchant_group_key(text: str, category_hint: str = "") -> str:
    s = text.upper()
    s = re.sub(r"^(?:UPI[-/]|IMPS[-/]|NEFT(?:\s+(?:DR|CR|TRANSFER))?[-/]|RTGS[-/]|POS\s+|ACH[/\s]+|ECS\s+|DEB\s+|FPO\s+|FPI\s+|DD\s+|BP\s+|CPT\s+|TFR\s+)", "", s).strip()
    # Strip trailing UK locations / codes / ref tokens
    s = re.sub(r"\b(?:REF#?\s*\d+|UTR\s*\d+|NOTTINGHAM|NOTTINGHA|SHEFFIELD|SHEFFILD|MANSFIELD|MANSFILED|SWANSEA|LONDON|UK|IN|GB|DELHI|MUMBAI|BANGALORE|CHENNAI|HYDERABAD|PUNE|GURGAON)\b.*$", "", s).strip()
    s = re.sub(r"\*[A-Z0-9]+", "", s)
    s = re.sub(r"[^A-Z0-9\s]", " ", s)
    words = [w for w in s.split() if len(w) >= 2 and not w.isdigit()]
    if not words:
        return template_signature(text)
    return " ".join(words[:3])


# ---------------------------------------------------------------------------
# 1. Internal data copy & leakage audit
# ---------------------------------------------------------------------------
def audit_internal() -> dict:
    internal_files = {}
    for fname in ["indian_ledger_corpus_v2.csv", "benchmark_dataset.csv", "personalization_episodes_v1.csv"]:
        src = ML_DIR / fname
        dst = INTERNAL_DIR / fname
        if src.exists():
            shutil.copy2(src, dst)
            internal_files[fname] = {
                "path": str(dst.relative_to(ML_DIR)),
                "bytes": dst.stat().st_size,
                "sha256": sha256_file(dst),
            }

    with (INTERNAL_DIR / "indian_ledger_corpus_v2.csv").open("r", encoding="utf-8") as f:
        rows = list(csv.DictReader(f))

    norm_counts = Counter(normalize_text(r["narration"]) for r in rows)
    tmpl_counts = Counter(template_signature(r["narration"]) for r in rows)

    # Split reproduction matching research_benchmark.py (known sorted by date, val=19, test>=2026-10-16)
    train_norm, test_norm = set(), set()
    train_grp, test_grp = set(), set()
    for r in rows:
        is_test = r["date"] >= "2026-10-16" or r["cohort"] in ("unseen_test", "ambiguous_holdout")
        n = normalize_text(r["narration"])
        g = merchant_group_key(r["narration"])
        if is_test:
            test_norm.add(n)
            test_grp.add(g)
        else:
            train_norm.add(n)
            train_grp.add(g)

    out_path = PROCESSED_DIR / "internal_audited_v2.csv"
    with out_path.open("w", encoding="utf-8", newline="") as f:
        fieldnames = list(rows[0].keys()) + ["norm_text", "template_sig", "merchant_group"]
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        for r in rows:
            writer.writerow({
                **r,
                "norm_text": normalize_text(r["narration"]),
                "template_sig": template_signature(r["narration"]),
                "merchant_group": merchant_group_key(r["narration"]),
            })

    return {
        "files": internal_files,
        "corpus_rows": len(rows),
        "unique_norm_narrations": len(norm_counts),
        "exact_norm_duplicates": sum(c - 1 for c in norm_counts.values() if c > 1),
        "unique_templates": len(tmpl_counts),
        "train_test_exact_overlap": len(train_norm & test_norm),
        "train_test_merchant_group_overlap": sorted(train_grp & test_grp),
    }


# ---------------------------------------------------------------------------
# 2. External Dataset 1: Sumeetgpt/indian-transaction-categorization-synthetic
# ---------------------------------------------------------------------------
DS1_MAPPING = {
    # Cleanly aligned to SpendSense 18 canonical + 15 seeded categories
    "Groceries": {"canonical": "groceries", "seeded": "Food & Dining", "type": "expense", "included_primary": True, "reason": "Direct groceries match"},
    "Eating Out": {"canonical": "food_dining", "seeded": "Food & Dining", "type": "expense", "included_primary": True, "reason": "Direct restaurant/food delivery match"},
    "Shopping & Clothing": {"canonical": "shopping", "seeded": "Shopping", "type": "expense", "included_primary": True, "reason": "Direct retail shopping match"},
    "Utilities": {"canonical": "utilities", "seeded": "Utilities", "type": "expense", "included_primary": True, "reason": "Direct utilities/telecom/power match"},
    "Rent & Mortgage": {"canonical": "housing_rent", "seeded": "Housing", "type": "expense", "included_primary": True, "reason": "Direct housing/rent/society match"},
    "Transportation & Gas": {"canonical": "transport", "seeded": "Transport", "type": "expense", "included_primary": True, "reason": "Direct transport/fuel match (note: includes synthetic 'IRCTC for a ride')"},
    "Travel": {"canonical": "travel", "seeded": "Travel", "type": "expense", "included_primary": True, "reason": "Direct airlines/hotels/intercity travel match"},
    "Education": {"canonical": "education", "seeded": "Education", "type": "expense", "included_primary": True, "reason": "Direct school/course/edtech match"},
    "Loan Payment": {"canonical": "emi_loan", "seeded": "Other Expense", "type": "expense", "included_primary": True, "reason": "Maps to canonical emi_loan and seeded Other Expense"},
    "Hospital & Medical": {"canonical": "healthcare", "seeded": "Healthcare", "type": "expense", "included_primary": True, "reason": "Fine-to-coarse healthcare merge (2-to-1 lossless semantic roll-up)"},
    "Medicine & Pharmacy": {"canonical": "healthcare", "seeded": "Healthcare", "type": "expense", "included_primary": True, "reason": "Fine-to-coarse healthcare merge (2-to-1 lossless semantic roll-up)"},
    "Entertainment & Subscriptions": {"canonical": "entertainment", "seeded": "Entertainment", "type": "expense", "included_primary": True, "reason": "Direct OTT/cinema/entertainment match"},
    "Personal Care": {"canonical": "personal_care", "seeded": "Personal Care", "type": "expense", "included_primary": True, "reason": "Direct salon/fitness/grooming match"},
    "Salary": {"canonical": "salary", "seeded": "Salary", "type": "income", "included_primary": True, "reason": "Direct salary credit match"},
    "Internal Transfer": {"canonical": "transfer", "seeded": None, "type": "expense", "included_primary": False, "reason": "Canonical 'transfer' exists (internal/non-expense), but seeded default categories exclude Transfer (evaluated separately on abstention/transfer track)"},
    # Excluded from primary SpendSense 15-seeded benchmark due to ontology mismatch
    "ATM & Cash": {"canonical": None, "seeded": None, "type": "expense", "included_primary": False, "reason": "Cash withdrawal has no separate default category in SpendSense taxonomy; excluding avoids corrupting expense categories"},
    "Fees & Interest": {"canonical": None, "seeded": None, "type": "expense", "included_primary": False, "reason": "Bank fees/penalties/GST charges lack a dedicated canonical category"},
    "Insurance": {"canonical": None, "seeded": None, "type": "expense", "included_primary": False, "reason": "Insurance premiums lack a dedicated canonical category in SpendSense v2"},
    "Investments & Savings Transfer": {"canonical": None, "seeded": None, "type": "expense", "included_primary": False, "reason": "Contains outgoing mutual fund/SIP/NPS/demat debits whereas SpendSense seeded 'Investments' is income-typed; reported separately to expose directional ontology gap"},
    "Kids Activities": {"canonical": None, "seeded": None, "type": "expense", "included_primary": False, "reason": "Splits across Education (Kumon/EuroKids school) and Entertainment/Care"},
    "Income & Deposits": {"canonical": None, "seeded": None, "type": "income", "included_primary": False, "reason": "Mixed bucket combining Rental Income, Freelance, Cashback Refund, Dividend Credit, and Sold Items across 4 distinct SpendSense income classes"},
}


def process_ds1(internal_rows_csv: Path) -> dict:
    raw_csv = EXTERNAL_DIR / "indian-synthetic" / "synthetic_indian_transactions.csv"
    with raw_csv.open("r", encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    with internal_rows_csv.open("r", encoding="utf-8") as f:
        internal_rows = list(csv.DictReader(f))

    internal_norm = set(normalize_text(r["narration"]) for r in internal_rows)
    internal_tmpls = set(template_signature(r["narration"]) for r in internal_rows)

    exact_counter = Counter(r["text"].strip() for r in rows)
    seen_exact = set()
    seen_norm = set()

    # Group deduplicated unique texts into template-grouped stratified 50/50 external validation/adaptation split
    # Wait: keep full unique external benchmark untouched as primary Track B benchmark, AND assign deterministic group_fold for ablation!
    unique_groups = defaultdict(list)
    processed_rows = []
    exact_dup_count = 0
    for idx, r in enumerate(rows):
        txt = r["text"].strip()
        cat = r["category"].strip()
        is_exact_dup = txt in seen_exact
        seen_exact.add(txt)
        if is_exact_dup:
            exact_dup_count += 1
        norm = normalize_text(txt)
        is_norm_dup = norm in seen_norm
        seen_norm.add(norm)
        tmpl = template_signature(txt)
        grp = merchant_group_key(txt, cat)
        mapping = DS1_MAPPING[cat]
        h = int(hashlib.sha256(grp.encode("utf-8")).hexdigest()[:8], 16)
        fold = "ext_adapt" if (h % 5) < 2 else "ext_holdout"  # 40% adapt / 60% strict untouched external test grouped by merchant
        row_out = {
            "row_id": idx + 1,
            "raw_text": txt,
            "external_category": cat,
            "spendsense_canonical": mapping["canonical"] or "",
            "spendsense_seeded": mapping["seeded"] or "",
            "tx_type": mapping["type"],
            "included_primary": str(mapping["included_primary"]).lower(),
            "exclusion_reason": "" if mapping["included_primary"] else mapping["reason"],
            "is_exact_duplicate": str(is_exact_dup).lower(),
            "is_norm_duplicate": str(is_norm_dup).lower(),
            "norm_text": norm,
            "template_sig": tmpl,
            "merchant_group": grp,
            "internal_exact_overlap": str(norm in internal_norm).lower(),
            "internal_template_overlap": str(tmpl in internal_tmpls).lower(),
            "group_split": fold,
        }
        processed_rows.append(row_out)
        if not is_exact_dup:
            unique_groups[grp].append(row_out)

    out_csv = PROCESSED_DIR / "indian_synthetic_external.csv"
    with out_csv.open("w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=list(processed_rows[0].keys()))
        writer.writeheader()
        writer.writerows(processed_rows)

    included_rows = [r for r in processed_rows if r["included_primary"] == "true"]
    included_dedup = [r for r in included_rows if r["is_exact_duplicate"] == "false"]
    # Check template/merchant overlap between adapt and holdout
    adapt_grps = set(r["merchant_group"] for r in included_dedup if r["group_split"] == "ext_adapt")
    holdout_grps = set(r["merchant_group"] for r in included_dedup if r["group_split"] == "ext_holdout")

    summary = {
        "source": "https://huggingface.co/datasets/Sumeetgpt/indian-transaction-categorization-synthetic",
        "license": "MIT",
        "personal_data_uploaded": False,
        "total_raw_rows": len(rows),
        "raw_categories_count": len(DS1_MAPPING),
        "exact_duplicate_rows": exact_dup_count,
        "unique_exact_rows": len(rows) - exact_dup_count,
        "included_primary_raw": len(included_rows),
        "included_primary_dedup": len(included_dedup),
        "excluded_raw": len(rows) - len(included_rows),
        "internal_exact_norm_overlap": sum(1 for r in processed_rows if r["internal_exact_overlap"] == "true"),
        "internal_template_overlap": sum(1 for r in processed_rows if r["internal_template_overlap"] == "true"),
        "group_split_merchant_overlap": len(adapt_grps & holdout_grps),
        "holdout_dedup_included_count": sum(1 for r in included_dedup if r["group_split"] == "ext_holdout"),
        "adapt_dedup_included_count": sum(1 for r in included_dedup if r["group_split"] == "ext_adapt"),
        "category_distribution_raw": dict(Counter(r["category"].strip() for r in rows)),
        "mapping_table": DS1_MAPPING,
    }
    (MANIFEST_DIR / "mappings_indian_synthetic.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    return summary


# ---------------------------------------------------------------------------
# 3. External Dataset 3: MoneyData UK Real Anonymised Bank Transactions
# ---------------------------------------------------------------------------
MONEYDATA_MAPPING = {
    "Groceries": {"canonical": "groceries", "seeded": "Food & Dining", "type": "expense", "included_primary": True, "reason": "UK supermarket groceries -> groceries/Food & Dining"},
    "Food Shopping": {"canonical": "groceries", "seeded": "Food & Dining", "type": "expense", "included_primary": True, "reason": "Food shopping -> groceries/Food & Dining"},
    "Dine Out": {"canonical": "food_dining", "seeded": "Food & Dining", "type": "expense", "included_primary": True, "reason": "Restaurants & food ordering -> food_dining/Food & Dining"},
    "Bills": {"canonical": "utilities", "seeded": "Utilities", "type": "expense", "included_primary": True, "reason": "Gas/electricity/council tax/water bills -> utilities/Utilities"},
    "Clothes": {"canonical": "shopping", "seeded": "Shopping", "type": "expense", "included_primary": True, "reason": "Apparel shopping -> shopping/Shopping"},
    "Other Shopping": {"canonical": "shopping", "seeded": "Shopping", "type": "expense", "included_primary": True, "reason": "Gifts/shoes/retail -> shopping/Shopping"},
    "Entertainment": {"canonical": "entertainment", "seeded": "Entertainment", "type": "expense", "included_primary": True, "reason": "Movies/events/streaming -> entertainment/Entertainment"},
    "Travel": {"canonical": "travel", "seeded": "Travel", "type": "expense", "included_primary": True, "reason": "Flights/rail/bus/transport tickets -> travel/Travel"},
    "Hotels": {"canonical": "travel", "seeded": "Travel", "type": "expense", "included_primary": True, "reason": "Travel accommodation -> travel/Travel"},
    "Mortgage": {"canonical": "housing_rent", "seeded": "Housing", "type": "expense", "included_primary": True, "reason": "Housing mortgage -> housing_rent/Housing"},
    "Rent": {"canonical": "housing_rent", "seeded": "Housing", "type": "expense", "included_primary": True, "reason": "Rent deposit/housing -> housing_rent/Housing"},
    "Paycheck": {"canonical": "salary", "seeded": "Salary", "type": "income", "included_primary": True, "reason": "Monthly salary credit -> salary/Salary"},
    "Interest": {"canonical": "other_income", "seeded": "Other Income", "type": "income", "included_primary": True, "reason": "Monthly gross bank interest credit -> other_income/Other Income"},
    # Explicitly excluded due to ambiguity, domain mismatch, P2P, or unlabelled status
    "Savings": {"canonical": None, "seeded": None, "type": "expense", "included_primary": False, "reason": "Automated 'SAVE THE CHANGE' bank roundup sweeps (1,249 rows) — internal savings sweep, not consumer spend"},
    "Amazon": {"canonical": None, "seeded": None, "included_primary": False, "reason": "Merchant-named bucket (1,195 rows) mixing electronics, groceries, books, clothes, and refunds"},
    "Cash": {"canonical": None, "seeded": None, "type": "expense", "included_primary": False, "reason": "ATM cash withdrawals (453 rows) — liquidity transfer lacking final spend category"},
    "Others": {"canonical": None, "seeded": None, "included_primary": False, "reason": "FX fees & miscellaneous catch-all (351 rows)"},
    "Supplementary Income": {"canonical": None, "seeded": None, "included_primary": False, "reason": "Mixes P2P inflows, FX rebates, and merchant refunds (305 rows)"},
    "Services": {"canonical": None, "seeded": None, "included_primary": False, "reason": "Largely payments to named individuals (P2P FPO transfers) and SumUp card readers (171 rows)"},
    "Investment": {"canonical": None, "seeded": None, "type": "expense", "included_primary": False, "reason": "Outgoing transfers to Trading212UK brokerage (151 rows); incompatible with income-typed SpendSense Investments"},
    "Insurance": {"canonical": None, "seeded": None, "type": "expense", "included_primary": False, "reason": "Zurich/policy debits (143 rows); no dedicated Insurance class in SpendSense default categories"},
    "Home Improvement": {"canonical": None, "seeded": None, "type": "expense", "included_primary": False, "reason": "Mixes furniture/hardware/cleaning contractors (90 rows) across Housing & Shopping"},
    "Services/Home Improvement": {"canonical": None, "seeded": None, "type": "expense", "included_primary": False, "reason": "Composite ambiguous category (34 rows, individual tradesperson transfers)"},
    "Fitness": {"canonical": None, "seeded": None, "type": "expense", "included_primary": False, "reason": "Gym subscriptions (26 rows); blends Personal Care & Healthcare"},
    "Health": {"canonical": None, "seeded": None, "type": "expense", "included_primary": False, "reason": "Singleton dietary supplement / chiropractor entry (1 row)"},
    "Safety Deposit Return": {"canonical": None, "seeded": None, "included_primary": False, "reason": "Outflow deposit return (2 rows)"},
    "Travel Reimbursement": {"canonical": None, "seeded": None, "type": "income", "included_primary": False, "reason": "Singleton reimbursement credit (1 row)"},
    "Account transfer": {"canonical": None, "seeded": None, "type": "expense", "included_primary": False, "reason": "Singleton large account transfer (1 row)"},
    "Purchase of uk.eg.org": {"canonical": None, "seeded": None, "type": "expense", "included_primary": False, "reason": "Singleton domain purchase (1 row)"},
    "": {"canonical": None, "seeded": None, "included_primary": False, "reason": "Unlabelled in original EuroVis release (1,771 rows) — held out for unlabelled/abstention behavior inspection"},
}


def process_moneydata() -> dict:
    xlsx_path = EXTERNAL_DIR / "moneydata" / "laramee26openBankTransactionData.xlsx"
    ns = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}

    def col_idx(ref: str) -> int:
        n = 0
        for ch in ref:
            if ch.isalpha():
                n = n * 26 + (ord(ch) - ord("A") + 1)
        return n - 1

    with zipfile.ZipFile(xlsx_path) as z:
        sst = ET.fromstring(z.read("xl/sharedStrings.xml"))
        ss = ["".join(t.text or "" for t in si.findall(".//m:t", ns)) for si in sst.findall("m:si", ns)]

        def read_sheet(sname: str):
            root = ET.fromstring(z.read(sname))
            out = []
            for r in root.findall(".//m:sheetData/m:row", ns):
                rd = {}
                for c in r.findall("m:c", ns):
                    t = c.attrib.get("t")
                    v = c.find("m:v", ns)
                    txt = v.text if v is not None else ""
                    if t == "s" and txt != "":
                        txt = ss[int(txt)]
                    rd[col_idx(c.attrib.get("r"))] = (txt, t)
                if any(val[0] != "" for val in rd.values()):
                    out.append(rd)
            return out

        s1_rows = read_sheet("xl/worksheets/sheet1.xml")
        s2_rows = read_sheet("xl/worksheets/sheet2.xml")

    # Export raw sheet2 metadata cleanly
    s2_out = EXTERNAL_DIR / "moneydata" / "laramee26_metadata_raw.csv"
    with s2_out.open("w", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(["col_a", "col_b"])
        for rd in s2_rows:
            w.writerow([rd.get(0, ("", None))[0], rd.get(1, ("", None))[0]])

    # Extract Payment Type descriptions from Sheet 2 rows >= 36
    type_codes = {}
    for rd in s2_rows:
        a = rd.get(0, ("", None))[0].strip()
        b = rd.get(1, ("", None))[0].strip()
        if a and b and len(a) <= 4 and a != "Code":
            type_codes[a] = b

    # Extract raw sheet1 cleanly AND build cleaned dataset
    epoch = datetime(1899, 12, 30)
    raw_headers = [s1_rows[0].get(i, ("", None))[0] for i in range(10)]
    raw_out = EXTERNAL_DIR / "moneydata" / "laramee26_transactions_raw.csv"
    clean_out = PROCESSED_DIR / "moneydata_uk_cleaned.csv"

    raw_export_rows = []
    clean_export_rows = []
    date_serial_total = 0
    date_serial_repaired = 0
    missing_counts = Counter()
    trailing_space_cats = Counter()
    raw_cats = Counter()
    trim_cats = Counter()

    data_rows = s1_rows[1:]
    desc_seen = set()
    duplicate_desc_rows = 0

    for idx, rd in enumerate(data_rows):
        tx_num = rd.get(0, ("", None))[0].strip()
        raw_date_val, raw_date_type = rd.get(1, ("", None))
        tx_type_code = rd.get(2, ("", None))[0].strip()
        desc = rd.get(3, ("", None))[0].strip()
        debit_str = rd.get(4, ("", None))[0].strip()
        credit_str = rd.get(5, ("", None))[0].strip()
        bal_str = rd.get(6, ("", None))[0].strip()
        cat_raw = rd.get(7, ("", None))[0]
        cat_trim = cat_raw.strip()
        city_raw = rd.get(8, ("", None))[0]
        country_raw = rd.get(9, ("", None))[0]

        if cat_raw != cat_trim:
            trailing_space_cats[cat_raw] += 1
        raw_cats[cat_raw] += 1
        trim_cats[cat_trim] += 1

        if not tx_type_code:
            missing_counts["transaction_type"] += 1
        if not cat_trim:
            missing_counts["category"] += 1
        if not city_raw.strip():
            missing_counts["location_city"] += 1
        if not country_raw.strip():
            missing_counts["location_country"] += 1

        if raw_date_type == "s":
            dt = datetime.strptime(raw_date_val.strip(), "%d/%m/%Y")
            us_iso = dt.strftime("%Y-%m-%d")
            repaired_iso = us_iso
            date_flag = "string_dmy"
        else:
            date_serial_total += 1
            dt_us = epoch + timedelta(days=int(float(raw_date_val)))
            us_iso = dt_us.strftime("%Y-%m-%d")
            if dt_us.month != dt_us.day and dt_us.day <= 12:
                dt_fixed = datetime(dt_us.year, dt_us.day, dt_us.month)
                repaired_iso = dt_fixed.strftime("%Y-%m-%d")
                date_flag = "repaired_us_excel_serial"
                date_serial_repaired += 1
            else:
                repaired_iso = us_iso
                date_flag = "serial_day_eq_month"

        deb_val = round(float(debit_str), 2) if debit_str else 0.0
        cre_val = round(float(credit_str), 2) if credit_str else 0.0
        bal_val = round(float(bal_str), 2) if bal_str else 0.0
        tx_dir = "income" if cre_val > 0 and deb_val == 0 else "expense"
        amt_gbp = cre_val if tx_dir == "income" else deb_val

        # Infer missing Transaction Type transparently where blank (`INTEREST (GROSS)` etc.)
        inferred_type_code = tx_type_code or ("INT_GROSS" if "INTEREST" in desc.upper() else "UNKNOWN")

        norm_desc = normalize_text(desc)
        is_dup_desc = norm_desc in desc_seen
        desc_seen.add(norm_desc)
        if is_dup_desc:
            duplicate_desc_rows += 1

        mapping = MONEYDATA_MAPPING[cat_trim]
        grp = merchant_group_key(desc, cat_trim)

        raw_export_rows.append({
            "Transaction Number": tx_num,
            "Transaction Date Raw": raw_date_val,
            "Date Cell Type": raw_date_type or "numeric_serial",
            "Date US Interpreted": us_iso,
            "Date ISO Repaired": repaired_iso,
            "Transaction Type": tx_type_code,
            "Transaction Description": desc,
            "Debit Amount": f"{deb_val:.2f}" if debit_str else "",
            "Credit Amount": f"{cre_val:.2f}" if credit_str else "",
            "Balance": f"{bal_val:.2f}" if bal_str else "",
            "Category Raw": cat_raw,
            "Location City": city_raw,
            "Location Country": country_raw,
        })

        clean_export_rows.append({
            "tx_num": tx_num,
            "iso_date": repaired_iso,
            "date_flag": date_flag,
            "raw_tx_type": tx_type_code,
            "inferred_tx_type": inferred_type_code,
            "tx_type_desc": type_codes.get(tx_type_code, ""),
            "description": desc,
            "norm_desc": norm_desc,
            "merchant_group": grp,
            "direction": tx_dir,
            "amount_gbp": f"{amt_gbp:.2f}",
            "balance_gbp": f"{bal_val:.2f}",
            "uk_category_trimmed": cat_trim,
            "spendsense_canonical": mapping["canonical"] or "",
            "spendsense_seeded": mapping["seeded"] or "",
            "included_primary": str(mapping["included_primary"]).lower(),
            "exclusion_reason": "" if mapping["included_primary"] else mapping["reason"],
            "is_duplicate_desc": str(is_dup_desc).lower(),
            "city": city_raw.strip(),
            "country": country_raw.strip(),
        })

    # Verify monotonicity & running balance continuity (file ordered newest -> oldest)
    mono_violations = 0
    bal_ok = 0
    bal_total = 0
    for i in range(1, len(clean_export_rows)):
        newer = clean_export_rows[i - 1]
        older = clean_export_rows[i]
        if newer["iso_date"] < older["iso_date"]:
            mono_violations += 1
        deb_n = float(newer["amount_gbp"]) if newer["direction"] == "expense" else 0.0
        cre_n = float(newer["amount_gbp"]) if newer["direction"] == "income" else 0.0
        exp_n = round(float(older["balance_gbp"]) - deb_n + cre_n, 2)
        bal_total += 1
        if abs(exp_n - float(newer["balance_gbp"])) <= 0.02:
            bal_ok += 1

    # Assign strict chronological external split on INCLUDED rows (80% earliest history / 20% latest chronological)
    # Wait: MoneyData is evaluated strictly out-of-domain without training, AND also tracked chronologically for merchant recurrence!
    asc_rows = list(reversed(clean_export_rows))
    inc_asc = [r for r in asc_rows if r["included_primary"] == "true"]
    split_boundary = int(len(inc_asc) * 0.8) if inc_asc else 0
    inc_recent_keys = set(r["tx_num"] for r in inc_asc[split_boundary:])
    inc_early_grps = set(r["merchant_group"] for r in inc_asc[:split_boundary])
    for r in clean_export_rows:
        if r["included_primary"] != "true":
            r["chrono_split"] = "excluded"
            r["recurring_merchant_in_earlier_80pct"] = "false"
        elif r["tx_num"] in inc_recent_keys:
            r["chrono_split"] = "recent_20pct"
            r["recurring_merchant_in_earlier_80pct"] = str(r["merchant_group"] in inc_early_grps).lower()
        else:
            r["chrono_split"] = "early_80pct"
            r["recurring_merchant_in_earlier_80pct"] = "true"

    with raw_out.open("w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(raw_export_rows[0].keys()))
        w.writeheader()
        w.writerows(raw_export_rows)

    with clean_out.open("w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(clean_export_rows[0].keys()))
        w.writeheader()
        w.writerows(clean_export_rows)

    included_rows = [r for r in clean_export_rows if r["included_primary"] == "true"]
    unlabeled_rows = [r for r in clean_export_rows if r["uk_category_trimmed"] == ""]
    excluded_labeled = [r for r in clean_export_rows if r["included_primary"] == "false" and r["uk_category_trimmed"] != ""]
    recent_rows = [r for r in clean_export_rows if r["chrono_split"] == "recent_20pct"]
    novel_recent = [r for r in recent_rows if r["recurring_merchant_in_earlier_80pct"] == "false"]

    report2 = {
        "source": "laramee26openBankTransactionData.xlsx (MoneyVis: Open Bank Transaction Data, EuroVis 2023)",
        "doi": "https://doi.org/10.2312/evs.20231052",
        "license": "CC BY 4.0",
        "real_anonymised_external": True,
        "personal_data_uploaded": False,
        "date_range_repaired": {
            "earliest": asc_rows[0]["iso_date"],
            "latest": asc_rows[-1]["iso_date"],
        },
        "total_transactions": len(clean_export_rows),
        "unique_normalized_descriptions": len(desc_seen),
        "duplicate_description_rows": duplicate_desc_rows,
        "date_audit": {
            "string_dmy_cells": len(clean_export_rows) - date_serial_total,
            "numeric_excel_serial_cells": date_serial_total,
            "swapped_month_day_repaired_cells": date_serial_repaired,
            "descending_monotonicity_violations_after_repair": mono_violations,
        },
        "balance_continuity_audit": {
            "checked_pairs": bal_total,
            "exact_matches_within_2p": bal_ok,
        },
        "missing_values_audit": dict(missing_counts),
        "trailing_space_anomalies": dict(trailing_space_cats),
        "category_counts_trimmed": dict(trim_cats),
        "mapping_summary": {
            "included_mapped_rows": len(included_rows),
            "unlabeled_missing_category_rows": len(unlabeled_rows),
            "excluded_domain_incompatible_labeled_rows": len(excluded_labeled),
            "sum_check": len(included_rows) + len(unlabeled_rows) + len(excluded_labeled),
            "recent_20pct_count": len(recent_rows),
            "recent_20pct_unseen_merchant_count": len(novel_recent),
        },
        "mapping_table": MONEYDATA_MAPPING,
    }
    (MANIFEST_DIR / "mappings_moneydata_uk.json").write_text(json.dumps(report2, indent=2), encoding="utf-8")
    return report2


# ---------------------------------------------------------------------------
# 4. External Dataset 2: AgamiAI/Indian-Bank-Statements inventory
# ---------------------------------------------------------------------------
def audit_agami() -> dict:
    base = EXTERNAL_DIR / "agami-statements" / "train"
    subfolders = {}
    all_bank_names = Counter()
    total_pdfs = 0
    total_jsons = 0
    total_txns = 0
    failed_txns = 0
    seq_ok = 0
    seq_total = 0
    net_ok = 0
    net_stmts = 0

    for folder in sorted(os.listdir(base)):
        fp = base / folder
        if not fp.is_dir():
            continue
        pdfs = sorted(p for p in fp.iterdir() if p.suffix == ".pdf")
        jsons = sorted(p for p in fp.iterdir() if p.suffix == ".json")
        total_pdfs += len(pdfs)
        total_jsons += len(jsons)
        folder_bytes = sum(p.stat().st_size for p in pdfs + jsons)
        for jp in jsons:
            d = json.loads(jp.read_text(encoding="utf-8"))
            all_bank_names[d.get("bank_name", "")] += 1
            txs = d.get("transactions", [])
            net_stmts += 1
            prev = float(d["opening_balance"])
            cre_s = deb_s = 0.0
            for tx in txs:
                total_txns += 1
                if tx.get("failed"):
                    failed_txns += 1
                if "debit" in tx:
                    dv = float(tx.get("debit") or 0)
                    cv = float(tx.get("credit") or 0)
                    bal = float(tx["balance"])
                else:
                    amt = float(tx.get("transaction_amount") or 0)
                    fl = tx.get("failed")
                    cv = amt if (not fl and str(tx.get("cr_dr", "")).upper() == "CR") else 0.0
                    dv = amt if (not fl and str(tx.get("cr_dr", "")).upper() == "DR") else 0.0
                    bal = float(tx["available_balance"])
                cre_s += cv
                deb_s += dv
                seq_total += 1
                if abs((prev + cv - dv) - bal) <= 0.02:
                    seq_ok += 1
                prev = bal
            if abs((float(d["opening_balance"]) + cre_s - deb_s) - float(d["closing_balance"])) <= 0.05:
                net_ok += 1
        subfolders[folder] = {
            "pdf_count": len(pdfs),
            "json_count": len(jsons),
            "total_mb": round(folder_bytes / (1024 * 1024), 2),
        }

    return {
        "source": "https://huggingface.co/datasets/AgamiAI/Indian-Bank-Statements",
        "license": "Apache-2.0",
        "domain": "Synthetic Indian business current accounts (English + Hindi-romanized entity/narration conventions)",
        "personal_data_uploaded": False,
        "local_subset": subfolders,
        "total_pdfs": total_pdfs,
        "total_jsons": total_jsons,
        "unique_banks": len(all_bank_names),
        "total_ground_truth_txns": total_txns,
        "failed_txns": failed_txns,
        "ground_truth_self_consistency": {
            "statements_where_open_plus_cr_minus_dr_equals_close": f"{net_ok}/{net_stmts}",
            "sequential_rows_reconciling_exact": f"{seq_ok}/{seq_total}",
        },
    }


def main():
    internal_info = audit_internal()
    ds1_info = process_ds1(INTERNAL_DIR / "indian_ledger_corpus_v2.csv")
    money_info = process_moneydata()
    agami_info = audit_agami()

    # Checksums of key files
    xlsx_path = EXTERNAL_DIR / "moneydata" / "laramee26openBankTransactionData.xlsx"
    ds1_csv = EXTERNAL_DIR / "indian-synthetic" / "synthetic_indian_transactions.csv"

    manifest = {
        "generated_at_utc": datetime.utcnow().isoformat() + "Z",
        "privacy_and_domain_policy": {
            "private_user_data_present": False,
            "strictly_separate_tracks": ["A_internal", "B_indian_synthetic", "C_moneydata_uk_real_anonymised", "D_agami_indian_business_statements"],
            "moneydata_synthetic": False,
            "moneydata_real_anonymised_external": True,
        },
        "datasets": {
            "track_a_internal": {
                **internal_info,
                "license": "Internal repository benchmark",
                "personal_data_uploaded": False,
            },
            "track_b_indian_synthetic": {
                "repo": "Sumeetgpt/indian-transaction-categorization-synthetic",
                "url": ds1_info["source"],
                "license": ds1_info["license"],
                "personal_data_uploaded": False,
                "raw_csv_sha256": sha256_file(ds1_csv),
                "raw_csv_bytes": ds1_csv.stat().st_size,
                "rows": ds1_info["total_raw_rows"],
                "unique_exact": ds1_info["unique_exact_rows"],
                "raw_categories": ds1_info["raw_categories_count"],
                "included_primary_dedup": ds1_info["included_primary_dedup"],
            },
            "track_c_moneydata_uk": {
                "title": "MoneyVis: Open Bank Transaction Data for Visualization and Beyond",
                "doi": money_info["doi"],
                "license": money_info["license"],
                "real_anonymised_external": True,
                "personal_data_uploaded": False,
                "xlsx_sha256": sha256_file(xlsx_path),
                "xlsx_bytes": xlsx_path.stat().st_size,
                "raw_csv_sha256": sha256_file(EXTERNAL_DIR / "moneydata" / "laramee26_transactions_raw.csv"),
                "rows": money_info["total_transactions"],
                "date_range": money_info["date_range_repaired"],
                "included_mapped_rows": money_info["mapping_summary"]["included_mapped_rows"],
                "unlabeled_rows": money_info["mapping_summary"]["unlabeled_missing_category_rows"],
                "excluded_domain_rows": money_info["mapping_summary"]["excluded_domain_incompatible_labeled_rows"],
            },
            "track_d_agami_statements": agami_info,
        },
    }
    (MANIFEST_DIR / "dataset_manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")

    leakage_report = {
        "track_a_internal": {
            "exact_norm_duplicates": internal_info["exact_norm_duplicates"],
            "train_test_exact_overlap": internal_info["train_test_exact_overlap"],
            "train_test_merchant_group_overlap": internal_info["train_test_merchant_group_overlap"],
        },
        "track_b_indian_synthetic": {
            "exact_duplicates": ds1_info["exact_duplicate_rows"],
            "unique_exact": ds1_info["unique_exact_rows"],
            "internal_exact_norm_overlap": ds1_info["internal_exact_norm_overlap"],
            "internal_template_overlap": ds1_info["internal_template_overlap"],
            "group_split_merchant_overlap": ds1_info["group_split_merchant_overlap"],
            "holdout_dedup_included": ds1_info["holdout_dedup_included_count"],
            "adapt_dedup_included": ds1_info["adapt_dedup_included_count"],
        },
        "track_c_moneydata_uk": {
            "duplicate_description_rows": money_info["duplicate_description_rows"],
            "unique_normalized_descriptions": money_info["unique_normalized_descriptions"],
            "swapped_excel_serial_dates_repaired": money_info["date_audit"]["swapped_month_day_repaired_cells"],
            "monotonicity_violations_after_repair": money_info["date_audit"]["descending_monotonicity_violations_after_repair"],
            "balance_continuity_matches": f"{money_info['balance_continuity_audit']['exact_matches_within_2p']}/{money_info['balance_continuity_audit']['checked_pairs']}",
            "recent_20pct_unseen_merchants": money_info["mapping_summary"]["recent_20pct_unseen_merchant_count"],
        },
    }
    (MANIFEST_DIR / "leakage_and_preprocessing_report.json").write_text(json.dumps(leakage_report, indent=2), encoding="utf-8")
    print(json.dumps(leakage_report, indent=2))
    print("Dataset manifest & preprocessing reports written successfully.")


if __name__ == "__main__":
    main()
