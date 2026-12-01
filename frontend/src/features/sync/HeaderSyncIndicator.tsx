'use client';

import React, { useState, useEffect } from 'react';
import { syncEngine, type SyncState } from './sync-engine';

interface HeaderSyncIndicatorProps {
  onOpenSyncSettings?: () => void;
  className?: string;
}

export function HeaderSyncIndicator({
  onOpenSyncSettings,
  className = '',
}: HeaderSyncIndicatorProps) {
  const [syncState, setSyncState] = useState<SyncState>(syncEngine.getState());

  useEffect(() => {
    return syncEngine.subscribe((state) => {
      setSyncState(state);
    });
  }, []);

  const { isOnline, isSyncing, pendingCount, failedCount } = syncState;

  let label = 'Synced';
  let dotColor = 'bg-[var(--status-success-dot)]';
  let isPulsing = false;

  if (!isOnline) {
    label = 'Offline';
    dotColor = 'bg-[var(--status-warning-dot)]';
  } else if (isSyncing) {
    label = 'Syncing…';
    dotColor = 'bg-[var(--status-info-dot)]';
    isPulsing = true;
  } else if (failedCount > 0) {
    label = `${failedCount} failed`;
    dotColor = 'bg-[var(--status-error-dot)]';
  } else if (pendingCount > 0) {
    label = `${pendingCount} pending`;
    dotColor = 'bg-[var(--status-warning-dot)]';
  }

  return (
    <button
      type="button"
      onClick={onOpenSyncSettings}
      title={`Data & Sync: ${label}. Click to open sync details.`}
      aria-label={`Synchronization status: ${label}. Open Data and Sync settings.`}
      className={`inline-flex items-center gap-1.5 min-h-[34px] px-2.5 py-1 rounded-full text-[11px] font-medium border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] text-[var(--text-primary)] hover:bg-[var(--bg-surface)] hover:border-[var(--border-strong)] transition-colors cursor-pointer select-none shrink-0 whitespace-nowrap ${className}`}
    >
      <span
        className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotColor} ${
          isPulsing ? 'animate-pulse' : ''
        }`}
        aria-hidden="true"
      />
      <span className="font-mono text-[11px] tracking-tight">{label}</span>
    </button>
  );
}
