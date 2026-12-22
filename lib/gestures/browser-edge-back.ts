/**
 * Whether the browser owns the left-edge swipe (ADEV-1087). iOS Safari in a tab navigates history
 * from the edge itself; our edge-back would fight it. An installed web app (standalone) has no
 * browser gesture, so the app's own edge swipe is the only back.
 */
export function isBrowserOwnedEdgeBack(): boolean {
  if (typeof window === 'undefined') return false
  if (!/iP(hone|ad|od)/.test(navigator.userAgent)) return false
  const standalone = window.matchMedia?.('(display-mode: standalone)').matches
    || (navigator as Navigator & { standalone?: boolean }).standalone === true
  return !standalone
}
