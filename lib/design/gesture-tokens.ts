/**
 * `gesture.*`: the thresholds core's interaction spec reads from the iPhone and iPad apps
 * (ADEV-1017). Distances are points (CSS px), velocities px/s, `longPressMs` ms. A swipe, drag
 * or edge-pan handler takes its commit distance from here, never a literal of its own.
 *
 * Its own module, so a route that does not use a gesture does not ship them
 * (./motion-tokens.ts is in the first load of the list route, which sits at its bundle ceiling).
 */
import { gesture } from '@/packages/astrid-design/tokens.resolved.json'

export const GESTURE = {
  contextMenuPressMs: gesture['context-menu-press-ms'],
  drawerCloseDistance: gesture['drawer-close-distance'],
  drawerClosePredicted: gesture['drawer-close-predicted'],
  drawerDragMinDistance: gesture['drawer-drag-min-distance'],
  edgeCommitVelocity: gesture['edge-commit-velocity'],
  edgeZone: gesture['edge-zone'],
  keyboardDismissDrag: gesture['keyboard-dismiss-drag'],
  longPressMs: gesture['long-press-ms'],
  longPressSlop: gesture['long-press-slop'],
  navPopCommitFraction: gesture['nav-pop-commit-fraction'],
  sheetDismissFraction: gesture['sheet-dismiss-fraction'],
  swipeCommitDistance: gesture['swipe-commit-distance'],
  swipeCommitPredicted: gesture['swipe-commit-predicted'],
  swipeMinDistance: gesture['swipe-min-distance'],
} as const
