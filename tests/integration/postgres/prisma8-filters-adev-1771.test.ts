import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { LIST_TYPE_LABEL } from '@/lib/list-flavors'
import { onListWhere } from '@/lib/list-people'
import { listVisibilityWhere } from '@/lib/list-permissions'
import type { Prisma8Client } from '@/lib/prisma8'
import { canSeeList, onList } from '@/lib/prisma8-filters'
import { buildListCreate, buildTaskCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectBothClients, runPrefix } from './support/db'
import { createPeople, createProject, PEOPLE } from './support/project-people'

/**
 * ADEV-1771: each Prisma 8 filter in lib/prisma8-filters.ts finds exactly the lists its Prisma 7 twin
 * finds, for every kind of person and every branch of the rule. Delete it with the Prisma 7 ones.
 */
const prefix = runPrefix('prisma8-filters').toLowerCase()
let prisma: PrismaClient
let db: Prisma8Client
const person: Record<string, string> = {}
const list: Record<string, string> = {}

beforeAll(async () => {
  ;({ prisma, db } = await connectBothClients())
  const people = await createPeople(prisma, prefix)
  const world = await createProject(prisma, people, `${prefix} project`)
  for (const name of PEOPLE) person[name] = people[name].id
  // Has a seat on nothing but the saved filter, which opens no status list.
  person.onFilter = (await prisma.user.create({ data: buildUserCreate({ email: `${prefix}-onfilter@example.test` }) })).id

  const inProject = { project: { connect: { id: world.projectId } } }
  const add = async (name: string, overrides: Parameters<typeof buildListCreate>[1]) => {
    list[name] = (await prisma.taskList.create({ data: buildListCreate(people.PO.id, { name, ...overrides }) })).id
  }
  const { L1, L2, L3, L9 } = world
  Object.assign(list, { L1, L2, L3, L9 })
  await add('status', { listType: 'status', ...inProject })
  await add('statusInNoProject', { listType: 'status' })
  await add('savedFilter', { isVirtual: true, ...inProject, listMembers: { create: [{ userId: person.onFilter, role: 'member' }] } })
  await add('label', { listType: LIST_TYPE_LABEL, remoteNodeId: `${prefix}-label` })
  await add('labelOnL9', { listType: LIST_TYPE_LABEL, remoteNodeId: `${prefix}-label-l9` })
  await add('ownLabel', { listType: LIST_TYPE_LABEL })
  for (const [label, carrier] of [['label', 'L1'], ['labelOnL9', 'L9'], ['ownLabel', 'L1']]) {
    await prisma.task.create({
      data: buildTaskCreate(people.PO.id, list[carrier], {
        title: `${prefix} task`, lists: { connect: [{ id: list[carrier] }, { id: list[label] }] },
      }),
    })
  }
}, 60_000)

afterAll(async () => {
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

/** The names of the lists each client finds, out of the ones above. */
const names = (rows: Array<{ id: string }>) => {
  const found = new Set(rows.map(row => row.id))
  return Object.keys(list).filter(name => found.has(list[name]))
}
const onPrisma7 = async (where: object) =>
  names(await prisma.taskList.findMany({ where: { AND: [{ id: { in: Object.values(list) } }, where] }, select: { id: true } }))
const onPrisma8 = async (filter: Awaited<ReturnType<typeof onList>>) =>
  names(await db.orm.public.TaskList.where(row => row.id.in(Object.values(list))).where(filter).select('id').all())

describe('the Prisma 8 list filters (ADEV-1771)', () => {
  it.each([...PEOPLE, 'onFilter'])('find what the Prisma 7 ones find for %s', async name => {
    expect(await onPrisma8(await onList(person[name]))).toEqual(await onPrisma7(onListWhere(person[name])))
    expect(await onPrisma8(await canSeeList(person[name])))
      .toEqual(await onPrisma7(listVisibilityWhere(person[name], { includePublic: false })))
  })

  it('reach each branch of the rule', async () => {
    const seen = async (name: string) => onPrisma8(await canSeeList(person[name]))
    expect(await onPrisma8(await onList(person.LM))).toEqual(['L1'])
    expect(await seen('LM')).toEqual(['L1', 'status', 'label'])
    expect(await seen('PM')).toEqual(['L1', 'L2', 'L3', 'status', 'savedFilter', 'label'])
    expect(await seen('LO')).toEqual(['L1', 'L9', 'label', 'labelOnL9'])
    expect(await seen('onFilter')).toEqual(['savedFilter'])
    expect(await seen('X')).toEqual([])
  })

  it('refuse a missing person instead of matching every list', async () => {
    const nobody = undefined as unknown as string
    await expect(async () => onPrisma8(await onList(nobody))).rejects.toThrow()
    await expect(async () => onPrisma8(await canSeeList(nobody))).rejects.toThrow()
  })
})
