import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { DEFAULT_LIST_COLOR } from '@/lib/brand/colors'
import { isNotFoundError, isUniqueConstraintError } from '@/lib/prisma-errors'
import type { Prisma8Client } from '@/lib/prisma8'
import { buildListCreate, buildTaskCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectBothClients, runPrefix } from './support/db'

/**
 * ADEV-1722: the pieces every query moved to Prisma 8 shares. Real rows, because each piece promises
 * the answer Prisma 7 gives, and a fake client would only repeat what the test told it.
 */
const broadcast = vi.hoisted(() => vi.fn())
vi.mock('@/lib/sse-utils', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/sse-utils')>()),
  broadcastToUsers: broadcast,
}))

const prefix = runPrefix('prisma8-shared')
const PRISMA_7_ID = /^c[a-z0-9]{24}$/

let prisma: PrismaClient
let db: Prisma8Client
let prisma8Transaction: typeof import('@/lib/prisma8-transaction').prisma8Transaction

const person = (name: string) =>
  prisma.user.create({ data: buildUserCreate({ email: `${prefix}-${name}@example.test` }) })
const thrownBy = (work: PromiseLike<unknown>) => Promise.resolve(work).then(() => undefined, (error: unknown) => error)

beforeAll(async () => {
  ;({ prisma, db } = await connectBothClients())
  ;({ prisma8Transaction } = await import('@/lib/prisma8-transaction'))
}, 60_000)

