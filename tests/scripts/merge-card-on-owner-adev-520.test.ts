/**
 * ADEV-520 — a task waiting on the owner's merge tap is the owner's, in Ready, not the agent's in Doing.
 * Jon, 2026-12-01: "that task said doing even though it was blocked on my land it. Those should be
 * on me reassigned to me to provide feedback and moved to ready."
 *
 * The agent posts the card and hands the task to the board's owner in Ready. The owner's
 * "1 — Land it" still lifts the hold, and each ship tick hands an approved task back to the agent
 * that wrote the card, in Doing, where the ordinary landing checks run unchanged.
 */
import { describe, expect, it } from 'vitest'
import {
  mergeApprovalRequestComment,
  mergeCardHandover,
  mergeCardReturn as realMergeCardReturn,
  personApprovedMerge,
  type CloudHandoffComment,
} from '@/scripts/lib/cloud-handoff'

const head = 'a'.repeat(40)
const jon = 'jon-1'
const agent = 'ai-agent-claude'
const lists = [{ id: 'web', ownerId: jon }]
const heldByJon = { identifier: 'ADEV-512', statusRole: 'ready', assignee: { id: jon, email: 'jon@example.test' }, lists }

const card = (by = agent, at = '2026-12-01T09:19:00Z', ai = by === agent, n = 173): CloudHandoffComment => ({
  authorId: by, createdAt: at, author: { isAIAgent: ai },
  content: mergeApprovalRequestComment({ prNumber: n, headSha: head, why: 'Raises the wasm budget.' }),
})
const reply = (content: string, by = jon, at = '2026-12-01T12:40:00Z', ai = false): CloudHandoffComment =>
  ({ authorId: by, createdAt: at, content, author: { isAIAgent: ai } })

describe('personApprovedMerge while the owner holds the task (ADEV-520)', () => {
  const approved = (comments: CloudHandoffComment[], task: object = heldByJon) =>
    personApprovedMerge({ prNumber: 173, headSha: head, task, comments })

  it("counts the agent's card and the owner's '1 — Land it'", () => {
    expect(approved([card(), reply('1 — Land it')])).toBe(true)
  })

  it('still needs the owner, never an agent or another member', () => {
    expect(approved([card(), reply('1 — Land it', agent, undefined, true)])).toBe(false)
    expect(approved([card(), reply('1 — Land it', 'member-2')])).toBe(false)
    expect(approved([card(), reply('2 — Not yet')])).toBe(false)
  })

  it('a card from a person who is not the assignee does not count', () => {
    expect(approved([card('member-2', undefined, false), reply('1 — Land it')])).toBe(false)
  })

  it('a member who is not an owner holding the task does not open it to agent cards', () => {
    const heldByMember = { ...heldByJon, assignee: { id: 'member-2', email: 'm@example.test' } }
    expect(approved([card(), reply('1 — Land it')], heldByMember)).toBe(false)
  })
})

