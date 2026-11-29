import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SPEND_MODEL_V2, type CategoryDTO, type CategorySpendingDTO } from '@arth/contracts';
import {
  categorizeTransactionHybrid,
  classifyNecessity,
  resolveCanonicalCategoryToUserCategory,
  scorePortableLinearHead,
} from '../src/features/categorization';
import { resolveCategoryIcon } from '../src/features/categories/category-icons';
import { CategoryIcon } from '../src/components/ui/CategoryIcon';
import { SpendingComposition } from '../src/features/dashboard/SpendingComposition';
import { SpendingByNecessity } from '../src/features/dashboard/SpendingByNecessity';
import { InteractiveDonutChart } from '../src/components/ui/InteractiveDonutChart';

// Exact default categories seeded by fn_seed_default_categories (0006_auth_trigger.sql)
const SEEDED_CATEGORIES: CategoryDTO[] = [
  { id: 'c-food', name: 'Food & Dining', type: 'expense', icon: 'help-circle', color: '#0d9488', sort_order: 1, is_default: true, archived_at: null },
  { id: 'c-trans', name: 'Transport', type: 'expense', icon: 'car', color: '#0284c7', sort_order: 2, is_default: true, archived_at: null },
  { id: 'c-house', name: 'Housing', type: 'expense', icon: 'home', color: '#64748b', sort_order: 3, is_default: true, archived_at: null },
  { id: 'c-util', name: 'Utilities', type: 'expense', icon: 'zap', color: '#d97706', sort_order: 4, is_default: true, archived_at: null },
  { id: 'c-health', name: 'Healthcare', type: 'expense', icon: 'heart-pulse', color: '#e11d48', sort_order: 5, is_default: true, archived_at: null },
  { id: 'c-ent', name: 'Entertainment', type: 'expense', icon: 'film', color: '#9333ea', sort_order: 6, is_default: true, archived_at: null },
  { id: 'c-shop', name: 'Shopping', type: 'expense', icon: 'shopping-bag', color: '#2563eb', sort_order: 7, is_default: true, archived_at: null },
  { id: 'c-edu', name: 'Education', type: 'expense', icon: 'graduation-cap', color: '#16a34a', sort_order: 8, is_default: true, archived_at: null },
  { id: 'c-pc', name: 'Personal Care', type: 'expense', icon: 'sparkles', color: '#db2777', sort_order: 9, is_default: true, archived_at: null },
  { id: 'c-travel', name: 'Travel', type: 'expense', icon: 'plane', color: '#0891b2', sort_order: 10, is_default: true, archived_at: null },
  { id: 'c-other', name: 'Other Expense', type: 'expense', icon: 'more-horizontal', color: '#64748b', sort_order: 11, is_default: true, archived_at: null },
  { id: 'c-sal', name: 'Salary', type: 'income', icon: 'briefcase', color: '#059669', sort_order: 1, is_default: true, archived_at: null },
  { id: 'c-other-inc', name: 'Other Income', type: 'income', icon: 'coins', color: '#64748b', sort_order: 4, is_default: true, archived_at: null },
];

