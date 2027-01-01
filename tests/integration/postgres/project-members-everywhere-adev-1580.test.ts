import { NextRequest } from 'next/server'
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildListCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-1580, step 2 of docs/specs/PROJECT_MEMBERSHIP.md: somebody in a project is on every list in
 * it, for every server path and not only for opening the list. Real rows; only authentication is
 * replaced, and live events are caught on their way out.
 *
 * Every path is asked in both directions: the project member is included, and the guest on L1 is
 * never told about, or let into, its sibling L2.
 */
let currentUserId = ''
vi.mock('@/lib/api-auth-middleware', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api-auth-middleware')>()),
  authenticateAPI: vi.fn(async () => ({
    userId: currentUserId, source: 'oauth', scopes: ['*'], isAIAgent: false,
    user: { id: currentUserId, email: 'caller@example.test', name: 'Caller', isAIAgent: false },
  })),
}))

interface SentEvent { type: string; data: Record<string, any> }
const sent: Array<{ to: string[]; event: SentEvent }> = []
vi.mock('@/lib/sse-utils', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/sse-utils')>()),
  broadcastToUsers: vi.fn(async (to: string[], event: SentEvent) => { sent.push({ to: [...to], event }) }),
}))

const PEOPLE = ['projectOwner', 'projectAdmin', 'projectMember', 'listOwner', 'listAdmin', 'guest', 'siblingGuest', 'stranger'] as const
type Person = (typeof PEOPLE)[number]

const prefix = runPrefix('projectpeople')
let prisma: PrismaClient
let id: Record<Person, string>
let projectId: string
/** L1 has a guest and an owner outside the project; L2 is its sibling; L9 is in no project. */
let L1: string
let L2: string
let L9: string

const nameOf = (userId: string) => PEOPLE.find(person => id[person] === userId) ?? userId
/** Who received an event of this type, by their part in the project. */
const heard = (type: string) =>
  [...new Set(sent.filter(({ event }) => event.type === type).flatMap(({ to }) => to))].map(nameOf).sort()

const ON_L1 = ['guest', 'listAdmin', 'listOwner', 'projectAdmin', 'projectMember', 'projectOwner']
const ON_L2 = ['projectAdmin', 'projectMember', 'projectOwner', 'siblingGuest']

const newTask = (listIds: string[], creator: Person = 'listOwner') =>
  prisma.task.create({ data: { title: `${prefix} task`, creatorId: id[creator], lists: { connect: listIds.map(listId => ({ id: listId })) } } })

type Handler = (req: NextRequest, ctx: { params: Promise<any> }) => Promise<Response>
async function call(person: Person, handler: unknown, options: { method?: string; url?: string; body?: object; params?: object } = {}) {
  currentUserId = id[person]
  const request = new NextRequest(`http://localhost${options.url ?? '/api'}`, {
    method: options.method ?? (options.body ? 'POST' : 'GET'),
    ...(options.body ? { body: JSON.stringify(options.body) } : {}),
  })
  const response = await (handler as Handler)(request, { params: Promise.resolve(options.params ?? {}) })
  return { status: response.status, body: await response.json().catch(() => null) }
}

beforeAll(async () => {
  prisma = await connectAppPrisma()
  const made = await Promise.all(PEOPLE.map(async person =>
    [person, (await prisma.user.create({ data: buildUserCreate({ email: `${prefix}-${person}@example.test`, name: `${prefix} ${person}` }) })).id] as const))
  id = Object.fromEntries(made) as Record<Person, string>
  projectId = (await prisma.project.create({
    data: {
      name: `${prefix}-project`, color: '#3b82f6', ownerId: id.projectOwner,
      members: { create: [
        { userId: id.projectOwner, role: 'owner' },
        { userId: id.projectAdmin, role: 'admin' },
        { userId: id.projectMember, role: 'member' },
      ] },
    },
  })).id
  const project = { connect: { id: projectId } }
  L1 = (await prisma.taskList.create({
    data: {
      ...buildListCreate(id.listOwner, { project }),
      listMembers: { create: [{ userId: id.listAdmin, role: 'admin' }, { userId: id.guest, role: 'member' }] },
    },
  })).id
  L2 = (await prisma.taskList.create({
    data: { ...buildListCreate(id.projectOwner, { project }), listMembers: { create: [{ userId: id.siblingGuest, role: 'member' }] } },
  })).id
  L9 = (await prisma.taskList.create({ data: buildListCreate(id.listOwner) })).id
}, 60_000)

