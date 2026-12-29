/** When the app last let the service check in, kept in a file for `healthcheck.ts` to read. */

import { readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const FILE = join(tmpdir(), 'messages-agent-checked-in')

export const recordCheckIn = (at: number) => writeFileSync(FILE, String(at))

/** 0 when it has not checked in yet. */
export function lastCheckIn(): number {
  try {
    return Number(readFileSync(FILE, 'utf8'))
  } catch {
    return 0
  }
}
