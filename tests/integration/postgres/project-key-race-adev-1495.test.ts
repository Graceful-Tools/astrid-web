/**
 * ADEV-1495: the first tasks of a new project are often created in parallel, and
 * each create derives the project's key when it has none. Every one of them must
 * end on the same key: a second key orphans the first one's identifiers, and the
 * next project to derive that key fails its creates on `Task_identifier_key`.
 */
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

const prefix = runPrefix('project-key-race')
const CONCURRENT = 6

let prisma: PrismaClient
let ownerId: string
let identifiers: typeof import('@/lib/task-identifier')

beforeAll(async () => {
  prisma = await connectAppPrisma()
  identifiers = await import('@/lib/task-identifier')
  const owner = await prisma.user.create({ data: buildUserCreate({ email: `${prefix}@example.com` }) })
  ownerId = owner.id
})

afterAll(async () => {
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

const newProject = () =>
  prisma.project.create({ data: { name: 'Quartz Yonder', color: '#3b82f6', ownerId } })

const ensureAtOnce = (projectIds: string[]) =>
  Promise.all(projectIds.map(id => identifiers.ensureProjectKey(id)))

describe('concurrent first use of a project key (ADEV-1495)', () => {
  it('gives every concurrent caller the one key the project stores', async () => {
    for (let round = 0; round < 5; round++) {
      const project = await newProject()
      const keys = await ensureAtOnce(Array(CONCURRENT).fill(project.id))
      const stored = await prisma.project.findUniqueOrThrow({ where: { id: project.id } })

      expect(stored.key).toBeTruthy()
      expect(keys).toEqual(Array(CONCURRENT).fill(stored.key))
    }
  })

  it('gives projects with the same name, keyed at once, a key each', async () => {
    const projects = await Promise.all(Array.from({ length: 3 }, newProject))
    const keys = await ensureAtOnce(projects.map(project => project.id))

    expect(keys.every(Boolean)).toBe(true)
    expect(new Set(keys).size).toBe(projects.length)
  })

  it('does not derive a key whose identifiers outlived the project that held it', async () => {
    const project = await newProject()
    const key = await identifiers.ensureProjectKey(project.id)
    await prisma.task.create({
      data: { title: `${prefix} orphan`, creatorId: ownerId, identifier: `${key}-1`, sequence: 1 },
    })
    await prisma.project.delete({ where: { id: project.id } })

    const next = await newProject()
    expect(await identifiers.ensureProjectKey(next.id)).not.toBe(key)
  })
})
