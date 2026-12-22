/**
 * The motion durations a client component needs as numbers (a `setTimeout`
 * that has to match a CSS transition). Its own module, reading only `motion`,
 * so a component that wants one duration does not ship every theme's colours
 * in its first load, as importing `designTokens` from ./tokens does
 * (the route bundle budget, scripts/check-route-bundle-budget.ts).
 */
import { motion, state, timing } from '@/packages/astrid-design/tokens.resolved.json'

/**
 * `sheet.*`: what core's interaction spec says a bottom sheet looks like (ADEV-1017, ADEV-1088):
 * the detent (the share of the viewport height a sheet may take), how dark the backdrop is
 * (0..1) and how long it takes to present. Here, not in a module of its own, because a second
 * module reading the token JSON puts another copy of it in the first load.
 */
export const SHEET = {
  detent: state['quick-add-sheet-detent'],
  backdropDim: state['sheet-backdrop-dim'],
  presentMs: timing['sheet-present-ms'],
} as const

/** `motion.panel`: how long the task panel takes to slide in or out, in ms. */
export const PANEL_MOTION_MS: number = motion.panel.ms

/** `timing.nav-push-ms`: a screen pushing in (list → task details), in ms. */
export const NAV_PUSH_MS: number = timing['nav-push-ms']
/** `timing.nav-pop-ms`: a screen popping off (back to the list), in ms. */
export const NAV_POP_MS: number = timing['nav-pop-ms']
