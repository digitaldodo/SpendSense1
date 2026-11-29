'use client';

export type OverlayKind = 'popover' | 'panel' | 'modal' | 'dialog';

export interface OverlayStackEntry {
  id: string;
  kind: OverlayKind;
  lockScroll: boolean;
  zIndex?: number;
  closeOnEscape?: boolean;
  closeOnOutsideClick?: boolean;
  onDismiss?: () => void;
  getOverlayElement?: () => HTMLElement | null;
  getAnchorElement?: () => HTMLElement | null;
  restoreFocusTo?: HTMLElement | null;
}

const KIND_BASE_Z_INDEX: Record<OverlayKind, number> = {
  popover: 50,
  panel: 55,
  modal: 60,
  dialog: 70,
};

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
    if (el.hasAttribute('disabled') || el.getAttribute('aria-hidden') === 'true') {
      return false;
    }
    return el.offsetParent !== null || window.getComputedStyle(el).position === 'fixed';
  });
}

export function trapFocusOnTab(event: KeyboardEvent, container: HTMLElement): void {
  if (event.key !== 'Tab') return;
  const focusable = getFocusableElements(container);
  if (focusable.length === 0) {
    event.preventDefault();
    container.focus();
    return;
  }

  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const active = document.activeElement as HTMLElement | null;

  if (event.shiftKey) {
    if (!active || active === first || !container.contains(active)) {
      event.preventDefault();
      last.focus();
    }
  } else if (!active || active === last || !container.contains(active)) {
    event.preventDefault();
    first.focus();
  }
}

interface SavedScrollStyles {
  htmlOverflow: string;
  bodyOverflow: string;
  bodyPaddingRight: string;
}

class OverlayStackManager {
  private entries: OverlayStackEntry[] = [];
  private listenersAttached = false;
  private savedScrollStyles: SavedScrollStyles | null = null;
  private counter = 0;

  public nextId(prefix: string): string {
    this.counter += 1;
    return `${prefix}-${this.counter}`;
  }

  public register(entry: OverlayStackEntry): { zIndex: number; unregister: () => void } {
    const existingIndex = this.entries.findIndex((item) => item.id === entry.id);
    if (existingIndex >= 0) {
      this.entries.splice(existingIndex, 1);
    }

    const prevTopZ = this.entries.reduce(
      (maxZ, item) => Math.max(maxZ, item.zIndex ?? KIND_BASE_Z_INDEX[item.kind]),
      48
    );
    const zIndex = Math.max(KIND_BASE_Z_INDEX[entry.kind], prevTopZ + 2);
    this.entries.push({ ...entry, zIndex });

    this.syncListeners();
    this.syncScrollLock();

    return {
      zIndex,
      unregister: () => this.unregister(entry.id),
    };
  }

  public update(id: string, patch: Partial<OverlayStackEntry>): void {
    const entry = this.entries.find((item) => item.id === id);
    if (!entry) return;
    const scrollChanged = patch.lockScroll !== undefined && patch.lockScroll !== entry.lockScroll;
    Object.assign(entry, patch);
    if (scrollChanged) {
      this.syncScrollLock();
    }
  }

  public unregister(id: string, shouldRestoreFocus = true): void {
    const idx = this.entries.findIndex((item) => item.id === id);
    if (idx === -1) return;

    const [removed] = this.entries.splice(idx, 1);
    this.syncListeners();
    this.syncScrollLock();

    if (shouldRestoreFocus && removed?.restoreFocusTo && removed.restoreFocusTo.isConnected) {
      const target = removed.restoreFocusTo;
      // Restore focus asynchronously after the overlay DOM unmounts
      window.requestAnimationFrame(() => {
        if (target.isConnected) {
          target.focus({ preventScroll: true });
        }
      });
    }
  }

  public isTop(id: string): boolean {
    if (this.entries.length === 0) return false;
    return this.entries[this.entries.length - 1].id === id;
  }

  public getStackSize(): number {
    return this.entries.length;
  }

  private syncListeners(): void {
    if (typeof document === 'undefined') return;
    if (this.entries.length > 0 && !this.listenersAttached) {
      document.addEventListener('keydown', this.handleKeyDown, true);
      document.addEventListener('pointerdown', this.handlePointerDown, true);
      this.listenersAttached = true;
    } else if (this.entries.length === 0 && this.listenersAttached) {
      document.removeEventListener('keydown', this.handleKeyDown, true);
      document.removeEventListener('pointerdown', this.handlePointerDown, true);
      this.listenersAttached = false;
    }
  }

  private syncScrollLock(): void {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    const needsLock = this.entries.some((entry) => entry.lockScroll);

    if (needsLock && !this.savedScrollStyles) {
      const docEl = document.documentElement;
      const body = document.body;
      const scrollbarWidth = Math.max(0, window.innerWidth - docEl.clientWidth);

      this.savedScrollStyles = {
        htmlOverflow: docEl.style.overflow,
        bodyOverflow: body.style.overflow,
        bodyPaddingRight: body.style.paddingRight,
      };

      docEl.style.overflow = 'hidden';
      body.style.overflow = 'hidden';
      if (scrollbarWidth > 0) {
        const computedPadding = Number.parseFloat(window.getComputedStyle(body).paddingRight) || 0;
        body.style.paddingRight = `${computedPadding + scrollbarWidth}px`;
      }
    } else if (!needsLock && this.savedScrollStyles) {
      const docEl = document.documentElement;
      const body = document.body;
      docEl.style.overflow = this.savedScrollStyles.htmlOverflow;
      body.style.overflow = this.savedScrollStyles.bodyOverflow;
      body.style.paddingRight = this.savedScrollStyles.bodyPaddingRight;
      this.savedScrollStyles = null;
    }
  }

  private handleKeyDown = (event: KeyboardEvent): void => {
    if (this.entries.length === 0) return;
    const top = this.entries[this.entries.length - 1];
    if (event.key === 'Escape' && top.closeOnEscape !== false && top.onDismiss) {
      event.preventDefault();
      event.stopPropagation();
      top.onDismiss();
    }
  };

  private handlePointerDown = (event: PointerEvent): void => {
    if (this.entries.length === 0) return;
    const top = this.entries[this.entries.length - 1];
    if (top.closeOnOutsideClick === false || !top.onDismiss) return;

    const target = event.target as Node | null;
    if (!target) return;

    const overlayEl = top.getOverlayElement?.();
    if (overlayEl && overlayEl.contains(target)) {
      return;
    }

    const anchorEl = top.getAnchorElement?.();
    if (anchorEl && anchorEl.contains(target)) {
      return;
    }

    top.onDismiss();
  };
}

export const overlayStack = new OverlayStackManager();
