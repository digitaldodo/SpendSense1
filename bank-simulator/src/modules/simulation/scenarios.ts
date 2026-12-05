import type { BankingOperationType } from '../transactions/ledger-core.js';
import type { ClassificationHint, PersonaType, TransactionFrequency } from './personas.js';

export type ScenarioName =
  | 'normal_monthly_salary_and_expenses'
  | 'emergency_medical_expense'
  | 'loss_of_income'
  | 'delayed_salary'
  | 'high_discretionary_spending'
  | 'multiple_recurring_emi_commitments'
  | 'large_planned_purchase'
  | 'refund_and_reversal'
  | 'internal_transfer'
  | 'insufficient_balance'
  | 'multiple_accounts'
  | 'three_months_history'
  | 'twelve_months_history';

export interface ScenarioSpec {
  readonly name: ScenarioName;
  readonly description: string;
  readonly defaultPersona: PersonaType;
  readonly defaultDays: number;
  readonly defaultFrequency: TransactionFrequency;
  readonly requiresSecondaryAccount: boolean;
  readonly overrideOpeningBalancePaise?: bigint;
  readonly salaryDelayDays?: number;
  readonly suspendSalaryAfterDays?: number;
}

export const SCENARIO_CATALOG: Record<ScenarioName, ScenarioSpec> = {
  normal_monthly_salary_and_expenses: {
    name: 'normal_monthly_salary_and_expenses',
    description: 'Standard Indian salaried cashflow: monthly payroll, rent, utilities, SIP, insurance, and daily UPI spending.',
    defaultPersona: 'SALARIED_PROFESSIONAL',
    defaultDays: 31,
    defaultFrequency: 'STANDARD',
    requiresSecondaryAccount: false,
  },
  emergency_medical_expense: {
    name: 'emergency_medical_expense',
    description: 'Baseline household/salaried cashflow disrupted by a sudden ₹42,500 hospital emergency debit.',
    defaultPersona: 'SALARIED_PROFESSIONAL',
    defaultDays: 31,
    defaultFrequency: 'STANDARD',
    requiresSecondaryAccount: false,
  },
  loss_of_income: {
    name: 'loss_of_income',
    description: 'Month-1 salary arrives, after which payroll stops while recurring obligations continue drawing down savings.',
    defaultPersona: 'SALARIED_PROFESSIONAL',
    defaultDays: 62,
    defaultFrequency: 'LOW',
    requiresSecondaryAccount: false,
    suspendSalaryAfterDays: 20,
  },
  delayed_salary: {
    name: 'delayed_salary',
    description: 'Salary delayed by 8 days while rent/EMI/utility mandates still execute on days 3-6, testing liquidity squeeze.',
    defaultPersona: 'SALARIED_PROFESSIONAL',
    defaultDays: 31,
    defaultFrequency: 'STANDARD',
    requiresSecondaryAccount: false,
    overrideOpeningBalancePaise: 2100000n, // ₹21,000 before ₹18,000 rent + utilities
    salaryDelayDays: 8,
  },
  high_discretionary_spending: {
    name: 'high_discretionary_spending',
    description: 'Elevated dining, travel, e-commerce, and OTT discretionary spend with high transaction frequency.',
    defaultPersona: 'HIGH_INCOME_PROFESSIONAL',
    defaultDays: 31,
    defaultFrequency: 'HIGH',
    requiresSecondaryAccount: false,
  },
  multiple_recurring_emi_commitments: {
    name: 'multiple_recurring_emi_commitments',
    description: 'Stressed borrower managing three staggered monthly EMI obligations alongside rent and thin reserves.',
    defaultPersona: 'FINANCIALLY_STRESSED_BORROWER',
    defaultDays: 31,
    defaultFrequency: 'STANDARD',
    requiresSecondaryAccount: false,
  },
  large_planned_purchase: {
    name: 'large_planned_purchase',
    description: 'Accumulates salary then executes a planned ₹54,990 high-ticket merchant appliance/laptop purchase.',
    defaultPersona: 'SALARIED_PROFESSIONAL',
    defaultDays: 35,
    defaultFrequency: 'STANDARD',
    requiresSecondaryAccount: false,
  },
  refund_and_reversal: {
    name: 'refund_and_reversal',
    description: 'Exercises merchant purchase followed by partial refund credit and a full compensating reversal entry.',
    defaultPersona: 'SALARIED_PROFESSIONAL',
    defaultDays: 20,
    defaultFrequency: 'STANDARD',
    requiresSecondaryAccount: false,
  },
  internal_transfer: {
    name: 'internal_transfer',
    description: 'Multi-account customer executing atomic Savings <-> Current internal transfers without expense double-counting.',
    defaultPersona: 'SALARIED_PROFESSIONAL',
    defaultDays: 31,
    defaultFrequency: 'STANDARD',
    requiresSecondaryAccount: true,
  },
  insufficient_balance: {
    name: 'insufficient_balance',
    description: 'Low-balance account attempting an oversized debit that fails safely (booked balance preserved) prior to credit recovery.',
    defaultPersona: 'FINANCIALLY_STRESSED_BORROWER',
    defaultDays: 20,
    defaultFrequency: 'LOW',
    requiresSecondaryAccount: false,
    overrideOpeningBalancePaise: 120000n, // ₹1,200
    salaryDelayDays: 5,
  },
  multiple_accounts: {
    name: 'multiple_accounts',
    description: 'Primary Savings + Secondary Current account receiving independent credits, sweeps, and daily activity.',
    defaultPersona: 'FREELANCER',
    defaultDays: 31,
    defaultFrequency: 'STANDARD',
    requiresSecondaryAccount: true,
  },
  three_months_history: {
    name: 'three_months_history',
    description: '90 days of deterministic multi-cycle Indian banking activity including quarterly interest and reconciled statements.',
    defaultPersona: 'SALARIED_PROFESSIONAL',
    defaultDays: 90,
    defaultFrequency: 'STANDARD',
    requiresSecondaryAccount: true,
  },
  twelve_months_history: {
    name: 'twelve_months_history',
    description: '365 days (12 months) of complete synthetic banking history across salaries, utilities, SIPs, fees, refunds, and quarterly interest.',
    defaultPersona: 'MIDDLE_CLASS_HOUSEHOLD',
    defaultDays: 365,
    defaultFrequency: 'STANDARD',
    requiresSecondaryAccount: true,
  },
};

