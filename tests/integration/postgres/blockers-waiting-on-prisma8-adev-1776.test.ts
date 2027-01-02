import type { Prisma, PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_LIST_COLOR } from '@/lib/brand/colors'
import { buildListCreate, buildTaskCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectBothClients, runPrefix } from './support/db'

/**
 * ADEV-1776: blockers, the Waiting column and handing a task to another board, on real rows. Written
 * against Prisma 7 and passing there first, so it holds the moved queries to the same answers.
 */
const broadcast = vi.hoisted(() => vi.fn())
vi.mock('@/lib/sse-utils', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/sse-utils')>()),
  broadcastToUsers: broadcast,
}))

const prefix = runPrefix('blockers')
const HOUR = 60 * 60 * 1000
const inHours = (hours: number) => new Date(Date.now() + hours * HOUR)

let prisma: PrismaClient
let blockers: typeof import('@/services/task-dependency.service')
let owner: string
let member: string
let outsider: string
let board: string
let plain: string
let privateList: string

const person = async (name: string) =>
  (await prisma.user.create({ data: buildUserCreate({ name, email: `${prefix}-${name}@example.test` }) })).id

const newTask = async (data: Partial<Prisma.TaskCreateInput> & { on?: string; by?: string } = {}) => {
  const { on = board, by = owner, ...rest } = data
  return (await prisma.task.create({ data: buildTaskCreate(by, on, rest) })).id
}
const heldBy = (userId: string) => ({ assignee: { connect: { id: userId } }, assigneeIds: [userId] })
const link = (blockedTaskId: string, blockingTaskId: string) =>
  prisma.taskDependency.create({ data: { blockedTaskId, blockingTaskId } })
const row = (id: string) => prisma.task.findUniqueOrThrow({
  where: { id },
  select: { statusRole: true, assigneeId: true, assigneeIds: true, handoffReturnAssigneeId: true },
})
const eventsOf = async (taskId: string) =>
  (await prisma.taskEvent.findMany({ where: { taskId }, orderBy: { createdAt: 'asc' } })).map(event => event.kind)
const broadcastsOf = (taskId: string) => broadcast.mock.calls.filter(([, event]) => event?.data?.taskId === taskId)

const LONG_AGO = inHours(-24 * 365)
/** Apps fetch what changed since they last asked, so a move that leaves `updatedAt` alone is never seen. */
const makeOld = (id: string) => prisma.$executeRaw`UPDATE "Task" SET "updatedAt" = ${LONG_AGO} WHERE "id" = ${id}`
const updatedAt = async (id: string) => (await prisma.task.findUniqueOrThrow({ where: { id } })).updatedAt.getTime()

beforeAll(async () => {
  ;({ prisma } = await connectBothClients())
  blockers = await import('@/services/task-dependency.service')
  ;[owner, member, outsider] = [await person('owner'), await person('member'), await person('outsider')]
  const project = await prisma.project.create({
    data: { name: `${prefix} project`, color: DEFAULT_LIST_COLOR, ownerId: owner },
  })
  const seats = { listMembers: { create: [{ userId: member, role: 'member' }] } }
  board = (await prisma.taskList.create({
    data: buildListCreate(owner, { name: 'The board', project: { connect: { id: project.id } }, ...seats }),
  })).id
  plain = (await prisma.taskList.create({ data: buildListCreate(owner, seats) })).id
  privateList = (await prisma.taskList.create({ data: buildListCreate(outsider) })).id
}, 60_000)

beforeEach(() => broadcast.mockClear())

