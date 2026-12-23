/**
 * The motion durations a client component needs as numbers (a `setTimeout`
 * that has to match a CSS transition). Read from tokens.client.json, never
 * tokens.resolved.json: a JSON module ships whole, so one duration would put
 * every theme's colours in the first load, as importing `designTokens` from
 * ./tokens does (scripts/check-route-bundle-budget.ts, ADEV-1088).
 */
import { motion, timing } from '@/packages/astrid-design/tokens.client.json'

/** `motion.panel`: how long the task panel takes to slide in or out, in ms. */
export const PANEL_MOTION_MS: number = motion.panel.ms

/** `timing.nav-push-ms`: a screen pushing in (list → task details), in ms. */
export const NAV_PUSH_MS: number = timing['nav-push-ms']
/** `timing.nav-pop-ms`: a screen popping off (back to the list), in ms. */
export const NAV_POP_MS: number = timing['nav-pop-ms']
