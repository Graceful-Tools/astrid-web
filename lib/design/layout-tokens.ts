/**
 * The layout values a client component needs as numbers. Its own module, reading only `layout`
 * and `size`, for the reason ./motion-tokens.ts gives: importing `designTokens` from ./tokens
 * ships every theme's colours in the first load (scripts/check-route-bundle-budget.ts).
 */
import { layout, size } from '@/packages/astrid-design/tokens.resolved.json'

/**
 * The one size-class definition (ADEV-1021, EXCEPTIONS.md W1): compact below
 * `size-class-regular-min-width`, regular below `size-class-wide-min-width`, wide from there.
 * Width decides the layout and nothing else does. The user agent never does, and gestures go by
 * the pointer (`@media (pointer: coarse)`), not by the class.
 */
export const SIZE_CLASS_REGULAR_MIN_WIDTH = layout['size-class-regular-min-width']
export const SIZE_CLASS_WIDE_MIN_WIDTH = layout['size-class-wide-min-width']

export type SizeClass = 'compact' | 'regular' | 'wide'

export function sizeClassForWidth(width: number): SizeClass {
  if (width >= SIZE_CLASS_WIDE_MIN_WIDTH) return 'wide'
  if (width >= SIZE_CLASS_REGULAR_MIN_WIDTH) return 'regular'
  return 'compact'
}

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
