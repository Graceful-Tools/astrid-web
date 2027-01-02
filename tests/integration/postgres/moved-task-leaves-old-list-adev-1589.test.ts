import type { PrismaClient } from '@prisma/client'
import { definedOnly } from '@/lib/prisma-values'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildListCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-1589, row G3 of docs/specs/PROJECT_MEMBERSHIP.md: a task moves from L1 to L2, and somebody who
 * is only on L1 is told it is gone, and nothing about L2. Real rows; events are caught on their way out.
 */
interface SentEvent { type: string; data: Record<string, unknown> }
const sent: Array<{ to: string[]; event: SentEvent }> = []
vi.mock('@/lib/sse-utils', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/sse-utils')>()),
  broadcastToUsers: vi.fn(async (to: string[], event: SentEvent) => { sent.push({ to: [...to], event }) }),
}))

const PEOPLE = ['owner', 'projectMember', 'seatless', 'oldGuest', 'bothGuest', 'newGuest', 'stranger'] as const
type Person = (typeof PEOPLE)[number]

const prefix = runPrefix('movedtask')
const SECRET_LIST = `${prefix} destination`
const SECRET_TITLE = `${prefix} new title`
let prisma: PrismaClient
let id: Record<Person, string>
let L1: string
let L2: string
let publicList: string
let outside: string

const eventsFor = (person: Person) => sent.filter(({ to }) => to.includes(id[person])).map(({ event }) => event)
/** What they are told about the task. Their bell hears of a new row separately, and it names no task (ADEV-1695). */
const typesFor = (person: Person) => eventsFor(person).map(event => event.type).filter(type => type !== 'notifications_updated')

const newTask = async (listIds: string[], assignee?: Person) => (await prisma.task.create({
  data: {
    title: `${prefix} task`, creatorId: id.owner, assigneeId: assignee ? id[assignee] : null,
    lists: { connect: listIds.map(listId => ({ id: listId })) },
  },
})).id

async function update(taskId: string, intent: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const { updateTaskWithSideEffects } = await import('@/services/task.service')
  const result = await updateTaskWithSideEffects({
    taskId, actorId: id.owner, actorName: 'Owner', actorType: 'user', intent: intent as never, ...extra,
  })
  if (!result.ok) throw new Error(result.error)
}

beforeAll(async () => {
  prisma = await connectAppPrisma()
  const made = await Promise.all(PEOPLE.map(async person =>
    [person, (await prisma.user.create({ data: buildUserCreate({ email: `${prefix}-${person}@example.test`, name: `${prefix} ${person}` }) })).id] as const))
  id = Object.fromEntries(made) as Record<Person, string>
  const project = { connect: { id: (await prisma.project.create({
    data: { name: `${prefix}-project`, color: '#3b82f6', ownerId: id.owner, members: { create: [{ userId: id.projectMember, role: 'member' }, { userId: id.seatless, role: 'member' }] } },
  })).id } }
  const list = async (name: string, guests: Person[], extra: object = {}) => (await prisma.taskList.create({
    data: {
      ...definedOnly(buildListCreate(id.owner, { project, ...extra })), name,
      listMembers: { create: guests.map(guest => ({ userId: id[guest], role: 'member' })) },
    },
  })).id
  L1 = await list(`${prefix} source`, ['oldGuest', 'bothGuest', 'projectMember'])
  L2 = await list(SECRET_LIST, ['bothGuest', 'newGuest'])
  publicList = await list(`${prefix} public`, [], { privacy: 'PUBLIC' })
  outside = await list(`${prefix} outside`, ['newGuest'], { project: undefined })
}, 60_000)

beforeEach(() => { sent.length = 0 })

afterAll(async () => {
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

describe('a task that moves to another list (ADEV-1589)', () => {
  // The web route adds flat copies of the title and list names to its events.
  it.each([false, true])('tells somebody only on the old list that it is gone, and nothing else (web payload: %s)', async legacySsePayload => {
    const taskId = await newTask([L1])
    await update(taskId, { listIds: [L2], title: SECRET_TITLE }, { legacySsePayload })

    const events = eventsFor('oldGuest')
    expect(events.map(({ type, data }) => ({ type, data }))).toEqual([{ type: 'task_deleted', data: { taskId } }])
    const wire = JSON.stringify(events)
    for (const secret of [L2, SECRET_LIST, SECRET_TITLE, id.newGuest]) expect(wire).not.toContain(secret)
  })

  it('sends everyone who still sees it the ordinary update, and a stranger nothing', async () => {
    await update(await newTask([L1]), { listIds: [L2] })
    for (const person of ['bothGuest', 'newGuest'] as const) expect(typesFor(person)).toEqual(['task_updated'])
    expect(typesFor('stranger')).toEqual([])
  })

  it('does not call it gone for a project member with a seat only on the old list, who can still open it', async () => {
    await update(await newTask([L1]), { listIds: [L2] })
    expect(typesFor('projectMember')).not.toContain('task_deleted')
  })

  // ADEV-1580: the project puts them on both lists, with no seat on either.
  it('sends a project member without a seat the ordinary update when it moves inside the project', async () => {
    await update(await newTask([L1]), { listIds: [L2] })
    expect(typesFor('seatless')).toEqual(['task_updated'])
  })

  it('tells a project member without a seat only that it is gone when it leaves the project (ADEV-1580)', async () => {
    const taskId = await newTask([L1])
    await update(taskId, { listIds: [outside], title: SECRET_TITLE })
    expect(eventsFor('seatless').map(({ type, data }) => ({ type, data }))).toEqual([{ type: 'task_deleted', data: { taskId } }])
  })

  it('tells nobody it is gone while it stays on the old list too', async () => {
    await update(await newTask([L1]), { listIds: [L1, L2] })
    expect(typesFor('oldGuest')).toEqual(['task_updated'])
    expect(sent.some(({ event }) => event.type === 'task_deleted')).toBe(false)
  })

  it('gives a former assignee who lost sight of it only the gone event', async () => {
    const taskId = await newTask([L1], 'oldGuest')
    await update(taskId, { listIds: [L2], assigneeId: null, title: SECRET_TITLE })
    expect(eventsFor('oldGuest').map(({ type, data }) => ({ type, data }))).toEqual([{ type: 'task_deleted', data: { taskId } }])
  })

  it('does not call it gone for an assignee who keeps it', async () => {
    await update(await newTask([L1], 'oldGuest'), { listIds: [L2] })
    expect(typesFor('oldGuest')).toEqual(['task_updated'])
  })

  it('does not call it gone when the new list is public, since they can still open it', async () => {
    await update(await newTask([L1]), { listIds: [publicList] })
    expect(typesFor('oldGuest')).not.toContain('task_deleted')
  })

  it('tells them when it is taken off its only list', async () => {
    const taskId = await newTask([L1])
    await update(taskId, { listIds: [] })
    expect(eventsFor('oldGuest').map(event => event.data)).toEqual([{ taskId }])
  })

  it('tells them when the same edit completes it', async () => {
    await update(await newTask([L1]), { listIds: [L2], completed: true })
    expect(typesFor('oldGuest')).toEqual(['task_deleted'])
    expect(typesFor('newGuest')).toEqual(['task_completed'])
  })
})