describe('mergeCardReturn (ADEV-520)', () => {
  const mergeCardReturn = (input: { task: object; comments: CloudHandoffComment[]; headSha?: string }) =>
    realMergeCardReturn({ prNumber: 173, headSha: head, ...input } as Parameters<typeof realMergeCardReturn>[0])

  it('binds the tap to the PR head: a push, or a newer card by a person, voids it', () => {
    const comments = [card(), reply('1 — Land it')]
    expect(mergeCardReturn({ task: heldByJon, comments, headSha: 'b'.repeat(40) })).toBeNull()
    const personCard = { ...card('member-2', '2026-12-01T13:00:00Z', false), content: card().content!.replace(head, 'c'.repeat(40)) }
    expect(mergeCardReturn({ task: heldByJon, comments: [...comments, personCard] })).toBeNull()
  })

  it('hands an approved task back to the agent that wrote the card', () => {
    expect(mergeCardReturn({ task: heldByJon, comments: [card(), reply('1 — Land it')] })).toBe(agent)
  })

  it('leaves it with the owner on "2 — Not yet", feedback, or no answer', () => {
    expect(mergeCardReturn({ task: heldByJon, comments: [card(), reply('2 — Not yet')] })).toBeNull()
    expect(mergeCardReturn({ task: heldByJon, comments: [card(), reply('Can you shrink it instead?')] })).toBeNull()
    expect(mergeCardReturn({ task: heldByJon, comments: [card()] })).toBeNull()
  })

  it('ignores a tap from anyone but an owner, and a tap from before the card', () => {
    expect(mergeCardReturn({ task: heldByJon, comments: [card(), reply('1 — Land it', 'member-2')] })).toBeNull()
    expect(mergeCardReturn({ task: heldByJon, comments: [card(), reply('1 — Land it', agent, undefined, true)] })).toBeNull()
    expect(mergeCardReturn({ task: heldByJon, comments: [reply('1 — Land it', jon, '2026-12-01T09:00:00Z'), card()] })).toBeNull()
  })

  it('only the newest card counts: a newer card waits for its own tap', () => {
    const newer = card(agent, '2026-12-01T13:00:00Z')
    expect(mergeCardReturn({ task: heldByJon, comments: [card(), reply('1 — Land it'), newer] })).toBeNull()
  })

  it('only for an open task in Ready that an owner holds', () => {
    const comments = [card(), reply('1 — Land it')]
    expect(mergeCardReturn({ task: { ...heldByJon, statusRole: 'doing' }, comments })).toBeNull()
    expect(mergeCardReturn({ task: { ...heldByJon, completed: true }, comments })).toBeNull()
    expect(mergeCardReturn({ task: { ...heldByJon, assignee: { id: 'member-2' } }, comments })).toBeNull()
  })

  it('never returns the task to a card a person wrote', () => {
    expect(mergeCardReturn({ task: heldByJon, comments: [card('member-2', undefined, false), reply('1 — Land it')] })).toBeNull()
  })
})

describe('mergeCardHandover (ADEV-520)', () => {
  it("is the board owner, in Ready", () => {
    expect(mergeCardHandover({ lists })).toEqual({ assigneeId: jon, statusRole: 'ready' })
  })

  it('is nothing when the board has no owner to hand it to', () => {
    expect(mergeCardHandover({ lists: [{ id: 'web' }] })).toBeNull()
  })
})

describe('the ship bot honours the tap on a core PR too (ADEV-520)', () => {
  it('a .github change held for a person lands once personApproved is set', async () => {
    const { landableCorePullRequests } = await import('@/scripts/lib/core-handoff')
    const pr = (personApproved: boolean) => ({
      number: 173, headRefName: 'agent/claude-code/ADEV-512-board-column-symbol', headRefOid: head, baseRefName: 'main',
      body: '', cloudHandoffValid: true, isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
      files: [{ path: '.github/agent-run-prompt.md' }, { path: 'README.md' }],
      checks: [{ name: 'core (linux)', bucket: 'pass' }],
      personApproved,
    }) as Parameters<typeof landableCorePullRequests>[0][number]
    expect(landableCorePullRequests([pr(false)]).land).toEqual([])
    expect(landableCorePullRequests([pr(true)]).land.map(p => p.number)).toEqual([173])
  })

  it('never lands a workflow file, even approved: the bot app cannot merge one', async () => {
    const { landableCorePullRequests } = await import('@/scripts/lib/core-handoff')
    const decision = landableCorePullRequests([{
      number: 173, headRefName: 'agent/claude-code/ADEV-512-board-column-symbol', headRefOid: head, baseRefName: 'main',
      body: '', cloudHandoffValid: true, isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
      files: [{ path: '.github/workflows/ci.yml' }], checks: [{ name: 'core (linux)', bucket: 'pass' }],
      personApproved: true,
    } as Parameters<typeof landableCorePullRequests>[0][number]])
    expect(decision.land).toEqual([])
    expect(decision.skipped[0]?.why).toMatch(/cannot merge workflow files/)
  })
})
