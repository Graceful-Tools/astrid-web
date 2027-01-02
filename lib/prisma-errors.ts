/**
 * What a failed write means, whichever Prisma client made it (ADEV-1722).
 *
 * Prisma 7 and Prisma 8 report the same failure differently, and a check written for one turns a
 * handled duplicate into a 500 once its query moves to the other. So nothing else names the codes.
 * tests/integration/postgres/prisma8-shared-pieces-adev-1722.test.ts holds this to what both clients
 * really throw.
 *
 * Read by shape, not `instanceof`: that would load Prisma 8 for every caller, and this file is
 * imported by code that has not moved.
 */

/** PostgreSQL's own code for a broken unique constraint, which Prisma 8 passes on. */
const UNIQUE_VIOLATION = '23505'

const field = (error: unknown, name: string): unknown =>
  error !== null && typeof error === 'object' ? (error as Record<string, unknown>)[name] : undefined

/** The row already exists: another request created it first, or this one is a retry. */
export function isUniqueConstraintError(error: unknown): boolean {
  if (field(error, 'code') === 'P2002') return true
  return field(error, 'name') === 'SqlQueryError' && field(error, 'sqlState') === UNIQUE_VIOLATION
}

/**
 * A row the write needed is not there.
 *
 * Prisma 8 throws this only for a related row (`connect`). Its `updateFirst`, `deleteFirst` and
 * `first` answer `null` where Prisma 7's `update`, `delete` and `findUniqueOrThrow` throw, so a
 * moved query has to check for `null` as well.
 */
export function isNotFoundError(error: unknown): boolean {
  const code = field(error, 'code')
  return code === 'P2025' || code === 'ORM.RELATION_ROW_MISSING'
}
