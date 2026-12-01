/**
 * ADEV-520 — a task waiting on the owner's merge tap sits with the owner, in Ready, not with the
 * agent in Doing. Jon, 2026-12-01: "Those should be on me reassigned to me to provide feedback
 * and moved to ready." The ship tick hands an approved task back to the agent that wrote the card.
 */
import { describe, it, expect } from 'vitest'
import { mergeApprovalRequestComment, mergeCardReturn, personApprovedMerge, type CloudHandoffComment } from '@/scripts/lib/cloud-handoff'
import { agentEmail } from '@/lib/brand/agent-emails'

const head = 'd'.repeat(40)
const jon = 'jon-1'
const agent = 'ai-agent-claude'
const lists = [{ id: 'web', ownerId: jon }]
const agentTask = { identifier: 'ADEV-520', statusRole: 'doing', assignee: { id: agent, email: agentEmail('claude') }, lists }
// After the card the agent reassigns the task to the board owner, in Ready.
const held = { ...agentTask, statusRole: 'ready', assignee: { id: jon, email: 'jon@example.test' } }

const card = (sha = head, n = 1142, at = '2026-12-01T01:00:00Z', by = agent): CloudHandoffComment => ({
  authorId: by, createdAt: at, author: { isAIAgent: by === agent },
  content: mergeApprovalRequestComment({ prNumber: n, headSha: sha, why: 'Widens the ship bot.' }),
})
const reply = (content: string, at = '2026-12-01T01:13:00Z', by = jon, ai = false): CloudHandoffComment =>
  ({ authorId: by, createdAt: at, content, author: { isAIAgent: ai } })
const returned = (comments: CloudHandoffComment[], task = held, sha = head) =>
  mergeCardReturn({ prNumber: 1142, headSha: sha, task, comments })

describe('a merge card parks the task with its owner (ADEV-520)', () => {
  it("counts an agent's card while an owner holds the task", () => {
    expect(personApprovedMerge({ prNumber: 1142, headSha: head, task: held, comments: [card(), reply('1 — Land it')] })).toBe(true)
  })

  it("an owner's tap returns the task to the agent that wrote the card", () => {
    expect(returned([card(), reply('1 — Land it')])).toBe(agent)
  })

  it('option 2, any other reply, no reply, or a tap before the card leave it with the owner', () => {
    expect(returned([card(), reply('2 — Not yet')])).toBeNull()
    expect(returned([card(), reply('Looks fine, thanks')])).toBeNull()
    expect(returned([card()])).toBeNull()
    expect(returned([reply('1 — Land it', '2026-12-01T00:59:00Z'), card()])).toBeNull()
  })

  it("an agent's own '1 — Land it' never counts, and neither does a non-owner's tap", () => {
    expect(returned([card(), reply('1 — Land it', undefined, agent, true)])).toBeNull()
    expect(returned([card(), reply('1 — Land it', undefined, 'member-2')])).toBeNull()
  })

  it('a push after the card voids it, and a card for another PR does not count', () => {
    expect(returned([card(), reply('1 — Land it')], held, 'e'.repeat(40))).toBeNull()
    expect(returned([card(head, 999), reply('1 — Land it')])).toBeNull()
  })

  it('only a task held by an owner is returned; one the agent holds is left alone', () => {
    expect(returned([card(), reply('1 — Land it')], agentTask)).toBeNull()
  })

  it('an agent card is not accepted while a non-owner member holds the task', () => {
    const member = { ...agentTask, assignee: { id: 'member-2', email: 'm@example.test' } }
    expect(personApprovedMerge({ prNumber: 1142, headSha: head, task: member, comments: [card(), reply('1 — Land it')] })).toBe(false)
  })

  it('the assignee-written card still works when the agent holds the task', () => {
    expect(personApprovedMerge({ prNumber: 1142, headSha: head, task: agentTask, comments: [card(), reply('1 — Land it')] })).toBe(true)
  })
})
