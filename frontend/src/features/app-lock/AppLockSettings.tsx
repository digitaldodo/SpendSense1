'use client';

import React, { useState } from 'react';
import type { AutoLockTimeout } from './storage';
import type { useAppLock } from './useAppLock';
import { LedgerSelect } from '@/components/ui/overlay';

export function AppLockSettings({ appLock }: { appLock: ReturnType<typeof useAppLock> }) {
  const [message, setMessage] = useState<string | null>(null);
  const enable = async () => {
    setMessage(null);
    try {
      await appLock.registerDevice();
      appLock.updateBiometricsEnabled(true);
      setMessage('Device biometric unlock is enabled. Android selects the available biometric; fingerprint-only behavior is not guaranteed.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Device biometric setup failed.'); }
  };
  return <section className="space-y-4 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4 sm:p-5" aria-labelledby="app-lock-settings-title">
    <div><h3 id="app-lock-settings-title" className="text-sm font-semibold text-[var(--text-primary)]">App Lock</h3><p className="mt-1 text-xs text-[var(--text-secondary)]">Use the operating system’s device biometric prompt when supported.</p></div>
    {message && <p role="status" className="text-xs text-[var(--text-secondary)]">{message}</p>}
    <div className="flex flex-wrap items-center gap-3">
      {appLock.biometricsEnabled ? <button type="button" onClick={() => { appLock.disableAfterVerification(); appLock.updateBiometricsEnabled(false); }} className="rounded-lg border border-[var(--border-hairline)] px-3 py-2 text-xs font-medium">Turn off app lock</button> : <button type="button" disabled={!appLock.supportsPlatformAuth || appLock.isCheckingPlatformAuth} onClick={() => void enable()} className="rounded-lg bg-[var(--action-primary-bg)] px-3 py-2 text-xs font-semibold text-[var(--action-primary-fg)] disabled:opacity-50">Set up device biometric</button>}
      <div className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
        <span>Lock after</span>
        <LedgerSelect
          aria-label="Lock timeout"
          value={appLock.autoLockTimeout}
          onChange={(val) => appLock.updateAutoLockSettings(val as AutoLockTimeout, appLock.lockOnBackground)}
          options={[
            { value: 'immediate', label: 'Immediately' },
            { value: '1m', label: '1 minute' },
            { value: '5m', label: '5 minutes' },
            { value: '15m', label: '15 minutes' },
          ]}
          className="min-w-28 rounded-md border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
        />
      </div>
    </div>
    <p className="text-[11px] text-[var(--text-muted)]">In Android full-screen app mode, the OS biometric prompt gates new launches while Chrome controls resuming already-open sessions. Standard browser verification uses the platform authenticator supported by your browser.</p>
  </section>;
}
