/**
 * Which lists may a user-search request actually search?
 *
 * `GET /api/users/search` and `GET /api/v1/users/search` both accepted
 * `listIds` and `taskId` straight from the query string and returned the
 * matching lists' members — **including their email addresses** — without ever
 * checking that the caller had anything to do with those lists.
 *
 * So any authenticated caller holding a list id (a former member, anyone who
 * has seen a share link, anyone who guessed) could enumerate that list's
 * current members and their emails. Both implementations had it, so comparing
 * the two would never have revealed it. (Task e0613ae5.)
 *
 * This narrows the requested scope to lists the caller can genuinely see:
 * lists they are on, by a seat or through the project (ADEV-1580). Anything
 * else is silently dropped rather than rejected — a search is not the place to tell a caller
 * which list ids are real.
 */

import { prisma } from '@/lib/prisma'
import { LIST_PROJECT_PEOPLE, onListWhere, projectPeopleIds } from '@/lib/list-people'

/**
 * The people who are on these lists through a project, for somebody searching them (ADEV-1580).
 *
 * `nameOnly` are the ones whose address the searcher may not learn: a guest on one list sees the
 * project's people there by name, and never their email address (docs/specs/PROJECT_MEMBERSHIP.md,
 * rule R9). So they must not match on it either, or a search would confirm a guessed address.
 */
export async function findProjectPeople(args: {
  userId: string
  listIds: string[]
  query?: string | null
  limit: number
}): Promise<Array<{ id: string; name: string | null; email: string; image: string | null }>> {
  const { userId, listIds, query, limit } = args
  const lists = await prisma.taskList.findMany({
    where: { id: { in: listIds }, projectId: { not: null } },
    select: { project: LIST_PROJECT_PEOPLE },
  })
  const open = new Set<string>()
  const all = new Set<string>()
  for (const { project } of lists) {
    const people = projectPeopleIds(project)
    people.forEach(id => all.add(id))
    if (people.includes(userId)) people.forEach(id => open.add(id))
  }
  if (all.size === 0) return []
  const nameOnly = [...all].filter(id => !open.has(id))
  const matches = { contains: query ?? '', mode: 'insensitive' as const }

  const people = await prisma.user.findMany({
    where: {
      isAIAgent: false,
      OR: [
        { id: { in: [...open] }, ...(query ? { OR: [{ name: matches }, { email: matches }] } : {}) },
        { id: { in: nameOnly }, ...(query ? { name: matches } : {}) },
      ],
    },
    select: { id: true, name: true, email: true, image: true },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    take: limit,
  })
  return people.map(person => (open.has(person.id) ? person : { ...person, email: '' }))
}

export async function resolveSearchListIds(args: {
  userId: string
  listIds?: string[] | null
  taskId?: string | null
}): Promise<string[]> {
  const { userId, listIds, taskId } = args

  // A taskId is only a way of naming lists; the caller must still be able to
  // see the task, or its lists are none of their business.
  let requested: string[] = listIds ?? []
  if (taskId) {
    const task = await prisma.task.findFirst({
      where: {
        id: taskId,
        OR: [
          { creatorId: userId },
          { assigneeId: userId },
          {
            lists: {
              some: {
                OR: [
                  onListWhere(userId),
                  { privacy: 'PUBLIC' },
                ],
              },
            },
          },
        ],
      },
      select: { lists: { select: { id: true } } },
    })
    requested = task ? task.lists.map(l => l.id) : []
  }

  if (requested.length === 0) return []

  // Keep only the requested lists the caller actually belongs to. Note that
  // PUBLIC is deliberately NOT a qualifier here: being able to read a public
  // list does not entitle you to its members' email addresses.
  const visible = await prisma.taskList.findMany({
    where: {
      id: { in: requested },
      ...onListWhere(userId),
    },
    select: { id: true },
  })

  return visible.map(l => l.id)
}
