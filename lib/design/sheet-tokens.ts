/**
 * What core's interaction spec says a bottom sheet looks like (ADEV-1017, ADEV-1088): the detent
 * (the share of the viewport height a sheet may take), how dark the backdrop is (0..1) and how
 * long it takes to present. Its own module, so only a route that opens a sheet ships it.
 */
import { state, timing } from '@/packages/astrid-design/tokens.client.json'

export const SHEET = {
  detent: state['quick-add-sheet-detent'],
  backdropDim: state['sheet-backdrop-dim'],
  presentMs: timing['sheet-present-ms'],
} as const
