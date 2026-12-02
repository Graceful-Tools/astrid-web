/**
 * ADEV-537 — a core task its owner holds in Ready, while they merge its PR by hand, is still awaiting
 * that merge. ADEV-520 hands a task waiting on the owner to them in Ready, and a `.github/workflows/`
 * PR is one the ship bot cannot land, so the owner merges it on GitHub. Completion read only Doing,
 * so "Raise astrid-core's wasm budget" (ADEV-535, core#185) would never complete on merge, and the
 * web task Waiting on it would never wake.
 */
import { describe, expect, it } from 'vitest'
import { awaitingMergeCompletionLane } from '@/scripts/lib/core-handoff'
import type { CloudHandoffComment } from '@/scripts/lib/cloud-handoff'

const sha = 'a'.repeat(40)
const jon = 'jon-1'
const lists = [{ id: 'web', ownerId: jon }]
const marker = `AWAITING-MERGE: Graceful-Tools/astrid-core#185 ${sha}`
const byAgent: CloudHandoffComment = { authorId: 'ai-agent-claude', createdAt: '2026-12-02T16:22:52Z', content: marker, author: { isAIAgent: true } }
const byPerson: CloudHandoffComment = { ...byAgent, authorId: 'member-2', author: { isAIAgent: false } }
const ready = (assigneeId: string, extra: object = {}) => ({ statusRole: 'ready', assignee: { id: assigneeId }, lists, ...extra })

describe('awaitingMergeCompletionLane (ADEV-537)', () => {
  it('reads a task in Doing, as before', () => {
    expect(awaitingMergeCompletionLane({ statusRole: 'doing', assignee: { id: 'ai-agent-claude' }, lists }, [byAgent])).toBe(true)
  })

  it("reads a task the owner holds in Ready under an agent's AWAITING-MERGE", () => {
    expect(awaitingMergeCompletionLane(ready(jon), [byAgent])).toBe(true)
  })

  it("not a person's own marker, an agent-held Ready task, a member's, or a completed one", () => {
    expect(awaitingMergeCompletionLane(ready(jon), [byPerson])).toBe(false)
    expect(awaitingMergeCompletionLane(ready('ai-agent-claude'), [byAgent])).toBe(false)
    expect(awaitingMergeCompletionLane(ready('member-2'), [byAgent])).toBe(false)
    expect(awaitingMergeCompletionLane(ready(jon, { completed: true }), [byAgent])).toBe(false)
  })

  it('only when the newest handoff is that merge marker', () => {
    const later: CloudHandoffComment = { ...byAgent, createdAt: '2026-12-02T17:00:00Z', content: `AWAITING-DEPLOY: ${'b'.repeat(40)}` }
    expect(awaitingMergeCompletionLane(ready(jon), [byAgent, later])).toBe(false)
    expect(awaitingMergeCompletionLane(ready(jon), [])).toBe(false)
  })
})
