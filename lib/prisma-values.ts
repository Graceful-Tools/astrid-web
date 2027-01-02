/**
 * Prisma throws on a key set to `undefined` (`strictUndefinedChecks`, ADEV-1721), so a write leaves
 * the key out instead. These are for values being WRITTEN. Never wrap a `where` in `definedOnly`:
 * dropping a missing id from a filter is the bug the check exists to stop. Require the id, or add an
 * optional filter with `...(value ? { key: value } : {})`.
 */
import type { Prisma } from '@prisma/client'

/** `T` without `undefined`: a key that could hold it becomes optional. */
export type DefinedOnly<T> = {
  [K in keyof T as undefined extends T[K] ? never : K]: T[K]
} & {
  [K in keyof T as undefined extends T[K] ? K : never]?: Exclude<T[K], undefined>
}

/** The same values without the keys that hold `undefined`. `null` is a value, and stays. */
export function definedOnly<T extends object>(values: T): DefinedOnly<T> {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) as DefinedOnly<T>
}

/** A value for a JSON column, as it will be stored: no `undefined` at any depth, dates as ISO text. */
export function toJsonColumn(value: object | string | number | boolean): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue
}
