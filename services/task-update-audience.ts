/**
 * Who hears about an edited task, and in what form. Taken out of services/task.service.ts (the
 * oversized-files ratchet) when the people a move leaves behind were added (ADEV-1589).
 *
 * - `viewers` are sent the full task: its assignee, its creator, and everyone on its lists.
 * - `audience` is the viewers, plus a former assignee, who hears that it changed in the lean form
 *   (AWTD-1040).
 * - `gone` were on a list the task left and can no longer read it. They are told only that it is
 *   gone (docs/specs/PROJECT_MEMBERSHIP.md, G3), so they are never in `audience`, a former assignee
 *   included: the lean form still carries the task's new title and list.
 */

import { taskReadAccessWhere } from '@/lib/api-auth-middleware'
import { LIST_PEOPLE_SELECT, listPeopleIds } from '@/lib/list-people'
import { readPeopleOnAnyList, type LoadedList } from '@/lib/list-people-read'
import { createLogger } from '@/lib/logger'
import { prisma } from '@/lib/prisma'
import { getVisiblePublicWhere } from '@/lib/public-list-org-access'

const log = createLogger('task-update-audience')

interface AudienceTask {
  id: string
  assigneeId?: string | null
  creatorId?: string | null
  lists?: LoadedList[] | null
}

export interface UpdateAudience {
  audience: Set<string>
  viewers: Set<string>
  gone: Set<string>
}

/**
 * Never throws: the update is committed, and failing to work out who to tell about it must not
 * report it as failed.
 */
export async function resolveUpdateAudience(existingTask: AudienceTask, task: AudienceTask): Promise<UpdateAudience> {
  const viewers = new Set<string>()
  const audience = new Set<string>()
  const gone = new Set<string>()
  try {
    if (task.assigneeId) viewers.add(task.assigneeId)
    if (task.creatorId) viewers.add(task.creatorId)
    for (const memberId of await readPeopleOnAnyList(task.lists ?? [], existingTask.lists ?? [])) viewers.add(memberId)
    viewers.forEach(id => audience.add(id))
    if (existingTask.assigneeId) audience.add(existingTask.assigneeId)
    for (const id of await peopleWhoLostSight(existingTask, task, viewers)) {
      gone.add(id)
      audience.delete(id)
    }
  } catch (err) {
    log.error({ err, taskId: task.id }, 'Failed to resolve the audience for a task update')
  }
  return { audience, viewers, gone }
}

/** People on the lists the task left who can no longer read it. */
async function peopleWhoLostSight(existingTask: AudienceTask, task: AudienceTask, viewers: ReadonlySet<string>): Promise<string[]> {
  // A row loaded without its lists says nothing about a move.
  if (!task.lists) return []
  const now = new Set(task.lists.map(list => list.id))
  const left = (existingTask.lists ?? []).map(list => list.id).filter(id => !now.has(id))
  if (left.length === 0) return []

  // Read here rather than from the rows passed in, which each caller loads with its own select.
  const lists = await prisma.taskList.findMany({
    where: { id: { in: [...left, ...now] } },
    select: { id: true, privacy: true, projectId: true, ...LIST_PEOPLE_SELECT },
  })
  const current = lists.filter(list => now.has(list.id))
  const stillOn = new Set(current.flatMap(listPeopleIds))
  const candidates = [...new Set(lists.filter(list => !now.has(list.id)).flatMap(listPeopleIds))]
    .filter(id => !viewers.has(id) && !stillOn.has(id))

  // For somebody not on its lists, only a project or a public list can still show it to them. Both
  // are the read rule's to decide, so it is asked for each person.
  if (!current.some(list => list.projectId || list.privacy === 'PUBLIC')) return candidates
  const canStillRead = await Promise.all(candidates.map(async userId => prisma.task.findFirst({
    where: { id: task.id, ...taskReadAccessWhere(userId, await getVisiblePublicWhere(userId)) },
    select: { id: true },
  })))
  return candidates.filter((_, index) => !canStillRead[index])
}
