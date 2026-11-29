'use client';

import React, { useCallback, useEffect, useRef } from 'react';

interface LandingSpotlightProps {
  children: React.ReactNode;
  className?: string;
}

export interface HeroRectBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

const FINE_POINTER_QUERY = '(any-pointer: fine)';
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

/**
 * Accepts only fine pointer interactions (mouse, trackpad via mouse, pen/stylus)
 * and rejects touch or unknown coarse inputs.
 */
export function isFinePointerType(pointerType: string): boolean {
  return pointerType === 'mouse' || pointerType === 'pen';
}

/**
 * Computes pointer coordinates relative to the hero container bounds, returning
 * null when the point lies outside the container (e.g. after scrolling away).
 */
export function computeSpotlightPosition(
  clientX: number,
  clientY: number,
  rect: HeroRectBounds
): { x: number; y: number } | null {
  if (rect.width <= 0 || rect.height <= 0) {
    return null;
  }
  const x = clientX - rect.left;
  const y = clientY - rect.top;
  if (x < 0 || y < 0 || x > rect.width || y > rect.height) {
    return null;
  }
  return { x, y };
}

function addMediaQueryListener(
  mql: MediaQueryList,
  listener: () => void
): () => void {
  if (typeof mql.addEventListener === 'function') {
    mql.addEventListener('change', listener);
    return () => mql.removeEventListener('change', listener);
  }
  mql.addListener(listener);
  return () => mql.removeListener(listener);
}

/**
 * Isolated subtle flashlight spotlight scoped strictly to the unauthenticated
 * landing hero container. Activates only for fine pointing devices (mouse,
 * trackpad, pen/stylus), respects prefers-reduced-motion, updates CSS custom
 * properties via requestAnimationFrame with zero React re-renders, and runs no
 * continuous animation loop when the pointer is stationary.
 */
export function LandingSpotlight({ children, className = '' }: LandingSpotlightProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const eligibleRef = useRef(false);
  const isActiveRef = useRef(false);
  const rafIdRef = useRef<number | null>(null);
  const pendingClientRef = useRef<{ x: number; y: number } | null>(null);
  const scrollCleanupRef = useRef<(() => void) | null>(null);

  const cancelPendingFrame = useCallback(() => {
    if (rafIdRef.current !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
  }, []);

  const detachScrollTracking = useCallback(() => {
    if (scrollCleanupRef.current) {
      scrollCleanupRef.current();
      scrollCleanupRef.current = null;
    }
  }, []);

  const deactivate = useCallback(() => {
    cancelPendingFrame();
    detachScrollTracking();
    isActiveRef.current = false;
    pendingClientRef.current = null;
    const el = containerRef.current;
    if (el) {
      el.setAttribute('data-spotlight-active', 'false');
    }
  }, [cancelPendingFrame, detachScrollTracking]);

  const flushPositionRef = useRef<() => void>(() => {});

  const flushPosition = useCallback(() => {
    rafIdRef.current = null;
    const el = containerRef.current;
    const coords = pendingClientRef.current;
    if (!el || !coords || !eligibleRef.current) {
      return;
    }

    const pos = computeSpotlightPosition(coords.x, coords.y, el.getBoundingClientRect());
    if (!pos) {
      deactivate();
      return;
    }

    el.style.setProperty('--spotlight-x', `${pos.x.toFixed(1)}px`);
    el.style.setProperty('--spotlight-y', `${pos.y.toFixed(1)}px`);

    if (!isActiveRef.current) {
      isActiveRef.current = true;
      el.setAttribute('data-spotlight-active', 'true');

      if (!scrollCleanupRef.current && typeof window !== 'undefined') {
        const handleViewportChange = () => {
          if (!isActiveRef.current || !pendingClientRef.current || !eligibleRef.current) {
            return;
          }
          if (rafIdRef.current === null) {
            rafIdRef.current = window.requestAnimationFrame(() => flushPositionRef.current());
          }
        };
        window.addEventListener('scroll', handleViewportChange, { passive: true });
        window.addEventListener('resize', handleViewportChange, { passive: true });
        scrollCleanupRef.current = () => {
          window.removeEventListener('scroll', handleViewportChange);
          window.removeEventListener('resize', handleViewportChange);
        };
      }
    }
  }, [deactivate]);

  useEffect(() => {
    flushPositionRef.current = flushPosition;
  }, [flushPosition]);

  const scheduleUpdate = useCallback(
    (clientX: number, clientY: number) => {
      if (!eligibleRef.current || typeof window === 'undefined') {
        return;
      }
      pendingClientRef.current = { x: clientX, y: clientY };
      if (rafIdRef.current === null) {
        rafIdRef.current = window.requestAnimationFrame(flushPosition);
      }
    },
    [flushPosition]
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }

    const finePointerMql = window.matchMedia(FINE_POINTER_QUERY);
    const reducedMotionMql = window.matchMedia(REDUCED_MOTION_QUERY);

    const syncEligibility = () => {
      const nextEligible = finePointerMql.matches && !reducedMotionMql.matches;
      eligibleRef.current = nextEligible;
      if (!nextEligible) {
        deactivate();
      }
    };

    syncEligibility();
    const removeFineListener = addMediaQueryListener(finePointerMql, syncEligibility);
    const removeMotionListener = addMediaQueryListener(reducedMotionMql, syncEligibility);

    return () => {
      removeFineListener();
      removeMotionListener();
      deactivate();
    };
  }, [deactivate]);

  const handlePointerEnter = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!isFinePointerType(event.pointerType)) {
      if (event.pointerType === 'touch') {
        deactivate();
      }
      return;
    }
    scheduleUpdate(event.clientX, event.clientY);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!isFinePointerType(event.pointerType)) {
      if (event.pointerType === 'touch') {
        deactivate();
      }
      return;
    }
    scheduleUpdate(event.clientX, event.clientY);
  };

  const handlePointerLeave = () => {
    deactivate();
  };

  return (
    <div
      ref={containerRef}
      data-spotlight-hero=""
      data-spotlight-active="false"
      onPointerEnter={handlePointerEnter}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      onPointerCancel={handlePointerLeave}
      className={`landing-spotlight-host relative ${className}`.trim()}
    >
      <div
        aria-hidden="true"
        data-spotlight-layer=""
        className="landing-spotlight-layer pointer-events-none absolute inset-0 overflow-hidden"
      >
        <div className="landing-spotlight-beam" />
        <div className="landing-spotlight-grid" />
        <div className="landing-spotlight-grain" />
      </div>
      {children}
    </div>
  );
}