afterAll(async () => {
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

describe('blockers (ADEV-1776)', () => {
  it('adding one moves a Ready task to Waiting, unassigned, once, and says so', async () => {
    const [task, blocker] = [await newTask({ statusRole: 'ready', ...heldBy(member) }), await newTask({ title: 'Blocker' })]
    await makeOld(task)

    const added = await blockers.addBlocker({ taskId: task, blockingTaskId: blocker, userId: owner })
    expect(added).toEqual({
      ok: true, created: true, blockedBy: [{ id: blocker, title: 'Blocker', identifier: null, completed: false }],
    })
    expect(await row(task)).toEqual({ statusRole: 'waiting', assigneeId: null, assigneeIds: [], handoffReturnAssigneeId: null })
    expect(await updatedAt(task)).toBeGreaterThan(LONG_AGO.getTime())
    expect((await eventsOf(task)).sort()).toEqual(['blocker_added', 'status_changed', 'unassigned'])
    expect(await prisma.taskDependency.findMany({ where: { blockedTaskId: task } })).toMatchObject([
      { id: expect.stringMatching(/^[0-9a-f-]{36}$/), blockingTaskId: blocker, createdById: owner, createdAt: expect.any(Date) },
    ])
    const [[recipients, event]] = broadcastsOf(task)
    expect([...recipients].sort()).toEqual([member, owner].sort())
    expect(event.data.v1Task).toMatchObject({ id: task, statusRole: 'waiting', assigneeId: null })
    expect(event.data.task).toMatchObject({ id: task, listId: board, listName: 'The board', assignerId: owner })

    expect(await blockers.addBlocker({ taskId: task, blockingTaskId: blocker, userId: owner })).toMatchObject({ ok: true, created: false })
    expect(await prisma.taskDependency.count({ where: { blockedTaskId: task } })).toBe(1)
  })

  it('an Inbox task moves only on a project board, and keeps its assignee', async () => {
    const blocker = await newTask()
    const [onBoard, offBoard] = [await newTask(heldBy(member)), await newTask({ on: plain, ...heldBy(member) })]
    for (const taskId of [onBoard, offBoard]) await blockers.addBlocker({ taskId, blockingTaskId: blocker, userId: owner })
    expect(await row(onBoard)).toMatchObject({ statusRole: 'waiting', assigneeId: member, assigneeIds: [member] })
    expect(await row(offBoard)).toMatchObject({ statusRole: null, assigneeId: member })
  })

  it('refuses a circle, a missing task and one the person cannot open', async () => {
    const [a, b, c] = [await newTask(), await newTask(), await newTask()]
    await link(b, a)
    await link(c, b)
    const add = (taskId: string, blockingTaskId: string) => blockers.addBlocker({ taskId, blockingTaskId, userId: owner })
    expect(await add(a, c)).toMatchObject({ ok: false, status: 409, reason: 'dependency_cycle' })
    expect(await add('no-such-task', a)).toMatchObject({ ok: false, status: 404, error: 'Task not found' })
    expect(await add(a, 'no-such-task')).toMatchObject({ ok: false, status: 404, error: 'Blocking task not found' })
    expect(await add(a, await newTask({ on: privateList, by: outsider }))).toMatchObject({ ok: false, status: 403 })
    expect(await prisma.taskDependency.count({ where: { blockedTaskId: a } })).toBe(0)
  })

  it('are listed oldest first in both directions, and hide what the reader may not see', async () => {
    const [task, first, secret, after, later] = [
      await newTask(), await newTask({ title: 'First', completed: true }),
      await newTask({ on: privateList, by: outsider, title: 'Secret' }),
      await newTask({ title: 'After' }), await newTask({ title: 'Later' }),
    ]
    // Written newest first, so the order cannot come from the order of writing.
    await prisma.taskDependency.create({ data: { blockedTaskId: task, blockingTaskId: secret, createdAt: inHours(-1) } })
    await prisma.taskDependency.create({ data: { blockedTaskId: task, blockingTaskId: first, createdAt: inHours(-2) } })
    await link(after, task)
    await link(later, after)

    const lists = await blockers.getBlockersForTask(task, member)
    expect(lists.blockedBy).toEqual([{ id: first, title: 'First', identifier: null, completed: true }, { id: secret, hidden: true }])
    expect(lists.blocks).toEqual([{ id: after, title: 'After', identifier: null, completed: false }])
    expect(lists.dependentIds.sort()).toEqual([after, later].sort())
    expect(await blockers.findDependentTaskIds(task)).toEqual([after])
  })

  it('removing the last one wakes the task, and removing one of two does not', async () => {
    const [task, one, two] = [await newTask({ statusRole: 'waiting' }), await newTask(), await newTask()]
    await link(task, one)
    await link(task, two)
    const remove = (blockingTaskId: string) => blockers.removeBlocker({ taskId: task, blockingTaskId, userId: owner })
    expect(await remove(one)).toMatchObject({ ok: true, removed: true, blockedBy: [{ id: two }] })
    expect((await row(task)).statusRole).toBe('waiting')
    expect(await remove(one)).toMatchObject({ removed: false })
    expect(await remove(two)).toMatchObject({ removed: true, blockedBy: [] })
    expect((await row(task)).statusRole).toBe('ready')
    expect(await eventsOf(task)).toEqual(['blocker_removed', 'blocker_removed', 'unblocked'])
  })

  it('finishing the last one wakes the task once, however many finish together', async () => {
    const [task, one, two] = [await newTask({ statusRole: 'waiting' }), await newTask(), await newTask()]
    await link(task, one)
    await link(task, two)
    const finish = async (id: string) => {
      await prisma.task.update({ where: { id }, data: { completed: true } })
      return blockers.promoteUnblockedDependents({ blockingTaskId: id, actorId: owner, blockerCompleted: true })
    }
    expect(await finish(one)).toEqual({ promoted: [], reblocked: [] })
    await prisma.task.update({ where: { id: two }, data: { completed: true } })
    const answers = await Promise.all([one, two].map(id =>
      blockers.promoteUnblockedDependents({ blockingTaskId: id, actorId: owner, blockerCompleted: true })))
    expect(answers.flatMap(answer => answer.promoted)).toEqual([task])
    expect((await row(task)).statusRole).toBe('ready')
    expect(await eventsOf(task)).toEqual(['unblocked'])
  })

  it('reopening one sends a Ready task back and leaves one in Doing', async () => {
    const [blocker, ready, doing] = [await newTask(), await newTask({ statusRole: 'ready', ...heldBy(member) }), await newTask({ statusRole: 'doing' })]
    await link(ready, blocker)
    await link(doing, blocker)
    expect(await blockers.promoteUnblockedDependents({ blockingTaskId: blocker, blockerCompleted: false }))
      .toEqual({ promoted: [], reblocked: [ready] })
    expect(await row(ready)).toMatchObject({ statusRole: 'waiting', assigneeId: null })
    expect((await row(doing)).statusRole).toBe('doing')
    expect(await eventsOf(doing)).toEqual(['blocker_reopened'])
  })

  it('deleting one wakes what waited on it', async () => {
    const [task, blocker] = [await newTask({ statusRole: 'waiting' }), await newTask()]
    await link(task, blocker)
    await prisma.task.delete({ where: { id: blocker } })
    expect(await blockers.reevaluateBlockedTasks({ taskIds: [task, 'no-such-task'], removedBlockerId: blocker })).toEqual([task])
    expect((await row(task)).statusRole).toBe('ready')
  })

  it('a date that has come wakes a task only when its blockers are done', async () => {
    const [done, open] = [await newTask({ completed: true }), await newTask()]
    const waiting = (dueDateTime: Date | null) => newTask({ statusRole: 'waiting', dueDateTime })
    const [due, held, future, alone] = [await waiting(inHours(-1)), await waiting(inHours(-1)), await waiting(inHours(5)), await waiting(inHours(-1))]
    await link(due, done)
    await link(held, open)
    await link(future, done)
    const promoted = await blockers.promoteDueUnblockedTasks()
    expect([due, held, future, alone].filter(id => promoted.includes(id))).toEqual([due])
    expect((await row(due)).statusRole).toBe('ready')
  })
})

describe('moves the scheduled job makes (ADEV-1776)', () => {
  const settle = (taskId: string, over: Partial<Parameters<typeof blockers.applySettlement>[0]>) => blockers.applySettlement({
    taskId, from: 'waiting', to: 'ready', clearAssignee: false, formerAssigneeId: null, kind: 'unblocked', ...over,
  })

  it('land only while the task is as the plan saw it', async () => {
    const dueDateTime = inHours(-48)
    // The write compares dates, so it has to keep the milliseconds.
    dueDateTime.setMilliseconds(123)
    const task = await newTask({ statusRole: 'waiting', dueDateTime })
    expect(await settle(task, { dueDateTime: inHours(1) })).toBe(false)
    expect(await settle(task, { dueDateTime: null })).toBe(false)
    expect(await settle(task, { from: null })).toBe(false)
    expect(await settle(task, { clearAssignee: true, formerAssigneeId: member })).toBe(false)
    expect(await settle(task, { recheck: () => false })).toBe(false)
    expect(await row(task)).toMatchObject({ statusRole: 'waiting' })
    const seen = vi.fn(() => true)
    expect(await settle(task, { dueDateTime, recheck: seen })).toBe(true)
    expect(seen).toHaveBeenCalledWith({
      task: expect.objectContaining({ id: task, statusRole: 'waiting', dueDateTime, isAllDay: false, assigneeId: null, completed: false }),
      blockers: [],
    })
    expect(await row(task)).toMatchObject({ statusRole: 'ready' })
  })

  it('reach a task in Inbox with no date, and never a finished one', async () => {
    const [inbox, done] = [await newTask(), await newTask({ statusRole: 'waiting', completed: true })]
    expect(await settle(inbox, { from: null, to: 'waiting', kind: 'status_changed', dueDateTime: null })).toBe(true)
    expect(await settle(done, {})).toBe(false)
  })

  it('give a handed-off task back only if nobody has it', async () => {
    const [free, taken] = [
      await newTask({ statusRole: 'waiting', handoffReturnAssigneeId: member }),
      await newTask({ statusRole: 'waiting', handoffReturnAssigneeId: member, ...heldBy(owner) }),
    ]
    expect(await settle(free, { returnAssigneeId: member })).toBe(true)
    expect(await settle(taken, { returnAssigneeId: member })).toBe(false)
    expect(await row(free)).toEqual({ statusRole: 'ready', assigneeId: member, assigneeIds: [member], handoffReturnAssigneeId: null })
    expect(await row(taken)).toMatchObject({ statusRole: 'waiting', assigneeId: owner })
  })
})

describe('the scheduled job (ADEV-1776)', () => {
  /** Only this person's boards are named in the report, so other rows in the database do not show. */
  const plan = async (readerId: string) => {
    const { runWaitingSettleJob } = await import('@/services/waiting-settle-job')
    const report = await runWaitingSettleJob({ settleMode: 'dry-run', backfillMode: 'dry-run', nativeEnforcement: 'enforce', readerId })
    return new Map(report.detail.map(move => [move.taskId, move.action]))
  }

  it('plans each task it should, and leaves GitHub and finished ones alone', async () => {
    const reader = await person('reader')
    const project = await prisma.project.create({ data: { name: `${prefix} theirs`, color: DEFAULT_LIST_COLOR, ownerId: reader } })
    const mine = (await prisma.taskList.create({ data: buildListCreate(reader) })).id
    const inMyProject = (await prisma.taskList.create({ data: buildListCreate(owner, { project: { connect: { id: project.id } } }) })).id
    const mirrored = (await prisma.taskList.create({ data: buildListCreate(reader, { remoteNodeId: `${prefix}-list` }) })).id
    const waiting = (data: Parameters<typeof newTask>[0]) => newTask({ on: mine, statusRole: 'waiting', ...data })
    const say = (taskId: string, content: string) => prisma.comment.create({ data: { taskId, content, authorId: owner } })

    const due = await waiting({ dueDateTime: inHours(-1) })
    const parked = await newTask({ on: inMyProject, statusRole: 'ready', dueDateTime: inHours(5), ...heldBy(member) })
    const nothingToWaitFor = await waiting({})
    const assigned = await waiting({ dueDateTime: inHours(5), ...heldBy(member) })
    const held = await waiting({})
    await link(held, await newTask())
    const unblocked = await waiting({})
    await link(unblocked, await newTask({ statusRole: 'testing' }))
    const deploying = await waiting({})
    await say(deploying, 'Done.\nAWAITING-DEPLOY: abc1234')
    const lower = await waiting({})
    await say(lower, 'awaiting-deploy: abc1234')
    await waiting({ dueDateTime: inHours(-1), remoteNodeId: `${prefix}-task` })
    await waiting({ on: mirrored, dueDateTime: inHours(-1) })
    await waiting({ dueDateTime: inHours(-1), completed: true })
    await newTask({ on: mine, statusRole: 'ready', dueDateTime: inHours(-1) })
    await newTask({ on: mine, statusRole: 'doing', dueDateTime: inHours(5) })
    await waiting({ on: board, dueDateTime: inHours(-1) })

    const moves = await plan(reader)
    // A task with nothing to wait for is planned by both halves; the later one is what shows here.
    expect(Object.fromEntries(moves)).toEqual({
      [due]: 'wakeToReady', [parked]: 'parkInWaiting', [nothingToWaitFor]: 'resolveToInbox',
      [assigned]: 'unassign', [unblocked]: 'wakeToReady', [deploying]: 'toDoing', [lower]: 'toDoing',
    })
    expect(moves.has(held)).toBe(false)
  })

  it('reads every page once', async () => {
    const reader = await person('many')
    const list = (await prisma.taskList.create({ data: buildListCreate(reader) })).id
    await prisma.task.createMany({
      data: Array.from({ length: 1_005 }, (_, i) => ({
        title: `${prefix} page ${i}`, creatorId: reader, statusRole: 'waiting', dueDateTime: inHours(-1),
      })),
    })
    await prisma.$executeRaw`INSERT INTO "_TaskToTaskList" ("A", "B") SELECT "id", ${list} FROM "Task" WHERE "creatorId" = ${reader}`
    const { runWaitingSettleJob } = await import('@/services/waiting-settle-job')
    const report = await runWaitingSettleJob({ settleMode: 'dry-run', backfillMode: 'off', readerId: reader })
    expect(report.detail).toHaveLength(1_005)
    expect(new Set(report.detail.map(move => move.taskId)).size).toBe(1_005)
  })
})

describe('the Waiting rules on a write (ADEV-1776)', () => {
  it('read the blockers and the board from the database', async () => {
    const { attachCreatedBlocker, loadWaitingBlockers, resolveWaitingForUpdate } = await import('@/services/task-waiting')
    const { resolveStatusRoleWrite } = await import('@/services/task-status-role')
    const [task, done, testing, open] = [await newTask(), await newTask({ completed: true }), await newTask({ statusRole: 'testing' }), await newTask()]
    for (const blocker of [done, testing, open]) await link(task, blocker)
    const byId = <T extends { id: string }>(rows: T[]) => [...rows].sort((a, b) => a.id < b.id ? -1 : 1)
    expect(byId(await loadWaitingBlockers(task))).toEqual(byId([
      { id: done, completed: true }, { id: testing, completed: true }, { id: open, completed: false },
    ]))

    const dated = (listIds: string[]) => resolveWaitingForUpdate({
      existingTask: { id: open, statusRole: null }, data: { dueDateTime: inHours(5) }, requestedCompleted: undefined, request: {}, listIds, actorId: owner,
    })
    expect(await dated([plain, board])).toMatchObject({ ok: true, transition: 'enter' })
    expect(await dated([plain])).toMatchObject({ ok: true, transition: 'none' })

    const leaves = (validatedListIds: string[]) => resolveStatusRoleWrite({
      setsRole: false, intent: {}, requestedCompleted: undefined, existingTask: { statusRole: 'ready', lists: [{ id: board }] }, validatedListIds,
    })
    expect(await leaves([plain])).toEqual({ ok: true, data: { statusRole: null } })
    expect(await leaves([plain, board])).toEqual({ ok: true, data: {} })

    // The blocker is gone by the time it is attached, and nothing else holds the new task.
    const born = await newTask({ statusRole: 'waiting' })
    expect(await attachCreatedBlocker({ id: born, statusRole: 'waiting' }, 'no-such-task', owner)).toEqual({ statusRole: null })
    expect((await row(born)).statusRole).toBeNull()
  })
})

describe('handing a task to another board (ADEV-1776)', () => {
  it('parks it, signs the other half, and gives it back with what that half left', async () => {
    const { handoffTask } = await import('@/services/task-handoff.service')
    const source = await newTask({ title: 'Need screenshots', identifier: `${prefix}-1`, statusRole: 'doing', ...heldBy(member) })
    const result = await handoffTask({ sourceTaskId: source, targetListId: plain, title: 'Take screenshots', actorId: owner })
    if (!result.ok) throw new Error(result.error)
    const half = result.half.id
    expect(result).toMatchObject({ source: { id: source, statusRole: 'waiting', assigneeId: null }, returnAssigneeId: member })
    expect(await row(source)).toEqual({ statusRole: 'waiting', assigneeId: null, assigneeIds: [], handoffReturnAssigneeId: member })
    expect(await prisma.comment.findMany({ where: { taskId: half, systemEventType: 'HANDOFF_REQUEST' } })).toMatchObject([{
      authorId: null, type: 'MARKDOWN',
      content: `Handoff requested from ${prefix}-1 "Need screenshots" on The board, signed by owner.`,
    }])

    // A second handoff while it waits keeps the holder it remembers.
    const again = await handoffTask({ sourceTaskId: source, targetListId: plain, title: 'And a log', actorId: owner })
    if (!again.ok) throw new Error(again.error)
    expect((await row(source)).handoffReturnAssigneeId).toBe(member)
    await blockers.removeBlocker({ taskId: source, blockingTaskId: again.half.id, userId: owner })

    const file = (n: string, on: object) => prisma.secureFile.create({
      data: { blobUrl: `https://example.test/${prefix}/${n}`, originalName: n, mimeType: 'image/png', fileSize: 1, uploadedBy: owner, ...on },
    })
    const say = (content: string, at: number, authorId: string | null = member) =>
      prisma.comment.create({ data: { taskId: half, content, authorId, createdAt: inHours(at) } })
    await say('Newest words', 2)
    const older = await say('Older words', 1)
    await say('A system line', 3, null)
    await file('second.png', { commentId: older.id, createdAt: inHours(2) })
    await file('first.png', { taskId: half, createdAt: inHours(1) })
    await file('elsewhere.png', { taskId: source })

    await prisma.task.update({ where: { id: half }, data: { completed: true } })
    expect(await blockers.promoteUnblockedDependents({ blockingTaskId: half, actorId: owner, blockerCompleted: true }))
      .toEqual({ promoted: [source], reblocked: [] })
    expect(await row(source)).toEqual({ statusRole: 'ready', assigneeId: member, assigneeIds: [member], handoffReturnAssigneeId: null })
    const posted = await prisma.comment.findMany({ where: { taskId: source, content: { startsWith: 'Handoff result:' } } })
    expect(posted).toMatchObject([{ authorId: null, type: 'TEXT' }])
    expect(posted[0].content).toMatch(/Take screenshots[\s\S]*first\.png[\s\S]*second\.png[\s\S]*Newest words/)
    expect(posted[0].content).not.toMatch(/Older words|A system line|elsewhere/)
  })

  it('refuses a missing task and a finished one', async () => {
    const { handoffTask } = await import('@/services/task-handoff.service')
    const to = (sourceTaskId: string) => handoffTask({ sourceTaskId, targetListId: plain, title: 'Half', actorId: owner })
    expect(await to('no-such-task')).toMatchObject({ ok: false, status: 404 })
    expect(await to(await newTask({ completed: true }))).toMatchObject({ ok: false, status: 409, code: 'HANDOFF_SOURCE_DONE' })
  })
})

describe('who may open a task (ADEV-1776)', () => {
  it('its creator, its assignee, and anyone on its list or project', async () => {
    const { everyReaderCanOpen, getTaskForUser } = await import('@/services/task-access')
    const joined = await person('joined')
    const list = await prisma.taskList.findUniqueOrThrow({ where: { id: board } })
    await prisma.projectMember.create({ data: { projectId: list.projectId as string, userId: joined, role: 'member' } })
    const task = await newTask()
    for (const userId of [owner, member, joined]) expect(await getTaskForUser(task, userId)).toMatchObject({ ok: true, task: { id: task } })
    expect(await getTaskForUser(task, outsider)).toEqual({ ok: false, status: 403, error: 'Access denied' })
    expect(await getTaskForUser('no-such-task', owner)).toEqual({ ok: false, status: 404, error: 'Task not found' })

    const other = await newTask({ on: plain })
    // The project's member reads the first and not the second.
    expect(await everyReaderCanOpen({ taskId: task, otherTaskId: other })).toBe(false)
    expect(await everyReaderCanOpen({ taskId: other, otherTaskId: task })).toBe(true)
    expect(await everyReaderCanOpen({ taskId: other, otherTaskId: task, alsoReading: [outsider] })).toBe(false)
  })
})
