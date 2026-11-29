export type OverlaySide = 'top' | 'bottom' | 'left' | 'right';
export type OverlayAlign = 'start' | 'end';
export type OverlayPlacement =
  | 'bottom-start'
  | 'bottom-end'
  | 'top-start'
  | 'top-end'
  | 'right-start'
  | 'left-start';

export interface RectBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface SizeDimensions {
  width: number;
  height: number;
}

export interface ViewportMetrics {
  width: number;
  height: number;
  offsetLeft: number;
  offsetTop: number;
}

export interface AnchoredPositionOptions {
  anchorRect: RectBounds;
  floatingSize: SizeDimensions;
  viewport: ViewportMetrics;
  preferredPlacement?: OverlayPlacement;
  offset?: number;
  padding?: number;
  minMaxHeight?: number;
  allowSideFallback?: boolean;
}

export interface AnchoredPositionResult {
  top: number;
  left: number;
  maxWidth: number;
  maxHeight: number;
  placement: OverlayPlacement;
  side: OverlaySide;
}

export interface PointerPositionOptions {
  point: { x: number; y: number };
  floatingSize: SizeDimensions;
  viewport: ViewportMetrics;
  offset?: number;
  padding?: number;
}

export interface PointerPositionResult {
  top: number;
  left: number;
  maxWidth: number;
  maxHeight: number;
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}

/**
 * Reads live visual viewport dimensions when available so mobile on-screen
 * keyboards and browser pinch-zoom are accurately reflected in popup clamping.
 */
export function getViewportMetrics(): ViewportMetrics {
  if (typeof window === 'undefined') {
    return { width: 1280, height: 800, offsetLeft: 0, offsetTop: 0 };
  }
  const vv = window.visualViewport;
  if (vv) {
    return {
      width: vv.width,
      height: vv.height,
      offsetLeft: vv.offsetLeft,
      offsetTop: vv.offsetTop,
    };
  }
  return {
    width: document.documentElement.clientWidth || window.innerWidth,
    height: document.documentElement.clientHeight || window.innerHeight,
    offsetLeft: 0,
    offsetTop: 0,
  };
}

/**
 * Finds all scrollable ancestors of an element (plus window/document) so
 * anchored overlays stay locked to triggers inside scrollable regions.
 */
export function getScrollParents(element: Element | null): Array<Element | Window> {
  if (typeof window === 'undefined' || !element) return [];
  const parents: Array<Element | Window> = [window];
  const overflowPattern = /(auto|scroll|overlay)/;
  let current: Element | null = element.parentElement;

  while (current && current !== document.body && current !== document.documentElement) {
    const style = window.getComputedStyle(current);
    if (
      overflowPattern.test(style.overflow) ||
      overflowPattern.test(style.overflowY) ||
      overflowPattern.test(style.overflowX)
    ) {
      parents.push(current);
    }
    current = current.parentElement;
  }

  return parents;
}

function parsePlacement(placement: OverlayPlacement): { side: OverlaySide; align: OverlayAlign } {
  const [side, align] = placement.split('-') as [OverlaySide, OverlayAlign];
  return { side, align };
}

/**
 * Computes viewport-aware floating coordinates relative to an anchor element:
 * - Prefers alignment with the trigger edge
 * - Automatically flips when space is insufficient on the preferred side
 * - Falls back to adjacent horizontal side placement if configured and needed
 * - Shifts horizontally/vertically within safe viewport padding
 * - Exposes dynamic maxWidth / maxHeight so overlays never overflow the viewport
 */
