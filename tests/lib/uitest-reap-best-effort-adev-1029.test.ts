/**
 * ADEV-1029: the mint reaps abandoned runs before it creates one. A stale run whose delete fails
 * (a foreign key from a table the UI tests touched) must not fail every later mint with P2010.
 */
import { describe, it, expect, vi } from 'vitest'
import { uitestRunEmail } from '@/lib/uitest-fixtures'
import { deleteStaleUITestRuns, type RawDb } from '@/lib/uitest-run-accounts'

const OLD = new Date('2026-12-01T00:00:00Z')
const NOW = new Date('2026-12-20T00:00:00Z')
const EMAILS = ['aaa', 'bbb', 'ccc'].map(uitestRunEmail)

function fakeDb(poisoned: string): RawDb {
  return {
    $queryRawUnsafe: vi.fn(async (query: string, ...values: unknown[]) => {
      if (query.includes("LIKE 'uitest+%'")) return EMAILS.map(email => ({ email, updatedAt: OLD }))
      if (query.includes('WHERE email = ANY')) {
        return (values[0] as string[]).filter(e => EMAILS.includes(e)).map(email => ({ id: 'id:' + email, email }))
      }
      if (query.includes('SELECT email FROM "User"')) return [{ email: String(values[0]).slice(3) }]
      return []
    }),
    $executeRawUnsafe: vi.fn(async (query: string, ...values: unknown[]) => {
      if (query.startsWith('DELETE FROM "User"') && String(values[0]).includes(poisoned)) {
        throw Object.assign(new Error('foreign key violation'), { code: 'P2010' })
      }
      return 1
    }),
  } as unknown as RawDb
}

describe('ADEV-1029: reaping is best effort', () => {
  it('keeps reaping the other stale runs when one cannot be deleted', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const reaped = await deleteStaleUITestRuns(fakeDb('bbb'), 24, NOW)
    expect(reaped).toEqual(['aaa', 'ccc'])
    vi.useRealTimers()
  })
})
