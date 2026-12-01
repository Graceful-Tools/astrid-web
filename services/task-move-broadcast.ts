/**
 * The live update for a card the SERVER moved: the blocker gate (services/task-dependency.service.ts)
 * and stuck task escalation (services/task-attention.service.ts, ADEV-503).
 *
 * A person's own edit goes through `updateTaskWithSideEffects`, which invalidates the cache and
 * broadcasts. A server-made move writes the row directly, and without this the card sat in its old
 * column on every open board until a refresh. So the actor is not left out here: nobody on the
 * board made this move, and nobody has an optimistic update showing it.
 *
 * Best-effort: the move has already happened, and failing to announce it must not turn a
 * successful write into an error. Callers catch.
 */
import { enrichTaskForAgent } from '@/lib/agent-protocol'
import { audienceForTask } from '@/lib/deletion-log'
import { RedisCache, isRedisAvailable } from '@/lib/redis'
import { broadcastToUsers } from '@/lib/sse-utils'
import { loadV1TaskForEvent } from '@/lib/tasks/v1-task-shape'

/**
 * Invalidate, then broadcast the full task. `task` is the row as `TASK_FULL_INCLUDE` reads it,
 * after the move. `formerAssigneeId` is who held it before, when the move took it off them.
 */
export async function broadcastServerTaskMove(task: { id: string } & Record<string, unknown>, formerAssigneeId?: string | null): Promise<void> {
  const taskId = task.id
  const audience = audienceForTask(task as never)
  // A former assignee the move unassigned may no longer see the task: their cache is cleared and
  // they get the lean update the ordinary update path sends (no v1Task), as services/task-update-broadcast.ts does.
  const former = formerAssigneeId && !audience.includes(formerAssigneeId) ? [formerAssigneeId] : []
  // Invalidated BEFORE the broadcast, so a client that refetches on the nudge
  // cannot be served the pre-move rows.
  if (await isRedisAvailable()) {
    await Promise.all([...audience, ...former].map(userId => RedisCache.del(RedisCache.keys.userTasks(userId))))
  }
  // The FULL task, not a patch: the web cache stores the payload as the task.
  // `v1Task` is the shape the web board merges — the agent shape carries no
  // statusRole, so without it the moved card stayed put (AWTD-1039).
  broadcastToUsers(audience, {
    type: 'task_updated',
    timestamp: new Date().toISOString(),
    data: { taskId, task: enrichTaskForAgent(task as never), v1Task: await loadV1TaskForEvent(taskId) },
  })
  if (former.length > 0) {
    broadcastToUsers(former, {
      type: 'task_updated',
      timestamp: new Date().toISOString(),
      data: { taskId, task: enrichTaskForAgent(task as never) },
    })
  }
}
