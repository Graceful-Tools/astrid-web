/**
 * ADEV-827: `GET /api/v1/tasks/[id]` sends `blocks` as the blocked tasks' ids
 * (`lib/tasks/v1-task-shape.ts`), so waking them must read a string id, not `.id`.
 * Reading `.id` sent every DELETE to `/api/v1/tasks/undefined/blockers/<id>` and woke nobody.
 */
import { describe, expect, it, vi } from 'vitest'
import { blockedTasksToWake } from '../../scripts/lib/land-and-deploy'
import { SweepApi } from '../../scripts/lib/sweep-api'

describe('ADEV-827: blocks arrive as ids', () => {
  it('ADEV-827: string ids are woken', () => {
    expect(blockedTasksToWake({ blocks: ['a', 'b'] })).toEqual(['a', 'b'])
  })

  it('ADEV-827: the object form still works, and an entry with no id is skipped', () => {
    expect(blockedTasksToWake({ blocks: ['a', { id: 'b' }, { id: 'c', completed: true }, '', { id: '' }] })).toEqual(['a', 'b'])
  })

  it('ADEV-827: moveToTesting removes the blocker from each id the API sent', async () => {
    const calls: Array<{ method: string; url: string }> = []
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      calls.push({ method, url })
      const detail = { repeating: 'never', statusRole: 'doing', blocks: ['a', 'b'] }
      return new Response(method === 'GET' ? JSON.stringify({ task: detail }) : '{}', { status: 200 })
    })
    const sweep = new SweepApi({}, false, () => {}, 'agent-id', fetchImpl as unknown as typeof fetch, 'http://x')
    expect(await sweep.moveToTesting({ id: 't1', statusRole: 'doing' })).toBe('testing')
    expect(calls.filter(call => call.method === 'DELETE').map(call => call.url)).toEqual([
      'http://x/api/v1/tasks/a/blockers/t1',
      'http://x/api/v1/tasks/b/blockers/t1',
    ])
  })
})
