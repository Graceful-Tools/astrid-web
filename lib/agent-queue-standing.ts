/**
 * The standing work list (ADEV-638, Jon 2026-12-06).
 *
 * One list, `ASTRID_STANDING_LIST_ID`, holds approved standing items (test coverage, performance,
 * security review, a flaky test, one ratchet budget...). Only the list owner writes it: a task counts
 * only when its creator is the owner, so a member (or an agent) filing into the list offers nothing.
 * It is offered to a caller that asks (`standing=true`) and only when home, spill and the attention
 * inbox are all empty: standing work never competes with the board. One item per poll, and a
 * per-agent daily cap, so an idle machine does one piece of standing work and a PR, not a backlog.
 */

import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { selectAgentQueueTasks } from '@/lib/agent-queue-due-first'
import { READY_STATUS_ROLE } from '@/lib/task-status'

export const DEFAULT_STANDING_DAILY_CAP = 3

export function standingListId(env: string | undefined = process.env.ASTRID_STANDING_LIST_ID): string | null {
  return env?.trim() || null
}

/** Items one agent may take in 24 hours. An unreadable value is the default, never "unlimited". */
export function standingDailyCap(env: string | undefined = process.env.ASTRID_STANDING_DAILY_CAP): number {
  const n = Number(env)
  return env?.trim() && Number.isInteger(n) && n >= 0 ? n : DEFAULT_STANDING_DAILY_CAP
}

export type StandingReason = 'offered' | 'notConfigured' | 'notOnBoard' | 'dailyCap' | 'noReadyWork'

export interface StandingVerdict {
  listId: string | null
  offered: boolean
  reason: StandingReason
  takenToday?: number
  cap?: number
}

type DueTask = Awaited<ReturnType<typeof selectAgentQueueTasks>>['dueTasks'][number]

export async function resolveStanding(input: {
  agentId: string
  userId: string
  boundScope: object
  now?: Date
}): Promise<{ task: DueTask | null; verdict: StandingVerdict }> {
  const listId = standingListId()
  if (!listId) return { task: null, verdict: { listId: null, offered: false, reason: 'notConfigured' } }
  const list = await prisma.taskList.findFirst({
    where: { id: listId, OR: [{ ownerId: input.userId }, { listMembers: { some: { userId: input.userId } } }] },
    select: { id: true, ownerId: true },
  })
  if (!list) return { task: null, verdict: { listId, offered: false, reason: 'notOnBoard' } }

  // A claim moves an item out of Ready, so items this agent holds that moved in the last day are today's.
  const since = new Date((input.now ?? new Date()).getTime() - 24 * 60 * 60_000)
  const cap = standingDailyCap()
  const takenToday = await prisma.task.count({
    where: {
      assigneeId: input.agentId,
      lists: { some: { id: listId } },
      updatedAt: { gte: since },
      OR: [{ completed: false, statusRole: { not: READY_STATUS_ROLE } }, { completed: true }],
    },
  })
  if (takenToday >= cap) return { task: null, verdict: { listId, offered: false, reason: 'dailyCap', takenToday, cap } }

  const where: Prisma.TaskWhereInput = {
    completed: false,
    statusRole: READY_STATUS_ROLE,
    creatorId: list.ownerId,
    OR: [{ assigneeId: null }, { assigneeId: input.agentId }],
    lists: { some: { id: listId }, ...input.boundScope },
  }
  const { dueTasks } = await selectAgentQueueTasks(where)
  const task = dueTasks[0] ?? null
  return {
    task,
    verdict: { listId, offered: task !== null, reason: task ? 'offered' : 'noReadyWork', takenToday, cap },
  }
}
