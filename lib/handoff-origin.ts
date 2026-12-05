/**
 * Who asked: the server's stamp on the other half of a handoff (ADEV-557).
 *
 * A receiving agent cannot tell a real handoff from a description that says it is one, because the
 * description is the caller's. So the server writes the proof where the caller cannot: a system
 * comment (`authorId: null`, `systemEventType: HANDOFF_REQUEST` — no API route accepts that field)
 * and the blocker row the handoff already writes (`TaskDependency`, source blocked on the half).
 *
 * `requestedFrom` needs BOTH. A plain blocker pointing across boards is a dependency, not a request,
 * and a task created with `create_task` on another board has neither: that absence is the signal.
 * No migration — nothing new is stored beyond the comment.
 */

import { createLogger } from '@/lib/logger'
import { prisma } from '@/lib/prisma'

const log = createLogger('handoff-origin')

export const HANDOFF_REQUEST_EVENT = 'HANDOFF_REQUEST'

export interface RequestedFrom {
  taskId: string
  identifier: string | null
  title: string
  listId: string | null
  listName: string | null
  /** Who signed the handoff: the agent or person the blocker link is attributed to. */
  by: { id: string; name: string | null; isAIAgent: boolean } | null
}

/**
 * The handoff stamp for each of `taskIds` that was filed by a handoff; tasks without one are absent.
 * Best-effort: the stamp is extra context on a read, so a failed lookup logs and answers "none"
 * rather than failing the task read or the agent's queue.
 */
export async function loadRequestedFrom(taskIds: string[]): Promise<Map<string, RequestedFrom>> {
  if (taskIds.length === 0) return new Map()
  try {
    return await readRequestedFrom(taskIds)
  } catch (err) {
    log.warn({ err }, 'handoff stamp lookup failed')
    return new Map()
  }
}

async function readRequestedFrom(taskIds: string[]): Promise<Map<string, RequestedFrom>> {
  const out = new Map<string, RequestedFrom>()

  const stamped = await prisma.comment.findMany({
    where: { taskId: { in: taskIds }, systemEventType: HANDOFF_REQUEST_EVENT, authorId: null },
    select: { taskId: true },
  })
  const ids = [...new Set(stamped.map(row => row.taskId))]
  if (ids.length === 0) return out

  const links = await prisma.taskDependency.findMany({
    where: { blockingTaskId: { in: ids } },
    orderBy: { createdAt: 'asc' },
    select: {
      blockingTaskId: true,
      createdBy: { select: { id: true, name: true, isAIAgent: true } },
      blockedTask: { select: { id: true, identifier: true, title: true, lists: { select: { id: true, name: true }, take: 1 } } },
    },
  })
  for (const link of links) {
    if (out.has(link.blockingTaskId)) continue
    const list = link.blockedTask.lists[0]
    out.set(link.blockingTaskId, {
      taskId: link.blockedTask.id,
      identifier: link.blockedTask.identifier ?? null,
      title: link.blockedTask.title,
      listId: list?.id ?? null,
      listName: list?.name ?? null,
      by: link.createdBy ? { id: link.createdBy.id, name: link.createdBy.name ?? null, isAIAgent: link.createdBy.isAIAgent } : null,
    })
  }
  return out
}
