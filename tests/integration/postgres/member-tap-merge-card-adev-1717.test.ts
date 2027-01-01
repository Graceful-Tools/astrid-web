import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildUserCreate } from '@/tests/fixtures/prisma'
import { parseDecision } from '@/lib/comment-formats'
import { decisionAnswer } from '@/lib/decision-thread'
import { pendingHandoff } from '@/lib/fixall-claim'
import { MERGE_APPROVAL_REQUEST, mergeApprovalRequestComment, personApprovedMerge } from '@/lib/merge-approval'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-1717: a member who does not own the board taps "1 — Land it". Only an owner's tap approves, but
 * any reply makes the card inert, so the owner could no longer tap it and nobody was told. The server
 * now answers the tap with a fresh card. Real rows; only delivery is replaced.
 */
vi.mock('@/lib/push-notification-service', () => ({
  PushNotificationService: class {
    sendCommentNotification = async () => undefined
    sendLocalizedNotification = async () => undefined
  },
}))
vi.mock('@/lib/sse-utils', () => ({ broadcastToUsers: vi.fn(async () => undefined), sendEventToUser: vi.fn() }))

const prefix = runPrefix('membertap')
const sha = '9350d3f510a42d49d6de5a39dfb167ee76627ca9'
const prNumber = 1805
let prisma: PrismaClient
let owner: string
let member: string
let agent: string
let listId: string

