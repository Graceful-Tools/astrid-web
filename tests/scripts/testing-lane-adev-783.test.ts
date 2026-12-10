/**
 * ADEV-783: the same rule on every board. Work on `main` moves to Testing, the agent reports it
 * live once, and only a person moves it to Done. Tasks waiting on it wake when it reaches Testing.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  LIVE_REPORT_PREFIX,
  MERGED_REPORT_PREFIX,
  agentMayComplete,
  blockedTasksToWake,
  deployedCompletionComment,
  reportedSinceHandoff,
} from '../../scripts/lib/land-and-deploy'
import { mergedCompletionComment } from '../../scripts/lib/core-handoff'
import { isReleasableClaim } from '../../scripts/lib/doing-release'
import { SweepApi } from '../../scripts/lib/sweep-api'

const sha = 'a'.repeat(40)

describe('ADEV-783: the live report is made once', () => {
  const marker = { content: `Done.\nAWAITING-DEPLOY: ${sha}`, createdAt: '2026-12-10T05:00:00Z' }

  it('ADEV-783: the deploy report says Testing, never complete, and carries no marker', () => {
    const text = deployedCompletionComment({ sha, servingSha: 'b'.repeat(40) })
    expect(text.startsWith(LIVE_REPORT_PREFIX)).toBe(true)
    expect(text).toMatch(/stays in Testing/)
    expect(text).not.toMatch(/marked complete/i)
    expect(text).not.toMatch(/^\s*AWAITING-DEPLOY:/im)
  })

  it('ADEV-783: the merge report says Testing, never complete', () => {
    const text = mergedCompletionComment({ repo: 'Graceful-Tools/astrid-core', number: 4, sha, mergeSha: 'c'.repeat(40) })
    expect(text.startsWith(MERGED_REPORT_PREFIX)).toBe(true)
    expect(text).not.toMatch(/marked complete/i)
  })

  it('ADEV-783: a task in Testing with its marker is not reported every tick', () => {
    const report = { content: deployedCompletionComment({ sha, servingSha: sha }), createdAt: '2026-12-10T06:00:00Z' }
    expect(reportedSinceHandoff([marker], LIVE_REPORT_PREFIX)).toBe(false)
    expect(reportedSinceHandoff([marker, report], LIVE_REPORT_PREFIX)).toBe(true)
  })

  it('ADEV-783: a new handoff after an old report is reported again', () => {
    const report = { content: deployedCompletionComment({ sha, servingSha: sha }), createdAt: '2026-12-10T06:00:00Z' }
    const redo = { content: `AWAITING-DEPLOY: ${'d'.repeat(40)}`, createdAt: '2026-12-11T06:00:00Z' }
    expect(reportedSinceHandoff([marker, report, redo], LIVE_REPORT_PREFIX)).toBe(false)
  })

  it('ADEV-783: a core handoff marker also resets the report', () => {
    const report = { content: `${MERGED_REPORT_PREFIX} x`, createdAt: '2026-12-10T06:00:00Z' }
    const redo = { content: `AWAITING-MERGE: Graceful-Tools/astrid-core#5 ${sha}`, createdAt: '2026-12-11T06:00:00Z' }
    expect(reportedSinceHandoff([report, redo], MERGED_REPORT_PREFIX)).toBe(false)
  })
})

describe('ADEV-783: what an agent may still complete', () => {
  it('ADEV-783: repeating tasks and not-done closures, nothing else', () => {
    expect(agentMayComplete({ repeating: 'weekly' })).toBe(true)
    expect(agentMayComplete({ repeating: 'never', closedReason: 'duplicate' })).toBe(true)
    expect(agentMayComplete({ repeating: 'never', closedReason: null })).toBe(false)
    expect(agentMayComplete({})).toBe(false)
  })

  it('ADEV-783: wakes only open tasks waiting on it', () => {
    expect(blockedTasksToWake({ blocks: [{ id: 'a' }, { id: 'b', completed: true }] })).toEqual(['a'])
    expect(blockedTasksToWake({})).toEqual([])
  })
})

describe('ADEV-783: SweepApi.moveToTesting', () => {
  function api(detail: Record<string, unknown>) {
    const calls: Array<{ method: string; url: string; body?: unknown }> = []
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined })
      return new Response(method === 'GET' ? JSON.stringify({ task: detail }) : '{}', { status: 200 })
    })
    return { calls, sweep: new SweepApi({}, false, () => {}, 'agent-id', fetchImpl as unknown as typeof fetch, 'http://x') }
  }

  it('ADEV-783: land → Testing, then removes the task as a blocker of the tasks waiting on it', async () => {
    const { calls, sweep } = api({ repeating: 'never', blocks: [{ id: 'w1' }, { id: 'w2', completed: true }] })
    expect(await sweep.moveToTesting({ id: 't1', statusRole: 'doing' })).toBe('testing')
    const writes = calls.filter(call => call.method !== 'GET')
    expect(writes).toEqual([
      { method: 'PUT', url: 'http://x/api/v1/tasks/t1', body: { statusRole: 'testing', aiAgentId: 'agent-id' } },
      { method: 'DELETE', url: 'http://x/api/v1/tasks/w1/blockers/t1', body: undefined },
    ])
    expect(writes.some(call => (call.body as { completed?: boolean })?.completed)).toBe(false)
  })

  it('ADEV-783: a task already in Testing is not moved again', async () => {
    const { calls, sweep } = api({ repeating: 'never', blocks: [] })
    await sweep.moveToTesting({ id: 't1', statusRole: 'testing' })
    expect(calls.filter(call => call.method === 'PUT')).toEqual([])
  })

  it('ADEV-783: a repeating task is completed so it rolls to its next date', async () => {
    const { calls, sweep } = api({ repeating: 'weekly', blocks: [] })
    expect(await sweep.moveToTesting({ id: 't1', statusRole: 'doing' })).toBe('completed')
    expect(calls.filter(call => call.method === 'PUT').map(call => (call.body as { completed?: boolean }).completed)).toEqual([true])
  })
})

describe('ADEV-783: releases leave Testing alone', () => {
  it('ADEV-783: a Testing task is never a releasable claim', () => {
    const email = 'claude@agents.test'
    const task = { id: 't', statusRole: 'testing', completed: false, assignee: { email } }
    expect(isReleasableClaim(task as never, email)).toBe(false)
    expect(isReleasableClaim({ ...task, statusRole: 'doing' } as never, email)).toBe(true)
  })
})
