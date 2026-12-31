/**
 * The lists a task is on after an update that sends `listIds`.
 *
 * Lifted out of `updateTaskWithSideEffects` beside `task-list-membership.ts`, for that module's reason:
 * `services/task.service.ts` stays under the oversized-files ratchet (task 9377bc2c).
 *
 * A LIST THE CALLER CANNOT SEE STAYS (ADEV-1623). They are not told the task is on it
 * (lib/hidden-task-lists.ts), so the lists they send back cannot include it, and leaving it out says
 * nothing about wanting it gone. Every surface updates through here, so v1, MCP and the older routes
 * all keep it.
 */
import { prisma } from '@/lib/prisma'
import { hiddenListIds } from '@/lib/hidden-task-lists'
import { LIST_ADD_SELECT, listRefusingTask } from '@/lib/list-add-permission'
import { normalizeProjectStatusListIds } from '@/lib/project-status'

export type UpdatedLists =
  | { ok: true; validatedListIds: string[]; completedFromStatus?: boolean }
  | { ok: false; status: 400 | 403; error: string }

export async function resolveUpdatedLists(args: {
  requestedListIds: readonly string[]
  existingTask: { completed: boolean; lists?: ReadonlyArray<{ id: string }> | null }
  /** The completion the same request asks for, if any. */
  completed: boolean | undefined
  /** Whose access decides which lists a task may be added to. */
  accessUserId: string
  /** Who read the task and sent the lists: the signed-in caller, even when an agent signs. */
  readerId: string
}): Promise<UpdatedLists> {
  const { existingTask, accessUserId, readerId } = args
  const currentIds = (existingTask.lists ?? []).map(list => list.id)
  // A task leaving no list behind, and adding none, has nothing that could be hidden.
  const leaving = currentIds.filter(id => !args.requestedListIds.includes(id))
  const refusable = args.requestedListIds.filter(id => currentIds.includes(id))
  const hidden = (await hiddenListIds([readerId], [...leaving, ...refusable])).get(readerId)!
  const kept = currentIds.filter(id => hidden.has(id))
  // An app that cached the task before its lists were hidden still sends them. They are kept anyway.
  const requested = args.requestedListIds.filter(id => !kept.includes(id))
  if (requested.length === 0 && kept.length === 0) return { ok: true, validatedListIds: [] }

  const lists = await prisma.taskList.findMany({
    where: { id: { in: [...kept, ...requested] } },
    select: { ...LIST_ADD_SELECT, remoteNodeId: true },
  })
  const found = new Set(lists.map(list => list.id))
  const missing = requested.filter(id => !found.has(id))
  if (missing.length > 0) return { ok: false, status: 400, error: `Invalid list IDs: ${missing.join(', ')}` }

  const refusing = listRefusingTask(lists.filter(list => !kept.includes(list.id)), accessUserId)
  if (refusing) {
    // The refusal is no way to learn a list's name either.
    const unseen = (await hiddenListIds([readerId], [refusing.id])).get(readerId)!.has(refusing.id)
    return { ok: false, status: 403, error: `You don't have permission to add tasks to list: ${unseen ? refusing.id : refusing.name}` }
  }

  const listIds = lists.filter(list => !list.isVirtual).map(list => list.id)
  const projectIds = Array.from(new Set(lists.map(list => list.projectId).filter((id): id is string => Boolean(id))))
  if (projectIds.length === 0) return { ok: true, validatedListIds: listIds }

  const projectStatusLists = await prisma.taskList.findMany({
    where: { projectId: { in: projectIds }, listType: 'status' },
  })
  const normalized = normalizeProjectStatusListIds(
    listIds,
    [...lists, ...projectStatusLists] as never,
    { completed: typeof args.completed === 'boolean' ? args.completed : existingTask.completed, dropOrphanStatus: true },
  )
  return { ok: true, validatedListIds: normalized.listIds, completedFromStatus: normalized.completedFromStatus }
}