afterAll(async () => {
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

describe('errors (ADEV-1722)', () => {
  it('knows a duplicate from either client, and nothing else as one', async () => {
    const { id: userId } = await person('errors')
    const row = { userId, token: 'twice' }
    await prisma.fcmDeviceToken.create({ data: row })

    for (const error of [
      await thrownBy(prisma.fcmDeviceToken.create({ data: row })),
      await thrownBy(db.orm.public.FcmDeviceToken.create(row)),
      await thrownBy(prisma8Transaction(tx => tx.orm.public.FcmDeviceToken.create(row))),
    ]) expect(isUniqueConstraintError(error)).toBe(true)

    // A foreign key failure is a different code from both.
    const orphan = { userId: 'no-such-user', token: 'orphan' }
    for (const error of [
      await thrownBy(prisma.fcmDeviceToken.create({ data: orphan })),
      await thrownBy(db.orm.public.FcmDeviceToken.create(orphan)),
    ]) {
      expect(error).toBeDefined()
      expect(isUniqueConstraintError(error)).toBe(false)
    }
  })

  it('knows a missing row from Prisma 7, where Prisma 8 answers null', async () => {
    const missing = { id: 'no-such-token' }
    expect(isNotFoundError(await thrownBy(
      prisma.fcmDeviceToken.update({ where: missing, data: { isActive: false } })))).toBe(true)
    expect(await db.orm.public.FcmDeviceToken.where(missing).updateFirst({ isActive: false })).toBeNull()
  })

  it('knows a missing related row from either client', async () => {
    const task = (id: string) => ({ title: `${prefix} orphan`, creator: { connect: { id } } })
    expect(isNotFoundError(await thrownBy(prisma.task.create({ data: task('no-such-user') })))).toBe(true)
    expect(isNotFoundError(await thrownBy(db.orm.public.Task.create({
      title: `${prefix} orphan`, creator: user => user.connect({ id: 'no-such-user' }),
    })))).toBe(true)
  })
})

describe('ids (ADEV-1722)', () => {
  it('have the format Prisma 7 writes', async () => {
    const { id: userId } = await person('ids')
    const old = await prisma.fcmDeviceToken.create({ data: { userId, token: 'prisma-7' } })
    const moved = await db.orm.public.FcmDeviceToken.create({ userId, token: 'prisma-8' })
    expect(old.id).toMatch(PRISMA_7_ID)
    expect(moved.id).toMatch(PRISMA_7_ID)
  })
})

describe('transactions (ADEV-1722)', () => {
  const tokensOf = (userId: string) => prisma.fcmDeviceToken.count({ where: { userId } })

  it('undo every write when one fails', async () => {
    const { id: userId } = await person('rollback')
    await expect(prisma8Transaction(async tx => {
      await tx.orm.public.FcmDeviceToken.create({ userId, token: 'undone' })
      throw new Error('changed my mind')
    })).rejects.toThrow('changed my mind')
    expect(await tokensOf(userId)).toBe(0)
  })

  it('make a second writer wait for a locked row', async () => {
    const { id: userId } = await person('lock')
    const { id } = await prisma.fcmDeviceToken.create({ data: { userId, token: 'lock', packageName: '0' } })
    // Each reads the number and writes it back plus one. Without the lock, some writes are lost.
    await Promise.all(Array.from({ length: 5 }, () => prisma8Transaction(async tx => {
      const row = await tx.orm.public.FcmDeviceToken.where({ id }).forUpdate().first()
      await tx.orm.public.FcmDeviceToken.where({ id }).updateFirst({ packageName: String(Number(row?.packageName) + 1) })
    })))
    expect((await prisma.fcmDeviceToken.findUnique({ where: { id } }))?.packageName).toBe('5')
  })

  it('give up after 5 seconds without a connection, and write nothing when one comes free', async () => {
    const { id: userId } = await person('wait')
    const { appPgPool, POOL_MAX } = await import('@/lib/prisma-adapter')
    const held = await Promise.all(Array.from({ length: POOL_MAX }, () => appPgPool().connect()))
    const ran = vi.fn()
    try {
      await expect(prisma8Transaction(async tx => {
        ran()
        await tx.orm.public.FcmDeviceToken.create({ userId, token: 'late' })
      })).rejects.toThrow('could not start within 5000 ms')
    } finally {
      held.forEach(connection => connection.release())
    }
    expect(await tokensOf(userId)).toBe(0)
    expect(ran).not.toHaveBeenCalled()
  })

  it('are stopped after 10 seconds, and undone', async () => {
    const { id: userId } = await person('slow')
    const error = await thrownBy(prisma8Transaction(async tx => {
      await tx.orm.public.FcmDeviceToken.create({ userId, token: 'slow' })
      await new Promise(resolve => setTimeout(resolve, 10_500))
      await tx.orm.public.FcmDeviceToken.create({ userId, token: 'slower' })
    }))
    expect(error).toMatchObject({ code: 'RUNTIME.TRANSACTION_TIMEOUT' })
    expect(await tokensOf(userId)).toBe(0)
  })
})

describe('shared shapes (ADEV-1722)', () => {
  /** Neither client promises an order for rows nobody sorted, so compare those as sets. */
  const settled = (value: unknown, key = ''): unknown => {
    if (value instanceof Date) return value.toISOString()
    if (Array.isArray(value)) {
      const items = value.map(item => settled(item))
      return key === 'comments' ? items : items.sort((a, b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)
    }
    if (value === null || typeof value !== 'object') return value
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => [k, settled(v, k)]))
  }

  let taskId: string
  let listId: string

  beforeAll(async () => {
    const seededAt = Date.now()
    const [owner, member, outsider] = [await person('owner'), await person('member'), await person('outsider')]
    const project = await prisma.project.create({
      data: { name: `${prefix} project`, color: DEFAULT_LIST_COLOR, ownerId: owner.id, members: { create: { userId: member.id, role: 'admin' } } },
    })
    const inProject = { project: { connect: { id: project.id } } }
    const list = await prisma.taskList.create({
      data: buildListCreate(owner.id, { ...inProject, listMembers: { create: [{ userId: member.id, role: 'member' }] } }),
    })
    // A saved filter: its members must not count as the project's.
    await prisma.taskList.create({
      data: buildListCreate(owner.id, { ...inProject, isVirtual: true, listMembers: { create: [{ userId: outsider.id }] } }),
    })
    const task = await prisma.task.create({
      data: buildTaskCreate(owner.id, list.id, {
        title: `${prefix} task`,
        dueDateTime: new Date(seededAt),
        assignee: { connect: { id: member.id } },
        attachments: { create: [{ name: 'a.png', url: 'https://example.test/a.png', type: 'image/png', size: 3 }] },
      }),
    })
    const file = (n: string) => ({ blobUrl: `https://example.test/${prefix}/${n}`, originalName: n, mimeType: 'image/png', fileSize: 1, uploadedBy: owner.id })
    await prisma.secureFile.create({ data: { ...file('on-task'), taskId: task.id } })
    for (const [i, authorId] of [owner.id, member.id, null].entries()) {
      await prisma.comment.create({
        data: {
          taskId: task.id, authorId, content: `comment ${i}`, createdAt: new Date(seededAt + i * 1000),
          ...(i === 0 ? { secureFiles: { create: file('on-comment') } } : {}),
        },
      })
    }
    ;[taskId, listId] = [task.id, list.id]
  })

  it('give a task and a list exactly as Prisma 7 does', async () => {
    const shapes = await import('@/lib/prisma8-shapes')
    const old = { ...(await import('@/lib/task-query-utils')), ...(await import('@/services/task-includes')) }
    const models = db.orm.public
    const oldTask = (include: object) => prisma.task.findUnique({ where: { id: taskId }, include })

    for (const [moved, before] of [
      [await shapes.taskFull(models).where({ id: taskId }).first(), await oldTask(old.TASK_FULL_INCLUDE)],
      [await shapes.taskForPermission(models).where({ id: taskId }).first(), await oldTask(old.TASK_PERMISSION_INCLUDE)],
      [await shapes.taskBeforeUpdate(models).where({ id: taskId }).first(), await oldTask(old.TASK_UPDATE_EXISTING_INCLUDE)],
      [
        await shapes.listWithAccess(models).where({ id: listId }).first(),
        await prisma.taskList.findUnique({ where: { id: listId }, include: old.LIST_WITH_MEMBERS_INCLUDE }),
      ],
    ]) {
      expect(before).not.toBeNull()
      expect(settled(moved)).toEqual(settled(before))
    }

    // Its comments have no order, so they are compared as a set too.
    const created = await shapes.taskCreated(models).where({ id: taskId }).first()
    const before = await oldTask(old.TASK_CREATE_INCLUDE)
    expect(settled({ ...created, comments: null })).toEqual(settled({ ...before, comments: null }))
    expect(settled(created?.comments)).toEqual(settled((before as unknown as { comments: unknown[] }).comments))
  })

  it('keep the newest comments first, and leave a saved filter out of the project', async () => {
    const { taskFull } = await import('@/lib/prisma8-shapes')
    const task = await taskFull(db.orm.public).where({ id: taskId }).first()
    expect(task?.comments.map(comment => comment.content)).toEqual(['comment 2', 'comment 1', 'comment 0'])
    expect(task?.lists[0].project?.lists.map(list => list.id)).toEqual([listId])
  })

  it('name the user columns the Prisma 7 selects name', async () => {
    const { SAFE_USER_COLUMNS } = await import('@/lib/prisma8-shapes')
    const { SAFE_USER_SELECT } = await import('@/lib/task-query-utils')
    const { TASK_USER_COLUMNS, taskUserSelect } = await import('@/lib/user-select')
    expect([...TASK_USER_COLUMNS].sort()).toEqual(Object.keys(taskUserSelect).sort())
    expect([...SAFE_USER_COLUMNS].sort()).toEqual(Object.keys(SAFE_USER_SELECT).sort())
  })
})

describe('Android push tokens on Prisma 8 (ADEV-1722)', () => {
  const rowsFor = (token: string) => prisma.fcmDeviceToken.findMany({ where: { token }, orderBy: { createdAt: 'asc' } })

  it('register, move to the next person, come back, and switch off', async () => {
    const { registerFcmToken, deactivateFcmToken } = await import('@/lib/fcm-tokens')
    const [first, second] = [await person('phone-first'), await person('phone-second')]
    const token = `${prefix}-phone`

    const saved = await registerFcmToken(first.id, { token, packageName: 'cc.astrid', clearsNotifications: true })
    expect(saved.id).toMatch(PRISMA_7_ID)
    expect(await rowsFor(token)).toMatchObject([
      { id: saved.id, userId: first.id, packageName: 'cc.astrid', clearsNotifications: true, isActive: true },
    ])

    await registerFcmToken(second.id, { token })
    expect(await rowsFor(token)).toMatchObject([
      { userId: first.id, isActive: false }, { userId: second.id, isActive: true, packageName: null },
    ])

    // The same row comes back, and a build that sends no package name does not erase the old one.
    expect((await registerFcmToken(first.id, { token })).id).toBe(saved.id)
    const [again, other] = await rowsFor(token)
    expect(again).toMatchObject({ isActive: true, packageName: 'cc.astrid', clearsNotifications: false })
    expect(again.updatedAt.getTime()).toBeGreaterThan(saved.updatedAt.getTime())
    expect(other.isActive).toBe(false)

    expect(await deactivateFcmToken(second.id, `${token}-unknown`)).toEqual({ count: 0 })
    expect(await deactivateFcmToken(first.id, token)).toEqual({ count: 1 })
    expect((await rowsFor(token)).map(row => row.isActive)).toEqual([false, false])
  })

  it('take the same registration twice at once', async () => {
    const { registerFcmToken } = await import('@/lib/fcm-tokens')
    const { id } = await person('phone-twice')
    const token = `${prefix}-twice`
    const saved = await Promise.all(Array.from({ length: 6 }, () => registerFcmToken(id, { token })))
    expect(new Set(saved.map(row => row.id)).size).toBe(1)
    expect(await rowsFor(token)).toHaveLength(1)
  })
})

describe("Astrid's chat reply on Prisma 8 (ADEV-1722)", () => {
  it('is saved and sent once, however often it is posted', async () => {
    const { postChatReply } = await import('@/lib/astrid-agent/post-chat-reply')
    const [reader, author] = [await person('reader'), await person('author')]
    const channel = await prisma.chatChannel.create({ data: { list: { create: buildListCreate(reader.id) } } })
    const reply = { channelId: channel.id, authorId: author.id, content: 'Hello', clientRequestId: `${prefix}-reply` }
    await postChatReply(reply)
    await postChatReply({ ...reply, content: 'Hello again' })

    const saved = await prisma.chatMessage.findMany({
      where: { channelId: channel.id },
      include: { author: { select: { id: true, name: true, email: true, image: true, isAIAgent: true, aiAgentType: true } } },
    })
    expect(saved).toMatchObject([{ content: 'Hello', type: 'MARKDOWN' }])
    expect(broadcast).toHaveBeenCalledTimes(1)
    const [recipients, event] = broadcast.mock.calls[0]
    expect(recipients).toEqual([reader.id])
    // What goes over the wire is the row as Prisma 7 reads it, field for field.
    expect(JSON.parse(JSON.stringify(event.data.message))).toEqual(JSON.parse(JSON.stringify(saved[0])))
  })
})
