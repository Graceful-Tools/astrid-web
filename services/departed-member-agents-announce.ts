/**
 * What follows the commit when agents leave a list with their owner (ADEV-1374): the second half of
 * services/departed-member-agents.service.ts.
 *
 * Apart from it because this half reaches Redis, the live stream and the agent wake, and
 * lib/projects-service.ts, which the agent queue loads, needs only the database half.
 */
import { wakeAgentsForTaskWrite } from '@/lib/agent-wake'
import { mapWithConcurrency } from '@/lib/concurrency'
import { createLogger } from '@/lib/logger'
import { getPrisma8 } from '@/lib/prisma8'
import { taskFull } from '@/lib/prisma8-shapes'
import { diffTaskEvents, recordTaskEvents } from '@/lib/task-events'
import { deleteUserWithAgentSeats, type DetachedAgents } from '@/services/departed-member-agents.service'
import { announceListMemberRemoved, type MemberActor } from '@/services/list-member.service'
import { broadcastServerTaskMove } from '@/services/task-move-broadcast'

const log = createLogger('services.departed-member-agents')

const ANNOUNCE_CONCURRENCY = 5

/**
 * Caches, the list_member_removed event, the task history, the moved cards and a wake for whoever
 * can take the work. Best-effort, because the access has already ended.
 */
export async function announceDetachedAgents(detached: DetachedAgents, actor: MemberActor): Promise<void> {
  for (const { agent, list } of detached.seats) {
    try {
      await announceListMemberRemoved({ list, member: agent, actor })
    } catch (err) {
      log.error({ err, listId: list.id, agentId: agent.id }, 'Failed to announce an agent leaving with its owner')
    }
  }
  await mapWithConcurrency(detached.tasks, ANNOUNCE_CONCURRENCY, async ({ before, after }) => {
    try {
      await recordTaskEvents({ taskId: before.id, actorId: null, actorType: 'system', events: diffTaskEvents(before, after) })
      const db = await getPrisma8()
      const task = await taskFull(db.orm.public).where({ id: before.id }).first()
      if (task) await broadcastServerTaskMove(task, before.assigneeId)
      await wakeAgentsForTaskWrite({ before, after })
    } catch (err) {
      log.error({ err, taskId: before.id }, 'Failed to announce a task its departed agent was holding')
    }
  })
}

/** Delete a person's account, take their agents off every list, and say so. */
export async function deleteUserAndDetachAgents(userId: string): Promise<void> {
  await announceDetachedAgents(await deleteUserWithAgentSeats(userId), { id: userId })
}
