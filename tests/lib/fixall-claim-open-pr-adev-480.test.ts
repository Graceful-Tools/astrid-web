/**
 * ADEV-480 — a Ready claim on a task whose fix is already in an open PR builds it twice.
 * #1018/#1020 and #1015/#1016 (2026-11-26), and ADEV-468's fix (2026-11-29), were each built by
 * two agents. The webhook records PR events on the task, so the claim can see the open one.
 */
import { describe, it, expect } from 'vitest'
import { openPullRequestCarryingTask } from '@/lib/fixall-claim'

const opened = (node: string, n: number, at: string) => ({
  remoteNodeId: `astrid:pr:${node}:opened`, content: `Opened pull request [#${n} x](https://g/${n}).`,
  createdAt: at, author: null,
})
const event = (node: string, kind: 'merged' | 'closed' | 'reopened', at: string, n = 2) => ({
  remoteNodeId: `astrid:pr:${node}:${kind}${kind === 'merged' ? '' : `:${at}`}`,
  content: `${kind} pull request [#${n} x](https://g/${n}).`, createdAt: at, author: null,
})
const agent = (at: string) => ({ content: 'Working on it.', createdAt: at, author: { isAIAgent: true } })
const person = (at: string) => ({ content: 'Redo this please.', createdAt: at, author: { isAIAgent: false } })

describe('openPullRequestCarryingTask (ADEV-480)', () => {
  it('finds an open PR, even with agent comments after it', () => {
    expect(openPullRequestCarryingTask([
      opened('PR_a', 1130, '2026-11-29T18:14:27Z'), agent('2026-11-29T18:14:34Z'),
    ])).toEqual({ number: 1130 })
  })

  it('ignores a PR that merged or closed', () => {
    expect(openPullRequestCarryingTask([
      opened('PR_a', 1, '2026-11-29T10:00:00Z'), event('PR_a', 'merged', '2026-11-29T11:00:00Z'),
      opened('PR_b', 2, '2026-11-29T10:00:00Z'), event('PR_b', 'closed', '2026-11-29T11:00:00Z'),
    ])).toBeNull()
  })

  it('counts a reopened PR as open again', () => {
    expect(openPullRequestCarryingTask([
      opened('PR_b', 2, '2026-11-29T10:00:00Z'), event('PR_b', 'closed', '2026-11-29T11:00:00Z'),
      event('PR_b', 'reopened', '2026-11-29T12:00:00Z'),
    ])).toEqual({ number: 2 })
  })

  it("lets a person's comment after the PR opened through", () => {
    expect(openPullRequestCarryingTask([
      opened('PR_a', 7, '2026-11-29T10:00:00Z'), person('2026-11-29T12:00:00Z'),
    ])).toBeNull()
  })

  it('a person commenting before the PR opened does not', () => {
    expect(openPullRequestCarryingTask([
      person('2026-11-29T09:00:00Z'), opened('PR_a', 7, '2026-11-29T10:00:00Z'),
    ])).toEqual({ number: 7 })
  })

  it('no PR events, no PR', () => {
    expect(openPullRequestCarryingTask([agent('2026-11-29T10:00:00Z')])).toBeNull()
  })
})
