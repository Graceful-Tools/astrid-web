/**
 * ADEV-1689: a NEEDS-MAC comment stops holding a task once the Mac part is done.
 * Replays ADEV-1670's comments, in order, against both callers: the claim script and the server's
 * agent queue.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface Row {
  taskId: string
  content: string
  createdAt: Date
  authorId: string | null
}

interface ContentFilter {
  content?: { startsWith?: string; contains?: string }
}

const state = vi.hoisted(() => ({ rows: [] as unknown[] }))

/** Applies the query's own content filters, so a query that drops a clearing comment fails here. */
vi.mock('@/lib/prisma', () => ({
  prisma: {
    comment: {
      findMany: vi.fn(async ({ where }: { where: ContentFilter & { taskId: { in: string[] }; OR?: ContentFilter[] } }) => {
        const matches = (row: Row, filter: ContentFilter) =>
          row.content.startsWith(filter.content?.startsWith ?? '') && row.content.includes(filter.content?.contains ?? '')
        return (state.rows as Row[]).filter(
          row =>
            where.taskId.in.includes(row.taskId) &&
            matches(row, where) &&
            (!where.OR || where.OR.some(filter => matches(row, filter))),
        )
      }),
    },
  },
}))

const { withinCapabilities, CLOUD_CAPABILITIES } = await import('@/lib/agent-queue-spill')
const { needsMacFirst, skipForThisRun } = await import('../../scripts/lib/claim-next')

const AGENT = 'ai-agent-claude'
const row = (content: string, time: string, authorId: string | null = AGENT): Row => ({
  taskId: 't',
  content,
  createdAt: new Date(`2027-01-01T${time}Z`),
  authorId,
})

const strategy = row('**Strategy**\n\nI opened the picture.', '11:15:10')
const marker = row('NEEDS-MAC: an iPad simulator, to run `keyboard:check`.', '11:17:14')
const waiting = row('**Waiting on the iOS board for measurements: ADEV-1671.**', '11:41:42')
const result = row('Handoff result: the other half, ADEV-1671 — [evidence][iPad] Measure, is complete.', '12:20:56', null)

const task = { id: 't', identifier: 'ADEV-1670', title: 'The iPad quick add lost pixels', description: null }

/** Both callers' answers; they must always be the same. */
async function heldFromCloud(rows: Row[]): Promise<boolean> {
  state.rows = rows
  const skip = skipForThisRun({ ephemeral: true, noCore: false, comments: async () => rows })
  const byScript = await skip(task)
  const byServer = (await withinCapabilities([task], CLOUD_CAPABILITIES)).length === 0
  expect(byServer).toBe(byScript)
  return byScript
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2027-01-01T15:00:00Z'))
  state.rows = []
})

afterEach(() => {
  vi.useRealTimers()
})

describe('ADEV-1689: NEEDS-MAC is cleared by what came after it', () => {
  it('holds ADEV-1670 from its marker until the handoff result, then lets it go', async () => {
    expect(await heldFromCloud([strategy])).toBe(false)
    expect(await heldFromCloud([strategy, marker])).toBe(true)
    expect(await heldFromCloud([strategy, marker, waiting])).toBe(true)
    expect(await heldFromCloud([strategy, marker, waiting, result])).toBe(false)
  })

  it('is cleared by a MAC-DONE line from a person or an agent', async () => {
    expect(await heldFromCloud([marker, row('MAC-DONE: measured', '12:00:00', 'jon')])).toBe(false)
    expect(await heldFromCloud([marker, row('\nMAC-DONE: measured', '12:00:00')])).toBe(false)
    expect(await heldFromCloud([marker, row('not yet MAC-DONE: soon', '12:00:00')])).toBe(true)
  })

  it('holds again when a newer marker follows, whatever order the comments arrive in', async () => {
    const again = row('NEEDS-MAC: run it once more', '13:00:00')
    expect(await heldFromCloud([marker, result, again])).toBe(true)
    expect(await heldFromCloud([again, result, marker])).toBe(true)
    expect(await heldFromCloud([result, marker])).toBe(false)
  })

  it('is not cleared by a handoff result from before the marker, or one somebody typed', async () => {
    expect(await heldFromCloud([row(result.content, '10:00:00', null), marker])).toBe(true)
    expect(await heldFromCloud([marker, row(result.content, '12:20:56')])).toBe(true)
  })

  it('no longer puts a cleared task first on the Mac', async () => {
    const byId: Record<string, Row[]> = { done: [marker, result], open: [marker] }
    const ordered = await needsMacFirst([{ id: 'done' }, { id: 'open' }], async t => byId[t.id])
    expect(ordered.map(t => t.id)).toEqual(['open', 'done'])
  })
})
