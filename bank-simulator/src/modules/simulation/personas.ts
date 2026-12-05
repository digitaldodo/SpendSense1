import type { BankingOperationType } from '../transactions/ledger-core.js';

export type PersonaType =
  | 'COLLEGE_STUDENT'
  | 'SALARIED_PROFESSIONAL'
  | 'FREELANCER'
  | 'MIDDLE_CLASS_HOUSEHOLD'
  | 'HIGH_INCOME_PROFESSIONAL'
  | 'FINANCIALLY_STRESSED_BORROWER';

export type TransactionFrequency = 'LOW' | 'STANDARD' | 'HIGH';

export type ClassificationHint =
  | 'CONSUMPTION_EXPENSE'
  | 'INCOME_INFLOW'
  | 'ATM_CASH_WITHDRAWAL'
  | 'INTERNAL_TRANSFER'
  | 'INVESTMENT_MOVEMENT'
  | 'P2P_TRANSFER'
  | 'REVERSAL_OR_REFUND'
  | 'BANK_FEE_OR_INTEREST';

export interface RecurringCommitmentTemplate {
  readonly code: string;
  readonly instructionType: 'STANDING_ORDER' | 'SIP_MANDATE' | 'UTILITY_AUTOPAY' | 'SALARY_DISBURSEMENT';
  readonly operationType: Exclude<BankingOperationType, 'OPENING_FUNDING'> | 'INTERNAL_TRANSFER';
  readonly cadence: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'QUARTERLY';
  readonly dayOfMonth: number; // 1..28
  readonly amountPaise: bigint;
  readonly narration: string;
  readonly counterpartyName: string;
  readonly counterpartyType: 'MERCHANT' | 'EMPLOYER' | 'UTILITY' | 'INDIVIDUAL' | 'BANK_SYSTEM' | 'SELF_INTERNAL';
  readonly classificationHint: ClassificationHint;
}

export interface PersonaProfileSpec {
  readonly personaType: PersonaType;
  readonly label: string;
  readonly syntheticFullName: string;
  readonly emailLocalPrefix: string;
  readonly mobileMasked: string;
  readonly primaryProductType: 'SAVINGS' | 'CURRENT';
  readonly defaultOpeningBalancePaise: bigint;
  readonly secondaryAccountOpeningPaise: bigint | null;
  readonly monthlyIncomePaise: bigint;
  readonly incomeDayOfMonth: number;
  readonly irregularIncome: boolean;
  readonly savingsRateLabel: string;
  readonly dailyUpiMerchantProbability: number;
  readonly minDailySpendPaise: bigint;
  readonly maxDailySpendPaise: bigint;
  readonly p2pProbability: number;
  readonly atmProbability: number;
  readonly commitments: readonly RecurringCommitmentTemplate[];
}

export const FREQUENCY_MULTIPLIER: Record<TransactionFrequency, number> = {
  LOW: 0.6,
  STANDARD: 1.0,
  HIGH: 1.6,
};

