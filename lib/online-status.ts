// Whether this browser has a connection. Imports nothing on purpose: every page's first load
// carries it (ADEV-1603), and lib/offline-sync brings the offline database along.

/**
 * Helper to check if we should use offline mode
 */
export function isOfflineMode(): boolean {
  return typeof window !== 'undefined' && !navigator.onLine
}

/**
 * Helper to wait for online status
 */
export function waitForOnline(): Promise<void> {
  if (navigator.onLine) {
    return Promise.resolve()
  }

  return new Promise(resolve => {
    window.addEventListener('online', () => resolve(), { once: true })
  })
}
