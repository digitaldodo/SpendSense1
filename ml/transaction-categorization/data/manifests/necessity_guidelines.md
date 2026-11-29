# SpendSense Independent Necessity Classification Annotation Guidelines (v1)

## Purpose
Necessity classification (`essential`, `optional`, `luxury`, or `abstain`) is evaluated independently from spending category classification. Two transactions inside the exact same spending category (e.g., `Shopping`, `Food & Dining`, `Travel`, `Housing`) can legitimately carry different necessity labels. Ground-truth necessity labels in `necessity_benchmark_v1.csv` are human-curated from semantic purchase intent, payment frequency/necessity cues, and realistic INR ticket sizes—**never** derived mechanically from predicted category weights.

## Label Definitions
1. **`essential`**
   - Core survival, statutory, shelter, base utility, medical care, daily commute, and primary education needs.
   - Examples: Daily dairy/staple groceries (`Mother Dairy`, `DMart staples`, `ration`), electricity/water/cooking LPG bills (`BESCOM`, `MSEDCL`, `Indane Gas`), primary rent/mortgage, public transit commute (`DMRC Metro`, `BMTC`), diagnostic lab/pharmacy prescriptions (`Dr Lal PathLabs`, `Apollo Pharmacy`), school/university tuition.
2. **`optional`**
   - Discretionary everyday convenience, casual dining out, mid-tier apparel, standard online retail, recreational outings, and economy leisure travel where postponing or substituting does not threaten basic livelihood.
   - Examples: `Zomato`/`Swiggy` takeout, `Starbucks`/`Chaayos` coffee, `PVR`/`Netflix`/`Spotify`, `Myntra` casual apparel, `Decathlon` gear, `Uber` weekend rides, `IndiGo` economy leisure tickets.
3. **`luxury`**
   - High-discretionary prestige goods, fine dining, luxury hospitality/resorts, designer jewelry/fashion, premium spa/collectibles, and flagship upgrades signalled by luxury merchant identity or explicit service tier + high INR ticket magnitude.
   - Examples: `Louis Vuitton`, `Rolex`, `Tanishq Diamond`, `Taj Lake Palace`, `Wasabi fine dining`, business-class international flights, flagship luxury resorts/spas.
4. **`ABSTAIN`**
   - Narrations lacking clear item/intent/merchant semantics (e.g., raw P2P person transfers, generic payment-gateway checkout strings without item context, unspecified merchant terminal IDs) where assigning `essential`/`optional`/`luxury` would be guesswork.

## Conflict & Separation Rules
- **Same-category contrast**: `necessity_benchmark_v1.csv` deliberately pairs `essential`, `optional`, and `luxury` items sharing identical categories (`Food & Dining`, `Shopping`, `Travel`, `Transport`, `Personal Care`, `Entertainment`, `Housing`, `Healthcare`, `Education`) so rule/model evaluation cannot cheat by merely copying category priors.
- **No label leakage**: `necessity_benchmark_v1.csv` is kept strictly disjoint from `indian_ledger_corpus_v2.csv` training rows by narration text and unseen phrasing combinations.
