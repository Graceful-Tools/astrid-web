/**
 * ADEV-1389: "1 — Land it" assigns the task to the agent and leaves it in Ready until the ship bot
 * moves it. A claim in between posted "🔁 Claimed again to redo it", which cancelled the
 * AWAITING-DEPLOY marker the ship bot needs (ADEV-1373, PR #1612, 2026-12-28).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/prisma', () => ({
  prisma: {
    user: { findUnique: vi.fn() },
    task: { updateMany: vi.fn(), findUnique: vi.fn() },
    comment: { create: vi.fn() },
    $transaction: vi.fn(),
  },
}))
vi.mock('@/services/agent-presence.service', () => ({ recordAgentHeartbeat: vi.fn() }))
vi.mock('@/services/agent-claim-origin.service', () => ({ postClaimOriginComment: vi.fn() }))
vi.mock('@/services/orchestration-policy.service', () => ({ routingRefusal: vi.fn(async () => null) }))
vi.mock('@/services/task-attention.service', async original => ({
  ...(await original<object>()), recordEscalation: vi.fn(),
}))

import { claimFixallTask } from '@/services/fixall-claim.service'
import { recordEscalation } from '@/services/task-attention.service'
import { parseDecision } from '@/lib/comment-formats'
import { decisionAnswer } from '@/lib/decision-thread'
import { parseFixallClaimRequest, REDO_CLAIM_MARKER } from '@/lib/fixall-claim'
import { cardedHandoffEligible, mergeApprovalRequestComment, mergeCardReturn, personApprovedMerge } from '@/scripts/lib/cloud-handoff'
import { claimNextReady } from '@/scripts/lib/claim-next'
import { awaitingMergeMarker, CORE_REPO, coreHandoffEligible, type CorePullRequest } from '@/scripts/lib/core-handoff'
import { isAwaitingDeploy, isAwaitingMerge } from '@/scripts/lib/doing-release'
import { agentEmail } from '@/lib/brand/agent-emails'
import { prisma } from '@/lib/prisma'

const sha = '9350d3f510a42d49d6de5a39dfb167ee76627ca9'
const claude = 'ai-agent-claude'
const jon = 'jon-1'
const member = 'member-2'

let minute = 0
const comment = (authorId: string | null, content: string) => ({
  authorId,
  content,
  remoteNodeId: null,
  createdAt: new Date(Date.UTC(2026, 11, 28, 16, minute++)),
  author: authorId ? { isAIAgent: authorId.startsWith('ai-agent') } : null,
})
type ThreadComment = ReturnType<typeof comment>

const marker = () => comment(claude, `Done and checked.\n\nAWAITING-DEPLOY: ${sha}`)
const card = (by = claude) =>
  comment(by, mergeApprovalRequestComment({ prNumber: 1612, headSha: sha, why: 'It changes a workflow.' }))
/** The lines the hand-over and the tap write: nobody's comment. */
const reassigned = () => comment(null, 'Jon Paris reassigned from Jon Paris to Claude Agent')

const claim = async (comments: ThreadComment[], assigneeId: string | null = claude) => {
  vi.mocked(prisma.task.findUnique).mockResolvedValue({
    assigneeId,
    lists: [{ id: 'web', ownerId: jon }],
    comments: [...comments].reverse(),
  } as never)
  // As the database would: the claiming update (the one with an OR on the assignee) matches only a
  // task that is unassigned or already the agent's.
  vi.mocked(prisma.task.updateMany).mockImplementation((async (args: { where: { OR?: unknown } }) => {
    const heldByAnother = assigneeId !== null && assigneeId !== claude
    return { count: args.where.OR && heldByAnother ? 0 : 1 }
  }) as never)
  return claimFixallTask('task-1', parseFixallClaimRequest({ action: 'ready', agent: 'claude' }))
}
const notes = () => vi.mocked(prisma.comment.create).mock.calls.map(([args]) => String(args.data.content))

