/**
 * ADEV-601 — the "1 — Land it" tap reassigned the task from Jon to the agent but left it in Ready
 * (#1212). mergeCardReturn only acted while the owner held it, so nothing moved it to Doing, and
 * cloudHandoffEligible (awaiting-deploy lane) held the PR. The return must also move a task that
 * the agent already holds in Ready.
 */
import { describe, expect, it } from 'vitest'
import { mergeApprovalRequestComment, mergeCardReturn, type CloudHandoffComment } from '@/scripts/lib/cloud-handoff'

const head = 'a'.repeat(40)
const jon = 'jon-1'
const agent = 'ai-agent-claude'
const lists = [{ id: 'web', ownerId: jon }]
const comments: CloudHandoffComment[] = [
  { authorId: agent, createdAt: '2026-12-06T01:00:00Z', author: { isAIAgent: true },
    content: mergeApprovalRequestComment({ prNumber: 1212, headSha: head, why: 'Workflow change.' }) },
  { authorId: jon, createdAt: '2026-12-06T01:58:26Z', author: { isAIAgent: false }, content: '1 — Land it' },
]
const input = (task: object, c = comments) =>
  ({ prNumber: 1212, headSha: head, task, comments: c }) as Parameters<typeof mergeCardReturn>[0]

describe('mergeCardReturn when the tap already reassigned the task (ADEV-601)', () => {
  const heldByAgentInReady = { identifier: 'ADEV-552', statusRole: 'ready', assignee: { id: agent }, lists }

  it('moves a task the card author holds in Ready back to Doing', () => {
    expect(mergeCardReturn(input(heldByAgentInReady))).toBe(agent)
  })

  it('does nothing without the owner tap, or when the agent has no card', () => {
    expect(mergeCardReturn(input(heldByAgentInReady, [comments[0]]))).toBeNull()
    expect(mergeCardReturn(input(heldByAgentInReady, [comments[1]]))).toBeNull()
  })

  it('does not act on another agent holding the task', () => {
    expect(mergeCardReturn(input({ ...heldByAgentInReady, assignee: { id: 'ai-agent-codex' } }))).toBeNull()
  })
})
