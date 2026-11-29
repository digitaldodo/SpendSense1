'use client';

import { useSpendSenseLocale } from '@/lib/i18n/locale';
import { getMessage, type SpendSenseLocale } from '@/lib/i18n/messages';
import { LedgerSelect } from '@/components/ui/overlay';

export function LanguagePreference({ userId }: { userId?: string }) {
  const { locale, updateLocale } = useSpendSenseLocale(userId);
  return <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4 sm:p-5" aria-labelledby="language-preference-title">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0">
        <h3 id="language-preference-title" className="text-sm font-semibold text-[var(--text-primary)]">{getMessage('settings.language.title', locale)}</h3>
        <p className="mt-1 text-xs text-[var(--text-secondary)]">{getMessage('settings.language.description', locale)}</p>
      </div>
      <LedgerSelect
        id="spendsense-language"
        aria-label={getMessage('settings.language.title', locale)}
        value={locale}
        onChange={(val) => updateLocale(val as SpendSenseLocale)}
        preferredPlacement="bottom-end"
        options={[
          { value: 'en-IN', label: getMessage('settings.language.english', locale) },
          { value: 'hi-IN', label: getMessage('settings.language.hinglish', locale) },
        ]}
        className="min-h-10 min-w-36 rounded-md border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--text-primary)]"
      />
    </div>
  </section>;
}
