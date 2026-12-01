'use client';

import React from 'react';

export type StatusBannerVariant = 'info' | 'warning' | 'error' | 'success';

export interface StatusBannerProps {
  variant?: StatusBannerVariant;
  title?: string;
  children: React.ReactNode;
  action?: {
    label: string;
    onClick: () => void;
    disabled?: boolean;
  };
  onDismiss?: () => void;
  className?: string;
}

export function StatusBanner({
  variant = 'info',
  title,
  children,
  action,
  onDismiss,
  className = '',
}: StatusBannerProps) {
  const isAlert = variant === 'error';

  // Archival theme-aware styling tokens:
  // Low saturation, warm paper/obsidian contrast, hairline borders.
  const variantStyles: Record<StatusBannerVariant, { container: string; icon: string; iconColor: string; textColor: string }> = {
    info: {
      container:
        'bg-[var(--status-info-bg)] border-[var(--status-info-border)] text-[var(--text-primary)]',
      icon: 'ℹ',
      iconColor: 'text-[var(--status-info-fg)]',
      textColor: 'text-[var(--text-secondary)]',
    },
    warning: {
      container:
        'bg-[var(--status-warning-bg)] border-[var(--status-warning-border)] text-[var(--text-primary)]',
      icon: '▲',
      iconColor: 'text-[var(--status-warning-fg)]',
      textColor: 'text-[var(--status-warning-fg)]',
    },
    error: {
      container:
        'bg-[var(--status-error-bg)] border-[var(--status-error-border)] text-[var(--text-primary)]',
      icon: '✕',
      iconColor: 'text-[var(--status-error-fg)]',
      textColor: 'text-[var(--status-error-fg)]',
    },
    success: {
      container:
        'bg-[var(--status-success-bg)] border-[var(--status-success-border)] text-[var(--text-primary)]',
      icon: '✓',
      iconColor: 'text-[var(--status-success-fg)]',
      textColor: 'text-[var(--status-success-fg)]',
    },
  };

  const style = variantStyles[variant];

  return (
    <div
      role={isAlert ? 'alert' : 'status'}
      aria-live={isAlert ? 'assertive' : 'polite'}
      className={`rounded-lg border px-3.5 py-2.5 text-xs transition-colors flex items-center justify-between gap-3 ${style.container} ${className}`}
    >
      <div className="flex items-start gap-2.5 min-w-0">
        <span
          className={`shrink-0 font-bold select-none mt-0.5 text-xs leading-none ${style.iconColor}`}
          aria-hidden="true"
        >
          {style.icon}
        </span>
        <div className="min-w-0 space-y-0.5">
          {title && (
            <div className="font-semibold text-[var(--text-primary)] text-xs">
              {title}
            </div>
          )}
          <div className={`text-[11px] leading-relaxed ${style.textColor}`}>
            {children}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {action && (
          <button
            type="button"
            onClick={action.onClick}
            disabled={action.disabled}
            className="px-2.5 py-1 text-xs font-semibold rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-subtle)] transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shadow-2xs"
          >
            {action.label}
          </button>
        )}
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss notice"
            className="text-[var(--text-muted)] hover:text-[var(--text-primary)] p-0.5 transition-colors cursor-pointer"
          >
            ✕
          </button>
        )}
      </div>
    </div>
  );
}
