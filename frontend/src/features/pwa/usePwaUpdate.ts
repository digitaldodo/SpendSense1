'use client';

import { useEffect, useRef, useCallback, useState } from 'react';
import {
  isCriticalOperationActive,
  onCriticalOperationChange,
} from './critical-operation';
import { getApplicationRuntimeMode } from '@/lib/platform-mode';

export interface PwaUpdateOptions {
  checkIntervalMs?: number; // Default: 5 minutes (300,000 ms)
  throttleMs?: number; // Minimum time between checks (default: 30,000 ms)
}

function isUserInteracting(): boolean {
  if (typeof document === 'undefined') return false;
  const active = document.activeElement;
  if (active && ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName)) {
    return true;
  }
  return Boolean(document.querySelector('[role="dialog"]'));
}

function queryWorkerVersion(worker: ServiceWorker | null, timeoutMs = 1000): Promise<string | null> {
  if (!worker || typeof MessageChannel === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, timeoutMs);
    try {
      const channel = new MessageChannel();
      channel.port1.onmessage = (event) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const ver = event.data && typeof event.data.version === 'string' ? event.data.version : null;
        resolve(ver);
      };
      worker.postMessage({ type: 'GET_VERSION' }, [channel.port2]);
    } catch {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(null);
      }
    }
  });
}

function collectLoadedShellUrls(): string[] {
  if (typeof document === 'undefined') return [];
  const urls = new Set<string>();
  document.querySelectorAll('script[src*="/_next/static/"]').forEach((el) => {
    const src = el.getAttribute('src');
    if (src) {
      try {
        const parsed = new URL(src, window.location.origin);
        if (parsed.origin === window.location.origin && parsed.pathname.startsWith('/_next/static/')) {
          urls.add(parsed.pathname);
        }
      } catch {
        // ignore invalid src
      }
    }
  });
  document.querySelectorAll('link[rel="stylesheet"][href*="/_next/static/"]').forEach((el) => {
    const href = el.getAttribute('href');
    if (href) {
      try {
        const parsed = new URL(href, window.location.origin);
        if (parsed.origin === window.location.origin && parsed.pathname.startsWith('/_next/static/')) {
          urls.add(parsed.pathname);
        }
      } catch {
        // ignore invalid href
      }
    }
  });
  return [...urls];
}

/**
 * Hook providing service worker registration and safe, non-disruptive background updates.
 * Supports both mobile and desktop installed PWAs while keeping browser sessions classified
 * separately so offline ledger shells only activate in standalone installed windows.
 */
