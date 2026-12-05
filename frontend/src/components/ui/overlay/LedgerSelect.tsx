'use client';

import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { AnchoredOverlay } from './AnchoredOverlay';
import type { OverlayPlacement } from './positioning';

export interface LedgerSelectOption {
  value: string;
  label: string;
  hint?: string;
  disabled?: boolean;
}

export interface LedgerSelectProps {
  id?: string;
  value: string;
  options: LedgerSelectOption[];
  onChange: (value: string) => void;
  ariaLabel?: string;
  'aria-label'?: string;
  title?: string;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  menuClassName?: string;
  preferredPlacement?: OverlayPlacement;
}

/**
 * Accessible trigger-anchored custom select dropdown adhering to Ledger Minimal
 * tokens in Obsidian Dark and Archival Warm Paper. Supports keyboard navigation,
 * viewport collision flipping/shifting, scroll-parent tracking, and safe clamping.
 */
export function LedgerSelect({
  id,
  value,
  options,
  onChange,
  ariaLabel,
  'aria-label': ariaLabelAttr,
  title,
  placeholder = 'Select…',
  disabled = false,
  className = '',
  menuClassName = '',
  preferredPlacement = 'bottom-start',
}: LedgerSelectProps) {
  const resolvedAriaLabel = ariaLabelAttr ?? ariaLabel;
  const [isOpen, setIsOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const generatedId = useId();
  const listboxId = id ? `${id}-listbox` : `ledger-select-${generatedId}`;

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value) || null,
    [options, value]
  );

  const selectedIndex = useMemo(
    () => options.findIndex((opt) => opt.value === value),
    [options, value]
  );

  const openMenu = () => {
    if (disabled) return;
    const initialIdx =
      selectedIndex >= 0
        ? selectedIndex
        : Math.max(
            0,
            options.findIndex((opt) => !opt.disabled)
          );
    setHighlightedIndex(initialIdx);
    setIsOpen(true);
  };

  const selectAtIndex = (index: number) => {
    const option = options[index];
    if (!option || option.disabled) return;
    onChange(option.value);
    setIsOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  };

  useEffect(() => {
    if (!isOpen) return;
    const activeEl = listRef.current?.querySelector<HTMLElement>(
      `[data-option-index="${highlightedIndex}"]`
    );
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [isOpen, highlightedIndex]);

  const moveHighlight = (delta: number) => {
    if (options.length === 0) return;
    let next = highlightedIndex;
    for (let step = 0; step < options.length; step++) {
      next = (next + delta + options.length) % options.length;
      if (!options[next]?.disabled) {
        setHighlightedIndex(next);
        return;
      }
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement | HTMLDivElement>) => {
    if (disabled) return;

    if (!isOpen) {
      if (
        event.key === 'ArrowDown' ||
        event.key === 'ArrowUp' ||
        event.key === 'Enter' ||
        event.key === ' '
      ) {
        event.preventDefault();
        openMenu();
      }
      return;
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveHighlight(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveHighlight(-1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      const firstEnabled = options.findIndex((o) => !o.disabled);
      if (firstEnabled >= 0) setHighlightedIndex(firstEnabled);
    } else if (event.key === 'End') {
      event.preventDefault();
      for (let i = options.length - 1; i >= 0; i--) {
        if (!options[i]?.disabled) {
          setHighlightedIndex(i);
          break;
        }
      }
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      selectAtIndex(highlightedIndex);
    } else if (event.key === 'Tab') {
      setIsOpen(false);
    }
  };

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={isOpen ? listboxId : undefined}
        aria-label={resolvedAriaLabel}
        title={title}
        disabled={disabled}
        onClick={() => (isOpen ? setIsOpen(false) : openMenu())}
        onKeyDown={handleKeyDown}
        className={`inline-flex items-center justify-between gap-2 text-left text-xs bg-[var(--input-bg)] border border-[var(--input-border)] hover:border-[var(--input-border-hover)] rounded-lg text-[var(--text-primary)] focus:outline-hidden focus:border-[var(--focus-ring)] focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] cursor-pointer disabled:bg-[var(--state-disabled-bg)] disabled:text-[var(--state-disabled-fg)] disabled:border-[var(--state-disabled-border)] disabled:cursor-not-allowed transition-colors ${className}`}
      >
        <span className="truncate min-w-0">
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <span
          aria-hidden="true"
          className={`text-[10px] text-[var(--text-muted)] shrink-0 transition-transform duration-150 ${
            isOpen ? 'rotate-180' : ''
          }`}
        >
          ▾
        </span>
      </button>

      <AnchoredOverlay
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
        anchorRef={triggerRef}
        kind="popover"
        preferredPlacement={preferredPlacement}
        offset={6}
        matchAnchorWidth
        role="listbox"
        ariaLabel={resolvedAriaLabel}
        className={`py-1 overflow-hidden ${menuClassName}`}
      >
        <div
          ref={listRef}
          id={listboxId}
          tabIndex={0}
          onKeyDown={handleKeyDown}
          className="overflow-y-auto max-h-64 divide-y divide-[var(--border-hairline)]/40 outline-none"
        >
          {options.map((opt, index) => {
            const isSelected = opt.value === value;
            const isHighlighted = index === highlightedIndex;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={isSelected}
                data-option-index={index}
                disabled={opt.disabled}
                onMouseEnter={() => setHighlightedIndex(index)}
                onClick={() => selectAtIndex(index)}
                className={`w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  isSelected
                    ? 'bg-[var(--bg-surface-subtle)] font-semibold text-[var(--text-primary)]'
                    : isHighlighted
                      ? 'bg-[var(--state-hover-overlay)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-subtle)]'
                }`}
              >
                <span className="min-w-0 truncate">
                  <span className="block truncate">{opt.label}</span>
                  {opt.hint && (
                    <span className="block text-[10px] text-[var(--text-muted)] truncate">
                      {opt.hint}
                    </span>
                  )}
                </span>
                {isSelected && (
                  <span aria-hidden="true" className="text-[11px] font-bold text-[var(--text-primary)] shrink-0">
                    ✓
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </AnchoredOverlay>
    </>
  );
}