beforeAll(async () => {
  prisma = await connectAppPrisma()
  const user = (name: string, more = {}) =>
    prisma.user.create({ data: { ...buildUserCreate({ email: `${prefix}-${name}@example.test`, name }), ...more } })
  owner = (await user('owner')).id
  member = (await user('member')).id
  agent = (await user('agent', { isAIAgent: true, aiAgentType: 'claude_agent' })).id
  const list = await prisma.taskList.create({
    data: {
      name: `${prefix} Board`, color: '#3b82f6', privacy: 'PRIVATE', ownerId: owner,
      listMembers: { create: [member, agent].map(userId => ({ userId, role: 'member' })) },
    },
  })
  listId = list.id
}, 60_000)
beforeEach(() => vi.clearAllMocks())
afterAll(async () => {
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

/** A finished task with its handoff marker and merge card, held as `task` says (the owner, in Ready). */
const scene = async (task: { assigneeId?: string | null; statusRole?: string | null; completed?: boolean } = {}) => {
  const row = await prisma.task.create({
    data: {
      title: `${prefix} task`, creatorId: owner, assigneeId: owner, statusRole: 'ready', ...task,
      lists: { connect: { id: listId } },
    },
  })
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000)
  await prisma.comment.create({
    data: { taskId: row.id, authorId: agent, content: `Done.\n\nAWAITING-DEPLOY: ${sha}`, createdAt: ago(10) },
  })
  await prisma.comment.create({
    data: {
      taskId: row.id, authorId: agent, createdAt: ago(9),
      content: mergeApprovalRequestComment({ prNumber, headSha: sha, why: 'It changes a workflow.' }),
    },
  })
  return row.id
}

const say = async (taskId: string, authorId: string, content: string) => {
  const { postCommentAs } = await import('@/services/post-comment-as')
  expect((await postCommentAs({ taskId, authorId, content, type: 'TEXT' })).ok).toBe(true)
}

const read = async (taskId: string) => {
  const task = await prisma.task.findUniqueOrThrow({
    where: { id: taskId },
    select: {
      assigneeId: true, statusRole: true, lists: { select: { id: true, ownerId: true } },
      comments: {
        orderBy: { createdAt: 'asc' },
        select: {
          id: true, authorId: true, content: true, createdAt: true, type: true, systemEventType: true,
          author: { select: { isAIAgent: true } },
        },
      },
    },
  })
  const cards = task.comments.filter(comment => comment.content.includes(MERGE_APPROVAL_REQUEST))
  const newest = cards[cards.length - 1]
  const options = parseDecision(newest.content)?.options ?? []
  return {
    task,
    cards,
    newest,
    options,
    tappable: options.length > 0 && decisionAnswer(newest as never, task.comments as never, options) === null,
    approved: personApprovedMerge({
      prNumber, headSha: sha, comments: task.comments,
      task: { assignee: { id: task.assigneeId ?? undefined }, lists: task.lists },
    }),
  }
}

describe('a member who does not own the board taps "Land it" (ADEV-1717)', () => {
  it('ends with a fresh card the owner can tap, one note saying why, and nothing approved', async () => {
    const taskId = await scene()
    await say(taskId, member, '1 — Land it')

    const after = await read(taskId)
    expect(after.cards).toHaveLength(2)
    expect(after.newest.authorId).toBe(agent)
    expect(after.newest.content).toMatch(/only the board's owner can approve/i)
    expect(after.tappable).toBe(true)
    expect(after.approved).toBe(false)
    expect(after.task).toMatchObject({ assigneeId: owner, statusRole: 'ready' })

    await say(taskId, owner, '1 — Land it')
    const approved = await read(taskId)
    expect(approved.cards).toHaveLength(2)
    expect(approved.approved).toBe(true)
  })

  it('keeps the work handed off if the task then loses its assignee, as on ADEV-1669', async () => {
    const taskId = await scene()
    await say(taskId, member, '1 — Land it')
    // What a claim reads eight seconds later: nothing to redo, before the owner answers and after.
    const claimReads = async () => {
      const { task } = await read(taskId)
      return pendingHandoff(task.comments, { assignee: { id: agent }, lists: task.lists })
    }
    expect(await claimReads()).toEqual({ kind: 'deploy', sha })
    await say(taskId, owner, '1 — Land it')
    expect(await claimReads()).toEqual({ kind: 'deploy', sha })
  })

  it('asks the owner again after other words too, without reviving the old handoff', async () => {
    const taskId = await scene()
    await say(taskId, member, 'Please redo the drill')
    await say(taskId, member, '1 — Land it')
    const after = await read(taskId)
    expect(after.tappable).toBe(true)
    expect(after.newest.content).not.toContain('AWAITING-DEPLOY')
  })

  it('counts the typed label', async () => {
    const taskId = await scene()
    await say(taskId, member, 'Land it')
    expect((await read(taskId)).cards).toHaveLength(2)
  })

  it.each([
    ['nobody', () => null],
    ['the member', () => member],
    ['the agent', () => agent],
  ])('gives the owner a Ready task that %s holds', async (_name, holder) => {
    const taskId = await scene({ assigneeId: holder() })
    await say(taskId, member, '1 — Land it')
    const after = await read(taskId)
    expect(after.cards).toHaveLength(2)
    expect(after.task).toMatchObject({ assigneeId: owner, statusRole: 'ready' })
  })

  it('leaves a task its agent still holds in Doing to the ship bot, which hands it over', async () => {
    const taskId = await scene({ assigneeId: agent, statusRole: 'doing' })
    await say(taskId, member, '1 — Land it')
    const after = await read(taskId)
    expect(after.tappable).toBe(true)
    expect(after.task).toMatchObject({ assigneeId: agent, statusRole: 'doing' })
  })

  it.each([
    ['"2 — Not yet"', () => member, '2 — Not yet'],
    ['other words', () => member, 'Looks good to me'],
    ["the owner's own tap", () => owner, '1 — Land it'],
    ["an agent's tap", () => agent, '1 — Land it'],
  ])('asks nothing again on %s', async (_name, who, words) => {
    const taskId = await scene()
    await say(taskId, who(), words)
    expect((await read(taskId)).cards).toHaveLength(1)
  })

  it('asks nothing again once the owner has answered, or the task is finished', async () => {
    const answered = await scene()
    await say(answered, owner, '1 — Land it')
    await say(answered, member, '1 — Land it')
    const after = await read(answered)
    expect(after.cards).toHaveLength(1)
    expect(after.approved).toBe(true)

    for (const task of [{ completed: true, statusRole: null }, { statusRole: 'testing' }]) {
      const finished = await scene(task)
      await say(finished, member, '1 — Land it')
      expect((await read(finished)).cards).toHaveLength(1)
    }
  })
})