export const PERSONA_PROFILES: Record<PersonaType, PersonaProfileSpec> = {
  COLLEGE_STUDENT: {
    personaType: 'COLLEGE_STUDENT',
    label: 'College Student',
    syntheticFullName: 'Rohan Verma',
    emailLocalPrefix: 'rohan.student',
    mobileMasked: 'XXXXXX1101',
    primaryProductType: 'SAVINGS',
    defaultOpeningBalancePaise: 850000n, // ₹8,500
    secondaryAccountOpeningPaise: null,
    monthlyIncomePaise: 1500000n, // ₹15,000 allowance/stipend
    incomeDayOfMonth: 2,
    irregularIncome: false,
    savingsRateLabel: 'Low (~5% SIP)',
    dailyUpiMerchantProbability: 0.62,
    minDailySpendPaise: 4000n, // ₹40
    maxDailySpendPaise: 45000n, // ₹450
    p2pProbability: 0.25,
    atmProbability: 0.08,
    commitments: [
      {
        code: 'ALLOWANCE',
        instructionType: 'SALARY_DISBURSEMENT',
        operationType: 'UPI_CREDIT',
        cadence: 'MONTHLY',
        dayOfMonth: 2,
        amountPaise: 1500000n,
        narration: 'UPI/CR/FAMILY_ALLOWANCE/VERMA@oksbi',
        counterpartyName: 'Family Allowance Transfer',
        counterpartyType: 'INDIVIDUAL',
        classificationHint: 'INCOME_INFLOW',
      },
      {
        code: 'HOSTEL_MESS',
        instructionType: 'STANDING_ORDER',
        operationType: 'UPI_DEBIT',
        cadence: 'MONTHLY',
        dayOfMonth: 4,
        amountPaise: 550000n,
        narration: 'UPI/DR/CAMPUS_HOSTEL_MESS@okaxis',
        counterpartyName: 'Campus Hostel & Mess',
        counterpartyType: 'MERCHANT',
        classificationHint: 'CONSUMPTION_EXPENSE',
      },
      {
        code: 'MOBILE_RECHARGE',
        instructionType: 'UTILITY_AUTOPAY',
        operationType: 'UPI_DEBIT',
        cadence: 'MONTHLY',
        dayOfMonth: 10,
        amountPaise: 29900n,
        narration: 'UPI/DR/JIO_PREPAID_RECHARGE@ybl',
        counterpartyName: 'Jio Prepaid Services',
        counterpartyType: 'UTILITY',
        classificationHint: 'CONSUMPTION_EXPENSE',
      },
      {
        code: 'STUDENT_OTT',
        instructionType: 'UTILITY_AUTOPAY',
        operationType: 'MERCHANT_PURCHASE',
        cadence: 'MONTHLY',
        dayOfMonth: 14,
        amountPaise: 11900n,
        narration: 'AUTOPAY/SPOTIFY INDIA STUDENT',
        counterpartyName: 'Spotify India',
        counterpartyType: 'MERCHANT',
        classificationHint: 'CONSUMPTION_EXPENSE',
      },
      {
        code: 'MICRO_SIP',
        instructionType: 'SIP_MANDATE',
        operationType: 'NEFT_TRANSFER',
        cadence: 'MONTHLY',
        dayOfMonth: 15,
        amountPaise: 50000n,
        narration: 'NACH/GROWW_NIFTY50_INDEX_SIP',
        counterpartyName: 'Groww Mutual Fund SIP',
        counterpartyType: 'BANK_SYSTEM',
        classificationHint: 'INVESTMENT_MOVEMENT',
      },
    ],
  },

  SALARIED_PROFESSIONAL: {
    personaType: 'SALARIED_PROFESSIONAL',
    label: 'Salaried Professional',
    syntheticFullName: 'Priya Nair',
    emailLocalPrefix: 'priya.salaried',
    mobileMasked: 'XXXXXX2202',
    primaryProductType: 'SAVINGS',
    defaultOpeningBalancePaise: 6500000n, // ₹65,000
    secondaryAccountOpeningPaise: 1500000n, // ₹15,000
    monthlyIncomePaise: 7500000n, // ₹75,000 salary
    incomeDayOfMonth: 1,
    irregularIncome: false,
    savingsRateLabel: 'Disciplined (~20% SIP + internal sweep)',
    dailyUpiMerchantProbability: 0.55,
    minDailySpendPaise: 12000n, // ₹120
    maxDailySpendPaise: 140000n, // ₹1,400
    p2pProbability: 0.14,
    atmProbability: 0.06,
    commitments: [
      {
        code: 'SALARY',
        instructionType: 'SALARY_DISBURSEMENT',
        operationType: 'SALARY_CREDIT',
        cadence: 'MONTHLY',
        dayOfMonth: 1,
        amountPaise: 7500000n,
        narration: 'NEFT/ACME_TECH_INDIA_PAYROLL/SAL',
        counterpartyName: 'Acme Tech India Pvt Ltd',
        counterpartyType: 'EMPLOYER',
        classificationHint: 'INCOME_INFLOW',
      },
      {
        code: 'RENT',
        instructionType: 'STANDING_ORDER',
        operationType: 'NEFT_TRANSFER',
        cadence: 'MONTHLY',
        dayOfMonth: 3,
        amountPaise: 1800000n,
        narration: 'NEFT/DR/HOUSE_RENT_BENGALURU',
        counterpartyName: 'Ramesh Rao (Landlord)',
        counterpartyType: 'INDIVIDUAL',
        classificationHint: 'CONSUMPTION_EXPENSE',
      },
      {
        code: 'ELECTRICITY',
        instructionType: 'UTILITY_AUTOPAY',
        operationType: 'UPI_DEBIT',
        cadence: 'MONTHLY',
        dayOfMonth: 6,
        amountPaise: 165000n,
        narration: 'BBPS/BESCOM_ELECTRICITY_BILL@okhdfcbank',
        counterpartyName: 'BESCOM Electricity',
        counterpartyType: 'UTILITY',
        classificationHint: 'CONSUMPTION_EXPENSE',
      },
      {
        code: 'SIP_EQUITY',
        instructionType: 'SIP_MANDATE',
        operationType: 'NEFT_TRANSFER',
        cadence: 'MONTHLY',
        dayOfMonth: 8,
        amountPaise: 1200000n,
        narration: 'NACH/ZERODHA_COIN_MUTUAL_FUND_SIP',
        counterpartyName: 'Zerodha Coin AMC Clearing',
        counterpartyType: 'BANK_SYSTEM',
        classificationHint: 'INVESTMENT_MOVEMENT',
      },
      {
        code: 'TERM_INSURANCE',
        instructionType: 'UTILITY_AUTOPAY',
        operationType: 'IMPS_TRANSFER',
        cadence: 'MONTHLY',
        dayOfMonth: 12,
        amountPaise: 245000n,
        narration: 'AUTOPAY/HDFC_LIFE_TERM_PREMIUM',
        counterpartyName: 'HDFC Life Insurance',
        counterpartyType: 'UTILITY',
        classificationHint: 'CONSUMPTION_EXPENSE',
      },
      {
        code: 'BROADBAND',
        instructionType: 'UTILITY_AUTOPAY',
        operationType: 'UPI_DEBIT',
        cadence: 'MONTHLY',
        dayOfMonth: 18,
        amountPaise: 99900n,
        narration: 'UPI/DR/ACT_FIBERNET_BILL@ybl',
        counterpartyName: 'ACT Fibernet',
        counterpartyType: 'UTILITY',
        classificationHint: 'CONSUMPTION_EXPENSE',
      },
    ],
  },

  FREELANCER: {
    personaType: 'FREELANCER',
    label: 'Freelancer',
    syntheticFullName: 'Kabir Malhotra',
    emailLocalPrefix: 'kabir.freelance',
    mobileMasked: 'XXXXXX3303',
    primaryProductType: 'CURRENT',
    defaultOpeningBalancePaise: 9000000n, // ₹90,000
    secondaryAccountOpeningPaise: 3000000n, // ₹30,000 personal savings
    monthlyIncomePaise: 8500000n,
    incomeDayOfMonth: 11,
    irregularIncome: true,
    savingsRateLabel: 'Variable reserve transfers',
    dailyUpiMerchantProbability: 0.45,
    minDailySpendPaise: 18000n,
    maxDailySpendPaise: 190000n,
    p2pProbability: 0.12,
    atmProbability: 0.05,
    commitments: [
      {
        code: 'CLOUD_SAAS',
        instructionType: 'UTILITY_AUTOPAY',
        operationType: 'MERCHANT_PURCHASE',
        cadence: 'MONTHLY',
        dayOfMonth: 5,
        amountPaise: 420000n,
        narration: 'POS/DIGITALOCEAN_AND_WORKSPACE_SAAS',
        counterpartyName: 'Cloud Tools India',
        counterpartyType: 'MERCHANT',
        classificationHint: 'CONSUMPTION_EXPENSE',
      },
      {
        code: 'COWORKING_DESK',
        instructionType: 'STANDING_ORDER',
        operationType: 'NEFT_TRANSFER',
        cadence: 'MONTHLY',
        dayOfMonth: 7,
        amountPaise: 1100000n,
        narration: 'NEFT/INDIE_COWORK_STUDIO_RENT',
        counterpartyName: 'Indie Cowork Studio',
        counterpartyType: 'MERCHANT',
        classificationHint: 'CONSUMPTION_EXPENSE',
      },
      {
        code: 'SAVINGS_SWEEP',
        instructionType: 'STANDING_ORDER',
        operationType: 'INTERNAL_TRANSFER',
        cadence: 'MONTHLY',
        dayOfMonth: 20,
        amountPaise: 1500000n,
        narration: 'INTERNAL SWEEP TO SAVINGS RESERVE',
        counterpartyName: 'Self Savings Account',
        counterpartyType: 'SELF_INTERNAL',
        classificationHint: 'INTERNAL_TRANSFER',
      },
    ],
  },

  MIDDLE_CLASS_HOUSEHOLD: {
    personaType: 'MIDDLE_CLASS_HOUSEHOLD',
    label: 'Middle-Class Household',
    syntheticFullName: 'Meera Sharma',
    emailLocalPrefix: 'meera.household',
    mobileMasked: 'XXXXXX4404',
    primaryProductType: 'SAVINGS',
    defaultOpeningBalancePaise: 12000000n, // ₹1,20,000
    secondaryAccountOpeningPaise: 2500000n,
    monthlyIncomePaise: 9500000n, // ₹95,000
    incomeDayOfMonth: 1,
    irregularIncome: false,
    savingsRateLabel: 'Balanced (~18% SIP + insurance)',
    dailyUpiMerchantProbability: 0.65,
    minDailySpendPaise: 15000n,
    maxDailySpendPaise: 220000n,
    p2pProbability: 0.10,
    atmProbability: 0.10,
    commitments: [
      {
        code: 'HOUSEHOLD_SALARY',
        instructionType: 'SALARY_DISBURSEMENT',
        operationType: 'SALARY_CREDIT',
        cadence: 'MONTHLY',
        dayOfMonth: 1,
        amountPaise: 9500000n,
        narration: 'NEFT/BHARAT_MANUFACTURING_SALARY',
        counterpartyName: 'Bharat Manufacturing Ltd',
        counterpartyType: 'EMPLOYER',
        classificationHint: 'INCOME_INFLOW',
      },
      {
        code: 'HOUSING_EMI',
        instructionType: 'STANDING_ORDER',
        operationType: 'NEFT_TRANSFER',
        cadence: 'MONTHLY',
        dayOfMonth: 5,
        amountPaise: 2450000n,
        narration: 'NACH/SBI_HOME_LOAN_EMI_REPAYMENT',
        counterpartyName: 'Synthetic Home Loan Servicer',
        counterpartyType: 'BANK_SYSTEM',
        classificationHint: 'CONSUMPTION_EXPENSE',
      },
      {
        code: 'HOUSEHOLD_UTILITIES',
        instructionType: 'UTILITY_AUTOPAY',
        operationType: 'UPI_DEBIT',
        cadence: 'MONTHLY',
        dayOfMonth: 9,
        amountPaise: 325000n,
        narration: 'BBPS/ELECTRICITY_PNG_GAS_WATER@oksbi',
        counterpartyName: 'Municipal Utility Board',
        counterpartyType: 'UTILITY',
        classificationHint: 'CONSUMPTION_EXPENSE',
      },
      {
        code: 'FAMILY_SIP',
        instructionType: 'SIP_MANDATE',
        operationType: 'NEFT_TRANSFER',
        cadence: 'MONTHLY',
        dayOfMonth: 12,
        amountPaise: 1500000n,
        narration: 'NACH/SBI_BLUECHIP_HOUSEHOLD_SIP',
        counterpartyName: 'SBI Mutual Fund SIP',
        counterpartyType: 'BANK_SYSTEM',
        classificationHint: 'INVESTMENT_MOVEMENT',
      },
      {
        code: 'HEALTH_INSURANCE',
        instructionType: 'UTILITY_AUTOPAY',
        operationType: 'IMPS_TRANSFER',
        cadence: 'MONTHLY',
        dayOfMonth: 16,
        amountPaise: 310000n,
        narration: 'AUTOPAY/HDFC_ERGO_FAMILY_FLOATER',
        counterpartyName: 'HDFC ERGO Health',
        counterpartyType: 'UTILITY',
        classificationHint: 'CONSUMPTION_EXPENSE',
      },
    ],
  },

  HIGH_INCOME_PROFESSIONAL: {
    personaType: 'HIGH_INCOME_PROFESSIONAL',
    label: 'High-Income Professional',
    syntheticFullName: 'Vikramaditya Rao',
    emailLocalPrefix: 'vikram.exec',
    mobileMasked: 'XXXXXX5505',
    primaryProductType: 'SAVINGS',
    defaultOpeningBalancePaise: 45000000n, // ₹4,50,000
    secondaryAccountOpeningPaise: 10000000n, // ₹1,00,000
    monthlyIncomePaise: 28000000n, // ₹2,80,000
    incomeDayOfMonth: 1,
    irregularIncome: false,
    savingsRateLabel: 'High (~32% SIP + wealth sweep)',
    dailyUpiMerchantProbability: 0.60,
    minDailySpendPaise: 45000n,
    maxDailySpendPaise: 650000n,
    p2pProbability: 0.12,
    atmProbability: 0.04,
    commitments: [
      {
        code: 'EXEC_SALARY',
        instructionType: 'SALARY_DISBURSEMENT',
        operationType: 'SALARY_CREDIT',
        cadence: 'MONTHLY',
        dayOfMonth: 1,
        amountPaise: 28000000n,
        narration: 'NEFT/MERIDIAN_ADVISORY_EXEC_PAYROLL',
        counterpartyName: 'Meridian Advisory Partners',
        counterpartyType: 'EMPLOYER',
        classificationHint: 'INCOME_INFLOW',
      },
      {
        code: 'APARTMENT_LEASE',
        instructionType: 'STANDING_ORDER',
        operationType: 'NEFT_TRANSFER',
        cadence: 'MONTHLY',
        dayOfMonth: 3,
        amountPaise: 5500000n,
        narration: 'NEFT/MUMBAI_LEASE_MAINTENANCE',
        counterpartyName: 'South Ridge Realty Trust',
        counterpartyType: 'INDIVIDUAL',
        classificationHint: 'CONSUMPTION_EXPENSE',
      },
      {
        code: 'WEALTH_SIP',
        instructionType: 'SIP_MANDATE',
        operationType: 'NEFT_TRANSFER',
        cadence: 'MONTHLY',
        dayOfMonth: 7,
        amountPaise: 6000000n,
        narration: 'NACH/PPFAS_FLEXICAP_SIP_DEBIT',
        counterpartyName: 'PPFAS Asset Management',
        counterpartyType: 'BANK_SYSTEM',
        classificationHint: 'INVESTMENT_MOVEMENT',
      },
      {
        code: 'CARD_BILL_SETTLEMENT',
        instructionType: 'UTILITY_AUTOPAY',
        operationType: 'NEFT_TRANSFER',
        cadence: 'MONTHLY',
        dayOfMonth: 18,
        amountPaise: 2850000n,
        narration: 'NEFT/CREDIT_CARD_BILL_PAYMENT',
        counterpartyName: 'External Card Biller Pool',
        counterpartyType: 'BANK_SYSTEM',
        classificationHint: 'CONSUMPTION_EXPENSE',
      },
      {
        code: 'TREASURY_SWEEP',
        instructionType: 'STANDING_ORDER',
        operationType: 'INTERNAL_TRANSFER',
        cadence: 'MONTHLY',
        dayOfMonth: 22,
        amountPaise: 3000000n,
        narration: 'INTERNAL SWEEP TO SECONDARY ACCOUNT',
        counterpartyName: 'Secondary Executive Account',
        counterpartyType: 'SELF_INTERNAL',
        classificationHint: 'INTERNAL_TRANSFER',
      },
    ],
  },

  FINANCIALLY_STRESSED_BORROWER: {
    personaType: 'FINANCIALLY_STRESSED_BORROWER',
    label: 'Financially Stressed Borrower',
    syntheticFullName: 'Suresh Kulkarni',
    emailLocalPrefix: 'suresh.borrower',
    mobileMasked: 'XXXXXX6606',
    primaryProductType: 'SAVINGS',
    defaultOpeningBalancePaise: 650000n, // ₹6,500 thin buffer
    secondaryAccountOpeningPaise: null,
    monthlyIncomePaise: 3400000n, // ₹34,000
    incomeDayOfMonth: 1,
    irregularIncome: false,
    savingsRateLabel: 'Stressed (high debt service burden)',
    dailyUpiMerchantProbability: 0.42,
    minDailySpendPaise: 6000n,
    maxDailySpendPaise: 55000n,
    p2pProbability: 0.16,
    atmProbability: 0.12,
    commitments: [
      {
        code: 'MODEST_SALARY',
        instructionType: 'SALARY_DISBURSEMENT',
        operationType: 'SALARY_CREDIT',
        cadence: 'MONTHLY',
        dayOfMonth: 1,
        amountPaise: 3400000n,
        narration: 'NEFT/KALYAN_LOGISTICS_PAYROLL',
        counterpartyName: 'Kalyan Logistics Ltd',
        counterpartyType: 'EMPLOYER',
        classificationHint: 'INCOME_INFLOW',
      },
      {
        code: 'EMI_HOME',
        instructionType: 'STANDING_ORDER',
        operationType: 'NEFT_TRANSFER',
        cadence: 'MONTHLY',
        dayOfMonth: 3,
        amountPaise: 1150000n,
        narration: 'NACH/AFFORDABLE_HOUSING_EMI_1',
        counterpartyName: 'Aavas Finance Servicer',
        counterpartyType: 'BANK_SYSTEM',
        classificationHint: 'CONSUMPTION_EXPENSE',
      },
      {
        code: 'EMI_TWO_WHEELER',
        instructionType: 'STANDING_ORDER',
        operationType: 'NEFT_TRANSFER',
        cadence: 'MONTHLY',
        dayOfMonth: 6,
        amountPaise: 420000n,
        narration: 'NACH/TWO_WHEELER_LOAN_EMI_2',
        counterpartyName: 'Bajaj Auto Finance',
        counterpartyType: 'BANK_SYSTEM',
        classificationHint: 'CONSUMPTION_EXPENSE',
      },
      {
        code: 'EMI_PERSONAL',
        instructionType: 'STANDING_ORDER',
        operationType: 'NEFT_TRANSFER',
        cadence: 'MONTHLY',
        dayOfMonth: 10,
        amountPaise: 550000n,
        narration: 'NACH/PERSONAL_LOAN_EMI_3',
        counterpartyName: 'Metro NBFC Finserv',
        counterpartyType: 'BANK_SYSTEM',
        classificationHint: 'CONSUMPTION_EXPENSE',
      },
      {
        code: 'RENT_SHARED',
        instructionType: 'STANDING_ORDER',
        operationType: 'UPI_DEBIT',
        cadence: 'MONTHLY',
        dayOfMonth: 12,
        amountPaise: 700000n,
        narration: 'UPI/DR/SHARED_ROOM_RENT@ybl',
        counterpartyName: 'Patel Room Rentals',
        counterpartyType: 'INDIVIDUAL',
        classificationHint: 'CONSUMPTION_EXPENSE',
      },
    ],
  },
};
