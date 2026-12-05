/**
 * ADEV-548 — core merge completion must sign as the agent whose AWAITING-MERGE marker it is, not as
 * the assignee. ADEV-537 reads a core task its owner holds in Ready while they merge the PR by hand,
 * but completion took its mailbox from `assignee.email`, the owner's, found no agent, and refused to
 * complete the task ("has no agent assignee"). #1191 (ADEV-546) makes this more common: an approved
 * workflow-file PR now stays with its owner. Found by Copilot's review of #1191.
 */
import { describe, expect, it } from 'vitest'
import { agentEmail } from '@/lib/brand/agent-emails'
import { coreCompletionAgentEmail, coreCompletionSigner } from '@/scripts/lib/core-handoff'
import type { CloudHandoffComment } from '@/scripts/lib/cloud-handoff'

const sha = 'a'.repeat(40)
const jon = 'jon-1'
const lists = [{ id: 'web', ownerId: jon }]
const claude = agentEmail('claude')
const marker: CloudHandoffComment = {
  authorId: 'ai-agent-claude', createdAt: '2026-12-04T16:00:00Z',
  content: `AWAITING-MERGE: Graceful-Tools/astrid-core#187 ${sha}`,
  author: { isAIAgent: true, email: claude },
}

describe('coreCompletionAgentEmail (ADEV-548)', () => {
  it("signs an owner-held Ready task as the marker's agent, not as the owner", () => {
    const task = { statusRole: 'ready', assignee: { id: jon, email: 'owner@example.com' }, lists }
    expect(coreCompletionAgentEmail(task, [marker])).toBe(claude)
  })

  it('signs a Doing or Testing task as its assignee, as before', () => {
    const task = { statusRole: 'doing', assignee: { id: 'ai-agent-codex', email: agentEmail('codex') }, lists }
    expect(coreCompletionAgentEmail(task, [marker])).toBe(agentEmail('codex'))
  })

  it("nobody for a task outside both lanes or a person's own marker", () => {
    const memberHeld = { statusRole: 'ready', assignee: { id: 'member-2', email: 'm@example.com' }, lists }
    expect(coreCompletionAgentEmail(memberHeld, [marker])).toBeNull()
    const ownerHeld = { statusRole: 'ready', assignee: { id: jon, email: 'owner@example.com' }, lists }
    expect(coreCompletionAgentEmail(ownerHeld, [{ ...marker, author: { isAIAgent: false, email: 'owner@example.com' } }])).toBeNull()
  })
})

// Copilot's review of #1192: resolving the mailbox can still come back empty (no access token, no
// env id), and SweepApi then writes as the OAuth client owner. On an owner-held task the marker's
// own authorId is the validated agent identity, so completion keeps it rather than re-deriving it.
describe('coreCompletionSigner (ADEV-548)', () => {
  const ownerHeld = { statusRole: 'ready', assignee: { id: jon, email: 'owner@example.com' }, lists }

  it("keeps the marker author's id on an owner-held task", () => {
    expect(coreCompletionSigner(ownerHeld, [marker])).toEqual({ email: claude, authorId: 'ai-agent-claude' })
  })

  it('leaves a Doing task to resolve its assignee, as before', () => {
    const task = { statusRole: 'doing', assignee: { id: 'ai-agent-codex', email: agentEmail('codex') }, lists }
    expect(coreCompletionSigner(task, [marker])).toEqual({ email: agentEmail('codex'), authorId: null })
  })

  it('nobody when the owner-held marker has no author id to sign with', () => {
    expect(coreCompletionSigner(ownerHeld, [{ ...marker, authorId: null }])).toBeNull()
  })
})
