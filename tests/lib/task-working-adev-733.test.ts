import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { v1TaskWorkingPatch, CLAIM_ORIGIN_CLEARED } from '@/lib/tasks/v1-task-working'

const NOW = new Date('2026-12-09T06:00:00.000Z')
const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000)

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})
afterEach(() => vi.useRealTimers())

const doing = {
  statusRole: 'doing',
  completed: false,
  assignee: { name: 'Claude Agent', isAIAgent: true },
  claimDevice: 'cloud',
  claimSession: 'run 4775 · slot 2',
  claimSessionUrl: 'https://github.com/Graceful-Tools/astrid-web/actions/runs/4775',
  claimCommentId: 'comment-1',
  claimStartedAt: minutes(-10),
  claimHeartbeatAt: minutes(-1),
  claimLeaseExpiresAt: minutes(14),
}

describe('ADEV-733 working on an open Doing task', () => {
  it('serves the claim origin, pickup comment id and liveness', () => {
    expect(v1TaskWorkingPatch(doing, NOW)).toEqual({
      working: {
        agentName: 'Claude Agent',
        device: 'cloud',
        session: 'run 4775 · slot 2',
        sessionUrl: 'https://github.com/Graceful-Tools/astrid-web/actions/runs/4775',
        since: minutes(-10).toISOString(),
        live: true,
        heartbeatAt: minutes(-1).toISOString(),
        commentId: 'comment-1',
      },
    })
  })

  it('is not live once the lease has lapsed', () => {
    const patch = v1TaskWorkingPatch({ ...doing, claimLeaseExpiresAt: minutes(-1) }, NOW)
    expect(patch.working?.live).toBe(false)
  })

  it('names nulls for what the claim did not say', () => {
    const patch = v1TaskWorkingPatch(
      { ...doing, claimDevice: null, claimSession: null, claimSessionUrl: null, claimCommentId: null },
      NOW,
    )
    expect(patch.working).toMatchObject({ device: null, session: null, sessionUrl: null, commentId: null })
  })

  it.each([
    ['not in Doing', { statusRole: 'ready' }],
    ['completed', { completed: true }],
    ['a person is assigned', { assignee: { name: 'Jon', isAIAgent: false } }],
    ['no claim recorded', { claimStartedAt: null }],
  ])('is absent when %s', (_name, change) => {
    expect(v1TaskWorkingPatch({ ...doing, ...change }, NOW)).toEqual({})
  })

  it('clears every claim origin column on release', () => {
    expect(CLAIM_ORIGIN_CLEARED).toEqual({
      claimDevice: null,
      claimSession: null,
      claimSessionUrl: null,
      claimCommentId: null,
      claimStartedAt: null,
    })
  })
})
