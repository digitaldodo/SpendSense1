'use client';

import React, { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useBackHandler } from '@/features/navigation';
import { getFocusableElements, overlayStack, trapFocusOnTab } from './overlay-stack';

const emptySubscribe = () => () => {};

function useIsClient(): boolean {
  return useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );
}

export type ModalDialogVariant = 'dialog' | 'modal' | 'drawer';
export type ModalDialogSize = 'sm' | 'md' | 'lg' | 'xl' | '2xl' | '5xl';

const SIZE_CLASSES: Record<ModalDialogSize, string> = {
  sm: 'sm:max-w-sm',
  md: 'sm:max-w-md',
  lg: 'sm:max-w-lg',
  xl: 'sm:max-w-xl',
  '2xl': 'sm:max-w-2xl',
  '5xl': 'md:max-w-5xl lg:max-w-6xl',
};

export interface ModalDialogProps {
  isOpen: boolean;
  onClose: () => void;
  children: React.ReactNode;
  variant?: ModalDialogVariant;
  size?: ModalDialogSize;
  ariaLabel?: string;
  'aria-label'?: string;
  ariaLabelledBy?: string;
  closeDisabled?: boolean;
  closeOnBackdrop?: boolean;
  closeOnEscape?: boolean;
  backHandlerId?: string;
  backPriority?: 'dialog' | 'modal';
  className?: string;
  showMobileHandle?: boolean;
}

/**
 * Shared accessible modal / mobile bottom sheet / right drawer primitive.
 * Portals to document.body, manages LIFO stacking order, locks background
 * scroll with scrollbar-width compensation, traps keyboard focus, and restores
 * focus to the triggering element on dismissal.
 */
export function ModalDialog({
  isOpen,
  onClose,
  children,
  variant = 'modal',
  size = 'md',
  ariaLabel,
  'aria-label': ariaLabelAttr,
  ariaLabelledBy,
  closeDisabled = false,
  closeOnBackdrop = true,
  closeOnEscape = true,
  backHandlerId,
  backPriority,
  className = '',
  showMobileHandle = true,
}: ModalDialogProps) {
  const isClient = useIsClient();
  const resolvedAriaLabel = ariaLabelAttr ?? ariaLabel;
  const generatedId = useId();
  const overlayId = `modal-dialog-${generatedId}`;
  const panelRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  const [zIndex, setZIndex] = useState<number>(variant === 'dialog' ? 70 : 60);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const resolvedPriority = backPriority ?? (variant === 'dialog' ? 'dialog' : 'modal');

  useBackHandler({
    id: backHandlerId || `back-${overlayId}`,
    priority: resolvedPriority,
    enabled: Boolean(backHandlerId && isOpen),
    onBack: () => {
      if (closeDisabled) return 'prevented';
      onCloseRef.current();
      return true;
    },
  });

  useEffect(() => {
    if (!isClient || !isOpen) return;

    const previousFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const registration = overlayStack.register({
      id: overlayId,
      kind: variant === 'dialog' ? 'dialog' : 'modal',
      lockScroll: true,
      closeOnEscape: closeOnEscape && !closeDisabled,
      closeOnOutsideClick: false,
      onDismiss: () => {
        if (!closeDisabled) {
          onCloseRef.current();
        }
      },
      getOverlayElement: () => panelRef.current,
      restoreFocusTo: previousFocused,
    });

    const frameId = window.requestAnimationFrame(() => {
      setZIndex(registration.zIndex);
    });

    return () => {
      window.cancelAnimationFrame(frameId);
      registration.unregister();
    };
  }, [isClient, isOpen, overlayId, variant, closeOnEscape, closeDisabled]);

  useEffect(() => {
    if (!isClient || !isOpen) return;
    overlayStack.update(overlayId, {
      closeOnEscape: closeOnEscape && !closeDisabled,
    });
  }, [isClient, isOpen, overlayId, closeOnEscape, closeDisabled]);

  useEffect(() => {
    if (!isClient || !isOpen) return;
    const container = panelRef.current;
    if (!container) return;

    const focusTimer = window.setTimeout(() => {
      if (!container.isConnected) return;
      const active = document.activeElement;
      if (active && container.contains(active)) return;
      const autoFocusEl = container.querySelector<HTMLElement>('[autofocus], [data-autofocus]');
      if (autoFocusEl) {
        autoFocusEl.focus({ preventScroll: true });
        return;
      }
      const focusable = getFocusableElements(container);
      if (focusable.length > 0) {
        focusable[0].focus({ preventScroll: true });
      } else {
        container.focus({ preventScroll: true });
      }
    }, 20);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Tab' && overlayStack.isTop(overlayId)) {
        trapFocusOnTab(event, container);
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isClient, isOpen, overlayId]);

  if (!isClient || !isOpen) {
    return null;
  }

  const containerAlignment =
    variant === 'dialog'
      ? 'items-center justify-center p-4'
      : variant === 'drawer'
        ? 'items-end sm:items-stretch sm:justify-end p-0'
        : 'items-end sm:items-center justify-center p-0 sm:p-4';

  const panelShape =
    variant === 'dialog'
      ? 'rounded-xl max-h-[min(90dvh,calc(100dvh-2rem))]'
      : variant === 'drawer'
        ? 'rounded-t-2xl sm:rounded-none sm:border-l sm:border-t-0 max-h-[min(92dvh,calc(100dvh-1rem))] sm:max-h-full sm:h-full'
        : 'rounded-t-2xl sm:rounded-xl max-h-[min(92dvh,calc(100dvh-1.5rem))]';

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={resolvedAriaLabel}
      aria-labelledby={ariaLabelledBy}
      className={`fixed inset-0 flex ${containerAlignment} bg-black/40 dark:bg-black/55 transition-opacity`}
      style={{ zIndex }}
    >
      <div
        className="fixed inset-0"
        aria-hidden="true"
        onClick={() => {
          if (closeOnBackdrop && !closeDisabled) {
            onClose();
          }
        }}
      />
      <div
        ref={panelRef}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
        className={`relative z-10 w-full ${SIZE_CLASSES[size]} overflow-y-auto bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-2xl outline-none ${panelShape} ${className}`}
        style={{
          paddingBottom:
            variant === 'dialog'
              ? undefined
              : 'max(1.25rem, env(safe-area-inset-bottom))',
        }}
      >
        {showMobileHandle && variant !== 'dialog' && (
          <div className="w-10 h-1 bg-[var(--border-subtle)] rounded-full mx-auto mb-3 sm:hidden" />
        )}
        {children}
      </div>
    </div>,
    document.body
  );
}
