/**
 * Fleet stats I/O (ADEV-451): the sampler the five-minute waiting-settle cron runs, and the
 * report's reads. The rules are in lib/fleet-stats.ts.
 *
 * An agent board is a list an agent has asked the queue of (an `AgentListPresence` row). Samples
 * hold counts and assignee ids only: no task titles or descriptions.
 */
import { prisma } from '@/lib/prisma'
import { getUserRoleInList, PROJECT_ACCESS_INCLUDE } from '@/lib/list-permissions'
import { handoffMarkerCommentWhere, hasCurrentHandoffMarker } from '@/lib/agent-task-claim'
import { DOING_STATUS_ROLE, READY_STATUS_ROLE } from '@/lib/task-status'
import {
  FLEET_REPORT_WINDOW_DAYS,
  FLEET_SAMPLE_RETENTION_DAYS,
  computeFleetWindow,
  countBoardSample,
  replayFleetEvents,
  type FleetWindowReport,
  type SampleTask,
} from '@/lib/fleet-stats'

const DAY_MS = 86_400_000
/** A board nobody has polled or sent a heartbeat for in this long is not sampled (ADEV-659). */
const FLEET_BOARD_ACTIVE_DAYS = 7

export interface FleetSamplerReport {
  boards: number
  recorded: number
  pruned: number
}

/** Record one sample per agent board and prune what is past retention. */
export async function sampleFleetBoards(now: Date = new Date()): Promise<FleetSamplerReport> {
  const activeSince = new Date(now.getTime() - FLEET_BOARD_ACTIVE_DAYS * DAY_MS)
  const presence = await prisma.agentListPresence.findMany({
    where: { OR: [{ lastQueueCheckAt: { gte: activeSince } }, { lastHeartbeatAt: { gte: activeSince } }] },
    distinct: ['listId'],
    select: { listId: true },
  })
  let recorded = 0

  for (const { listId } of presence) {
    const tasks = await prisma.task.findMany({
      where: { completed: false, statusRole: { in: [READY_STATUS_ROLE, DOING_STATUS_ROLE] }, lists: { some: { id: listId } } },
      select: {
        id: true,
        statusRole: true,
        completed: true,
        assigneeId: true,
        claimLeaseExpiresAt: true,
        createdAt: true,
      },
    })
    const doingIds = tasks.filter(task => task.statusRole === DOING_STATUS_ROLE).map(task => task.id)
    const readyIds = tasks.filter(task => task.statusRole === READY_STATUS_ROLE).map(task => task.id)

    const [readyEvents, comments] = await Promise.all([
      readyIds.length
        ? prisma.taskEvent.findMany({
            where: { taskId: { in: readyIds }, kind: { in: ['status_changed', 'unblocked'] } },
            select: { taskId: true, kind: true, to: true, createdAt: true },
          })
        : [],
      doingIds.length
        ? prisma.comment.findMany({
            where: { taskId: { in: doingIds }, ...handoffMarkerCommentWhere() },
            select: { taskId: true, content: true, createdAt: true, systemEventType: true },
          })
        : [],
    ])

    const readySince = new Map<string, Date>()
    for (const event of readyEvents) {
      if (event.to !== READY_STATUS_ROLE) continue
      const seen = readySince.get(event.taskId)
      if (!seen || event.createdAt > seen) readySince.set(event.taskId, event.createdAt)
    }
    const commentsByTask = new Map<string, Array<(typeof comments)[number]>>()
    for (const comment of comments) {
      const thread = commentsByTask.get(comment.taskId)
      if (thread) thread.push(comment)
      else commentsByTask.set(comment.taskId, [comment])
    }

    const sampleTasks: SampleTask[] = tasks.map(task => ({
      ...task,
      readySince: readySince.get(task.id) ?? null,
      awaitingHandoff: task.statusRole === DOING_STATUS_ROLE && hasCurrentHandoffMarker(commentsByTask.get(task.id) ?? []),
    }))

    const counts = countBoardSample(sampleTasks, now)
    await prisma.fleetSample.create({
      data: {
        listId,
        sampledAt: now,
        readyUnassigned: counts.readyUnassigned,
        readyByAssignee: counts.readyByAssignee,
        oldestReadyAgeSeconds: counts.oldestReadyAgeSeconds,
        doingLeased: counts.doingLeased,
        doingAwaitingDeploy: counts.doingAwaitingDeploy,
        doingOther: counts.doingOther,
      },
    })
    recorded += 1
  }

  const pruned = await prisma.fleetSample.deleteMany({
    where: { sampledAt: { lt: new Date(now.getTime() - FLEET_SAMPLE_RETENTION_DAYS * DAY_MS) } },
  })
  return { boards: presence.length, recorded, pruned: pruned.count }
}

export interface FleetBoardReport {
  listId: string
  windows: FleetWindowReport[]
  /** Worker id to display name, for the ids in `completedByWorker`. */
  workers: Record<string, string>
}

/**
 * The board's fleet report for `userId`, or null when the list does not exist or they cannot
 * see it (the two are indistinguishable).
 */
export async function loadFleetReport(
  listId: string,
  userId: string,
  now: Date = new Date(),
): Promise<FleetBoardReport | null> {
  const list = await prisma.taskList.findUnique({
    where: { id: listId },
    select: {
      id: true,
      ownerId: true,
      privacy: true,
      projectId: true,
      listMembers: { select: { userId: true, role: true } },
      ...PROJECT_ACCESS_INCLUDE,
    },
  })
  if (!list || !getUserRoleInList({ id: userId }, list as never)) return null

  const widest = Math.max(...FLEET_REPORT_WINDOW_DAYS)
  const since = new Date(now.getTime() - widest * DAY_MS)

  const [samples, tasks] = await Promise.all([
    prisma.fleetSample.findMany({
      where: { listId, sampledAt: { gte: since } },
      select: { sampledAt: true, readyUnassigned: true, readyByAssignee: true, doingLeased: true, doingOther: true },
    }),
    // Tasks with any lane or completion activity in the window.
    prisma.task.findMany({
      where: { lists: { some: { id: listId } }, events: { some: { createdAt: { gte: since } } } },
      select: { id: true, createdAt: true, events: { select: { kind: true, from: true, to: true, actorId: true, createdAt: true, taskId: true }, orderBy: { createdAt: 'asc' } } },
    }),
  ])

  const replayTasks = tasks.map(task => {
    const born = task.events.find(event => event.kind === 'created')
    return { id: task.id, createdAt: task.createdAt, bornReady: born?.to === READY_STATUS_ROLE }
  })
  const { claims, completions } = replayFleetEvents(replayTasks, tasks.flatMap(task => task.events))

  const sampleRows = samples.map(sample => ({
    sampledAt: sample.sampledAt,
    readyUnassigned: sample.readyUnassigned,
    readyAssigned: Object.values((sample.readyByAssignee ?? {}) as Record<string, number>).reduce((a, b) => a + b, 0),
    doingLeased: sample.doingLeased,
    doingOther: sample.doingOther,
  }))

  const workerIds = [...new Set([...claims.map(c => c.claimerId), ...completions.map(c => c.workerId)].filter((id): id is string => !!id))]
  const users = workerIds.length
    ? await prisma.user.findMany({ where: { id: { in: workerIds } }, select: { id: true, name: true } })
    : []

  return {
    listId,
    windows: FLEET_REPORT_WINDOW_DAYS.map(days => computeFleetWindow({ days, now, samples: sampleRows, claims, completions })),
    workers: Object.fromEntries(users.map(user => [user.id, user.name ?? user.id])),
  }
}