beforeEach(() => { sent.length = 0 })

afterAll(async () => {
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

describe('being on a list through its project (ADEV-1580)', () => {
  describe('assigning', () => {
    it('lets a project member be assigned, and not a sibling guest or a stranger', async () => {
      const { assigneeCanBeAssigned } = await import('@/lib/task-assignee')
      const may = async (person: Person, listId: string) => assigneeCanBeAssigned(id[person], [listId])
      expect(await may('projectMember', L1)).toBe(true)
      expect(await may('projectOwner', L1)).toBe(true)
      expect(await may('guest', L1)).toBe(true)
      expect(await may('siblingGuest', L1)).toBe(false)
      expect(await may('guest', L2)).toBe(false)
      expect(await may('stranger', L1)).toBe(false)
      expect(await may('projectMember', L9)).toBe(false)
    })
  })

  describe('Messages', () => {
    it('opens to the project, and to nobody from a sibling list', async () => {
      const { canAccessChatChannel, getChatChannelRecipients } = await import('@/lib/chat-access')
      const { POST } = await import('@/app/api/v1/chat/channels/route')
      const open = (person: Person, listId: string) => call(person, POST, { body: { listId } })
      const channel = (await open('projectMember', L1)).body?.channel
      expect(channel?.id).toBeTruthy()
      for (const person of ['projectMember', 'projectOwner', 'guest'] as const) {
        expect(await canAccessChatChannel(channel.id, id[person])).toBe(true)
      }
      for (const person of ['siblingGuest', 'stranger'] as const) {
        expect((await open(person, L1)).status).toBe(403)
        expect(await canAccessChatChannel(channel.id, id[person])).toBe(false)
      }
      expect((await getChatChannelRecipients(channel.id)).map(nameOf).sort()).toEqual(ON_L1)

      const sibling = (await open('projectMember', L2)).body.channel
      expect((await open('guest', L2)).status).toBe(403)
      expect((await getChatChannelRecipients(sibling.id)).map(nameOf).sort()).toEqual(ON_L2)
    })
  })

  describe('live events', () => {
    it.each([['L1', () => L1, ON_L1], ['L2', () => L2, ON_L2]] as const)(
      'tells everyone on %s, and nobody else, about its tasks and comments',
      async (_name, listId, everyone) => {
        const { createTaskWithSideEffects, updateTaskWithSideEffects, deleteTaskWithSideEffects } = await import('@/services/task.service')
        const { postCommentAs } = await import('@/services/post-comment-as')
        const { PUT, DELETE } = await import('@/app/api/v1/comments/[id]/route')
        const actor = everyone.includes('guest') ? 'listOwner' : 'projectOwner'

        const made = await createTaskWithSideEffects({
          input: { title: `${prefix} live`, listIds: [listId()], assigneeId: null } as never,
          actorId: id[actor], actorName: 'Actor', platform: 'web' as never,
        })
        if (!made.ok) throw new Error(made.error)
        const taskId = (made.task as { id: string }).id
        expect(heard('task_created')).toEqual(everyone)

        const updated = await updateTaskWithSideEffects({
          taskId, actorId: id[actor], actorName: 'Actor', actorType: 'user', intent: { title: `${prefix} renamed` },
        })
        expect(updated.ok).toBe(true)
        expect(heard('task_updated')).toEqual(everyone.filter(person => person !== actor))

        const first = await postCommentAs({ taskId, authorId: id[actor], content: 'one' })
        if (!first.ok) throw new Error(first.error)
        expect(heard('comment_created')).toEqual(everyone)
        expect((await call(actor, PUT, { method: 'PUT', body: { content: 'two' }, params: { id: first.comment.id } })).status).toBe(200)
        expect(heard('comment_updated')).toEqual(everyone)
        expect((await call(actor, DELETE, { method: 'DELETE', params: { id: first.comment.id } })).status).toBe(200)
        expect(heard('comment_deleted')).toEqual(everyone)

        expect((await deleteTaskWithSideEffects({ taskId, actorId: id[actor] })).audience.map(nameOf).sort()).toEqual(everyone)
        const gone = await prisma.deletionLog.findFirstOrThrow({ where: { entity: 'task', entityId: taskId } })
        expect(gone.audienceIds.map(nameOf).sort()).toEqual(everyone)
      },
      30_000,
    )

    it('sends a project member the list as they would read it, and keeps the project out of the event', async () => {
      const { PUT } = await import('@/app/api/v1/lists/[id]/route')
      expect((await call('listOwner', PUT, { method: 'PUT', body: { description: 'changed' }, params: { id: L1 } })).status).toBe(200)
      expect(heard('list_updated')).toEqual(ON_L1.filter(person => person !== 'listOwner'))
      for (const { event } of sent.filter(({ event }) => event.type === 'list_updated')) {
        expect(event.data.v1List?.id).toBe(L1)
        expect(event.data).not.toHaveProperty('project')
      }
    })

    it('tells the project when tasks are rearranged by hand', async () => {
      const { POST } = await import('@/app/api/v1/lists/[id]/manual-order/route')
      const task = await newTask([L1])
      expect((await call('projectMember', POST, { body: { order: [task.id] }, params: { id: L1 } })).status).toBe(200)
      expect(heard('list_updated')).toEqual(ON_L1)
    })

    it('records a deleted list for everyone who was on it', async () => {
      const { deleteListWithSideEffects } = await import('@/services/list-update.service')
      const doomed = await prisma.taskList.create({ data: buildListCreate(id.listOwner, { project: { connect: { id: projectId } } }) })
      await deleteListWithSideEffects({ listId: doomed.id, actor: { id: id.listOwner } })
      const gone = await prisma.deletionLog.findFirstOrThrow({ where: { entity: 'list', entityId: doomed.id } })
      expect(gone.audienceIds.map(nameOf).sort()).toEqual(['listOwner', 'projectAdmin', 'projectMember', 'projectOwner'])
      expect(heard('list_deleted')).toEqual(['projectAdmin', 'projectMember', 'projectOwner'])
    })
  })

  describe('people search', () => {
    const search = async (person: Person, listId: string, q = '') => {
      const { GET } = await import('@/app/api/v1/users/search/route')
      const { body } = await call(person, GET, { url: `/api/v1/users/search?listIds=${listId}${q ? `&q=${encodeURIComponent(q)}` : ''}` })
      return (body.users as Array<{ id: string; email: string; isListMember: boolean }>).filter(user => user.isListMember)
    }

    it('finds everyone on the list, for a project member and for a guest', async () => {
      expect((await search('projectMember', L1)).map(user => nameOf(user.id)).sort()).toEqual(ON_L1)
      expect((await search('guest', L1)).map(user => nameOf(user.id)).sort()).toEqual(ON_L1)
      expect(await search('guest', L2)).toEqual([])
      expect(await search('stranger', L1)).toEqual([])
    })

    it("keeps project people's addresses from a guest on one list, in the answer and as a search term", async () => {
      const emails = Object.fromEntries((await search('guest', L1)).map(user => [nameOf(user.id), user.email]))
      expect(emails.listAdmin).toContain('@')
      for (const person of ['projectOwner', 'projectAdmin', 'projectMember']) expect(emails[person]).toBe('')
      expect(await search('guest', L1, `${prefix}-projectMember@`)).toEqual([])
      const seen = (await search('projectMember', L1)).map(user => user.email)
      expect(seen.every(email => email.includes('@'))).toBe(true)
    })
  })

  describe('opening the door on other paths', () => {
    it('lets a project member make a share link', async () => {
      const { checkShortcodeTargetAccess } = await import('@/lib/shortcode-target-access')
      const task = await newTask([L1])
      const may = async (person: Person, type: string, target: string) => (await checkShortcodeTargetAccess(type, target, id[person])).ok
      expect(await may('projectMember', 'list', L1)).toBe(true)
      expect(await may('projectMember', 'task', task.id)).toBe(true)
      expect(await may('siblingGuest', 'list', L1)).toBe(false)
      expect(await may('siblingGuest', 'task', task.id)).toBe(false)
    })

    it('lets a project member attach a file', async () => {
      const { POST } = await import('@/app/api/v1/secure-upload/get-upload-url/route')
      const task = await newTask([L1])
      const comment = await prisma.comment.create({ data: { taskId: task.id, authorId: id.listOwner, content: 'hello', type: 'TEXT' } })
      for (const context of [{ taskId: task.id }, { listId: L1 }, { commentId: comment.id }]) {
        const attach = async (person: Person) =>
          (await call(person, POST, { body: { fileName: 'a.png', fileType: 'image/png', mimeType: 'image/png', fileSize: 10, context } })).status
        expect(await attach('projectMember')).not.toBe(404)
        expect(await attach('siblingGuest')).toBe(404)
      }
    })

    it('hands a project member the unassigned work on the board', async () => {
      const { resolveStanding } = await import('@/lib/agent-queue-standing')
      vi.stubEnv('ASTRID_STANDING_LIST_ID', L1)
      const item = await newTask([L1])
      await prisma.task.update({ where: { id: item.id }, data: { statusRole: 'ready' } })
      const offered = async (person: Person) => (await resolveStanding({ agentId: id.stranger, userId: id[person], boundScope: {} })).task?.id
      expect(await offered('projectMember')).toBe(item.id)
      expect(await offered('siblingGuest')).toBeUndefined()
      vi.unstubAllEnvs()
    })

    it('answers MCP the same way', async () => {
      const { getSharedLists } = await import('@/app/api/mcp/operations/handlers/list-operations')
      const { getListMembers } = await import('@/app/api/mcp/operations/handlers/member-operations')
      const { addComment } = await import('@/app/api/mcp/operations/handlers/comment-operations')
      const lists = async (person: Person) => (await getSharedLists('', id[person])).lists.map(list => list.id)
      expect(await lists('projectMember')).toEqual(expect.arrayContaining([L1, L2]))
      expect(await lists('guest')).toEqual([L1])
      const admin = (await getSharedLists('', id.projectAdmin)).lists.find(list => list.id === L1)
      expect(admin?.permissions).toEqual(['read', 'write', 'admin'])
      expect((await getListMembers('', L1, id.projectMember)).members.length).toBeGreaterThan(0)
      await expect(getListMembers('', L2, id.guest)).rejects.toThrow('access denied')
      const task = await newTask([L1])
      expect((await addComment('', task.id, { content: 'hi' }, { userId: id.projectMember, source: 'session' })).success).toBe(true)
      expect(heard('comment_created')).toEqual(ON_L1)
      await expect(addComment('', task.id, { content: 'hi' }, { userId: id.siblingGuest, source: 'session' })).rejects.toThrow('access denied')
    })

    it('lets a project member favourite the list', async () => {
      const { setListFavorite } = await import('@/lib/list-favorite')
      const star = async (person: Person) => (await setListFavorite({ userId: id[person], listId: L1, isFavorite: true })).ok
      expect(await star('projectMember')).toBe(true)
      expect(await star('siblingGuest')).toBe(false)
    })

    it("lists the project's lists in a person's export", async () => {
      const { GET } = await import('@/app/api/v1/users/me/export/route')
      const memberOf = async (person: Person) =>
        (await call(person, GET, { url: '/api/v1/users/me/export?format=json' })).body.lists.memberOf.map((entry: { list: { id: string } }) => entry.list.id).sort()
      expect(await memberOf('projectMember')).toEqual([L1, L2].sort())
      expect(await memberOf('guest')).toEqual([L1])
    })
  })

  describe('files, Astrid, reminders and import', () => {
    it('opens a file on a task, a list and a comment to the project only', async () => {
      const { GET } = await import('@/app/api/secure-files/[fileId]/route')
      const task = await newTask([L1])
      const comment = await prisma.comment.create({ data: { taskId: task.id, authorId: id.listOwner, content: 'file', type: 'TEXT' } })
      for (const [name, target] of Object.entries({ task: { taskId: task.id }, list: { listId: L1 }, comment: { commentId: comment.id } })) {
        const file = await prisma.secureFile.create({
          data: { blobUrl: `${prefix}-${name}`, originalName: 'a.png', mimeType: 'image/png', fileSize: 1, uploadedBy: id.listOwner, ...target },
        })
        const open = async (person: Person) => {
          currentUserId = id[person]
          const request = new NextRequest(`http://localhost/api/v1/secure-files/${file.id}?info=true`, { headers: { 'X-OAuth-Token': 'astrid_test' } })
          return (await GET(request, { params: Promise.resolve({ fileId: file.id }) })).status
        }
        expect(await open('projectMember')).toBe(200)
        expect(await open('siblingGuest')).toBe(403)
        expect(await open('stranger')).toBe(403)
      }
    })

    it("counts the project's people in a list's conversation", async () => {
      const { mustMentionHer } = await import('@/lib/astrid-agent/whose-message')
      const alone = await prisma.taskList.create({ data: buildListCreate(id.projectOwner) })
      const shared = await prisma.taskList.create({ data: buildListCreate(id.projectOwner, { project: { connect: { id: projectId } } }) })
      expect(await mustMentionHer({ listId: alone.id })).toBe(false)
      expect(await mustMentionHer({ listId: shared.id })).toBe(true)
    })

    it("names the project's people in a reminder, without their address", async () => {
      const { ReminderService } = await import('@/lib/reminder-service')
      const task = await prisma.task.create({ data: { title: `${prefix} due`, creatorId: id.listOwner, assigneeId: id.guest, lists: { connect: { id: L1 } } } })
      const emails: any[] = []
      const service = new ReminderService(prisma as never, { sendTaskReminder: async (data: unknown) => { emails.push(data) } } as never, {} as never)
      await (service as any).sendEmailReminder({
        userId: id.guest, task: { ...task, lists: [{ id: L1, name: 'L1' }] }, user: { email: 'guest@example.test', name: 'Guest', locale: null },
      })
      const named = new Map(emails[0].collaborators.map((person: { id: string; email: string }) => [nameOf(person.id), person.email]))
      expect([...named.keys()].sort()).toEqual(['listAdmin', 'projectAdmin', 'projectMember', 'projectOwner'])
      expect(named.get('projectMember')).toBe('')
      expect(named.get('listAdmin')).toContain('@')
    })

    it('matches a project member as the assignee of an imported task', async () => {
      const { previewImport } = await import('@/services/task-import')
      const plan = async (importer: Person, listId: string, assignee: string) => {
        const list = await prisma.taskList.findUniqueOrThrow({ where: { id: listId } })
        const outcome = await previewImport(id[importer], 'csv', `title,list,assignee\nOne,${list.name},${assignee}\n`)
        if (!outcome.ok) throw new Error(outcome.error)
        expect(outcome.plan.listsExisting).toEqual([list.name])
        return outcome.plan.unmatchedAssignees
      }
      const email = (person: Person) => `${prefix}-${person}@example.test`
      const name = (person: Person) => `${prefix} ${person}`
      // The list's owner is not in the project, so its people match by name only: matching by
      // address would confirm a guessed one (R9).
      expect(await plan('listOwner', L1, name('projectMember'))).toEqual([])
      expect(await plan('listOwner', L1, email('projectMember'))).toEqual([email('projectMember')])
      expect(await plan('listOwner', L1, email('guest'))).toEqual([])
      expect(await plan('listOwner', L1, name('siblingGuest'))).toHaveLength(1)
      // Somebody in the project may use the address.
      expect(await plan('projectOwner', L2, email('projectMember'))).toEqual([])
      expect(await plan('projectOwner', L2, email('guest'))).toHaveLength(1)
    })
  })

  describe('managing a list', () => {
    const put = async (person: Person, body: object) => {
      const { PUT } = await import('@/app/api/v1/lists/[id]/route')
      return call(person, PUT, { method: 'PUT', body, params: { id: L1 } })
    }

    it('lets a project admin change settings, and not a project member', async () => {
      expect((await put('projectAdmin', { description: 'by the admin' })).status).toBe(200)
      expect((await put('projectMember', { description: 'by the member' })).status).toBe(404)
      expect((await put('siblingGuest', { description: 'by a stranger' })).status).toBe(404)
      expect((await prisma.taskList.findUniqueOrThrow({ where: { id: L1 } })).description).toBe('by the admin')
    })

    it('lets a project member keep their own view of it', async () => {
      expect((await put('projectMember', { sortBy: 'priority' })).status).toBe(200)
      expect((await put('siblingGuest', { sortBy: 'priority' })).status).toBe(404)
    })

    it('lets a project admin see and remove what a list admin can, and not a project member', async () => {
      const { GET } = await import('@/app/api/v1/lists/[id]/invitations/route')
      const { DELETE } = await import('@/app/api/v1/comments/[id]/route')
      const invitations = async (person: Person) => (await call(person, GET, { params: { id: L1 } })).status
      expect(await invitations('projectAdmin')).toBe(200)
      expect(await invitations('projectMember')).toBe(403)
      const task = await newTask([L1])
      const comment = await prisma.comment.create({ data: { taskId: task.id, authorId: id.listOwner, content: 'x', type: 'TEXT' } })
      const remove = async (person: Person) => (await call(person, DELETE, { method: 'DELETE', params: { id: comment.id } })).status
      expect(await remove('projectMember')).toBe(403)
      expect(await remove('siblingGuest')).toBe(403)
      expect(await remove('projectAdmin')).toBe(200)
    })

    it('moving a list in and out changes who hears of it, and tells nobody who can no longer read it', async () => {
      const { PUT } = await import('@/app/api/v1/lists/[id]/route')
      const moving = await prisma.taskList.create({ data: buildListCreate(id.projectOwner) })
      const move = async (target: string | null) => {
        sent.length = 0
        const answer = await call('projectOwner', PUT, { method: 'PUT', body: { projectId: target }, params: { id: moving.id } })
        expect(answer.status).toBe(200)
        expect(answer.body.list).not.toHaveProperty('project')
        return heard('list_updated')
      }
      expect(await move(projectId)).toEqual(['projectAdmin', 'projectMember'])
      expect(await move(null)).toEqual([])
    })

    it('still refuses a project admin with no seat who moves the list out (M6)', async () => {
      const refused = await put('projectAdmin', { projectId: null })
      expect(refused.status).toBe(403)
      expect((await prisma.taskList.findUniqueOrThrow({ where: { id: L1 } })).projectId).toBe(projectId)
    })
  })
})
