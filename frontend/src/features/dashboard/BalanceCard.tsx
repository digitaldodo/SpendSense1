'use client';

import React, { useState } from 'react';
import type { AccountBalancesDTO } from '@arth/contracts';
import { Badge } from '@/components/ui/Badge';
import { ConfigureStartingBalancesModal } from './ConfigureStartingBalancesModal';
import { TransferModal } from './TransferModal';
import { AdjustBalanceModal } from './AdjustBalanceModal';
import { useCriticalOperation } from '@/features/pwa/critical-operation';
import { useBackHandler } from '@/features/navigation';

interface BalanceCardProps {
  balances: AccountBalancesDTO | null;
  loading?: boolean;
  error?: string | null;
  isOffline?: boolean;
  cachedAt?: number | null;
  userId?: string;
  onRetry?: () => void;
  onBalancesUpdated: (updated: AccountBalancesDTO) => void;
}

export function BalanceCard({
  balances,
  loading = false,
  error = null,
  isOffline = false,
  cachedAt = null,
  userId,
  onRetry,
  onBalancesUpdated,
}: BalanceCardProps) {
  const [isConfigureOpen, setIsConfigureOpen] = useState(false);
  const [isTransferOpen, setIsTransferOpen] = useState(false);
  const [isAdjustOpen, setIsAdjustOpen] = useState(false);

  const isConfigured = balances?.balances_configured ?? false;
  useCriticalOperation(isConfigureOpen || isTransferOpen || isAdjustOpen);
  useBackHandler({
    id: 'modal-balance-configure',
    priority: 'modal',
    enabled: isConfigureOpen,
    onBack: () => {
      setIsConfigureOpen(false);
      return true;
    },
  });

  useBackHandler({
    id: 'modal-balance-transfer',
    priority: 'modal',
    enabled: isTransferOpen,
    onBack: () => {
      setIsTransferOpen(false);
      return true;
    },
  });

  useBackHandler({
    id: 'modal-balance-adjust',
    priority: 'modal',
    enabled: isAdjustOpen,
    onBack: () => {
      setIsAdjustOpen(false);
      return true;
    },
  });

  return (
    <>
      <div className="bg-[var(--bg-surface)] border border-[var(--border-hairline)] rounded-xl p-4 sm:p-6 space-y-4 sm:space-y-5">
        {/* Top Header: Total Available Balance & Action Buttons */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 sm:gap-4">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-mono uppercase tracking-wider font-semibold text-[var(--text-secondary)]">
                Total Available Balance
              </span>
              {!isConfigured && !loading && !error && (
                <Badge variant="neutral" size="xs">
                  Starting Balance Not Set
                </Badge>
              )}
              {error && !balances && (
                <Badge variant="neutral" size="xs">
                  Unavailable
                </Badge>
              )}
              {error && balances && (
                <Badge variant="warning" size="xs">
                  Saved Copy
                </Badge>
              )}
              {!error && isOffline && balances && (
                <Badge variant="neutral" size="xs">
                  Offline
                </Badge>
              )}
            </div>
            <div className="text-2xl sm:text-3xl lg:text-4xl font-mono font-bold tracking-tight text-[var(--text-primary)] truncate tabular-nums">
              {loading && !balances ? (
                <div className="h-8 w-40 bg-[var(--bg-surface-subtle)] rounded-md" />
              ) : balances && isConfigured ? (
                balances.formatted_total_available
              ) : error ? (
                <span className="text-base sm:text-lg font-sans font-medium text-[var(--text-secondary)]" title="Calculation error">
                  Unavailable
                </span>
              ) : isOffline ? (
                'Unavailable offline'
              ) : (
                '—'
              )}
            </div>
          </div>

          {/* Quick Actions */}
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              disabled={!balances || loading}
              onClick={() => {
                if (!isConfigured) {
                  setIsConfigureOpen(true);
                } else {
                  setIsTransferOpen(true);
                }
              }}
              title={!balances ? 'Balances unavailable' : !isConfigured ? 'Configure starting balances first' : undefined}
              className="inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3 py-1.5 text-xs font-semibold border border-[var(--border-hairline)] bg-[var(--bg-surface-subtle)] text-[var(--text-primary)] rounded-md hover:bg-[var(--bg-canvas)] transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <span>⇄</span>
              <span>Transfer</span>
            </button>
            <button
              type="button"
              disabled={!balances || loading}
              onClick={() => {
                if (!isConfigured) {
                  setIsConfigureOpen(true);
                } else {
                  setIsAdjustOpen(true);
                }
              }}
              title={!balances ? 'Balances unavailable' : !isConfigured ? 'Configure starting balances first' : undefined}
              className="inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3 py-1.5 text-xs font-semibold border border-[var(--border-hairline)] bg-[var(--bg-surface-subtle)] text-[var(--text-primary)] rounded-md hover:bg-[var(--bg-canvas)] transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <span>⚙</span>
              <span>Adjust</span>
            </button>
            <button
              type="button"
              onClick={() => setIsConfigureOpen(true)}
              className="inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3 py-1.5 text-xs font-semibold bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)] rounded-md hover:bg-[var(--action-primary-hover)] transition-colors cursor-pointer"
            >
              {isConfigured ? 'Starting Balances' : 'Set Up Balances'}
            </button>
          </div>
        </div>

        {/* Balance-specific error notice */}
        {error && !balances && (
          <div
            role="status"
            className="p-3.5 bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded-lg text-xs text-[var(--text-secondary)] flex items-center justify-between gap-3 shadow-2xs"
          >
            <div className="space-y-0.5">
              <span className="font-semibold text-[var(--text-primary)] block">
                Consolidated balance temporarily unavailable
              </span>
              <span className="text-[11px] text-[var(--text-muted)] block">
                Failed to calculate account balances: {error}. Your income, expenses, and transaction ledger continue to operate normally.
              </span>
            </div>
            {onRetry && (
              <button
                type="button"
                onClick={onRetry}
                className="px-2.5 py-1 text-xs font-semibold border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-subtle)] rounded transition-colors shrink-0 cursor-pointer"
              >
                Retry
              </button>
            )}
          </div>
        )}

        {/* Balance-specific notice when showing saved cached copy during error */}
        {error && balances && (
          <div
            role="status"
            className="p-3 bg-[var(--status-warning-bg)] border border-[var(--status-warning-border)] rounded-lg text-xs text-[var(--status-warning-fg)] flex items-center justify-between gap-3"
          >
            <div className="space-y-0.5">
              <span className="font-semibold block">
                {/401|403|unauthorized|session expired/i.test(error)
                  ? 'Session expired'
                  : 'Showing saved balances'}
              </span>
              <span className="text-[11px] text-[var(--text-secondary)]">
                {/401|403|unauthorized|session expired/i.test(error)
                  ? 'Authentication session ended. Sign in again to refresh balances.'
                  : `Latest server refresh could not be completed${cachedAt ? ` (cached at ${new Date(cachedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})` : ''}.`}
              </span>
            </div>
            {onRetry && !/401|403|unauthorized|session expired/i.test(error) && (
              <button
                type="button"
                onClick={onRetry}
                className="px-2.5 py-1 text-xs font-semibold border border-[var(--status-warning-border)] bg-[var(--bg-surface)] text-[var(--status-warning-fg)] rounded hover:bg-[var(--bg-surface-subtle)] transition-colors shrink-0 cursor-pointer"
              >
                Retry
              </button>
            )}
          </div>
        )}

        {/* Breakdown: Cash vs Online Balances */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-[var(--border-hairline)]">
          {/* Cash Balance */}
          <div className="p-3.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-subtle)] flex items-center justify-between gap-3 min-w-0">
            <div className="space-y-0.5 min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-[var(--text-secondary)]">
                  Cash Balance
                </span>
                <Badge variant="cash" size="xs">
                  Cash
                </Badge>
              </div>
              <p className="text-[11px] text-[var(--text-muted)] truncate">Physical wallet &amp; cash on hand</p>
            </div>
            <div className="text-base sm:text-xl font-mono font-semibold text-[var(--text-primary)] shrink-0 tabular-nums">
              {loading && !balances ? (
                <div className="h-6 w-20 bg-[var(--bg-surface-subtle)] rounded-md" />
              ) : isConfigured ? (
                balances?.formatted_current_cash || '—'
              ) : (
                '—'
              )}
            </div>
          </div>

          {/* Online Balance */}
          <div className="p-3.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-subtle)] flex items-center justify-between gap-3 min-w-0">
            <div className="space-y-0.5 min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-[var(--text-secondary)]">
                  Online Balance
                </span>
                <Badge variant="online" size="xs">
                  Online
                </Badge>
              </div>
              <p className="text-[11px] text-[var(--text-muted)] truncate">Bank accounts, UPI &amp; digital funds</p>
            </div>
            <div className="text-base sm:text-xl font-mono font-semibold text-[var(--text-primary)] shrink-0 tabular-nums">
              {loading && !balances ? (
                <div className="h-6 w-20 bg-[var(--bg-surface-subtle)] rounded-md" />
              ) : isConfigured ? (
                balances?.formatted_current_online || '—'
              ) : (
                '—'
              )}
            </div>
          </div>
        </div>

        {/* Setup Prompt Banner if unconfigured */}
        {!isConfigured && !loading && !error && (
          <div className="p-4 bg-[var(--status-warning-bg)] border border-[var(--status-warning-border)] rounded-xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs shadow-2xs">
            <div className="space-y-1">
              <span className="font-semibold text-[var(--text-primary)] block text-xs">
                Track your actual money with Starting Balances
              </span>
              <p className="text-[var(--text-secondary)] text-[11px] leading-relaxed">
                Enter how much cash and bank balance you have today. Starting balances are not classified as income or expenses.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setIsConfigureOpen(true)}
              className="px-3.5 py-1.5 text-xs font-semibold bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)] rounded-md hover:bg-[var(--action-primary-hover)] transition-colors shadow-2xs shrink-0 cursor-pointer"
            >
              Configure Starting Balances &rarr;
            </button>
          </div>
        )}
      </div>

      {/* Modals */}
      <ConfigureStartingBalancesModal
        isOpen={isConfigureOpen}
        onClose={() => setIsConfigureOpen(false)}
        onConfigured={onBalancesUpdated}
        currentBalances={balances}
        userId={userId}
        isLoadingBalances={loading}
      />

      <TransferModal
        isOpen={isTransferOpen}
        onClose={() => setIsTransferOpen(false)}
        onSuccess={onBalancesUpdated}
        currentBalances={balances}
      />

      <AdjustBalanceModal
        isOpen={isAdjustOpen}
        onClose={() => setIsAdjustOpen(false)}
        onSuccess={onBalancesUpdated}
        currentBalances={balances}
      />
    </>
  );
}
