'use client';

import { useEffect } from 'react';
import { usePwaUpdate } from '@/features/pwa/usePwaUpdate';
import { initPwaInstallCapture } from '@/features/pwa/usePwaInstall';

/** Register/migrate the service worker, capture PWA install events, and surface non-disruptive updates. */
export function PwaRuntimeManager() {
  const { updateReady, applyUpdate, dismissUpdate } = usePwaUpdate({ checkIntervalMs: 5 * 60 * 1000 });

  useEffect(() => {
    initPwaInstallCapture();
  }, []);

  if (!updateReady) {
    return null;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="pwa-update-banner"
      className="fixed bottom-4 right-4 z-[80] max-w-sm rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-4 py-3 shadow-xl flex items-center gap-3 text-xs text-[var(--text-primary)]"
    >
      <span className="font-medium">SpendSense has been updated.</span>
      <button
        type="button"
        onClick={applyUpdate}
        className="shrink-0 rounded-md bg-[var(--action-primary-bg)] px-2.5 py-1.5 font-semibold text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] transition-colors cursor-pointer"
      >
        Refresh now
      </button>
      <button
        type="button"
        onClick={dismissUpdate}
        aria-label="Dismiss update notification"
        className="shrink-0 rounded px-1.5 py-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
      >
        ×
      </button>
    </div>
  );
}
