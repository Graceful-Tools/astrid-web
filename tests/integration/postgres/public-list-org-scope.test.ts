import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getUserInstallationIds } from '@/lib/public-list-org-access'
import { canSeePublicList, visiblePublicListWhere } from '@/lib/public-list-org-scope'
import { buildListCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-886: a public list made inside an organization (a project of a GitHub App
 * installation) is visible to that organization's members only; a personal public
 * list stays public to everyone. Real rows: Postgres decides who matches.
 */
let prisma: PrismaClient
const prefix = runPrefix('pub-org')
const ORG_A = 880_000_000 + (process.pid % 100_000)
const ORG_B = ORG_A + 1

let users: Record<'owner' | 'inA' | 'inB' | 'personal', { id: string }>
let lists: Record<'a' | 'b' | 'personal' | 'untenanted', { id: string }>

beforeAll(async () => {
  prisma = await connectAppPrisma()
  const make = (name: string) =>
    prisma.user.create({ data: buildUserCreate({ email: `${prefix}-${name}@example.test` }) })
  users = {
    owner: await make('owner'),
    inA: await make('in-a'),
    inB: await make('in-b'),
    personal: await make('personal'),
  }
  for (const id of [ORG_A, ORG_B]) {
    await prisma.gitHubInstallation.create({ data: { id, accountLogin: `${prefix}-${id}`, accountType: 'Organization' } })
  }
  await prisma.gitHubInstallationAccess.createMany({
    data: [
      { userId: users.inA.id, installationId: ORG_A },
      { userId: users.inB.id, installationId: ORG_B },
    ],
  })
  const project = (name: string, githubInstallationId: number | null) =>
    prisma.project.create({
      data: { name: `${prefix}-${name}`, color: '#3b82f6', ownerId: users.owner.id, githubInstallationId },
    })
  const [pa, pb, pn] = [await project('a', ORG_A), await project('b', ORG_B), await project('none', null)]
  const publicIn = (projectId: string | null) =>
    prisma.taskList.create({
      data: buildListCreate(users.owner.id, {
        privacy: 'PUBLIC',
        publicListType: 'copy_only',
        ...(projectId ? { project: { connect: { id: projectId } } } : {}),
      }),
    })
  lists = {
    a: await publicIn(pa.id),
    b: await publicIn(pb.id),
    untenanted: await publicIn(pn.id),
    personal: await publicIn(null),
  }
})

afterAll(async () => {
  if (prisma) {
    await cleanupPrefix(prisma, prefix)
    await prisma.gitHubInstallation.deleteMany({ where: { id: { in: [ORG_A, ORG_B] } } })
    await prisma.$disconnect()
  }
})

async function visibleTo(userId: string) {
  const installationIds = await getUserInstallationIds(userId)
  const rows = await prisma.taskList.findMany({
    where: { id: { in: Object.values(lists).map(l => l.id) }, ...visiblePublicListWhere(installationIds) },
    select: { id: true },
  })
  return new Set(rows.map(r => r.id))
}

describe('public list visibility within an organization (ADEV-886)', () => {
  it("hides org B's public list from a user in org A, and shows personal ones", async () => {
    expect(await visibleTo(users.inA.id)).toEqual(new Set([lists.a.id, lists.personal.id, lists.untenanted.id]))
  })

  it("hides org A's public list from a user in org B", async () => {
    expect(await visibleTo(users.inB.id)).toEqual(new Set([lists.b.id, lists.personal.id, lists.untenanted.id]))
  })

  it('shows a user in no organization only the personal public lists', async () => {
    expect(await visibleTo(users.personal.id)).toEqual(new Set([lists.personal.id, lists.untenanted.id]))
  })

  it('agrees with the in-memory check', () => {
    expect(canSeePublicList({ project: { githubInstallationId: ORG_A } }, [ORG_B])).toBe(false)
    expect(canSeePublicList({ project: { githubInstallationId: ORG_A } }, [ORG_A])).toBe(true)
    expect(canSeePublicList({ project: null }, [])).toBe(true)
  })
})
