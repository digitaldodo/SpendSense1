'use client';

import React, { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { computePointerPosition, getViewportMetrics } from './positioning';
import { overlayStack } from './overlay-stack';

const emptySubscribe = () => () => {};

function useIsClient(): boolean {
  return useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );
}

export interface ContextMenuItem {
  id: string;
  label: string;
  tone?: 'default' | 'danger';
  disabled?: boolean;
  onSelect: () => void;
}

export interface ContextMenuProps {
  isOpen: boolean;
  point: { x: number; y: number } | null;
  items: ContextMenuItem[];
  onClose: () => void;
  ariaLabel?: string;
}

/**
 * Pointer-anchored context menu for genuine secondary click interactions.
 * Clamps within viewport boundaries, flips cleanly near screen edges, supports
 * full keyboard navigation, and participates in the global overlay stack.
 */
export function ContextMenu({
  isOpen,
  point,
  items,
  onClose,
  ariaLabel = 'Context actions',
}: ContextMenuProps) {
  const isClient = useIsClient();
  const generatedId = useId();
  const overlayId = `context-menu-${generatedId}`;
  const menuRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  const [zIndex, setZIndex] = useState(50);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!isClient || !isOpen || !point) return;

    const previousFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const registration = overlayStack.register({
      id: overlayId,
      kind: 'popover',
      lockScroll: false,
      closeOnEscape: true,
      closeOnOutsideClick: true,
      onDismiss: () => onCloseRef.current(),
      getOverlayElement: () => menuRef.current,
      restoreFocusTo: previousFocused,
    });

    const frameId = window.requestAnimationFrame(() => {
      setZIndex(registration.zIndex);
    });

    const focusTimer = window.setTimeout(() => {
      const firstButton = menuRef.current?.querySelector<HTMLButtonElement>(
        'button:not([disabled])'
      );
      firstButton?.focus({ preventScroll: true });
    }, 10);

    return () => {
      window.cancelAnimationFrame(frameId);
      window.clearTimeout(focusTimer);
      registration.unregister();
    };
  }, [isClient, isOpen, point, overlayId]);

  useLayoutEffect(() => {
    if (!isClient || !isOpen || !point) return;
    const el = menuRef.current;
    if (!el) return;

    const update = () => {
      const rect = el.getBoundingClientRect();
      const viewport = getViewportMetrics();
      const pos = computePointerPosition({
        point,
        floatingSize: {
          width: el.offsetWidth || rect.width || 200,
          height: el.scrollHeight || el.offsetHeight || rect.height || 140,
        },
        viewport,
      });
      el.style.top = `${pos.top}px`;
      el.style.left = `${pos.left}px`;
      el.style.maxWidth = `${pos.maxWidth}px`;
      el.style.maxHeight = `${pos.maxHeight}px`;
      el.style.visibility = 'visible';
    };

    const handleScroll = () => onCloseRef.current();
    update();
    window.addEventListener('resize', update, { passive: true });
    window.addEventListener('scroll', handleScroll, { passive: true, once: true });

    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', handleScroll);
    };
  }, [isClient, isOpen, point]);

  if (!isClient || !isOpen || !point) {
    return null;
  }

  const handleMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const buttons = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('button:not([disabled])') || []
    );
    if (buttons.length === 0) return;

    const currentIdx = buttons.findIndex((b) => b === document.activeElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      buttons[(currentIdx + 1) % buttons.length]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      buttons[(currentIdx - 1 + buttons.length) % buttons.length]?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      buttons[0]?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      buttons[buttons.length - 1]?.focus();
    }
  };

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={ariaLabel}
      onKeyDown={handleMenuKeyDown}
      className="fixed min-w-[190px] py-1.5 bg-[var(--bg-surface-elevated)] border border-[var(--border-subtle)] rounded-xl shadow-xl overflow-y-auto outline-none"
      style={{ zIndex, top: 0, left: 0, visibility: 'hidden' }}
    >
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="menuitem"
          disabled={item.disabled}
          onClick={() => {
            onClose();
            item.onSelect();
          }}
          className={`w-full px-3.5 py-2 text-left text-xs font-medium flex items-center justify-between gap-2 transition-colors cursor-pointer disabled:opacity-40 ${
            item.tone === 'danger'
              ? 'text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40'
              : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface-subtle)]'
          }`}
        >
          <span>{item.label}</span>
        </button>
      ))}
    </div>,
    document.body
  );
}
