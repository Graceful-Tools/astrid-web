import { timingSafeEqual } from 'crypto'

/**
 * Compare a secret or signature from a request in constant time (Node runtime only).
 *
 * `===` stops at the first byte that differs, so its timing says how much of a guess is right.
 * `timingSafeEqual` THROWS when the lengths differ, and the value arrives in the request, so a
 * different length is answered here. A missing value never matches; the caller still has to
 * refuse when its own secret is not configured.
 */
export function safeEqual(given: string | null | undefined, expected: string): boolean {
  if (given == null) return false
  const left = Buffer.from(given)
  const right = Buffer.from(expected)
  return left.length === right.length && timingSafeEqual(left, right)
}
