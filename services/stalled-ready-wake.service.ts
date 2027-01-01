/**
 * Alarm for Ready agent work that no agent run has picked up (ADEV-1096, part 3 of ADEV-1026).
 *
 * On 2026-12-20 Ready work sat ~25 minutes with no run, because GitHub dropped the `5,35 * * * *`
 * schedule, and Jon noticed before any agent did. The five-minute waiting-settle cron is not
 * throttled, so it checks, per enrolled board:
 *
 * 1. Ready tasks a cloud run can take (unassigned or an agent's, due, within CLOUD_CAPABILITIES:
 *    `[core]` and NEEDS-MAC work does not count) that have waited STALL_WAKE_MINUTES, and no run
 *    has read the board's queue or claimed on it in that time: send ONE `astrid-wake` (mailbox
 *    `any`, reason `stalled`).
 * 2. If that wake started no run within STALL_POST_MINUTES, post ONE "Worker stalled" task, the
 *    same title the hourly fleet heartbeat uses (scripts/lib/fleet-heartbeat.ts).
 *
 * The wake is a TaskEvent (`agent_wake`, reason `stalled`), so "already woken in this episode" is
 * read from it. A run's queue check or claim after the wake ends the episode.
 */
import { prisma } from '@/lib/prisma'
import { createLogger } from '@/lib/logger'
import { ANY_AGENT_MAILBOX, enrolledListIds, requestAgentWake } from '@/lib/agent-wake'
import { CLOUD_CAPABILITIES, withinCapabilities } from '@/lib/agent-queue-spill'
import { READY_STATUS_ROLE } from '@/lib/task-status'
import { createTaskWithSideEffects } from '@/services/task.service'
import { FLEET_WORKERS, STALL_WHY_YOU, stallTitle, waitingSince } from '../scripts/lib/fleet-heartbeat'

const log = createLogger('stalled-ready-wake')

export const STALL_WAKE_MINUTES = 30
export const STALL_POST_MINUTES = 10
const MINUTE_MS = 60_000

export type StalledWakePlan = 'none' | 'wake' | 'post'

export function planStalledWake(input: {
  now: Date
  /** When the longest-waiting cloud-queueable Ready task became claimable; null when there is none. */
  oldestReadySince: Date | null
  /** The newest queue check or claim heartbeat on the board. */
  lastRunSignalAt: Date | null
  /** The newest `stalled` wake for the board. */
  lastStalledWakeAt: Date | null
  /** A "Worker stalled" task was filed after that wake. */
  postedSinceWake: boolean
}): StalledWakePlan {
  const { now, oldestReadySince, lastRunSignalAt, lastStalledWakeAt } = input
  if (!oldestReadySince || now.getTime() - oldestReadySince.getTime() < STALL_WAKE_MINUTES * MINUTE_MS) return 'none'
  if (lastRunSignalAt && now.getTime() - lastRunSignalAt.getTime() < STALL_WAKE_MINUTES * MINUTE_MS) return 'none'
  // Woken already, and no run has shown itself since: the same episode.
  if (lastStalledWakeAt && (!lastRunSignalAt || lastRunSignalAt.getTime() < lastStalledWakeAt.getTime())) {
    const sinceWake = now.getTime() - lastStalledWakeAt.getTime()
    return sinceWake >= STALL_POST_MINUTES * MINUTE_MS && !input.postedSinceWake ? 'post' : 'none'
  }
  return 'wake'
}

export interface StalledWakeReport {
  woken: number
  posted: number
}

function newest(dates: Array<Date | null | undefined>): Date | null {
  const real = dates.filter((d): d is Date => d instanceof Date)
  return real.length ? new Date(Math.max(...real.map(d => d.getTime()))) : null
}

