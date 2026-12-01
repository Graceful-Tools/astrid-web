/**
 * ADEV-520 — a task waiting on the owner's merge tap is the owner's, in Ready, not the agent's in
 * Doing. The ship tick hands an approved task back to the agent that wrote the card.
 */
import { describe, it, expect } from 'vitest'
import { mergeApprovalRequestComment, mergeCardReturn, personApprovedMerge, type CloudHandoffComment } from '@/scripts/lib/cloud-handoff'
import { agentEmail } from '@/lib/brand/agent-emails'

const head = 'd'.repeat(40)
const jon = 'jon-1'
const agent = 'ai-agent-claude'
const lists = [{ id: 'web', ownerId: jon }]
const withJon = { identifier: 'ADEV-512', assignee: { id: jon, email: 'jon@example.com' }, lists }
const withAgent = { identifier: 'ADEV-512', assignee: { id: agent, email: agentEmail('claude') }, lists }
const card = (by = agent, at = '2026-12-01T01:00:00Z', sha = head): CloudHandoffComment => ({
  authorId: by, createdAt: at, author: { isAIAgent: by === agent },
  content: mergeApprovalRequestComment({ prNumber: 1173, headSha: sha, why: 'Widens the ship bot.' }),
})
const reply = (content: string, by = jon, ai = false): CloudHandoffComment =>
  ({ authorId: by, createdAt: '2026-12-01T01:13:00Z', content, author: { isAIAgent: ai } })
const input = (task: typeof withJon, comments: CloudHandoffComment[]) => ({ prNumber: 1173, headSha: head, task, comments })

describe('merge card on a task held by the owner (ADEV-520)', () => {
  it("counts the owner's '1 — Land it' after an agent's card while the owner holds the task", () => {
    expect(personApprovedMerge(input(withJon, [card(), reply('1 — Land it')]))).toBe(true)
  })

  it('an agent\'s own "1 — Land it" never counts', () => {
    expect(personApprovedMerge(input(withJon, [card(), reply('1 — Land it', agent, true)]))).toBe(false)
    expect(mergeCardReturn(input(withJon, [card(), reply('1 — Land it', agent, true)]))).toBeNull()
  })

  it('a card from a non-agent does not count, even while the owner holds the task', () => {
    expect(personApprovedMerge(input(withJon, [card('member-2'), reply('1 — Land it')]))).toBe(false)
  })
})

describe('mergeCardReturn (ADEV-520)', () => {
  it('returns the task to the agent that wrote the card once the owner approves', () => {
    expect(mergeCardReturn(input(withJon, [card(), reply('1 — Land it')]))).toBe(agent)
  })

  it('"2 — Not yet", or any other reply, leaves the task with the owner', () => {
    expect(mergeCardReturn(input(withJon, [card(), reply('2 — Not yet')]))).toBeNull()
    expect(mergeCardReturn(input(withJon, [card(), reply('looks fine')]))).toBeNull()
    expect(mergeCardReturn(input(withJon, [card()]))).toBeNull()
  })

  it("a non-owner's tap never returns the task", () => {
    expect(mergeCardReturn(input(withJon, [card(), reply('1 — Land it', 'member-2')]))).toBeNull()
  })

  it('a push after the card voids the approval', () => {
    expect(mergeCardReturn({ ...input(withJon, [card(), reply('1 — Land it')]), headSha: 'e'.repeat(40) })).toBeNull()
  })

  it('does nothing once the agent holds the task again', () => {
    expect(mergeCardReturn(input(withAgent, [card(), reply('1 — Land it')]))).toBeNull()
    expect(personApprovedMerge(input(withAgent, [card(), reply('1 — Land it')]))).toBe(true)
  })
})
