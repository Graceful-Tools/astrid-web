/**
 * Ids in the format Prisma 7's `@default(cuid())` writes (ADEV-1722): `c`, the time, a counter, this
 * process and randomness, 25 characters in all.
 *
 * Prisma 8 only makes cuid2 ids, which start with any letter. Until the move to it is finished both
 * clients write rows, and code such as the `CUID` pattern in lib/legacy-api-usage.ts knows an id by
 * this shape. lib/prisma8.ts hands this to Prisma 8, so no call site passes an id.
 */
import { randomInt } from 'node:crypto'

const BASE = 36
const BLOCK_SIZE = 4
const BLOCK_VALUES = BASE ** BLOCK_SIZE

const block = (value: number) => value.toString(BASE).padStart(BLOCK_SIZE, '0')
const randomBlock = () => block(randomInt(BLOCK_VALUES))

const processBlock = randomBlock()
let counter = randomInt(BLOCK_VALUES)

export function createCuid(): string {
  counter = (counter + 1) % BLOCK_VALUES
  return `c${Date.now().toString(BASE)}${block(counter)}${processBlock}${randomBlock()}${randomBlock()}`
}
