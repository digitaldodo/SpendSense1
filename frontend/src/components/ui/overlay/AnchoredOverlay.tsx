'use client';

import React, {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import { useBackHandler } from '@/features/navigation';
import {
  computeAnchoredPosition,
  getScrollParents,
  getViewportMetrics,
  type OverlayPlacement,
} from './positioning';
import {
  getFocusableElements,
  overlayStack,
  trapFocusOnTab,
  type OverlayKind,
} from './overlay-stack';

const emptySubscribe = () => () => {};

function useIsClient(): boolean {
  return useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );
}

export function useMediaQueryMatch(query: string): boolean {
  return useSyncExternalStore(
    (onStoreChange) => {
      if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
        return () => {};
      }
      const mql = window.matchMedia(query);
      if (typeof mql.addEventListener === 'function') {
        mql.addEventListener('change', onStoreChange);
        return () => mql.removeEventListener('change', onStoreChange);
      }
      mql.addListener(onStoreChange);
      return () => mql.removeListener(onStoreChange);
    },
    () => {
      if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
        return false;
      }
      return window.matchMedia(query).matches;
    },
    () => false
  );
}

export interface AnchoredOverlayProps {
  isOpen: boolean;
  onClose: () => void;
  anchorRef?: React.RefObject<HTMLElement | null>;
  anchorElement?: HTMLElement | null;
  children: React.ReactNode;
  kind?: OverlayKind;
  preferredPlacement?: OverlayPlacement;
  offset?: number;
  viewportPadding?: number;
  minMaxHeight?: number;
  matchAnchorWidth?: boolean;
  allowSideFallback?: boolean;
  mobilePresentation?: 'popover' | 'sheet';
  mobileBreakpointPx?: number;
  role?: 'dialog' | 'menu' | 'listbox';
  ariaLabel?: string;
  'aria-label'?: string;
  ariaLabelledBy?: string;
  id?: string;
  className?: string;
  sheetClassName?: string;
  closeOnEscape?: boolean;
  closeOnOutsideClick?: boolean;
  closeDisabled?: boolean;
  trapFocus?: boolean;
  restoreFocus?: boolean;
  backHandlerId?: string;
  backPriority?: 'dialog' | 'modal';
}

