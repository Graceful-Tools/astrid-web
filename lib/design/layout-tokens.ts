/**
 * The layout values a client component needs as numbers. Its own module, reading only `layout`
 * and `size`, for the reason ./motion-tokens.ts gives: importing `designTokens` from ./tokens
 * ships every theme's colours in the first load (scripts/check-route-bundle-budget.ts).
 */
import { layout, size } from '@/packages/astrid-design/tokens.resolved.json'

/**
 * The leading control's side, in px, for the places that need a number (an
 * image's intrinsic size). In a class use `w-leading-control h-leading-control`,
 * which reads the same token as a custom property.
 */
export const LEADING_CONTROL_SIZE = size.comfortable['leading-control']

/**
 * The gap between two board cards, in px, for the windowed column that spaces its rows by number
 * (ADEV-838 B10): comfortable on touch, compact with a pointer, as `--board-card-gap` decides.
 */
export function boardCardGap(coarsePointer: boolean): number {
  return layout[coarsePointer ? 'comfortable' : 'compact']['board-card-gap']
}
