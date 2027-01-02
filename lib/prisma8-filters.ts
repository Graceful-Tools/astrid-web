/**
 * "Which lists is this person on, and which can they see?", for Prisma 8 (ADEV-1771): the twins of
 * `onListWhere` (lib/list-people.ts) and `listVisibilityWhere` (lib/list-permissions.ts), which say
 * what each branch is for.
 *
 *   const db = await getPrisma8()
 *   const list = await db.orm.public.TaskList.where({ id }).where(await onList(userId)).first()
 *
 * Code still on Prisma 7 uses the old ones, so change both until they are deleted.
 * tests/integration/postgres/prisma8-filters-adev-1771.test.ts holds each pair to the same answer.
 *
 * `or` is loaded when first needed because its module is large, so each of these is awaited.
 */
import type { ModelAccessor } from '@prisma/orm-postgres/orm-client'
import type { Contract } from '@/generated/prisma8/contract'
import { LIST_TYPE_LABEL } from '@/lib/list-flavors'

/** A list inside a `where` callback. */
export type ListFields = ModelAccessor<Contract, 'TaskList', 'public'>

const conditions = () => import('@prisma/orm-postgres/orm-client')

/** Owned, shared with them, or in a project they own or belong to. */
const directly = (list: ListFields, userId: string) => [
  list.ownerId.eq(userId),
  list.listMembers.some({ userId }),
  list.project.some({ ownerId: userId }),
  list.project.some(project => project.members.some({ userId })),
]

/** `onListWhere`: lists this person is on. */
export async function onList(userId: string) {
  const { or } = await conditions()
  return (list: ListFields) => or(...directly(list, userId))
}

/**
 * `listVisibilityWhere(userId, { includePublic: false })`: lists this person can see. The other
 * options have no twin yet because no moved query needs one.
 */
export async function canSeeList(userId: string) {
  const { and, or } = await conditions()
  return (list: ListFields) => or(
    ...directly(list, userId),
    // A board's old status lists, for anyone on one of its lists.
    and(
      list.listType.eq('status'),
      list.project.some(project => project.lists.some(sibling =>
        and(sibling.isVirtual.neq(true), sibling.listMembers.some({ userId })))),
    ),
    // A mirrored GitHub label, for anyone who can see a task carrying it.
    and(
      list.listType.eq(LIST_TYPE_LABEL),
      list.remoteNodeId.isNotNull(),
      list.tasks.some(task => task.lists.some(carrier => or(...directly(carrier, userId)))),
    ),
  )
}