export function AnchoredOverlay({
  isOpen,
  onClose,
  anchorRef,
  anchorElement,
  children,
  kind = 'popover',
  preferredPlacement = 'bottom-start',
  offset = 8,
  viewportPadding = 12,
  minMaxHeight = 200,
  matchAnchorWidth = false,
  allowSideFallback = false,
  mobilePresentation = 'popover',
  mobileBreakpointPx = 768,
  role = 'dialog',
  ariaLabel,
  'aria-label': ariaLabelAttr,
  ariaLabelledBy,
  id,
  className = '',
  sheetClassName = '',
  closeOnEscape = true,
  closeOnOutsideClick = true,
  closeDisabled = false,
  trapFocus = false,
  restoreFocus = true,
  backHandlerId,
  backPriority = 'modal',
}: AnchoredOverlayProps) {
  const isClient = useIsClient();
  const resolvedAriaLabel = ariaLabelAttr ?? ariaLabel;
  const isNarrowMobile = useMediaQueryMatch(`(max-width: ${mobileBreakpointPx - 1}px)`);
  const generatedId = useId();
  const overlayId = id || `anchored-overlay-${generatedId}`;

  const floatingRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  const [zIndex, setZIndex] = useState<number>(kind === 'panel' ? 55 : 50);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const useSheetMode = mobilePresentation === 'sheet' && isNarrowMobile;
  const effectiveSheetOrCentered = useSheetMode || (!anchorElement && !anchorRef);

  useBackHandler({
    id: backHandlerId || `back-${overlayId}`,
    priority: backPriority,
    enabled: Boolean(backHandlerId && isOpen),
    onBack: () => {
      if (closeDisabled) return 'prevented';
      onCloseRef.current();
      return true;
    },
  });

  // Register overlay in global stack for LIFO Escape, outside click, scroll lock, and focus return
  useEffect(() => {
    if (!isClient || !isOpen) return;

    const previousFocused =
      restoreFocus && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    const registration = overlayStack.register({
      id: overlayId,
      kind: effectiveSheetOrCentered && kind === 'popover' ? 'modal' : kind,
      lockScroll: effectiveSheetOrCentered,
      closeOnEscape: closeOnEscape && !closeDisabled,
      closeOnOutsideClick: closeOnOutsideClick && !closeDisabled,
      onDismiss: () => {
        if (!closeDisabled) {
          onCloseRef.current();
        }
      },
      getOverlayElement: () => floatingRef.current,
      getAnchorElement: () => anchorElement ?? anchorRef?.current ?? null,
      restoreFocusTo: previousFocused,
    });

    const frameId = window.requestAnimationFrame(() => {
      setZIndex(registration.zIndex);
    });

    return () => {
      window.cancelAnimationFrame(frameId);
      registration.unregister();
    };
  }, [
    isClient,
    isOpen,
    overlayId,
    kind,
    effectiveSheetOrCentered,
    closeOnEscape,
    closeOnOutsideClick,
    closeDisabled,
    restoreFocus,
    anchorElement,
    anchorRef,
  ]);

  // Keep overlay stack flags reactive without tearing down registration
  useEffect(() => {
    if (!isClient || !isOpen) return;
    overlayStack.update(overlayId, {
      lockScroll: effectiveSheetOrCentered,
      closeOnEscape: closeOnEscape && !closeDisabled,
      closeOnOutsideClick: closeOnOutsideClick && !closeDisabled,
    });
  }, [isClient, isOpen, overlayId, effectiveSheetOrCentered, closeOnEscape, closeOnOutsideClick, closeDisabled]);

  // Optional focus management & Tab trapping for dialogs / bottom sheets
  useEffect(() => {
    if (!isClient || !isOpen) return;
    const container = floatingRef.current;
    if (!container) return;

    if (trapFocus || effectiveSheetOrCentered) {
      const focusTimer = window.setTimeout(() => {
        if (!container.isConnected) return;
        const active = document.activeElement;
        if (active && container.contains(active)) return;
        const focusable = getFocusableElements(container);
        if (focusable.length > 0) {
          focusable[0].focus({ preventScroll: true });
        } else {
          container.focus({ preventScroll: true });
        }
      }, 15);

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
    }
  }, [isClient, isOpen, overlayId, trapFocus, effectiveSheetOrCentered]);

  // Trigger-anchored viewport-aware positioning loop (runs only on open / scroll / resize)
  useLayoutEffect(() => {
    if (!isClient || !isOpen || effectiveSheetOrCentered) return;
    const floatingEl = floatingRef.current;
    const anchorEl = anchorElement ?? anchorRef?.current ?? null;
    if (!floatingEl || !anchorEl) return;

    let rafId: number | null = null;

    const updatePosition = () => {
      rafId = null;
      const currentAnchor = anchorElement ?? anchorRef?.current ?? null;
      const currentFloating = floatingRef.current;
      if (!currentFloating) return;

      const anchorRect = currentAnchor?.isConnected ? currentAnchor.getBoundingClientRect() : null;
      if (!anchorRect || (anchorRect.width === 0 && anchorRect.height === 0)) {
        const viewport = getViewportMetrics();
        const maxWidth = Math.max(160, viewport.width - viewportPadding * 2);
        const maxHeight = Math.max(minMaxHeight, viewport.height - viewportPadding * 2);
        const rect = currentFloating.getBoundingClientRect();
        const w = Math.min(currentFloating.offsetWidth || rect.width || 320, maxWidth);
        const h = Math.min(currentFloating.scrollHeight || rect.height || 240, maxHeight);
        currentFloating.style.position = 'fixed';
        currentFloating.style.top = `${Math.round(Math.max(viewportPadding, (viewport.height - h) / 2))}px`;
        currentFloating.style.left = `${Math.round(Math.max(viewportPadding, (viewport.width - w) / 2))}px`;
        currentFloating.style.maxWidth = `${Math.round(maxWidth)}px`;
        currentFloating.style.maxHeight = `${Math.round(maxHeight)}px`;
        currentFloating.style.visibility = 'visible';
        currentFloating.setAttribute('data-placement', 'center');
        return;
      }

      if (matchAnchorWidth) {
        currentFloating.style.minWidth = `${Math.round(anchorRect.width)}px`;
      }

      const rect = currentFloating.getBoundingClientRect();
      const viewport = getViewportMetrics();
      const result = computeAnchoredPosition({
        anchorRect,
        floatingSize: {
          width: currentFloating.offsetWidth || rect.width,
          height: currentFloating.scrollHeight || currentFloating.offsetHeight || rect.height,
        },
        viewport,
        preferredPlacement,
        offset,
        padding: viewportPadding,
        minMaxHeight,
        allowSideFallback,
      });

      currentFloating.style.position = 'fixed';
      currentFloating.style.top = `${result.top}px`;
      currentFloating.style.left = `${result.left}px`;
      currentFloating.style.maxWidth = `${result.maxWidth}px`;
      currentFloating.style.maxHeight = `${result.maxHeight}px`;
      currentFloating.style.visibility = 'visible';
      currentFloating.setAttribute('data-placement', result.placement);
    };

    const scheduleUpdate = () => {
      if (rafId === null) {
        rafId = window.requestAnimationFrame(updatePosition);
      }
    };

    // Synchronous initial placement before first paint
    updatePosition();

    const scrollParents = getScrollParents(anchorEl);
    for (const parent of scrollParents) {
      parent.addEventListener('scroll', scheduleUpdate, { passive: true });
    }
    window.addEventListener('resize', scheduleUpdate, { passive: true });

    const vv = window.visualViewport;
    if (vv) {
      vv.addEventListener('resize', scheduleUpdate);
      vv.addEventListener('scroll', scheduleUpdate);
    }

    const resizeObserver =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleUpdate) : null;
    resizeObserver?.observe(anchorEl);
    resizeObserver?.observe(floatingEl);

    return () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      for (const parent of scrollParents) {
        parent.removeEventListener('scroll', scheduleUpdate);
      }
      window.removeEventListener('resize', scheduleUpdate);
      if (vv) {
        vv.removeEventListener('resize', scheduleUpdate);
        vv.removeEventListener('scroll', scheduleUpdate);
      }
      resizeObserver?.disconnect();
    };
  }, [
    isClient,
    isOpen,
    effectiveSheetOrCentered,
    anchorElement,
    anchorRef,
    preferredPlacement,
    offset,
    viewportPadding,
    minMaxHeight,
    matchAnchorWidth,
    allowSideFallback,
  ]);

  if (!isClient || !isOpen) {
    return null;
  }

  if (effectiveSheetOrCentered) {
    return createPortal(
      <div
        className={`fixed inset-0 flex ${
          useSheetMode ? 'items-end justify-center p-0' : 'items-center justify-center p-4'
        } bg-black/45 dark:bg-black/60 transition-opacity`}
        style={{ zIndex }}
      >
        <div
          className="fixed inset-0"
          aria-hidden="true"
          onClick={() => {
            if (closeOnOutsideClick && !closeDisabled) {
              onClose();
            }
          }}
        />
        <div
          ref={floatingRef}
          id={id}
          role={role}
          aria-modal={role === 'dialog' ? 'true' : undefined}
          aria-label={resolvedAriaLabel}
          aria-labelledby={ariaLabelledBy}
          tabIndex={-1}
          className={`relative z-10 flex flex-col w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-2xl outline-none ${
            useSheetMode
              ? 'max-h-[min(90dvh,calc(100dvh-1.5rem))] rounded-t-2xl'
              : 'max-w-xl max-h-[min(90dvh,calc(100dvh-2rem))] rounded-xl'
          } ${sheetClassName || className}`}
          style={{
            paddingBottom: useSheetMode ? 'max(1rem, env(safe-area-inset-bottom))' : undefined,
          }}
        >
          {useSheetMode && (
            <div className="w-10 h-1 bg-[var(--border-subtle)] rounded-full mx-auto mt-2.5 mb-1 shrink-0" />
          )}
          {children}
        </div>
      </div>,
      document.body
    );
  }

  return createPortal(
    <div
      ref={floatingRef}
      id={id}
      role={role}
      aria-modal={role === 'dialog' ? 'false' : undefined}
      aria-label={resolvedAriaLabel}
      aria-labelledby={ariaLabelledBy}
      tabIndex={-1}
      className={`fixed flex flex-col bg-[var(--bg-surface-elevated)] border border-[var(--border-subtle)] rounded-xl shadow-xl outline-none ${className}`}
      style={{
        zIndex,
        visibility: 'hidden',
        top: 0,
        left: 0,
      }}
    >
      {children}
    </div>,
    document.body
  );
}
