import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

describe('responsive theme selector', () => {
  it('uses equal grid tracks, equal-height buttons, and wrapping labels', () => {
    const file = path.resolve(__dirname, '../src/components/ui/ThemeToggle.tsx');
    const source = fs.readFileSync(file, 'utf8');
    assert.match(source, /grid-cols-2/);
    assert.match(source, /w-full min-w-0/);
    assert.equal((source.match(/min-h-9/g) || []).length, 2, 'both options have the same minimum height');
    assert.equal((source.match(/break-words/g) || []).length, 2, 'both labels can wrap within their half');
    assert.equal((source.match(/justify-center/g) || []).length, 2, 'both label and indicator groups are centered');
    assert.ok(source.includes('Light (Warm Paper)') && source.includes('Dark (Obsidian)'));
    assert.ok(
      source.includes('? "min-h-8 px-3 py-1 whitespace-nowrap"\n          : "min-h-9 px-3.5 py-2"') ||
      source.includes('"min-h-9 px-3.5 py-2"'),
      'full labels must not force single-line whitespace-nowrap'
    );
    assert.ok(source.includes('disabled = false') && source.includes('aria-disabled={disabled || undefined}'));
    assert.ok(source.includes('setAttribute("data-theme"') && source.includes('colorScheme'));
  });

  it('binds dark variant strictly to explicit theme and isolates Warm Paper light tokens from OS dark mode', () => {
    const cssPath = path.resolve(__dirname, '../src/app/globals.css');
    const css = fs.readFileSync(cssPath, 'utf8');
    assert.ok(
      css.includes('@custom-variant dark (&:where(.dark, .dark *, [data-theme="dark"], [data-theme="dark"] *));'),
      'Tailwind dark: utilities must bind to .dark/[data-theme="dark"], never raw OS prefers-color-scheme'
    );
    assert.ok(
      css.includes(':root:not(.light):not([data-theme="light"])'),
      'OS dark fallback tokens must exclude explicit light theme'
    );
    assert.ok(css.includes('color-scheme: light;'));
    assert.ok(css.includes('--danger-surface-bg:') && css.includes('--danger-btn-fg:'));
    assert.ok(css.includes('--status-info-fg:') && css.includes('--status-success-fg:'));
  });

  it('uses semantic tokens for SettingsView danger zone and InstallPromptCard sync states', () => {
    const settingsSrc = fs.readFileSync(path.resolve(__dirname, '../src/features/settings/SettingsView.tsx'), 'utf8');
    const syncCardSrc = fs.readFileSync(path.resolve(__dirname, '../src/features/pwa/InstallPromptCard.tsx'), 'utf8');

    assert.ok(settingsSrc.includes('flex-wrap') && settingsSrc.includes('Sync & Offline App'));
    assert.ok(settingsSrc.includes('--danger-surface-bg') && settingsSrc.includes('--danger-btn-fg'));
    assert.ok(settingsSrc.includes('Irreversible'));

    assert.ok(syncCardSrc.includes('variant="info"') && syncCardSrc.includes('Refreshing…'));
    assert.ok(syncCardSrc.includes('variant="error"') && syncCardSrc.includes('Failed (showing saved copy)'));
    assert.ok(syncCardSrc.includes('variant="connected"') && syncCardSrc.includes('Synced'));
    assert.ok(syncCardSrc.includes('--status-warning-fg') && syncCardSrc.includes('--status-info-fg'));
  });
});