export function usePwaUpdate(options: PwaUpdateOptions = {}) {
  const {
    checkIntervalMs = 5 * 60 * 1000, // 5 minutes
    throttleMs = 30 * 1000, // 30 seconds
  } = options;

  const registrationRef = useRef<ServiceWorkerRegistration | null>(null);
  const lastCheckTimeRef = useRef<number>(0);
  const currentBuildIdRef = useRef<string | null>(null);
  const waitingWorkerRef = useRef<ServiceWorker | null>(null);
  const activationRequestedRef = useRef<WeakSet<ServiceWorker>>(new WeakSet());
  const pendingReloadRef = useRef<boolean>(false);
  const hasLoadedControllerRef = useRef<boolean>(false);
  const dismissedForBuildRef = useRef<string | null>(null);
  const [updateReady, setUpdateReady] = useState(false);

  const warmShellAssets = useCallback((worker: ServiceWorker | null) => {
    if (!worker) return;
    const urls = collectLoadedShellUrls();
    if (urls.length === 0) return;
    try {
      worker.postMessage({ type: 'CACHE_SHELL_ASSETS', urls });
    } catch {
      // ignore messaging errors
    }
  }, []);

  const surfaceUpdateBanner = useCallback((targetBuildId?: string | null) => {
    if (targetBuildId && dismissedForBuildRef.current === targetBuildId) {
      return;
    }
    setUpdateReady(true);
  }, []);

  const activateWaitingWorker = useCallback(
    (worker: ServiceWorker) => {
      if (!worker || worker.state === 'redundant') return;
      if (activationRequestedRef.current.has(worker)) return;
      activationRequestedRef.current.add(worker);

      if (isCriticalOperationActive() || isUserInteracting()) {
        console.log('[PWA Update] Deferring update activation: user operation in progress');
        surfaceUpdateBanner(currentBuildIdRef.current);
        const unsubscribe = onCriticalOperationChange((isBusy) => {
          if (!isBusy) {
            unsubscribe();
            if (worker.state === 'redundant') return;
            console.log('[PWA Update] Critical operation completed. Activating waiting worker.');
            worker.postMessage({ type: 'SKIP_WAITING' });
          }
        });
        return;
      }

      console.log('[PWA Update] Activating new service worker version');
      worker.postMessage({ type: 'SKIP_WAITING' });
    },
    [surfaceUpdateBanner]
  );

  const checkForUpdate = useCallback(
    async (force = false) => {
      if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;

      const now = Date.now();
      if (!force && now - lastCheckTimeRef.current < throttleMs) {
        return;
      }
      lastCheckTimeRef.current = now;

      try {
        const reg =
          registrationRef.current ?? (await navigator.serviceWorker.getRegistration()) ?? null;
        if (reg) {
          registrationRef.current = reg;
        }

        // 1. Check /api/version for deployment updates & verify active worker version
        try {
          const res = await fetch(`/api/version?_=${now}`, {
            cache: 'no-store',
            headers: { Pragma: 'no-cache' },
          });
          if (res.ok) {
            const data = (await res.json()) as { buildId?: string };
            if (data.buildId) {
              if (!currentBuildIdRef.current) {
                try {
                  currentBuildIdRef.current = localStorage.getItem('arth_build_id');
                } catch {
                  currentBuildIdRef.current = null;
                }
              }

              const activeController = navigator.serviceWorker.controller;
              const activeSwVersion = await queryWorkerVersion(activeController);
              const controllerLagging = Boolean(
                activeController && activeSwVersion && activeSwVersion !== data.buildId
              );
              const storedDiffers = Boolean(
                currentBuildIdRef.current && currentBuildIdRef.current !== data.buildId
              );

              if (controllerLagging || storedDiffers) {
                console.log(
                  `[PWA Update] New deployment detected (client=${activeSwVersion ?? currentBuildIdRef.current} -> live=${data.buildId}).`
                );
                if (reg) {
                  await reg.update();
                  if (reg.waiting) {
                    waitingWorkerRef.current = reg.waiting;
                    surfaceUpdateBanner(data.buildId);
                    activateWaitingWorker(reg.waiting);
                    return;
                  }
                  const installing = reg.installing;
                  if (installing) {
                    installing.addEventListener('statechange', () => {
                      if (installing.state === 'installed' && navigator.serviceWorker.controller) {
                        const readyWorker = reg.waiting || installing;
                        waitingWorkerRef.current = readyWorker;
                        surfaceUpdateBanner(data.buildId);
                        activateWaitingWorker(readyWorker);
                      }
                    });
                  }
                }
                if (controllerLagging) {
                  surfaceUpdateBanner(data.buildId);
                  return;
                }
              }

              currentBuildIdRef.current = data.buildId;
              try {
                localStorage.setItem('arth_build_id', data.buildId);
              } catch {
                // Persistent comparison is an enhancement; SW checks still work.
              }
            }
          }
        } catch {
          // Network failure; proceed with standard SW update check
        }

        // 2. Trigger browser native service worker update
        if (reg) {
          await reg.update();
          if (reg.waiting) {
            waitingWorkerRef.current = reg.waiting;
            surfaceUpdateBanner(currentBuildIdRef.current);
            activateWaitingWorker(reg.waiting);
          }
        }
      } catch (err) {
        console.warn('[PWA Update] Error checking for updates:', err);
      }
    },
    [activateWaitingWorker, surfaceUpdateBanner, throttleMs]
  );

  const applyUpdate = useCallback(() => {
    if (typeof window === 'undefined') return;
    if (isCriticalOperationActive()) {
      pendingReloadRef.current = true;
      return;
    }

    const waiting = waitingWorkerRef.current ?? registrationRef.current?.waiting ?? null;
    if (waiting && waiting.state !== 'redundant') {
      activationRequestedRef.current.add(waiting);
      try {
        sessionStorage.removeItem('arth_last_sw_reload');
      } catch {
        // ignore storage errors
      }
      waiting.postMessage({ type: 'SKIP_WAITING' });
      return;
    }

    try {
      sessionStorage.setItem('arth_last_sw_reload', String(Date.now()));
    } catch {
      // ignore storage errors
    }
    window.location.reload();
  }, []);

  const dismissUpdate = useCallback(() => {
    dismissedForBuildRef.current = currentBuildIdRef.current;
    setUpdateReady(false);
  }, []);

  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      !('serviceWorker' in navigator) ||
      process.env.NODE_ENV === 'test'
    ) {
      return;
    }

    hasLoadedControllerRef.current = Boolean(navigator.serviceWorker.controller);

    const classifyClient = () => {
      const runtimeMode = getApplicationRuntimeMode();
      const message = { type: 'CLASSIFY_CLIENT', runtimeMode };
      navigator.serviceWorker.controller?.postMessage(message);
      registrationRef.current?.active?.postMessage(message);
      warmShellAssets(navigator.serviceWorker.controller ?? registrationRef.current?.active ?? null);
    };

    let isMounted = true;
    let refreshTriggered = false;

    const executeSafeReload = () => {
      if (refreshTriggered) return;

      const lastReload = Number(sessionStorage.getItem('arth_last_sw_reload') || 0);
      if (Date.now() - lastReload < 10000) {
        console.warn('[PWA Update] Reload suppressed: cooldown active');
        surfaceUpdateBanner(currentBuildIdRef.current);
        return;
      }

      refreshTriggered = true;
      sessionStorage.setItem('arth_last_sw_reload', String(Date.now()));
      console.log('[PWA Update] Reloading to activate updated version.');
      window.location.reload();
    };

    const handleControllerChange = () => {
      classifyClient();
      if (!hasLoadedControllerRef.current) {
        hasLoadedControllerRef.current = true;
        return;
      }

      if (refreshTriggered) return;

      if (isCriticalOperationActive() || isUserInteracting()) {
        console.log('[PWA Update] Deferring reload: user is currently editing or saving data');
        pendingReloadRef.current = true;
        surfaceUpdateBanner(currentBuildIdRef.current);

        const unsubscribe = onCriticalOperationChange((isBusy) => {
          if (!isBusy && !isUserInteracting() && pendingReloadRef.current && !refreshTriggered) {
            unsubscribe();
            pendingReloadRef.current = false;
            executeSafeReload();
          }
        });
        return;
      }

      executeSafeReload();
    };

    navigator.serviceWorker.addEventListener('controllerchange', handleControllerChange);

    // Re-classify client if browser transitions into standalone display mode after installation
    let standaloneQuery: MediaQueryList | null = null;
    try {
      standaloneQuery = window.matchMedia('(display-mode: standalone)');
      standaloneQuery.addEventListener('change', classifyClient);
    } catch {
      standaloneQuery = null;
    }
    window.addEventListener('appinstalled', classifyClient);

    // Register /sw.js across supported origins so PWA installability and precached offline
    // shells are ready for both mobile and Windows/desktop standalone installs.
    navigator.serviceWorker
      .register('/sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        if (!isMounted) return;
        registrationRef.current = reg;
        classifyClient();

        if (reg.waiting) {
          waitingWorkerRef.current = reg.waiting;
          surfaceUpdateBanner(currentBuildIdRef.current);
          activateWaitingWorker(reg.waiting);
        }

        reg.addEventListener('updatefound', () => {
          const newWorker = reg.installing;
          if (!newWorker) return;

          newWorker.addEventListener('statechange', () => {
            if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
              console.log('[PWA Update] New service worker installed and waiting.');
              waitingWorkerRef.current = newWorker;
              surfaceUpdateBanner(currentBuildIdRef.current);
              activateWaitingWorker(newWorker);
            }
          });
        });
      })
      .catch((err) => {
        console.warn('[PWA Update] Service Worker registration failed:', err);
      });

    void checkForUpdate();

    const intervalId = setInterval(() => {
      void checkForUpdate();
    }, checkIntervalMs);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        classifyClient();
        void checkForUpdate();
      }
    };

    const handleFocus = () => {
      void checkForUpdate();
    };

    const handleOnline = () => {
      void checkForUpdate(true);
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('online', handleOnline);

    return () => {
      isMounted = false;
      clearInterval(intervalId);
      navigator.serviceWorker.removeEventListener('controllerchange', handleControllerChange);
      standaloneQuery?.removeEventListener('change', classifyClient);
      window.removeEventListener('appinstalled', classifyClient);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('online', handleOnline);
    };
  }, [activateWaitingWorker, checkForUpdate, checkIntervalMs, surfaceUpdateBanner, warmShellAssets]);

  return {
    checkForUpdate,
    updateReady,
    applyUpdate,
    dismissUpdate,
  };
}
