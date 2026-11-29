'use client';

import React from 'react';
import { getDefaultCategoryIcon } from '@/features/categories/category-icons';

export interface CategoryIconProps {
  icon?: string | null;
  name: string;
  type?: 'income' | 'expense';
  color?: string | null;
  size?: number;
  className?: string;
}

type CanonicalIconKind =
  | 'groceries'
  | 'food_dining'
  | 'transport'
  | 'housing'
  | 'utilities'
  | 'healthcare'
  | 'entertainment'
  | 'shopping'
  | 'education'
  | 'personal_care'
  | 'travel'
  | 'emi_loan'
  | 'salary'
  | 'freelance'
  | 'investments'
  | 'refund'
  | 'gift'
  | 'uncategorized'
  | 'other';

const RAW_SLUG_REGEX = /^[a-z0-9]+(?:[-_][a-z0-9]+)+$/i;

const KNOWN_SLUG_TO_KIND: Record<string, CanonicalIconKind> = {
  'shopping-cart': 'groceries',
  utensils: 'food_dining',
  restaurant: 'food_dining',
  coffee: 'food_dining',
  car: 'transport',
  fuel: 'transport',
  home: 'housing',
  house: 'housing',
  zap: 'utilities',
  bolt: 'utilities',
  'heart-pulse': 'healthcare',
  medical: 'healthcare',
  film: 'entertainment',
  tv: 'entertainment',
  'shopping-bag': 'shopping',
  bag: 'shopping',
  'graduation-cap': 'education',
  book: 'education',
  sparkles: 'personal_care',
  plane: 'travel',
  landmark: 'emi_loan',
  briefcase: 'salary',
  laptop: 'freelance',
  'trending-up': 'investments',
  'rotate-ccw': 'refund',
  gift: 'gift',
  'more-horizontal': 'other',
  tag: 'other',
  // Legacy neutral placeholders must resolve semantically by category name, never literally as text!
  'help-circle': 'uncategorized',
  'circle-help': 'uncategorized',
};

function inferKindFromName(name: string, type: 'income' | 'expense' = 'expense'): CanonicalIconKind {
  const n = (name || '').toLowerCase().trim();
  if (!n || n.includes('uncategor')) return 'uncategorized';
  if (/(grocer|supermarket|dairy|kirana|vegetable|fruit|milk)/.test(n)) return 'groceries';
  if (/(food|dining|restaurant|cafe|coffee|tiffin|snack|beverage)/.test(n)) return 'food_dining';
  if (/(transport|commute|fuel|petrol|diesel|cab|uber|ola|metro|toll|auto)/.test(n)) return 'transport';
  if (/(housing|rent|maintenance|apartment|home|shelter|lease)/.test(n)) return 'housing';
  if (/(utilit|electric|water|gas|broadband|internet|mobile|recharge|phone|bill)/.test(n)) return 'utilities';
  if (/(health|medical|pharmacy|hospital|clinic|medicine|doctor)/.test(n)) return 'healthcare';
  if (/(entertain|movie|cinema|stream|music|game|subscription)/.test(n)) return 'entertainment';
  if (/(shop|retail|apparel|fashion|ecommerce|cloth)/.test(n)) return 'shopping';
  if (/(educat|school|college|tuition|course|book|learning)/.test(n)) return 'education';
  if (/(personal|salon|groom|fitness|gym|spa|wellness)/.test(n)) return 'personal_care';
  if (/(travel|flight|hotel|holiday|vacation|trip|rail|train|bus)/.test(n)) return 'travel';
  if (/(emi|loan|debt|credit|mortgage|insurance)/.test(n)) return 'emi_loan';
  if (/(salary|payroll|wage|stipend|bonus)/.test(n)) return 'salary';
  if (/(freelance|consult|contract|invoice|side)/.test(n)) return 'freelance';
  if (/(invest|mutual|sip|dividend|stock|interest|saving)/.test(n)) return 'investments';
  if (/(refund|cashback|reimburs|reversal)/.test(n)) return 'refund';
  if (/(gift|donation|charity)/.test(n)) return 'gift';
  return type === 'income' ? 'investments' : 'other';
}