export interface IndianMerchantTemplate {
  readonly category: string;
  readonly operationType: Exclude<BankingOperationType, 'OPENING_FUNDING'>;
  readonly classificationHint: ClassificationHint;
  readonly counterpartyName: string;
  readonly vpaHandle: string | null;
  readonly narrations: readonly string[];
  readonly minPaise: bigint;
  readonly maxPaise: bigint;
}

export const INDIAN_REALISTIC_MERCHANTS: readonly IndianMerchantTemplate[] = [
  {
    category: 'FOOD_DELIVERY',
    operationType: 'UPI_DEBIT',
    classificationHint: 'CONSUMPTION_EXPENSE',
    counterpartyName: 'Swiggy India',
    vpaHandle: 'swiggy@axisbank',
    narrations: ['UPI/DR/SWIGGY_ORDER@axisbank', 'UPI/DR/SWIGGY_INSTAMART@axisbank'],
    minPaise: 14900n,
    maxPaise: 85000n,
  },
  {
    category: 'FOOD_DELIVERY',
    operationType: 'UPI_DEBIT',
    classificationHint: 'CONSUMPTION_EXPENSE',
    counterpartyName: 'Zomato Media',
    vpaHandle: 'zomato@hdfcbank',
    narrations: ['UPI/DR/ZOMATO_FOOD@hdfcbank', 'UPI/DR/BLINKIT_DELIVERY@hdfcbank'],
    minPaise: 16500n,
    maxPaise: 92000n,
  },
  {
    category: 'GROCERY',
    operationType: 'UPI_DEBIT',
    classificationHint: 'CONSUMPTION_EXPENSE',
    counterpartyName: 'DMart Avenue Supermarts',
    vpaHandle: 'dmart@okicici',
    narrations: ['UPI/DR/DMART_RETAIL@okicici', 'POS/BIGBASKET_GROCERIES'],
    minPaise: 25000n,
    maxPaise: 240000n,
  },
  {
    category: 'TRANSPORT',
    operationType: 'UPI_DEBIT',
    classificationHint: 'CONSUMPTION_EXPENSE',
    counterpartyName: 'Uber India Systems',
    vpaHandle: 'uber@paytm',
    narrations: ['UPI/DR/UBER_INDIA_TRIP@paytm', 'UPI/DR/BMRCL_METRO_CARD@oksbi', 'POS/IRCTC_RAIL_TICKET'],
    minPaise: 4500n,
    maxPaise: 120000n,
  },
  {
    category: 'UPI_MERCHANT',
    operationType: 'MERCHANT_PURCHASE',
    classificationHint: 'CONSUMPTION_EXPENSE',
    counterpartyName: 'Amazon Pay India',
    vpaHandle: 'amazonpay@apl',
    narrations: ['ECOM/AMAZON_IN_RETAIL', 'UPI/DR/FLIPKART_INTERNET@axl', 'UPI/DR/LOCAL_KIRANA@okaxis'],
    minPaise: 9900n,
    maxPaise: 320000n,
  },
  {
    category: 'SUBSCRIPTION',
    operationType: 'MERCHANT_PURCHASE',
    classificationHint: 'CONSUMPTION_EXPENSE',
    counterpartyName: 'Netflix Entertainment India',
    vpaHandle: null,
    narrations: ['AUTOPAY/NETFLIX_INDIA_STREAMING', 'AUTOPAY/YOUTUBE_PREMIUM_IN'],
    minPaise: 14900n,
    maxPaise: 64900n,
  },
];

export const INDIAN_P2P_HANDLES = [
  { name: 'Amitabh Roy', vpa: 'amitroy91@oksbi' },
  { name: 'Sneha Deshmukh', vpa: 'snehadeshmukh@ybl' },
  { name: 'Karan Mehta', vpa: 'karan.mehta@okicici' },
  { name: 'Ananya Joshi', vpa: 'ananya.j@axl' },
] as const;