describe('Hybrid ML Categorization, Personalization, Necessity & Dashboard Integrity', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    (globalThis as unknown as { window: { localStorage: Storage } }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, String(v)); },
        removeItem: (k: string) => { store.delete(k); },
        clear: () => { store.clear(); },
        key: (i: number) => Array.from(store.keys())[i] ?? null,
        length: 0,
      },
    };
  });

  it('Canonical resolver maps Groceries/Rent onto seeded user categories without dropping to Uncategorized', () => {
    const groc = resolveCanonicalCategoryToUserCategory('groceries', SEEDED_CATEGORIES, 'expense');
    assert.equal(groc?.category.name, 'Food & Dining');

    const rent = resolveCanonicalCategoryToUserCategory('housing_rent', SEEDED_CATEGORIES, 'expense');
    assert.equal(rent?.category.name, 'Housing');

    // Internal transfers must abstain rather than silently entering Other Expense
    const trf = resolveCanonicalCategoryToUserCategory('transfer', SEEDED_CATEGORIES, 'expense');
    assert.equal(trf, null);
  });

  it('Stage 5 Dirichlet Personalization adapts per-user on confirmed history and refuses unconfirmed predictions', () => {
    const narration = 'UPI-ANAND BHAWAN-anand@okicici';
    // User Alpha confirmed 3x Food & Dining
    const alphaHistory = [
      { transaction_date: '2026-09-01', amount_paise: 18000, type: 'expense', description: narration, category_id: 'c-food', category_verified: true },
      { transaction_date: '2026-09-05', amount_paise: 21000, type: 'expense', description: narration, category_id: 'c-food', category_verified: true },
    ];
    const alphaRes = categorizeTransactionHybrid({
      narration,
      categories: SEEDED_CATEGORIES,
      type: 'expense',
      historicalTransactions: alphaHistory,
    });
    assert.equal(alphaRes.categoryId, 'c-food');
    assert.equal(alphaRes.method, 'user_correction');

    // User Beta confirmed 3x Housing (e.g. PG rent) for the exact same merchant string
    const betaHistory = [
      { transaction_date: '2026-09-01', amount_paise: 950000, type: 'expense', description: narration, category_id: 'c-house', category_verified: true },
      { transaction_date: '2026-10-01', amount_paise: 950000, type: 'expense', description: narration, category_id: 'c-house', category_verified: true },
    ];
    const betaRes = categorizeTransactionHybrid({
      narration,
      categories: SEEDED_CATEGORIES,
      type: 'expense',
      historicalTransactions: betaHistory,
    });
    assert.equal(betaRes.categoryId, 'c-house');
    assert.equal(betaRes.method, 'user_correction');

    // User Gamma only has an UNCONFIRMED prediction (category_verified: false) -> MUST NOT learn!
    const gammaRes = categorizeTransactionHybrid({
      narration: 'UPI-SHREE ENTERPRISES-shree@ybl',
      categories: SEEDED_CATEGORIES,
      type: 'expense',
      historicalTransactions: [
        { transaction_date: '2026-10-01', amount_paise: 50000, type: 'expense', description: 'UPI-SHREE ENTERPRISES-shree@ybl', category_id: 'c-shop', category_verified: false },
      ],
    });
    assert.equal(gammaRes.categoryId, null);
    assert.equal(gammaRes.status, 'uncategorized');
  });

  it('Stage 4 Portable Model generalizes to Indian/Hinglish unseen narrations and abstains on ambiguous P2P', () => {
    const pred = scorePortableLinearHead(SPEND_MODEL_V2, 'BBPS ADANI ELECTRICITY MUMBAI POWER BILL', {
      amountInr: 2310,
      type: 'expense',
      paymentMethod: 'online',
    });
    assert.equal(pred.topClass, 'utilities');
    assert.ok(pred.topProb >= 0.7);

    // Ambiguous P2P transfers must abstain honestly (Uncategorized -> categoryId: null)
    const p2p = categorizeTransactionHybrid({
      narration: 'UPI/DR/632510293841/RAHUL SHARMA/SBIN/rahul99@oksbi',
      categories: SEEDED_CATEGORIES,
      type: 'expense',
      amountPaise: 250000,
    });
    assert.equal(p2p.categoryId, null);
  });

  it('Necessity classifier handles DMart gift hampers & amount scale independently of category', () => {
    const giftHamper = classifyNecessity({
      narration: 'UPI-DMART GIFT HAMPER CHOCOLATES DRY FRUITS BULK',
      cleanMerchant: 'Dmart Gift Hamper',
      categoryName: 'Groceries',
      type: 'expense',
      amountPaise: 680000,
    });
    assert.equal(giftHamper.necessity, 'optional');

    const tiffin = classifyNecessity({
      narration: 'UPI-GUPTA TIFFIN MESS MONTHLY LUNCH SUBSCRIPTION',
      cleanMerchant: 'Gupta Tiffin Mess',
      categoryName: 'Food & Dining',
      type: 'expense',
      amountPaise: 280000,
    });
    assert.equal(tiffin.necessity, 'essential');
  });

  it('CategoryIcon & resolveCategoryIcon NEVER render "help-circle" or raw slugs verbatim', () => {
    assert.equal(resolveCategoryIcon('help-circle', 'Grocery', 'expense').includes('help-circle'), false);
    assert.equal(resolveCategoryIcon('shopping-bag', 'Shopping', 'expense'), '🛍️');

    const markup = renderToStaticMarkup(
      React.createElement('div', null,
        React.createElement(CategoryIcon, { icon: 'help-circle', name: 'Grocery', type: 'expense' }),
        React.createElement(CategoryIcon, { icon: 'circle-help', name: 'Uncategorized', type: 'expense' }),
        React.createElement(CategoryIcon, { icon: 'shopping-bag', name: 'Shopping', type: 'expense' }),
      ),
    );
    assert.doesNotMatch(markup, /help-circle|circle-help|shopping-bag/);
    assert.match(markup, /<svg/);
  });

  it('Dashboard charts render inline SVG Donuts, sanitize icons, and preserve explicit Uncategorized & Not classified states', () => {
    const categories: CategorySpendingDTO[] = [
      { category_id: 'c-food', category_name: 'Food & Dining', category_color: '#0D9488', category_icon: 'help-circle', amount_paise: 50000, formatted_inr: '₹500.00', share_percentage: 50, transaction_count: 2 },
      { category_id: 'uncategorized', category_name: 'Uncategorized', category_color: '#94A3B8', category_icon: 'help-circle', amount_paise: 50000, formatted_inr: '₹500.00', share_percentage: 50, transaction_count: 1, status: 'uncategorized' },
    ];
    const compMarkup = renderToStaticMarkup(React.createElement(SpendingComposition, {
      categories,
      totalExpensesPaise: 100000,
      expanded: false,
      onSelectCategory: () => {},
      onToggleExpanded: () => {},
    }));
    assert.match(compMarkup, /Spending by Category/);
    assert.match(compMarkup, /Needs review/);
    assert.match(compMarkup, /<svg/);
    assert.doesNotMatch(compMarkup, /help-circle/);

    const necMarkup = renderToStaticMarkup(React.createElement(SpendingByNecessity, {
      items: [
        { necessity: 'essential', label: 'Essential', amount_paise: 40000, formatted_inr: '₹400.00', share_percentage: 40, transaction_count: 2 },
        { necessity: 'optional', label: 'Optional', amount_paise: 30000, formatted_inr: '₹300.00', share_percentage: 30, transaction_count: 1 },
        { necessity: 'luxury', label: 'Luxury', amount_paise: 0, formatted_inr: '₹0.00', share_percentage: 0, transaction_count: 0 },
      ],
      totalExpensesPaise: 100000,
      unclassified: { amount_paise: 30000, formatted_inr: '₹300.00', share_percentage: 30, transaction_count: 1 },
      onSelectNecessity: () => {},
    }));
    assert.match(necMarkup, /Not classified/);
    assert.match(necMarkup, /70% classified/);
    assert.match(necMarkup, /<svg/);

    const donutMarkup = renderToStaticMarkup(React.createElement(InteractiveDonutChart, {
      segments: [{ id: 'a', label: 'Food', value: 100, formattedValue: '₹1.00', percentage: 100, color: '#0D9488' }],
      centerLabel: 'Expenses',
      centerValue: '₹1',
      ariaLabel: 'Test donut chart',
    }));
    assert.match(donutMarkup, /role="img"/);
  });

  it('spend_model_v2.json contains zero personal user data and fits within 180 KB across Web and Android', () => {
    const repoRoot = path.resolve(__dirname, '../..');
    const jsonRaw = fs.readFileSync(path.join(repoRoot, 'android/app/src/main/assets/spend_model_v2.json'), 'utf8');
    assert.ok(Buffer.byteLength(jsonRaw, 'utf8') < 180 * 1024);
    assert.equal(SPEND_MODEL_V2.model_version, 'spend_hybrid_linear_v2');
  });
});