export function resolveCategoryIconKind(
  icon: string | null | undefined,
  name: string,
  type: 'income' | 'expense' = 'expense',
): { kind: CanonicalIconKind; emoji: string | null } {
  const raw = (icon || '').trim();
  if (raw.length > 0) {
    const lower = raw.toLowerCase();
    // Never pass raw icon identifier strings ("help-circle", "shopping-bag", "more-horizontal") through as text!
    if (lower in KNOWN_SLUG_TO_KIND) {
      const slugKind = KNOWN_SLUG_TO_KIND[lower];
      if (slugKind === 'uncategorized') {
        return { kind: inferKindFromName(name, type), emoji: null };
      }
      return { kind: slugKind, emoji: null };
    }
    if (RAW_SLUG_REGEX.test(lower)) {
      return { kind: inferKindFromName(name, type), emoji: null };
    }
    // Custom emoji / glyph supplied directly by user
    return { kind: inferKindFromName(name, type), emoji: raw };
  }
  return { kind: inferKindFromName(name, type), emoji: null };
}

/**
 * Accessible vector icon for SpendSense categories. Guarantees raw slug strings
 * such as "help-circle" or "shopping-bag" are NEVER rendered verbatim as text.
 */
export function CategoryIcon({
  icon,
  name,
  type = 'expense',
  color,
  size = 16,
  className = '',
}: CategoryIconProps) {
  const { kind, emoji } = resolveCategoryIconKind(icon, name, type);

  if (emoji) {
    return (
      <span
        aria-hidden="true"
        className={`inline-flex shrink-0 items-center justify-center leading-none select-none ${className}`}
        style={{ width: size, height: size, fontSize: Math.max(11, Math.round(size * 0.85)) }}
      >
        {emoji}
      </span>
    );
  }

  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: color || 'currentColor',
    strokeWidth: 1.9,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true as const,
    className: `shrink-0 ${className}`,
  };

  switch (kind) {
    case 'groceries':
      return (
        <svg {...common}>
          <circle cx="9" cy="20" r="1.4" />
          <circle cx="18" cy="20" r="1.4" />
          <path d="M2.5 4h2.8l2.2 11.2a1 1 0 0 0 1 .8h9.8a1 1 0 0 0 1-.8L21 7.5H6.2" />
        </svg>
      );
    case 'food_dining':
      return (
        <svg {...common}>
          <path d="M5 3v7a3 3 0 0 0 3 3v8" />
          <path d="M8 3v5" />
          <path d="M11 3v7a3 3 0 0 1-3 3" />
          <path d="M17 3v18" />
          <path d="M17 3c2.4 1.6 3.5 4.2 3.5 7.5H17" />
        </svg>
      );
    case 'transport':
      return (
        <svg {...common}>
          <path d="M5 12 7.2 6.5A2 2 0 0 1 9 5.3h6a2 2 0 0 1 1.8 1.2L19 12" />
          <rect x="3.5" y="12" width="17" height="5.5" rx="2" />
          <path d="M6.5 17.5V19M17.5 17.5V19" />
          <circle cx="7.5" cy="14.7" r="1" />
          <circle cx="16.5" cy="14.7" r="1" />
        </svg>
      );
    case 'housing':
      return (
        <svg {...common}>
          <path d="M3.5 10.5 12 4l8.5 6.5" />
          <path d="M5.5 9.5V20h13V9.5" />
          <path d="M9.8 20v-5.5h4.4V20" />
        </svg>
      );
    case 'utilities':
      return (
        <svg {...common}>
          <path d="M13 2.5 4.5 13h7l-1 8.5L19.5 11h-7L13 2.5Z" />
        </svg>
      );
    case 'healthcare':
      return (
        <svg {...common}>
          <rect x="4" y="4" width="16" height="16" rx="3.5" />
          <path d="M12 8.2v7.6M8.2 12h7.6" />
        </svg>
      );
    case 'entertainment':
      return (
        <svg {...common}>
          <rect x="3" y="5" width="18" height="14" rx="2.5" />
          <path d="M10 9.5 15.5 12 10 14.5v-5Z" fill={color || 'currentColor'} />
        </svg>
      );
    case 'shopping':
      return (
        <svg {...common}>
          <path d="M6 8h12l1 12H5L6 8Z" />
          <path d="M9 8V6.5a3 3 0 0 1 6 0V8" />
        </svg>
      );
    case 'education':
      return (
        <svg {...common}>
          <path d="m3 9.5 9-4.5 9 4.5-9 4.5-9-4.5Z" />
          <path d="M6.5 11.3V16c0 1.4 2.5 2.5 5.5 2.5s5.5-1.1 5.5-2.5v-4.7" />
        </svg>
      );
    case 'personal_care':
      return (
        <svg {...common}>
          <path d="m12 3 1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9L12 3Z" />
          <path d="M18.5 16.5v3M17 18h3" />
        </svg>
      );
    case 'travel':
      return (
        <svg {...common}>
          <path d="M17.5 19H9a6 6 0 1 1 8.5-7.5L21 15l-3.5 4Z" />
          <circle cx="12" cy="11.5" r="2" />
        </svg>
      );
    case 'emi_loan':
      return (
        <svg {...common}>
          <path d="M3.5 9.5 12 4.5l8.5 5H3.5Z" />
          <path d="M6 9.5v8M10 9.5v8M14 9.5v8M18 9.5v8M3.5 19.5h17" />
        </svg>
      );
    case 'salary':
      return (
        <svg {...common}>
          <rect x="3.5" y="7" width="17" height="12.5" rx="2" />
          <path d="M9 7V5.2A1.2 1.2 0 0 1 10.2 4h3.6A1.2 1.2 0 0 1 15 5.2V7" />
          <path d="M3.5 12.2h17" />
        </svg>
      );
    case 'freelance':
      return (
        <svg {...common}>
          <rect x="4" y="5" width="16" height="11" rx="1.8" />
          <path d="M2.5 19h19" />
        </svg>
      );
    case 'investments':
      return (
        <svg {...common}>
          <path d="M3.5 17.5 9.5 11.5l4 3.5 7-7.5" />
          <path d="M16 7.5h4.5V12" />
        </svg>
      );
    case 'refund':
      return (
        <svg {...common}>
          <path d="M4.5 9.5a8 8 0 1 1-1.3 5.2" />
          <path d="M4.5 5v4.5H9" />
        </svg>
      );
    case 'gift':
      return (
        <svg {...common}>
          <rect x="4" y="8.5" width="16" height="11.5" rx="1.5" />
          <path d="M3 8.5h18v3H3zM12 8.5V20" />
          <path d="M12 8.5C9.5 8.5 8 6.8 9.2 5.4c1.1-1.3 2.8.8 2.8 3.1Z" />
          <path d="M12 8.5c2.5 0 4-1.7 2.8-3.1-1.1-1.3-2.8.8-2.8 3.1Z" />
        </svg>
      );
    case 'uncategorized':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="8.5" strokeDasharray="3.2 2.4" />
          <path d="M9.8 9.4a2.3 2.3 0 0 1 4.4.8c0 1.5-2.2 1.9-2.2 3.3" />
          <circle cx="12" cy="16.5" r=".7" fill={color || 'currentColor'} stroke="none" />
        </svg>
      );
    default: {
      // Fall back cleanly to semantic emoji or crisp tag vector (never raw slug text)
      const fallbackEmoji = getDefaultCategoryIcon(name, type);
      if (fallbackEmoji && fallbackEmoji !== '🏷️') {
        return (
          <svg {...common}>
            <path d="M4.5 12.2V5.5A1.5 1.5 0 0 1 6 4h6.7l7.1 7.1a1.5 1.5 0 0 1 0 2.1l-5.6 5.6a1.5 1.5 0 0 1-2.1 0L4.5 12.2Z" />
            <circle cx="8.5" cy="8" r="1" fill={color || 'currentColor'} stroke="none" />
          </svg>
        );
      }
      return (
        <svg {...common}>
          <path d="M4.5 12.2V5.5A1.5 1.5 0 0 1 6 4h6.7l7.1 7.1a1.5 1.5 0 0 1 0 2.1l-5.6 5.6a1.5 1.5 0 0 1-2.1 0L4.5 12.2Z" />
          <circle cx="8.5" cy="8" r="1" fill={color || 'currentColor'} stroke="none" />
        </svg>
      );
    }
  }
}