describe('a Ready claim after the owner tapped "Land it" (ADEV-1389)', () => {
  afterEach(() => vi.useRealTimers())
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-28T17:00:00Z'))
    minute = 0
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: claude, email: agentEmail('claude'), isAIAgent: true, isActive: true,
    } as never)
    vi.mocked(prisma.$transaction).mockImplementation((async (work: (db: unknown) => unknown) => work(prisma)) as never)
  })

  it("replays ADEV-1373's thread: the claim is refused, and the task goes to Doing with its marker", async () => {
    const thread = [marker(), card(), reassigned(), comment(jon, '1 — Land it'), reassigned()]

    expect(await claim(thread)).toEqual({ status: 'handed-off', handoff: { kind: 'deploy', sha } })

    expect(prisma.task.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { statusRole: 'doing' } }))
    expect(notes()).toHaveLength(1)
    expect(notes()[0].split('\n')).toContain(`AWAITING-DEPLOY: ${sha}`)
    // The note does not void the approval the ship bot reads next.
    const after = [...thread, comment(claude, notes()[0])]
      .map(c => ({ ...c, createdAt: c.createdAt.toISOString() }))
    expect(personApprovedMerge({
      prNumber: 1612, headSha: sha, comments: after,
      task: { assignee: { id: claude }, lists: [{ id: 'web', ownerId: jon }] },
    })).toBe(true)
  })

  it('counts the typed label, a card posted before the marker, and a task nobody holds', async () => {
    expect((await claim([marker(), card(), comment(jon, 'Land it')])).status).toBe('handed-off')
    expect((await claim([card(), marker(), comment(jon, '1 — Land it')])).status).toBe('handed-off')
    expect((await claim([marker(), card(), comment(jon, '1 — Land it')], null)).status).toBe('handed-off')
  })

  const claimable: Array<[string, () => ThreadComment[]]> = [
    ['"2 — Not yet"', () => [marker(), card(), comment(jon, '2 — Not yet')]],
    ['words instead of a tap', () => [marker(), card(), comment(jon, 'The drill is wrong, redo it.')]],
    ['words after the tap', () => [marker(), card(), comment(jon, '1 — Land it'), comment(jon, 'Wait, redo it.')]],
    ['no answer yet', () => [marker(), card()]],
    ['"2 — Not yet" by somebody who does not own the board', () => [marker(), card(), comment(member, '2 — Not yet')]],
    ["words after a non-owner's tap", () => [marker(), card(), comment(member, '1 — Land it'), comment(member, 'Redo it.')]],
    ["a non-owner's tap with no card", () => [marker(), comment(member, '1 — Land it')]],
    ['a tap by an agent', () => [marker(), card(), comment(claude, '1 — Land it')]],
    ["another person's card", () => [marker(), card('member-2'), comment(jon, '1 — Land it')]],
    ['a tap with no card', () => [marker(), comment(jon, '1 — Land it')]],
  ]
  it.each(claimable)('still lets the claim through on %s', async (_name, thread) => {
    expect((await claim(thread())).status).toBe('claimed')
    expect(notes()[0]).toContain(REDO_CLAIM_MARKER)
  })

  it('moves nothing while somebody else holds the task', async () => {
    // Parked in Doing under the owner, the ship bot could neither hand it back nor land it.
    expect(await claim([marker(), card(), comment(jon, 'Land it')], jon)).toEqual({ status: 'conflict' })
    expect(notes()).toEqual([])
    expect(prisma.task.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({ data: { statusRole: 'doing' } }))
  })

  it('claim-next passes over the approved task and takes the next one', async () => {
    const approved = [marker(), card(), comment(jon, '1 — Land it')]
    const result = await claimNextReady({
      initial: [{ id: 'approved' }, { id: 'next' }],
      refresh: async () => [],
      // The route answers 409 for every refusal, which requestFixallClaim reports as a conflict.
      claim: async task => {
        const answer = await claim(task.id === 'approved' ? approved : [])
        return answer.status === 'claimed' ? 'claimed' : 'conflict'
      },
    })
    expect(result.claimed?.id).toBe('next')
    expect(result.conflicts).toEqual(['approved'])
  })

  // ADEV-1716: on ADEV-1669 (PR #1805, 2027-01-01) a member who does not own the board tapped "Land it",
  // the task lost its assignee, and the next claim voided finished work as if it had to be redone.
  describe('when somebody who does not own the board taps "Land it" (ADEV-1716)', () => {
    const lists = [{ id: 'web', ownerId: jon }]
    const held = { identifier: 'ADEV-1669', completed: false, statusRole: 'ready', lists, assignee: { id: jon } }
    const expectHandedToOwner = () => expect(prisma.task.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ statusRole: 'ready', completed: false, OR: [{ assigneeId: null }, { assigneeId: claude }] }),
      data: expect.objectContaining({ assigneeId: jon, assigneeIds: [jon] }),
    }))

    it.each([[null], [claude]])("replays ADEV-1669's thread, held by %s: the handoff stands and the owner gets the task", async holder => {
      const thread = [marker(), card(), reassigned(), comment(member, '1 — Land it'), reassigned()]

      expect(await claim(thread, holder)).toEqual({ status: 'owner-must-approve', handoff: { kind: 'deploy', sha } })

      expectHandedToOwner()
      expect(recordEscalation).toHaveBeenCalledWith(expect.objectContaining({ taskId: 'task-1', targetId: jon, actorId: claude }))
      expect(notes()).toHaveLength(1)
      expect(notes()[0]).toMatch(/only the board's owner can approve/i)
      expect(notes()[0]).not.toContain(REDO_CLAIM_MARKER)

      const note = { id: 'note', ...comment(claude, notes()[0]) }
      const after = [...thread, note].map(c => ({
        ...c, author: c.author && { ...c.author, email: c.authorId === claude ? agentEmail('claude') : null },
      }))
      const pr = { prNumber: 1612, headSha: sha }
      expect(isAwaitingDeploy(after as never)).toBe(true)
      // Not landed: the member's tap approves nothing.
      expect(personApprovedMerge({ ...pr, comments: after, task: held })).toBe(false)
      expect(mergeCardReturn({ ...pr, comments: after, task: held })).toBeNull()
      expect(cardedHandoffEligible({
        ...pr, branch: 'agent/claude-code/ADEV-1669-x', listId: 'web', task: held, comments: after,
      })).toBe(true)
      // The member's answer made the first card inert, so the note carries one the owner can tap.
      expect(decisionAnswer(note as never, [note] as never[], parseDecision(note.content)!.options)).toBeNull()

      const tapped = [...after, comment(jon, '1 — Land it')]
      expect(mergeCardReturn({ ...pr, comments: tapped, task: held })).toBe(claude)
      expect(personApprovedMerge({ ...pr, comments: tapped, task: held })).toBe(true)
    })

    it('does the same on a task that waits for a merge', async () => {
      const line = awaitingMergeMarker({ repo: CORE_REPO, number: 1612, sha })
      const thread = [comment(claude, `Done.\n\n${line}`), card(), comment(member, 'Land it')]

      expect((await claim(thread, null)).status).toBe('owner-must-approve')

      expectHandedToOwner()
      expect(notes()[0].split('\n')).toContain(line)
      expect(isAwaitingMerge([...thread, comment(claude, notes()[0])])).toBe(true)
    })

    it("goes by the owner's tap when both answered", async () => {
      expect((await claim([marker(), card(), comment(member, '1 — Land it'), comment(jon, '1 — Land it')])).status)
        .toBe('handed-off')
    })

    it('leaves the task alone while the owner already holds it, before and after the note', async () => {
      const thread = [marker(), card(), comment(member, '1 — Land it')]
      expect(await claim(thread, jon)).toEqual({ status: 'conflict' })
      expect(notes()).toEqual([])

      await claim(thread, null)
      const after = [...thread, comment(claude, notes()[0])]
      vi.mocked(prisma.comment.create).mockClear()
      vi.mocked(prisma.task.updateMany).mockClear()
      // In Doing under its owner, the ship bot could neither hand it back nor land it.
      expect(await claim(after, jon)).toEqual({ status: 'conflict' })
      expect(notes()).toEqual([])
      expect(prisma.task.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({ data: { statusRole: 'doing' } }))
    })

    it('says nothing when the task moved first', async () => {
      vi.mocked(prisma.$transaction).mockImplementationOnce((async (work: (db: unknown) => unknown) =>
        work({ ...prisma, task: { ...prisma.task, updateMany: async () => ({ count: 0 }) } })) as never)
      expect(await claim([marker(), card(), comment(member, '1 — Land it')], null)).toEqual({ status: 'conflict' })
      expect(notes()).toEqual([])
      expect(recordEscalation).not.toHaveBeenCalled()
    })
  })

  // ADEV-1555: a core or sibling-repo task ends in AWAITING-MERGE, which the guard did not read. On
  // ADEV-1545 a cloud run claimed the task five seconds after the tap (astrid-core#388, 2026-12-30).
  describe('on a task that waits for a merge (ADEV-1555)', () => {
    const merge = { repo: CORE_REPO, number: 388, sha }
    const line = awaitingMergeMarker(merge)
    const coreMarker = () => comment(claude, `Done and checked.\n\n${line}`)
    const coreCard = () =>
      comment(claude, mergeApprovalRequestComment({ prNumber: 388, headSha: sha, why: 'Rated high risk.' }))

    it('refuses the claim, moves the task to Doing, and keeps the approval and the marker', async () => {
      const thread = [coreMarker(), coreCard(), reassigned(), comment(jon, '1 — Land it'), reassigned()]

      expect(await claim(thread)).toEqual({ status: 'handed-off', handoff: { kind: 'merge', ...merge } })

      expect(prisma.task.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { statusRole: 'doing' } }))
      expect(notes()).toHaveLength(1)
      expect(notes()[0].split('\n')).toContain(line)
      expect(notes()[0]).not.toMatch(/deploy|production/i)

      const after = [...thread, comment(claude, notes()[0])]
      const lists = [{ id: 'web', ownerId: jon }]
      expect(personApprovedMerge({
        prNumber: 388, headSha: sha, comments: after, task: { assignee: { id: claude }, lists },
      })).toBe(true)
      expect(isAwaitingMerge(after)).toBe(true)
      expect(coreHandoffEligible({
        repo: CORE_REPO,
        listId: 'web',
        pr: { number: 388, headRefName: 'agent/claude-code/ADEV-1545-x', headRefOid: sha, baseRefName: 'main' } as CorePullRequest,
        task: {
          identifier: 'ADEV-1545', completed: false, statusRole: 'doing', lists,
          assignee: { id: claude, email: agentEmail('claude') },
        },
        comments: after,
      })).toBe(true)
      // The next claim is refused the same way.
      expect((await claim(after)).status).toBe('handed-off')
    })

    it('refuses the claim when the handoff itself is the newest comment', async () => {
      expect(await claim([coreMarker()])).toEqual({ status: 'handed-off', handoff: { kind: 'merge', ...merge } })
    })

    it('goes by the newer marker when the thread holds both kinds', async () => {
      expect(await claim([marker(), coreMarker(), coreCard(), comment(jon, '1 — Land it')]))
        .toMatchObject({ handoff: { kind: 'merge' } })
      expect(await claim([coreMarker(), marker(), card(), comment(jon, '1 — Land it')]))
        .toMatchObject({ handoff: { kind: 'deploy' } })
    })

    const redone: Array<[string, () => ThreadComment[]]> = [
      ['"2 — Not yet"', () => [coreMarker(), coreCard(), comment(jon, '2 — Not yet')]],
      ['a request to redo it', () => [coreMarker(), coreCard(), comment(jon, 'The rule is wrong, redo it.')]],
      ['a request to redo it after the tap', () =>
        [coreMarker(), coreCard(), comment(jon, '1 — Land it'), comment(jon, 'Wait, redo it.')]],
      ['a tap by an agent', () => [coreMarker(), coreCard(), comment(claude, '1 — Land it')]],
    ]
    it.each(redone)('lets the claim through on %s, and the old marker stops counting', async (_name, build) => {
      const thread = build()
      expect((await claim(thread)).status).toBe('claimed')
      expect(notes()[0]).toContain(REDO_CLAIM_MARKER)
      expect(isAwaitingMerge([...thread, comment(claude, notes()[0])])).toBe(false)
    })
  })
})
