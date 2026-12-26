import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { requireTaskReadAccess } from '@/lib/api-auth-middleware'
import { listTasksByIdWhere } from '@/lib/list-permissions'
import { getVisiblePublicWhere } from '@/lib/public-list-org-access'
import { buildListCreate, buildTaskCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-1256: the task reads honour the organization rule for public lists (ADEV-886),
 * not only the list routes. Real rows: Postgres decides who matches.
 */
let prisma: PrismaClient
const prefix = runPrefix('pub-org-reads')
const ORG = 881_000_000 + (process.pid % 100_000)

let users: Record<'owner' | 'member' | 'outsider', { id: string }>
let orgTask: { id: string }
let personalTask: { id: string }
let orgList: { id: string }
let personalList: { id: string }

beforeAll(async () => {
  prisma = await connectAppPrisma()
  const make = (name: string) =>
    prisma.user.create({ data: buildUserCreate({ email: `${prefix}-${name}@example.test` }) })
  users = { owner: await make('owner'), member: await make('member'), outsider: await make('outsider') }
  await prisma.gitHubInstallation.create({
    data: { id: ORG, accountLogin: `${prefix}-${ORG}`, accountType: 'Organization' },
  })
  await prisma.gitHubInstallationAccess.create({ data: { userId: users.member.id, installationId: ORG } })
  const project = await prisma.project.create({
    data: { name: `${prefix}-org`, color: '#3b82f6', ownerId: users.owner.id, githubInstallationId: ORG },
  })
  const publicList = (projectId?: string) =>
    prisma.taskList.create({
      data: buildListCreate(users.owner.id, {
        privacy: 'PUBLIC',
        publicListType: 'copy_only',
        ...(projectId ? { project: { connect: { id: projectId } } } : {}),
      }),
    })
  orgList = await publicList(project.id)
  personalList = await publicList()
  orgTask = await prisma.task.create({
    data: buildTaskCreate(users.owner.id, orgList.id, { title: `${prefix}-org-task`, isPrivate: false }),
  })
  personalTask = await prisma.task.create({
    data: buildTaskCreate(users.owner.id, personalList.id, { title: `${prefix}-personal-task`, isPrivate: false }),
  })
})

afterAll(async () => {
  if (prisma) {
    await cleanupPrefix(prisma, prefix)
    await prisma.gitHubInstallation.deleteMany({ where: { id: ORG } })
    await prisma.$disconnect()
  }
})

describe('single-task read (GET /api/v1/tasks/:id, ADEV-1256)', () => {
  it('refuses an outsider a task on an organization public list', async () => {
    await expect(requireTaskReadAccess(users.outsider.id, orgTask.id)).rejects.toThrow('Access denied')
  })

  it('lets an installation member read it', async () => {
    await expect(requireTaskReadAccess(users.member.id, orgTask.id)).resolves.toBeUndefined()
  })

  it('keeps an ordinary personal public list open to everyone', async () => {
    await expect(requireTaskReadAccess(users.outsider.id, personalTask.id)).resolves.toBeUndefined()
  })
})

describe('tasks by list (GET /api/v1/tasks?listId=, ADEV-1256)', () => {
  async function tasksOn(userId: string, listId: string) {
    const rows = await prisma.task.findMany({
      where: { lists: { some: { id: listId, ...listTasksByIdWhere(userId, await getVisiblePublicWhere(userId)) } } },
      select: { id: true },
    })
    return rows.map(r => r.id)
  }

  it('returns nothing to an outsider for an organization public list', async () => {
    expect(await tasksOn(users.outsider.id, orgList.id)).toEqual([])
  })

  it('returns the tasks to an installation member', async () => {
    expect(await tasksOn(users.member.id, orgList.id)).toEqual([orgTask.id])
  })

  it('returns a personal public list to everyone', async () => {
    expect(await tasksOn(users.outsider.id, personalList.id)).toEqual([personalTask.id])
  })
})

describe('profile shared tasks (GET /api/v1/users/:userId/profile, ADEV-1256)', () => {
  async function sharedTo(viewerId: string) {
    const publicWhere = await getVisiblePublicWhere(viewerId)
    const rows = await prisma.task.findMany({
      where: { creatorId: users.owner.id, lists: { some: publicWhere }, isPrivate: false },
      select: { id: true },
    })
    return new Set(rows.map(r => r.id))
  }

  it('hides the organization task from an outsider and keeps the personal one', async () => {
    expect(await sharedTo(users.outsider.id)).toEqual(new Set([personalTask.id]))
  })

  it('shows both to an installation member', async () => {
    expect(await sharedTo(users.member.id)).toEqual(new Set([orgTask.id, personalTask.id]))
  })
})