async function checkList(listId: string, now: Date): Promise<'wake' | 'post' | 'none'> {
  const ready = await prisma.task.findMany({
    where: {
      lists: { some: { id: listId } },
      statusRole: READY_STATUS_ROLE,
      completed: false,
      AND: [
        { OR: [{ assigneeId: null }, { assignee: { isAIAgent: true } }] },
        { OR: [{ dueDateTime: null }, { dueDateTime: { lte: now } }] },
      ],
    },
    select: { id: true, title: true, description: true, updatedAt: true, dueDateTime: true },
    orderBy: { updatedAt: 'asc' },
    take: 200,
  })
  const queueable = ready.length ? await withinCapabilities(ready, CLOUD_CAPABILITIES) : []
  let oldest: { id: string; since: Date } | null = null
  for (const task of queueable) {
    const since = waitingSince({ id: task.id, updatedAt: task.updatedAt.toISOString(), dueDateTime: task.dueDateTime?.toISOString() ?? null }, now)
    if (!oldest || since.getTime() < oldest.since.getTime()) oldest = { id: task.id, since }
  }

  const presence = await prisma.agentListPresence.findMany({
    where: { listId },
    select: { lastQueueCheckAt: true, lastHeartbeatAt: true },
  })
  const lastRunSignalAt = newest(presence.flatMap(row => [row.lastQueueCheckAt, row.lastHeartbeatAt]))
  const wakeEvent = await prisma.taskEvent.findFirst({
    where: {
      kind: 'agent_wake',
      AND: [{ to: { path: ['reason'], equals: 'stalled' } }, { to: { path: ['listId'], equals: listId } }],
    },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  })
  const lastStalledWakeAt = wakeEvent?.createdAt ?? null
  const workerTitle = stallTitle(FLEET_WORKERS.find(worker => worker.board === 'web')!)
  const posted = lastStalledWakeAt
    ? await prisma.task.findFirst({
        where: { title: workerTitle, lists: { some: { id: listId } }, createdAt: { gte: lastStalledWakeAt } },
        select: { id: true },
      })
    : null

  const plan = planStalledWake({
    now,
    oldestReadySince: oldest?.since ?? null,
    lastRunSignalAt,
    lastStalledWakeAt,
    postedSinceWake: Boolean(posted),
  })
  if (plan === 'wake' && oldest) {
    await requestAgentWake({ listId, mailbox: ANY_AGENT_MAILBOX, taskId: oldest.id, reason: 'stalled' }, null)
  }
  if (plan === 'post') await postStalled(listId, now, queueable.length, lastRunSignalAt)
  return plan
}

async function postStalled(listId: string, now: Date, waiting: number, lastRunSignalAt: Date | null): Promise<void> {
  const list = await prisma.taskList.findUnique({ where: { id: listId }, select: { ownerId: true } })
  if (!list?.ownerId) return
  const worker = FLEET_WORKERS.find(entry => entry.board === 'web')!
  const description = [
    `**${worker.machine}** was sent a wake ${STALL_POST_MINUTES}+ minutes ago for Ready work that had waited ${STALL_WAKE_MINUTES}+ minutes, and no run has started.`,
    '',
    `- **Waiting:** ${waiting} Ready task${waiting === 1 ? '' : 's'} a cloud run can take`,
    `- **Last queue check or claim:** ${lastRunSignalAt ? lastRunSignalAt.toISOString() : 'never'}`,
    `- **Checked:** ${now.toISOString()}`,
    '',
    STALL_WHY_YOU,
    '',
    'Likely fix:',
    ...worker.fix.map((step, index) => `${index + 1}. ${step}`),
    '',
    'Posted once by the waiting-settle cron (ADEV-1096). The hourly fleet heartbeat (ADEV-570) keeps its own task for a longer stall.',
  ].join('\n')
  await createTaskWithSideEffects({
    actorId: list.ownerId,
    input: { title: stallTitle(worker), description, priority: 2, listIds: [listId], assigneeId: list.ownerId, statusRole: null },
  })
}

/** One cron tick. Each board is checked on its own; a failure on one never stops the rest. */
export async function runStalledReadyWake(now = new Date()): Promise<StalledWakeReport> {
  const report: StalledWakeReport = { woken: 0, posted: 0 }
  for (const listId of enrolledListIds()) {
    try {
      const done = await checkList(listId, now)
      if (done === 'wake') report.woken += 1
      if (done === 'post') report.posted += 1
    } catch (err) {
      log.error({ err, listId }, 'stalled Ready work check FAILED')
    }
  }
  return report
}
