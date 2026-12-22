/**
 * `sheet.*`: what core's interaction spec says a bottom sheet looks like (ADEV-1017, ADEV-1088):
 * how long it takes to present, how far it dims what is behind it, and where its detent sits.
 * The drag-to-dismiss distance is `GESTURE.sheetDismissFraction` (./gesture-tokens.ts). Its own
 * module, so a route that opens no sheet does not ship them.
 */
import { state, timing } from '@/packages/astrid-design/tokens.resolved.json'

export const SHEET = {
  /** Core's detent: the share of the viewport height a sheet may take (quick add's sheet). */
  detent: state['quick-add-sheet-detent'],
  /** How dark the backdrop is, 0..1. */
  backdropDim: state['sheet-backdrop-dim'],
  presentMs: timing['sheet-present-ms'],
} as const