export function computeAnchoredPosition({
  anchorRect,
  floatingSize,
  viewport,
  preferredPlacement = 'bottom-start',
  offset = 8,
  padding = 12,
  minMaxHeight = 200,
  allowSideFallback = false,
}: AnchoredPositionOptions): AnchoredPositionResult {
  const vpLeft = viewport.offsetLeft;
  const vpTop = viewport.offsetTop;
  const vpRight = vpLeft + viewport.width;
  const vpBottom = vpTop + viewport.height;

  const maxWidth = Math.max(160, viewport.width - padding * 2);
  const effectiveWidth = Math.min(floatingSize.width || maxWidth, maxWidth);
  const desiredHeight = floatingSize.height || 0;

  const { side: prefSide, align: prefAlign } = parsePlacement(preferredPlacement);

  const spaceBelow = vpBottom - padding - (anchorRect.bottom + offset);
  const spaceAbove = anchorRect.top - offset - (vpTop + padding);
  const spaceRight = vpRight - padding - (anchorRect.right + offset);
  const spaceLeft = anchorRect.left - offset - (vpLeft + padding);

  let chosenSide: OverlaySide = prefSide;

  if (prefSide === 'bottom' || prefSide === 'top') {
    const prefSpace = prefSide === 'bottom' ? spaceBelow : spaceAbove;
    const oppSide: OverlaySide = prefSide === 'bottom' ? 'top' : 'bottom';
    const oppSpace = prefSide === 'bottom' ? spaceAbove : spaceBelow;

    if (desiredHeight > prefSpace) {
      if (oppSpace >= desiredHeight || oppSpace > prefSpace) {
        chosenSide = oppSide;
      }
    }

    const bestVerticalSpace = chosenSide === 'bottom' ? spaceBelow : spaceAbove;
    if (allowSideFallback && desiredHeight > bestVerticalSpace && bestVerticalSpace < 340) {
      if (spaceLeft >= effectiveWidth) {
        chosenSide = 'left';
      } else if (spaceRight >= effectiveWidth) {
        chosenSide = 'right';
      }
    }
  } else {
    const prefSpace = prefSide === 'right' ? spaceRight : spaceLeft;
    const oppSide: OverlaySide = prefSide === 'right' ? 'left' : 'right';
    const oppSpace = prefSide === 'right' ? spaceLeft : spaceRight;

    if (effectiveWidth > prefSpace && oppSpace > prefSpace) {
      chosenSide = oppSide;
    }
  }

  let top = vpTop + padding;
  let left = vpLeft + padding;
  let maxHeight = Math.max(minMaxHeight, viewport.height - padding * 2);
  let chosenAlign: OverlayAlign = prefAlign;

  if (chosenSide === 'bottom' || chosenSide === 'top') {
    const availableHeight = Math.max(
      minMaxHeight,
      chosenSide === 'bottom' ? spaceBelow : spaceAbove
    );
    maxHeight = Math.min(availableHeight, viewport.height - padding * 2);

    const renderedHeight = desiredHeight > 0 ? Math.min(desiredHeight, maxHeight) : maxHeight;

    if (chosenSide === 'bottom') {
      top = anchorRect.bottom + offset;
      if (top + renderedHeight > vpBottom - padding) {
        top = Math.max(vpTop + padding, vpBottom - padding - renderedHeight);
      }
    } else {
      top = anchorRect.top - offset - renderedHeight;
      if (top < vpTop + padding) {
        top = vpTop + padding;
      }
    }

    const startLeft = anchorRect.left;
    const endLeft = anchorRect.right - effectiveWidth;
    const startFits =
      startLeft >= vpLeft + padding && startLeft + effectiveWidth <= vpRight - padding;
    const endFits =
      endLeft >= vpLeft + padding && endLeft + effectiveWidth <= vpRight - padding;

    if (prefAlign === 'end') {
      if (!endFits && startFits) {
        chosenAlign = 'start';
      }
    } else if (!startFits && endFits) {
      chosenAlign = 'end';
    }

    const rawLeft = chosenAlign === 'end' ? endLeft : startLeft;
    left = clamp(rawLeft, vpLeft + padding, vpRight - padding - effectiveWidth);
  } else {
    maxHeight = Math.max(minMaxHeight, viewport.height - padding * 2);
    const renderedHeight = desiredHeight > 0 ? Math.min(desiredHeight, maxHeight) : maxHeight;
    left =
      chosenSide === 'right'
        ? anchorRect.right + offset
        : anchorRect.left - offset - effectiveWidth;
    left = clamp(left, vpLeft + padding, vpRight - padding - effectiveWidth);
    top = clamp(anchorRect.top, vpTop + padding, vpBottom - padding - renderedHeight);
    chosenAlign = 'start';
  }

  const finalPlacement =
    chosenSide === 'left' || chosenSide === 'right'
      ? (`${chosenSide}-start` as OverlayPlacement)
      : (`${chosenSide}-${chosenAlign}` as OverlayPlacement);

  return {
    top: Math.round(top),
    left: Math.round(left),
    maxWidth: Math.round(maxWidth),
    maxHeight: Math.round(maxHeight),
    placement: finalPlacement,
    side: chosenSide,
  };
}

/**
 * Computes viewport-clamped position for pointer-invoked context menus.
 */
export function computePointerPosition({
  point,
  floatingSize,
  viewport,
  offset = 4,
  padding = 12,
}: PointerPositionOptions): PointerPositionResult {
  const vpLeft = viewport.offsetLeft;
  const vpTop = viewport.offsetTop;
  const vpRight = vpLeft + viewport.width;
  const vpBottom = vpTop + viewport.height;

  const maxWidth = Math.max(160, viewport.width - padding * 2);
  const maxHeight = Math.max(160, viewport.height - padding * 2);
  const width = Math.min(floatingSize.width || 220, maxWidth);
  const height = Math.min(floatingSize.height || 180, maxHeight);

  let left = point.x + offset;
  if (left + width > vpRight - padding) {
    left = point.x - offset - width;
  }
  left = clamp(left, vpLeft + padding, vpRight - padding - width);

  let top = point.y + offset;
  if (top + height > vpBottom - padding) {
    top = point.y - offset - height;
  }
  top = clamp(top, vpTop + padding, vpBottom - padding - height);

  return {
    top: Math.round(top),
    left: Math.round(left),
    maxWidth: Math.round(maxWidth),
    maxHeight: Math.round(maxHeight),
  };
}
