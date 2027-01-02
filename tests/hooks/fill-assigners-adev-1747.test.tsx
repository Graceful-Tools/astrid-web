/**
 * ADEV-1747 — the "Assigned by" filter needs each task's assigner, which tasks saved in this browser
 * earlier do not have. One background read fills them, and a task that changes hands drops the old
 * one. Against the real Dexie over fake-indexeddb (loaded by tests/setup.ts).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Task } from '@/types/task'

const apiGet = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', () => ({ apiGet }))

import { applyUpdateEvent } from '@/hooks/task-manager/sse-task-update'
import { withEdit } from '@/lib/task-giver'

const AGENT = { id: 'agent', name: 'Claude', image: null, isAIAgent: true }
const AT = '2026-11-12T12:00:00.000Z'
const task = (id: string, extra: Partial<Task> = {}) => ({ id, title: id, creatorId: 'me', assigneeId: 'me', lists: [], ...extra }) as unknown as Task
const reply = { ok: true, json: async () => ({ tasks: [{ id: 'old', title: 'old', assigneeId: 'me', assignedBy: AGENT, assignedAt: AT }] }) }

/** A freshly opened page, with these tasks on screen and saved. */
async function open(tasks: Task[]) {
  vi.resetModules()
  const { fillSavedAssigners, fillAssigners } = await import('@/hooks/task-manager/fill-assigners')
  const { OfflineTaskOperations, offlineDB } = await import('@/lib/offline-db')
  await offlineDB.tasks.clear()
  await offlineDB.mutations.clear()
  await OfflineTaskOperations.saveTasks(tasks)
  const page = {
    shown: tasks,
    sync: () => fillSavedAssigners(next => { page.shown = typeof next === 'function' ? next(page.shown) : next }),
    saved: (id: string) => OfflineTaskOperations.getTask(id),
    fillAssigners,
    OfflineTaskOperations,
    offlineDB,
  }
  return page
}

beforeEach(() => {
  apiGet.mockReset()
  apiGet.mockResolvedValue(reply)
})

describe('ADEV-1747 filling in who assigned each saved task', () => {
  it('fills them on screen and as saved, with one small read, and does not ask again', async () => {
    const page = await open([task('old'), task('gone')])
    await page.sync()

    expect(page.shown[0].assignedBy).toEqual(AGENT)
    expect((await page.saved('old'))?.assignedBy).toEqual(AGENT)
    // Not in the answer: nobody is named, which is an answer.
    expect(page.shown[1].assignedBy).toBeNull()
    expect((await page.saved('gone'))?.assignedBy).toBeNull()
    const url = String(apiGet.mock.calls[0][0])
    expect(url).toContain('include=assignedBy')
    expect(url).toContain('omit=description,listMembers')

    await page.sync()
    expect(apiGet).toHaveBeenCalledTimes(1)
    const next = await open([(await page.saved('old'))!, (await page.saved('gone'))!])
    await next.sync()
    expect(apiGet).toHaveBeenCalledTimes(1)
  })

  it('asks for nothing when nothing is missing', async () => {
    const page = await open([task('known', { assignedBy: null }), task('nobodys', { assigneeId: null }), task('temp-1')])
    await page.sync()
    expect(apiGet).not.toHaveBeenCalled()
  })

  it('a failed read leaves the tasks alone, and the next sync tries again', async () => {
    apiGet.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const page = await open([task('old')])
    await expect(page.sync()).rejects.toThrow('Failed to fetch')
    expect(page.shown[0].assignedBy).toBeUndefined()
    await page.sync()
    expect(page.shown[0].assignedBy).toEqual(AGENT)
  })

  it('does not overwrite what changed while it was reading', async () => {
    const page = await open([task('old')])
    const moved = task('old', { assigneeId: 'ann' })
    apiGet.mockImplementationOnce(async () => {
      page.shown = [moved]
      await page.OfflineTaskOperations.saveTask(moved)
      return reply
    })
    await page.sync()
    expect(page.shown[0]).toBe(moved)
    expect(await page.saved('old')).toMatchObject({ assigneeId: 'ann' })
    expect((await page.saved('old'))?.assignedBy).toBeUndefined()

    const newer = task('old', { assignedBy: null })
    expect(page.fillAssigners([newer], new Map([['old', { assigneeId: 'me', assignedBy: AGENT, assignedAt: AT }]]))[0]).toBe(newer)
  })
})

describe('ADEV-1747 a task that changes hands', () => {
  const given = task('t', { assignedBy: AGENT, assignedAt: AT })

  it('drops the old assigner, by either way the assignee is written', () => {
    expect(withEdit(given, { assigneeId: 'ann' })).toMatchObject({ assigneeId: 'ann', assignedBy: null, assignedAt: null })
    expect(withEdit(given, { ...given, assigneeId: 'ann' }).assignedBy).toBeNull()
    expect(withEdit(given, { assignee: { id: 'ann' } as Task['assignee'] }).assignedBy).toBeNull()
    expect(given.assignedBy).toEqual(AGENT)
  })

  it('keeps it when only something else changed, and takes the one the server named', () => {
    expect(withEdit(given, { title: 'new' })).toEqual({ ...given, title: 'new' })
    // The same person again is a new answer, not the old one carried over.
    expect(withEdit(given, { assigneeId: 'ann', assignedBy: { ...AGENT } }).assignedBy).toEqual(AGENT)
  })

  it('a live event that does not name the assigner clears it too', () => {
    const [moved] = applyUpdateEvent([given], { task: { id: 't', assigneeId: 'ann' } })
    expect(moved.assignedBy).toBeNull()
    const [named] = applyUpdateEvent([given], { v1Task: { id: 't', assigneeId: 'ann', assignedBy: { ...AGENT, id: 'bo' }, assignedAt: AT } })
    expect(named.assignedBy?.id).toBe('bo')
  })

  it('a reassignment still waiting to be sent does not keep the old assigner', async () => {
    const page = await open([given])
    await page.offlineDB.mutations.put({ id: 'm1', type: 'update', entity: 'task', entityId: 't', data: { assigneeId: 'ann' }, timestamp: 1, status: 'pending' } as never)
    expect(await page.saved('t')).toMatchObject({ assigneeId: 'ann', assignedBy: null })
  })
})
