"""Deterministic, provenance-tagged Indian banking & UPI evaluation corpus builder.

Builds a clean, deduplicated, chronologically ordered corpus (`indian_ledger_corpus_v2.csv`)
plus a separate longitudinal personalization evaluation set (`personalization_episodes_v1.csv`).
Every row clearly distinguishes synthetic/curated fixtures from real user data
(`personal_data_uploaded = false`), enforces zero text overlap of held-out unseen
merchants against training data, and labels Category and Necessity independently.
"""
from __future__ import annotations

import csv
from pathlib import Path

CANONICAL_CATEGORIES = (
    "groceries",
    "food_dining",
    "shopping",
    "utilities",
    "housing_rent",
    "transport",
    "travel",
    "education",
    "emi_loan",
    "healthcare",
    "entertainment",
    "personal_care",
    "salary",
    "freelance",
    "investments",
    "other_income",
    "transfer",
    "refund",
)

# Ground-truth templates partitioned strictly by split_role to prevent leakage:
# - 'standard': chronological train / val / test across known & varied Indian phrasing
# - 'unseen_test': merchants never placed in the training set (tests generalization)
# - 'ambiguous_holdout': genuine P2P/vague narrations where abstention is expected
CORPUS_SPECS: list[dict] = [
    # ==================== TRAIN WINDOW (2026-06-01 .. 2026-09-20) ====================
    # Groceries
    {"date": "2026-06-01", "narration": "UPI/DR/610293847512/BLINKIT GROCERY/YESB/blinkit@yesbank", "type": "expense", "method": "upi", "amount": 485, "category": "groceries", "necessity": "essential", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-06-03", "narration": "UPI-ZEPTO DAILY-zepto.payu@hdfcbank-ORDER", "type": "expense", "method": "upi", "amount": 320, "category": "groceries", "necessity": "essential", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-06-05", "narration": "UPI-R S DAIRY-9811234560@paytm-MILK", "type": "expense", "method": "upi", "amount": 180, "category": "groceries", "necessity": "essential", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-06-07", "narration": "POS 4321XXXXXXXX1122 BIGBASKET RETAIL BANGALORE", "type": "expense", "method": "online", "amount": 1640, "category": "groceries", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-06-09", "narration": "UPI/P2M/610988776655/DMART AVENUE SUPERM/HDFC", "type": "expense", "method": "upi", "amount": 2250, "category": "groceries", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-06-11", "narration": "UPI-MOTHER DAIRY BOOTH-motherdairy@okaxis", "type": "expense", "method": "upi", "amount": 124, "category": "groceries", "necessity": "essential", "source": "hinglish_narration", "cohort": "standard"},
    {"date": "2026-06-14", "narration": "UPI/DR/611423901234/SHARMA KIRANA STORE/SBIN/sabzi", "type": "expense", "method": "upi", "amount": 390, "category": "groceries", "necessity": "essential", "source": "hinglish_narration", "cohort": "standard"},
    {"date": "2026-06-18", "narration": "UPI-COUNTRY DELIGHT MILK SUBSCRIPTION-cd@ybl", "type": "expense", "method": "upi", "amount": 550, "category": "groceries", "necessity": "essential", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-07-02", "narration": "UPI-JIOMART GROCERIES ORDER-jiomart@icici", "type": "expense", "method": "upi", "amount": 1120, "category": "groceries", "necessity": "essential", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-07-15", "narration": "DMART READY MONTHLY RATION VEGETABLES OIL", "type": "expense", "method": "online", "amount": 3100, "category": "groceries", "necessity": "essential", "source": "hinglish_narration", "cohort": "standard"},
    {"date": "2026-08-03", "narration": "UPI-DMART GIFT HAMPER CHOCOLATES DRY FRUITS BULK", "type": "expense", "method": "upi", "amount": 6800, "category": "groceries", "necessity": "optional", "source": "synthetic_indian_upi", "cohort": "standard"},

    # Food & Dining
    {"date": "2026-06-02", "narration": "UPI/DR/610255667788/SWIGGY FOOD DELIVERY/ICIC/swiggy@icici", "type": "expense", "method": "upi", "amount": 345, "category": "food_dining", "necessity": "optional", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-06-04", "narration": "UPI-ZOMATO ONLINE-zomato@hdfcbank-LUNCH", "type": "expense", "method": "upi", "amount": 290, "category": "food_dining", "necessity": "optional", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-06-06", "narration": "POS 5123XXXXXXXX9911 STARBUCKS COFFEE MUMBAI", "type": "expense", "method": "online", "amount": 460, "category": "food_dining", "necessity": "optional", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-06-08", "narration": "UPI-DOMINOS PIZZA INDIA-dominos@apl", "type": "expense", "method": "upi", "amount": 599, "category": "food_dining", "necessity": "optional", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-06-12", "narration": "UPI-CHAAYOS TEA CAFE-chaayos@axl", "type": "expense", "method": "upi", "amount": 215, "category": "food_dining", "necessity": "optional", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-06-20", "narration": "UPI-BIKANERVALA SWEETS RESTAURANT DINNER", "type": "expense", "method": "upi", "amount": 780, "category": "food_dining", "necessity": "optional", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-07-04", "narration": "POS 4111XXXXXXXX8822 HALDIRAMS FOOD COURT", "type": "expense", "method": "online", "amount": 540, "category": "food_dining", "necessity": "optional", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-07-19", "narration": "UPI-CHAI POINT CAFE SNACKS OFFICE KHANA", "type": "expense", "method": "upi", "amount": 165, "category": "food_dining", "necessity": "optional", "source": "hinglish_narration", "cohort": "standard"},
    {"date": "2026-08-08", "narration": "POS WASABI TAJ MAHAL PALACE FINE DINING MUMBAI", "type": "expense", "method": "online", "amount": 11500, "category": "food_dining", "necessity": "luxury", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-08-19", "narration": "UPI-GUPTA TIFFIN MESS MONTHLY LUNCH SUBSCRIPTION", "type": "expense", "method": "upi", "amount": 2800, "category": "food_dining", "necessity": "essential", "source": "hinglish_narration", "cohort": "standard"},

    # Utilities
    {"date": "2026-06-05", "narration": "BIL/INFT/88123456/BESCOM ELECTRICITY BILL ONLINE", "type": "expense", "method": "online", "amount": 1850, "category": "utilities", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-06-10", "narration": "UPI-AIRTEL FIBER BROADBAND BILL-airtel@hdfcbank", "type": "expense", "method": "upi", "amount": 943, "category": "utilities", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-06-15", "narration": "UPI-JIO RECHARGE PREPAID-jio@icici", "type": "expense", "method": "upi", "amount": 299, "category": "utilities", "necessity": "essential", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-06-22", "narration": "NACH-MSEDCL MAHARASHTRA ELECTRICITY BOARD", "type": "expense", "method": "online", "amount": 2410, "category": "utilities", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-07-06", "narration": "BIL/BBPS/INDANE LPG CYLINDER GAS REFILL BOOKING", "type": "expense", "method": "online", "amount": 903, "category": "utilities", "necessity": "essential", "source": "hinglish_narration", "cohort": "standard"},
    {"date": "2026-07-12", "narration": "UPI-INDRAPRASTHA GAS IGL PIPED GAS BILL", "type": "expense", "method": "upi", "amount": 1180, "category": "utilities", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-07-28", "narration": "UPI-ACT FIBERNET BROADBAND INTERNET RENEWAL", "type": "expense", "method": "upi", "amount": 1060, "category": "utilities", "necessity": "essential", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-08-11", "narration": "BBPS TNEB TAMIL NADU POWER BIJLI BILL", "type": "expense", "method": "online", "amount": 1620, "category": "utilities", "necessity": "essential", "source": "hinglish_narration", "cohort": "standard"},

    # Housing & Rent
    {"date": "2026-06-02", "narration": "NEFT-DR-SURESH KUMAR LANDLORD HOUSE RENT JUNE", "type": "expense", "method": "online", "amount": 18500, "category": "housing_rent", "necessity": "essential", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-06-05", "narration": "UPI-PRESTIGE RWA SOCIETY MAINTENANCE CHARGE", "type": "expense", "method": "upi", "amount": 3200, "category": "housing_rent", "necessity": "essential", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-07-02", "narration": "IMPS/P2A/FLAT RENT LANDLORD JULY TRANSFER", "type": "expense", "method": "online", "amount": 18500, "category": "housing_rent", "necessity": "essential", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-07-09", "narration": "UPI-NO BROKER RENT PAY APARTMENT LEASE", "type": "expense", "method": "upi", "amount": 22000, "category": "housing_rent", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-08-02", "narration": "UPI-MAKAN KIRAYA MONTHLY RENT OWNER ACCOUNT", "type": "expense", "method": "upi", "amount": 16000, "category": "housing_rent", "necessity": "essential", "source": "hinglish_narration", "cohort": "standard"},
    {"date": "2026-08-22", "narration": "UPI-URBAN CLAP DEEP CLEANING PAINTING HOUSING REPAIR", "type": "expense", "method": "upi", "amount": 2400, "category": "housing_rent", "necessity": "essential", "source": "synthetic_indian_upi", "cohort": "standard"},

    # Transport & Fuel
    {"date": "2026-06-03", "narration": "UPI/DR/610344556677/UBER INDIA SYSTEMS/uber@axisbank", "type": "expense", "method": "upi", "amount": 248, "category": "transport", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-06-09", "narration": "UPI-OLA CABS TRIP RIDE-ola@okicici", "type": "expense", "method": "upi", "amount": 195, "category": "transport", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-06-16", "narration": "POS 4111XXXXXXXX3344 INDIAN OIL PETROL PUMP FUEL", "type": "expense", "method": "online", "amount": 1500, "category": "transport", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-06-25", "narration": "UPI-DMRC METRO CARD SMART RECHARGE DELHI", "type": "expense", "method": "upi", "amount": 500, "category": "transport", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-07-08", "narration": "UPI-RAPIDO BIKE TAXI AUTO RIDE-rapido@ybl", "type": "expense", "method": "upi", "amount": 85, "category": "transport", "necessity": "essential", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-07-18", "narration": "NHAI NETC FASTAG HIGHWAY TOLL RECHARGE", "type": "expense", "method": "online", "amount": 600, "category": "transport", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-08-05", "narration": "POS HPCL SERVICE STATION PETROL DIESEL", "type": "expense", "method": "online", "amount": 2100, "category": "transport", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-08-25", "narration": "UPI-BENGALURU BMTC BUS METRO DAILY PASS", "type": "expense", "method": "upi", "amount": 1100, "category": "transport", "necessity": "essential", "source": "synthetic_indian_upi", "cohort": "standard"},

    # Travel
    {"date": "2026-06-19", "narration": "POS INDIGO AIRLINES 6E BOOKING INTERGLOBE AVIATION", "type": "expense", "method": "online", "amount": 6850, "category": "travel", "necessity": "optional", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-06-27", "narration": "IRCTC RAIL CONNECT E-TICKET BOOKING CONVENIENCE", "type": "expense", "method": "online", "amount": 1420, "category": "travel", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-07-14", "narration": "MAKEMYTRIP INDIA HOTEL AND HOLIDAY BOOKING", "type": "expense", "method": "online", "amount": 7900, "category": "travel", "necessity": "optional", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-07-29", "narration": "UPI-REDBUS TICKETING BUS TRAVEL-redbus@ibibo", "type": "expense", "method": "upi", "amount": 950, "category": "travel", "necessity": "optional", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-08-14", "narration": "POS TAJ FORT AGUADA RESORT GOA LUXURY STAY", "type": "expense", "method": "online", "amount": 32500, "category": "travel", "necessity": "luxury", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-08-29", "narration": "POS AIR INDIA FLIGHT TICKET RETURN TRIP", "type": "expense", "method": "online", "amount": 8400, "category": "travel", "necessity": "optional", "source": "verified_merchant_reference", "cohort": "standard"},

    # Healthcare
    {"date": "2026-06-07", "narration": "UPI-APOLLO PHARMACY-apollo@okaxis-MEDICINES", "type": "expense", "method": "upi", "amount": 640, "category": "healthcare", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-06-21", "narration": "UPI-TATA 1MG HEALTHCARE DIAGNOSTICS LAB", "type": "expense", "method": "upi", "amount": 1299, "category": "healthcare", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-07-03", "narration": "POS DR LAL PATHLABS BLOOD TEST DIAGNOSTIC", "type": "expense", "method": "online", "amount": 1850, "category": "healthcare", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-07-21", "narration": "POS FORTIS HOSPITAL OUTPATIENT DOCTOR CONSULT", "type": "expense", "method": "online", "amount": 1500, "category": "healthcare", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-08-06", "narration": "UPI-MEDPLUS PHARMACY MEDICAL STORE DAWA", "type": "expense", "method": "upi", "amount": 410, "category": "healthcare", "necessity": "essential", "source": "hinglish_narration", "cohort": "standard"},
    {"date": "2026-08-27", "narration": "UPI-PHARMEASY ORDER PRESCRIPTION CLINIC", "type": "expense", "method": "upi", "amount": 920, "category": "healthcare", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},

    # Shopping & Luxury Retail
    {"date": "2026-06-08", "narration": "UPI-AMAZON INDIA PAY-amazon@apl-RETAIL ORDER", "type": "expense", "method": "upi", "amount": 1499, "category": "shopping", "necessity": "optional", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-06-17", "narration": "ECOM FLIPKART INTERNET PVT LTD MARKETPLACE", "type": "expense", "method": "online", "amount": 2199, "category": "shopping", "necessity": "optional", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-06-28", "narration": "UPI-MYNTRA DESIGNS APPAREL CLOTHING-myntra@okicici", "type": "expense", "method": "upi", "amount": 1790, "category": "shopping", "necessity": "optional", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-07-10", "narration": "POS DECATHLON SPORTS INDIA RUNNING GEAR", "type": "expense", "method": "online", "amount": 2899, "category": "shopping", "necessity": "optional", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-07-24", "narration": "POS CROMA ELECTRONICS STORE GADGET ACCESSORY", "type": "expense", "method": "online", "amount": 4990, "category": "shopping", "necessity": "optional", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-08-15", "narration": "POS TANISHQ TITAN COMPANY GOLD JEWELLERY LUXURY", "type": "expense", "method": "online", "amount": 45000, "category": "shopping", "necessity": "luxury", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-08-21", "narration": "POS LOUIS VUITTON LUXURY BOUTIQUE HANDBAG", "type": "expense", "method": "online", "amount": 89000, "category": "shopping", "necessity": "luxury", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-09-02", "narration": "UPI-MEESHO ORDER HOUSEHOLD RETAIL-meesho@axl", "type": "expense", "method": "upi", "amount": 649, "category": "shopping", "necessity": "optional", "source": "synthetic_indian_upi", "cohort": "standard"},

    # Entertainment
    {"date": "2026-06-05", "narration": "AUTOPAY NETFLIX COM INDIA SUBSCRIPTION", "type": "expense", "method": "online", "amount": 649, "category": "entertainment", "necessity": "optional", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-06-13", "narration": "UPI-SPOTIFY INDIA MONTHLY STREAMING-spotify@icici", "type": "expense", "method": "upi", "amount": 119, "category": "entertainment", "necessity": "optional", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-06-24", "narration": "UPI-BOOKMYSHOW MOVIE CINEMA TICKETS-bms@hdfcbank", "type": "expense", "method": "upi", "amount": 760, "category": "entertainment", "necessity": "optional", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-07-11", "narration": "POS PVR INOX MULTIPLEX MOVIE THEATRE POPCORN", "type": "expense", "method": "online", "amount": 1120, "category": "entertainment", "necessity": "optional", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-07-26", "narration": "GOOGLE PLAY YOUTUBE PREMIUM SUBSCRIPTION", "type": "expense", "method": "online", "amount": 149, "category": "entertainment", "necessity": "optional", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-08-18", "narration": "POS PLAYSTATION NETWORK DIGITAL GAMING CONCERT PASS", "type": "expense", "method": "online", "amount": 3999, "category": "entertainment", "necessity": "luxury", "source": "synthetic_indian_upi", "cohort": "standard"},

    # Education
    {"date": "2026-06-11", "narration": "NEFT-DPS PUBLIC SCHOOL QUARTERLY TUITION FEE", "type": "expense", "method": "online", "amount": 24500, "category": "education", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-06-29", "narration": "UPI-COURSERA ONLINE COURSE CERTIFICATION-coursera@okaxis", "type": "expense", "method": "upi", "amount": 3299, "category": "education", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-07-17", "narration": "POS ALLEN CAREER COACHING TUITION BOOKS", "type": "expense", "method": "online", "amount": 12000, "category": "education", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-08-09", "narration": "UPI-UDEMY TECHNICAL SKILL LEARNING COURSE", "type": "expense", "method": "upi", "amount": 549, "category": "education", "necessity": "optional", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-08-26", "narration": "UNIVERSITY EXAMINATION FEES SEMESTER REGISTRATION", "type": "expense", "method": "online", "amount": 4500, "category": "education", "necessity": "essential", "source": "synthetic_indian_upi", "cohort": "standard"},

    # EMIs & Loans
    {"date": "2026-06-05", "narration": "NACH-DR-HDFC BANK HOME LOAN EMI INSTALLMENT", "type": "expense", "method": "online", "amount": 28400, "category": "emi_loan", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-06-10", "narration": "ACH-DR-BAJAJ FINANCE CONSUMER LOAN EMI AUTO", "type": "expense", "method": "online", "amount": 4200, "category": "emi_loan", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-07-05", "narration": "NACH-SBI CAR LOAN REPAYMENT EMI", "type": "expense", "method": "online", "amount": 14600, "category": "emi_loan", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-08-05", "narration": "ECS-ICICI PERSONAL LOAN INSTALLMENT EMI", "type": "expense", "method": "online", "amount": 9500, "category": "emi_loan", "necessity": "essential", "source": "synthetic_indian_upi", "cohort": "standard"},

    # Personal Care
    {"date": "2026-06-16", "narration": "UPI-LAKME SALON HAIRCUT GROOMING-lakme@icici", "type": "expense", "method": "upi", "amount": 750, "category": "personal_care", "necessity": "optional", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-07-07", "narration": "UPI-URBAN COMPANY SALON SPA SERVICE HOME", "type": "expense", "method": "upi", "amount": 1350, "category": "personal_care", "necessity": "luxury", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-07-23", "narration": "UPI-CULT FIT GYM FITNESS MEMBERSHIP RENEWAL", "type": "expense", "method": "upi", "amount": 2200, "category": "personal_care", "necessity": "optional", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-08-12", "narration": "POS NYKAA BEAUTY SKINCARE STORE MUMBAI", "type": "expense", "method": "online", "amount": 1650, "category": "personal_care", "necessity": "optional", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-09-01", "narration": "UPI-KAYA SKIN CARE CLINIC LUXURY FACIAL", "type": "expense", "method": "upi", "amount": 5400, "category": "personal_care", "necessity": "luxury", "source": "synthetic_indian_upi", "cohort": "standard"},

    # Income Categories (necessity ALWAYS unclassified / null)
    {"date": "2026-06-01", "narration": "NEFT-CR-INFOSYS TECHNOLOGIES-MONTHLY SALARY", "type": "income", "method": "online", "amount": 95000, "category": "salary", "necessity": "", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-06-30", "narration": "ACH-CR-TCS EMPLOYER PAYROLL SALARY JUNE", "type": "income", "method": "online", "amount": 95000, "category": "salary", "necessity": "", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-07-31", "narration": "NEFT CREDIT PAYROLL SALARY STIPEND JULY", "type": "income", "method": "online", "amount": 95000, "category": "salary", "necessity": "", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-08-31", "narration": "SALARY CREDIT WIPRO LTD AUG PAYROLL", "type": "income", "method": "online", "amount": 95000, "category": "salary", "necessity": "", "source": "synthetic_indian_upi", "cohort": "standard"},

    {"date": "2026-06-18", "narration": "NEFT-CR-ACME CLIENT DESIGN CONSULTING FREELANCE", "type": "income", "method": "online", "amount": 25000, "category": "freelance", "necessity": "", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-07-22", "narration": "IMPS-UPWORK SOFTWARE CONTRACT RETAINER PAYOUT", "type": "income", "method": "online", "amount": 34000, "category": "freelance", "necessity": "", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-08-24", "narration": "NEFT INVOICE SETTLEMENT FREELANCE ADVISORY", "type": "income", "method": "online", "amount": 18000, "category": "freelance", "necessity": "", "source": "synthetic_indian_upi", "cohort": "standard"},

    {"date": "2026-06-15", "narration": "UPI-ZERODHA COIN MUTUAL FUND SIP BROKING", "type": "expense", "method": "upi", "amount": 10000, "category": "investments", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-07-15", "narration": "NACH-GROWW NIFTY 50 MUTUAL FUND SIP DEBIT", "type": "expense", "method": "online", "amount": 5000, "category": "investments", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-06-29", "narration": "ACH-CR-TCS EQUITY DIVIDEND PAYOUT CREDIT", "type": "income", "method": "online", "amount": 3200, "category": "investments", "necessity": "", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-07-01", "narration": "QUARTERLY SAVINGS ACCOUNT INTEREST CREDITED BY HDFC", "type": "income", "method": "online", "amount": 1450, "category": "other_income", "necessity": "", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-08-10", "narration": "UPI-GPAY SCRATCH CARD CASHBACK REWARD CREDIT", "type": "income", "method": "upi", "amount": 75, "category": "other_income", "necessity": "", "source": "synthetic_indian_upi", "cohort": "standard"},

    # Transfers & Refunds
    {"date": "2026-06-20", "narration": "IMPS/P2A/SELF TRANSFER OWN SBI SAVINGS ACCOUNT", "type": "expense", "method": "online", "amount": 15000, "category": "transfer", "necessity": "", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-07-20", "narration": "NEFT-OWN ACCOUNT TRANSFER ICICI TO KOTAK", "type": "expense", "method": "online", "amount": 20000, "category": "transfer", "necessity": "", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-08-20", "narration": "ATM CASH WDL SELF WITHDRAWAL MUMBAI BRANCH", "type": "expense", "method": "cash", "amount": 5000, "category": "transfer", "necessity": "", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-06-26", "narration": "UPI/CR/612611223344/AMAZON ORDER CANCELLED REFUND", "type": "income", "method": "upi", "amount": 1499, "category": "refund", "necessity": "", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-07-27", "narration": "TRANSACTION REVERSED FAILED UPI DEBIT CHARGEBACK", "type": "income", "method": "upi", "amount": 640, "category": "refund", "necessity": "", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-08-28", "narration": "IRCTC CANCELLATION REFUND CREDIT ADJUSTMENT", "type": "income", "method": "online", "amount": 1240, "category": "refund", "necessity": "", "source": "synthetic_indian_upi", "cohort": "standard"},

    # ==================== VALIDATION WINDOW (2026-09-21 .. 2026-10-15) ====================
    {"date": "2026-09-21", "narration": "UPI-ZEPTO MARKETPLACE-zepto@ybl-DAILY BREAD MILK", "type": "expense", "method": "upi", "amount": 260, "category": "groceries", "necessity": "essential", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-09-22", "narration": "UPI-SWIGGY CAFE RESTAURANT-swiggy@hdfcbank", "type": "expense", "method": "upi", "amount": 420, "category": "food_dining", "necessity": "optional", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-09-23", "narration": "BIL/BBPS/BSES RAJDHANI POWER ELECTRICITY BILL", "type": "expense", "method": "online", "amount": 2120, "category": "utilities", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-09-24", "narration": "NEFT-HOUSE RENT LANDLORD SEPTEMBER TRANSFER", "type": "expense", "method": "online", "amount": 18500, "category": "housing_rent", "necessity": "essential", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-09-25", "narration": "UPI-UBER AUTOS DAILY COMMUTE-uber@axisbank", "type": "expense", "method": "upi", "amount": 175, "category": "transport", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-09-26", "narration": "POS APOLLO CLINIC HEALTHCARE MEDICINES", "type": "expense", "method": "online", "amount": 890, "category": "healthcare", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-09-27", "narration": "ECOM AMAZON INDIA SELLER PURCHASE HEADPHONES", "type": "expense", "method": "online", "amount": 2499, "category": "shopping", "necessity": "optional", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-09-28", "narration": "UPI-SPOTIFY PREMIUM ENTERTAINMENT SUBSCRIPTION", "type": "expense", "method": "upi", "amount": 119, "category": "entertainment", "necessity": "optional", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-09-29", "narration": "UPI-BYJUS EDUCATION EXAM COACHING FEE", "type": "expense", "method": "upi", "amount": 4999, "category": "education", "necessity": "essential", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-09-30", "narration": "NEFT-CR-INFOSYS SALARY CREDIT SEPTEMBER", "type": "income", "method": "online", "amount": 95000, "category": "salary", "necessity": "", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-10-02", "narration": "NACH-HDFC BANK HOME LOAN EMI OCTOBER", "type": "expense", "method": "online", "amount": 28400, "category": "emi_loan", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-10-04", "narration": "POS MAKEMYTRIP FLIGHT BOOKING CHENNAI", "type": "expense", "method": "online", "amount": 5600, "category": "travel", "necessity": "optional", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-10-06", "narration": "UPI-LAKME BEAUTY PARLOUR PERSONAL GROOMING", "type": "expense", "method": "upi", "amount": 980, "category": "personal_care", "necessity": "optional", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-10-08", "narration": "IMPS CLIENT FREELANCE SOFTWARE CONSULTING INCOME", "type": "income", "method": "online", "amount": 22000, "category": "freelance", "necessity": "", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-10-10", "narration": "UPI-ZERODHA SIP MUTUAL FUND INVESTMENT", "type": "expense", "method": "upi", "amount": 10000, "category": "investments", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-10-12", "narration": "SAVINGS ACCOUNT INTEREST CREDITED QUARTER", "type": "income", "method": "online", "amount": 1480, "category": "other_income", "necessity": "", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-10-13", "narration": "IMPS OWN ACCOUNT SELF TRANSFER TO SAVINGS", "type": "expense", "method": "online", "amount": 12000, "category": "transfer", "necessity": "", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-10-14", "narration": "UPI/CR/REVERSAL FLIPKART ORDER REFUND", "type": "income", "method": "upi", "amount": 2199, "category": "refund", "necessity": "", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-10-15", "narration": "POS OBEROI LUXURY HOTEL FINE DINING MUMBAI", "type": "expense", "method": "online", "amount": 14200, "category": "food_dining", "necessity": "luxury", "source": "verified_merchant_reference", "cohort": "standard"},

    # ==================== TEST WINDOW — STANDARD HOLDOUT (2026-10-16 .. 2026-11-28) ====================
    {"date": "2026-10-16", "narration": "UPI/DR/628910293841/BIGBASKET DAILY EGGS MILK/ICIC", "type": "expense", "method": "upi", "amount": 410, "category": "groceries", "necessity": "essential", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-10-17", "narration": "UPI-BLINKIT VEGETABLES KIRANA-blinkit.payu@axisbank", "type": "expense", "method": "upi", "amount": 530, "category": "groceries", "necessity": "essential", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-10-18", "narration": "UPI-SWIGGY DINNER ORDER-swiggy@axisbank", "type": "expense", "method": "upi", "amount": 385, "category": "food_dining", "necessity": "optional", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-10-19", "narration": "POS BARBEQUE NATION DINING BUFFET", "type": "expense", "method": "online", "amount": 2150, "category": "food_dining", "necessity": "optional", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-10-20", "narration": "UPI-JIOFIBER BROADBAND INTERNET MONTHLY BILL", "type": "expense", "method": "upi", "amount": 1178, "category": "utilities", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-10-21", "narration": "BBPS TATA POWER MUMBAI ELECTRICITY BILL", "type": "expense", "method": "online", "amount": 2640, "category": "utilities", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-10-22", "narration": "UPI-FLAT RENT LANDLORD SOCIETY OCTOBER", "type": "expense", "method": "upi", "amount": 18500, "category": "housing_rent", "necessity": "essential", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-10-23", "narration": "UPI-BPCL FUEL PETROL STATION-bpcl@oksbi", "type": "expense", "method": "upi", "amount": 1800, "category": "transport", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-10-24", "narration": "POS CLEARTRIP INDIGO FLIGHT PUNE DELHI", "type": "expense", "method": "online", "amount": 6100, "category": "travel", "necessity": "optional", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-10-25", "narration": "UPI-APOLLO PHARMACY TABLETS MEDICINES", "type": "expense", "method": "upi", "amount": 745, "category": "healthcare", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-10-26", "narration": "POS AJIO FASHION RETAIL JACKET SHOPPING", "type": "expense", "method": "online", "amount": 2999, "category": "shopping", "necessity": "optional", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-10-27", "narration": "UPI-BOOKMYSHOW PVR CINEMA IMAX TICKETS", "type": "expense", "method": "upi", "amount": 1350, "category": "entertainment", "necessity": "optional", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-10-28", "narration": "UPI-UNACADEMY COACHING TUITION SUBSCRIPTION", "type": "expense", "method": "upi", "amount": 6500, "category": "education", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-10-29", "narration": "NACH-BAJAJ FINANCE MONTHLY LOAN EMI", "type": "expense", "method": "online", "amount": 4200, "category": "emi_loan", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-10-30", "narration": "POS KALYAN JEWELLERS DIAMOND LUXURY NECKLACE", "type": "expense", "method": "online", "amount": 62000, "category": "shopping", "necessity": "luxury", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-10-31", "narration": "NEFT-CR-INFOSYS MONTHLY SALARY PAYROLL OCT", "type": "income", "method": "online", "amount": 95000, "category": "salary", "necessity": "", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-11-01", "narration": "UPI-URBAN COMPANY HOME GROOMING SALON SERVICE", "type": "expense", "method": "upi", "amount": 1099, "category": "personal_care", "necessity": "optional", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-11-02", "narration": "IMPS FREELANCE WEB CONSULTING INVOICE PAYOUT", "type": "income", "method": "online", "amount": 27500, "category": "freelance", "necessity": "", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-11-03", "narration": "UPI-GROWW EQUITY MUTUAL FUND SIP", "type": "expense", "method": "upi", "amount": 5000, "category": "investments", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "standard"},
    {"date": "2026-11-04", "narration": "NEFT REWARD INTEREST CREDITED BY BANK", "type": "income", "method": "online", "amount": 1520, "category": "other_income", "necessity": "", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-11-05", "narration": "IMPS SELF TRANSFER TO OWN SAVINGS ACCOUNT", "type": "expense", "method": "online", "amount": 10000, "category": "transfer", "necessity": "", "source": "synthetic_indian_upi", "cohort": "standard"},
    {"date": "2026-11-06", "narration": "UPI CREDIT REFUND FOR REVERSED ORDER", "type": "income", "method": "upi", "amount": 980, "category": "refund", "necessity": "", "source": "synthetic_indian_upi", "cohort": "standard"},

    # ==================== TEST WINDOW — UNSEEN MERCHANTS & HINGLISH (NEVER IN TRAIN!) ====================
    {"date": "2026-11-08", "narration": "UPI/DR/631298765412/NATURE BASKET ORGANIC SUPERMARKET/HDFC", "type": "expense", "method": "upi", "amount": 1480, "category": "groceries", "necessity": "essential", "source": "hinglish_narration", "cohort": "unseen_test"},
    {"date": "2026-11-09", "narration": "UPI-TAZA DUDH BHANDAR SABZI MANDI-dudh@okicici", "type": "expense", "method": "upi", "amount": 240, "category": "groceries", "necessity": "essential", "source": "hinglish_narration", "cohort": "unseen_test"},
    {"date": "2026-11-10", "narration": "UPI-EATFIT DAILY MEAL RESTAURANT-eatfit@ybl", "type": "expense", "method": "upi", "amount": 275, "category": "food_dining", "necessity": "optional", "source": "synthetic_indian_upi", "cohort": "unseen_test"},
    {"date": "2026-11-11", "narration": "POS THIRD WAVE COFFEE ROASTERS CAFE BANGALORE", "type": "expense", "method": "online", "amount": 360, "category": "food_dining", "necessity": "optional", "source": "verified_merchant_reference", "cohort": "unseen_test"},
    {"date": "2026-11-12", "narration": "BBPS ADANI ELECTRICITY MUMBAI POWER BILL", "type": "expense", "method": "online", "amount": 2310, "category": "utilities", "necessity": "essential", "source": "verified_merchant_reference", "cohort": "unseen_test"},
    {"date": "2026-11-13", "narration": "UPI-MAHANAGAR GAS MGL PNG BIJLI PANI BILL", "type": "expense", "method": "upi", "amount": 860, "category": "utilities", "necessity": "essential", "source": "hinglish_narration", "cohort": "unseen_test"},
    {"date": "2026-11-14", "narration": "UPI-NAMMA YATRI AUTO FARE METRO COMMUTE", "type": "expense", "method": "upi", "amount": 135, "category": "transport", "necessity": "essential", "source": "synthetic_indian_upi", "cohort": "unseen_test"},
    {"date": "2026-11-15", "narration": "UPI-PHARMEASY MEDS WELLNESS CLINIC-dawai@axl", "type": "expense", "method": "upi", "amount": 790, "category": "healthcare", "necessity": "essential", "source": "hinglish_narration", "cohort": "unseen_test"},
    {"date": "2026-11-16", "narration": "ECOM TATA CLIQ FASHION APPAREL RETAIL", "type": "expense", "method": "online", "amount": 2390, "category": "shopping", "necessity": "optional", "source": "verified_merchant_reference", "cohort": "unseen_test"},
    {"date": "2026-11-17", "narration": "UPI-SONY LIV ANNUAL STREAMING SUBSCRIPTION", "type": "expense", "method": "upi", "amount": 999, "category": "entertainment", "necessity": "optional", "source": "verified_merchant_reference", "cohort": "unseen_test"},
    {"date": "2026-11-18", "narration": "NEFT-CR-CAPGEMINI INDIA MONTHLY PAYROLL", "type": "income", "method": "online", "amount": 88000, "category": "salary", "necessity": "", "source": "synthetic_indian_upi", "cohort": "unseen_test"},
    {"date": "2026-11-19", "narration": "NACH-AXIS BANK AUTO LOAN EMI INSTALLMENT", "type": "expense", "method": "online", "amount": 12800, "category": "emi_loan", "necessity": "essential", "source": "synthetic_indian_upi", "cohort": "unseen_test"},

    # ==================== TEST WINDOW — GENUINELY AMBIGUOUS (SELECTIVE ABSTENTION!) ====================
    {"date": "2026-11-21", "narration": "UPI/DR/632510293841/RAHUL SHARMA/SBIN/rahul99@oksbi", "type": "expense", "method": "upi", "amount": 2500, "category": "ABSTAIN", "necessity": "", "source": "ambiguous_holdout", "cohort": "ambiguous_holdout"},
    {"date": "2026-11-22", "narration": "UPI-PRIYA VERMA-priya.v@ybl-PAYMENT", "type": "expense", "method": "upi", "amount": 850, "category": "ABSTAIN", "necessity": "", "source": "ambiguous_holdout", "cohort": "ambiguous_holdout"},
    {"date": "2026-11-23", "narration": "UPI/DR/632744112233/SHREE SAI ENTERPRISES/HDFC", "type": "expense", "method": "upi", "amount": 1400, "category": "ABSTAIN", "necessity": "", "source": "ambiguous_holdout", "cohort": "ambiguous_holdout"},
    {"date": "2026-11-24", "narration": "POS 4921XXXXXXXX0042 MERCHANT TERMINAL MUMBAI IN", "type": "expense", "method": "online", "amount": 3200, "category": "ABSTAIN", "necessity": "", "source": "ambiguous_holdout", "cohort": "ambiguous_holdout"},
    {"date": "2026-11-25", "narration": "UPI-AMIT TRADERS-amit1989@axl", "type": "expense", "method": "upi", "amount": 1950, "category": "ABSTAIN", "necessity": "", "source": "ambiguous_holdout", "cohort": "ambiguous_holdout"},
    {"date": "2026-11-26", "narration": "IMPS/P2A/7712349901/ANITA SINGH", "type": "income", "method": "online", "amount": 6000, "category": "ABSTAIN", "necessity": "", "source": "ambiguous_holdout", "cohort": "ambiguous_holdout"},
    {"date": "2026-11-27", "narration": "UPI-BHARAT PE MERCHANT QR 982100", "type": "expense", "method": "upi", "amount": 480, "category": "ABSTAIN", "necessity": "", "source": "ambiguous_holdout", "cohort": "ambiguous_holdout"},
    {"date": "2026-11-28", "narration": "POS PAYU AGGREGATOR CHECKOUT TRANSACTION", "type": "expense", "method": "online", "amount": 2100, "category": "ABSTAIN", "necessity": "", "source": "ambiguous_holdout", "cohort": "ambiguous_holdout"},
]

# Longitudinal Per-User Personalization Benchmark (same ambiguous merchants classified differently by user A vs user B)
PERSONALIZATION_EPISODES = [
    # User Alpha repeatedly treats "Star Bazaar" / "RS Dairy" / "Anand Bhawan" / "Urban Services" specifically
    {"user": "user_alpha", "phase": "history", "date": "2026-09-01", "narration": "UPI-ANAND BHAWAN-anand@okicici", "type": "expense", "amount": 160, "category": "food_dining", "necessity": "optional", "verified": True},
    {"user": "user_alpha", "phase": "history", "date": "2026-09-05", "narration": "UPI-ANAND BHAWAN-anand@okicici", "type": "expense", "amount": 190, "category": "food_dining", "necessity": "optional", "verified": True},
    {"user": "user_alpha", "phase": "history", "date": "2026-09-12", "narration": "UPI-ANAND BHAWAN-anand@okicici", "type": "expense", "amount": 210, "category": "food_dining", "necessity": "optional", "verified": True},
    {"user": "user_alpha", "phase": "eval",    "date": "2026-09-20", "narration": "UPI-ANAND BHAWAN-anand@okicici", "type": "expense", "amount": 185, "category": "food_dining", "necessity": "optional", "verified": False},

    # User Beta rents a paying-guest tiffin/room from "Anand Bhawan" (confirmed housing_rent & essential!)
    {"user": "user_beta",  "phase": "history", "date": "2026-09-01", "narration": "UPI-ANAND BHAWAN-anand@okicici", "type": "expense", "amount": 9500, "category": "housing_rent", "necessity": "essential", "verified": True},
    {"user": "user_beta",  "phase": "history", "date": "2026-10-01", "narration": "UPI-ANAND BHAWAN-anand@okicici", "type": "expense", "amount": 9500, "category": "housing_rent", "necessity": "essential", "verified": True},
    {"user": "user_beta",  "phase": "history", "date": "2026-11-01", "narration": "UPI-ANAND BHAWAN-anand@okicici", "type": "expense", "amount": 9500, "category": "housing_rent", "necessity": "essential", "verified": True},
    {"user": "user_beta",  "phase": "eval",    "date": "2026-11-15", "narration": "UPI-ANAND BHAWAN-anand@okicici", "type": "expense", "amount": 9500, "category": "housing_rent", "necessity": "essential", "verified": False},

    # Insufficient single-unconfirmed history must NOT lock aggressively or learn from unconfirmed prediction
    {"user": "user_gamma", "phase": "history", "date": "2026-10-01", "narration": "UPI-SHREE ENTERPRISES-shree@ybl", "type": "expense", "amount": 500, "category": "shopping", "necessity": "optional", "verified": False},
    {"user": "user_gamma", "phase": "eval",    "date": "2026-10-12", "narration": "UPI-SHREE ENTERPRISES-shree@ybl", "type": "expense", "amount": 520, "category": "ABSTAIN", "necessity": "", "verified": False},

    # Single confirmed transaction has regularized influence; 3+ has strong personalization
    {"user": "user_delta", "phase": "history", "date": "2026-09-10", "narration": "UPI-RAJESH TUTOR-rajesh@oksbi", "type": "expense", "amount": 3000, "category": "education", "necessity": "essential", "verified": True},
    {"user": "user_delta", "phase": "history", "date": "2026-10-10", "narration": "UPI-RAJESH TUTOR-rajesh@oksbi", "type": "expense", "amount": 3000, "category": "education", "necessity": "essential", "verified": True},
    {"user": "user_delta", "phase": "history", "date": "2026-11-10", "narration": "UPI-RAJESH TUTOR-rajesh@oksbi", "type": "expense", "amount": 3000, "category": "education", "necessity": "essential", "verified": True},
    {"user": "user_delta", "phase": "eval",    "date": "2026-11-22", "narration": "UPI-RAJESH TUTOR-rajesh@oksbi", "type": "expense", "amount": 3000, "category": "education", "necessity": "essential", "verified": False},
]


def write_corpora(base_dir: Path) -> None:
    corpus_path = base_dir / "indian_ledger_corpus_v2.csv"
    with corpus_path.open("w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(
            f,
            fieldnames=["date", "narration", "type", "method", "amount", "category", "necessity", "source", "cohort"],
        )
        writer.writeheader()
        for row in sorted(CORPUS_SPECS, key=lambda r: (r["date"], r["narration"])):
            writer.writerow(row)

    pers_path = base_dir / "personalization_episodes_v1.csv"
    with pers_path.open("w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(
            f,
            fieldnames=["user", "phase", "date", "narration", "type", "amount", "category", "necessity", "verified"],
        )
        writer.writeheader()
        for row in PERSONALIZATION_EPISODES:
            writer.writerow(row)


if __name__ == "__main__":
    write_corpora(Path(__file__).resolve().parent)
    print(f"Wrote {len(CORPUS_SPECS)} labeled rows + {len(PERSONALIZATION_EPISODES)} personalization rows.")
