/**
 * ADEV-726: a cloud run neither wakes for nor reads a task it cannot do.
 * A Mac-only Ready task wakes no cloud run; a caller naming its capabilities is never handed it.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

const state = vi.hoisted(() => ({
  macComments: [] as string[],
}))

const db = vi.hoisted(() => ({
  comment: {
    findMany: vi.fn(async ({ where }: { where: { taskId: { in: string[] } } }) =>
      state.macComments.filter(id => where.taskId.in.includes(id)).map(taskId => (
        { taskId, content: 'NEEDS-MAC: Xcode', createdAt: new Date(0), authorId: 'agent' }))),
  },
}))
vi.mock('@/lib/prisma', () => ({ prisma: db }))

const { withinCapabilities, CLOUD_CAPABILITIES } = await import('@/lib/agent-queue-spill')

const task = (id: string, title: string, description: string | null = null) => ({ id, title, description })

beforeEach(() => {
  state.macComments = []
  db.comment.findMany.mockClear()
})

describe('ADEV-726: withinCapabilities', () => {
  it('drops a [mac] task and a NEEDS-MAC task for a cloud caller, keeps plain work', async () => {
    state.macComments = ['commented']
    const tasks = [task('plain', 'Fix a bug'), task('mac', '[mac] Xcode thing'), task('commented', 'Windows .NET thing')]
    const kept = await withinCapabilities(tasks, CLOUD_CAPABILITIES)
    expect(kept.map(t => t.id)).toEqual(['plain'])
  })

  it('drops [needs:windows] but keeps [core] for a cloud caller that can build core', async () => {
    const tasks = [task('win', '[needs:windows] Thing'), task('core', '[core] Rust thing')]
    expect((await withinCapabilities(tasks, CLOUD_CAPABILITIES)).map(t => t.id)).toEqual(['core'])
  })

  it('filters nothing for a caller that names no capabilities', async () => {
    const tasks = [task('mac', '[mac] Xcode thing')]
    expect(await withinCapabilities(tasks, [])).toEqual(tasks)
    expect(db.comment.findMany).not.toHaveBeenCalled()
  })
})
