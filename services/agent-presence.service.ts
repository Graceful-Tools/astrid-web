/**
 * Agent presence per board (AWTD-1697).
 *
 * Records when an agent last asked a board's queue and last renewed a claim
 * there, from calls the server already receives — no new call for a harness to
 * make. Read by the list's agent roster (GET /api/v1/lists/:id/agents) and by
 * the five-minute waiting-settle cron, which tells the list owner once when an
 * agent has gone quiet. The rules are in lib/agent-presence.ts.
 */
import { prisma } from '@/lib/prisma'
import { createLogger } from '@/lib/logger'
import { getUserRoleInProject, listReadByIdWhere, listTasksByIdWhere } from '@/lib/list-permissions'
import { getVisiblePublicWhere } from '@/lib/public-list-org-access'
import { persistNotifications } from '@/lib/notification-store'
import { DOING_STATUS_ROLE, READY_STATUS_ROLE } from '@/lib/task-status'
import {
  AGENT_EXPECTED_INTERVAL_SECONDS,
  agentPresenceState,
  lastSeenAt,
  readyWaitFlag,
  type AgentPresenceState,
  type AgentPresenceTimes,
  type ReadyWaitFlag,
} from '@/lib/agent-presence'

const log = createLogger('agent-presence')

async function touch(
  listIds: string[],
  agentId: string,
  field: 'lastQueueCheckAt' | 'lastHeartbeatAt',
  now: Date,
): Promise<void> {
  await Promise.all([...new Set(listIds)].map(listId => prisma.agentListPresence.upsert({
    where: { listId_agentId: { listId, agentId } },
    create: { listId, agentId, [field]: now },
    // Seen again: the next silence is a new one and tells the owner again.
    update: { [field]: now, quietNotifiedAt: null },
  })))
}

/**
 * A queue check by `agentId` on these boards. Only boards the caller can read
 * are recorded, so a credential cannot mark presence on a stranger's board.
 * Never throws: presence is a signal, and must not fail the call it rides on.
 */
export async function recordAgentQueueCheck(input: {
  agentId: string
  userId: string
  listIds: string[]
  now?: Date
}): Promise<void> {
  try {
    if (input.listIds.length === 0) return
    const visible = await prisma.taskList.findMany({
      where: { id: { in: input.listIds }, ...listReadByIdWhere(input.userId, await getVisiblePublicWhere(input.userId)) },
      select: { id: true },
    })
    await touch(visible.map(list => list.id), input.agentId, 'lastQueueCheckAt', input.now ?? new Date())
  } catch (err) {
    log.error({ err }, 'recording an agent queue check FAILED')
  }
}

/** A claim or heartbeat by `agentId` on `taskId`: presence on each board the task is in. */
export async function recordAgentHeartbeat(input: {
  agentId: string
  taskId: string
  now?: Date
}): Promise<void> {
  try {
    const lists = await prisma.taskList.findMany({
      where: { tasks: { some: { id: input.taskId } } },
      select: { id: true },
    })
    await touch(lists.map(list => list.id), input.agentId, 'lastHeartbeatAt', input.now ?? new Date())
  } catch (err) {
    log.error({ err }, 'recording an agent heartbeat FAILED')
  }
}

/**
 * When each agent last worked on this user's own boards, by agent email, ISO
 * (ADEV-437): the latest queue check or claim heartbeat. A harness that signs in
 * as the user and names the agent per call leaves no mailbox on its credential,
 * so this is the evidence that a connection of theirs works as that agent.
 * Boards the user owns only: an agent is shared across accounts, and a
 * collaborator's harness must not make this user's agent look connected.
 */
export async function loadAgentLastWorkedAt(userId: string): Promise<Record<string, string>> {
  const rows = await prisma.agentListPresence.findMany({
    where: { list: { ownerId: userId } },
    select: {
      lastQueueCheckAt: true,
      lastHeartbeatAt: true,
      agent: { select: { email: true } },
    },
  })
  const latest: Record<string, string> = {}
  for (const row of rows) {
    const at = lastSeenAt({ lastQueueCheckAt: row.lastQueueCheckAt, lastHeartbeatAt: row.lastHeartbeatAt })
    if (!at || !row.agent?.email) continue
    const iso = at.toISOString()
    const email = row.agent.email.toLowerCase()
    if (!latest[email] || iso > latest[email]) latest[email] = iso
  }
  return latest
}

export interface ListAgentPresence {
  agent: { id: string; name: string | null; email: string; image: string | null }
  lastQueueCheckAt: string | null
  lastHeartbeatAt: string | null
  lastSeenAt: string | null
  state: AgentPresenceState
  heldTask: { id: string; identifier: string | null; title: string } | null
}

export interface ListAgentRoster {
  expectedIntervalSeconds: number
  agents: ListAgentPresence[]
  /** Ready tasks that have waited longer than the pickup time, with the reason when known. */
  readyWait: (Omit<ReadyWaitFlag, 'oldestSince'> & { oldestSince: string }) | null
}

/** The roster of a board the caller can read; null when they cannot see it (or it does not exist). */
export async function loadListAgentRoster(listId: string, userId: string, now = new Date()): Promise<ListAgentRoster | null> {
  const visible = await prisma.taskList.findFirst({
    // It names the task each agent holds, so seeing the list alone is not enough (ADEV-1587).
    where: { id: listId, ...listTasksByIdWhere(userId, await getVisiblePublicWhere(userId)) },
    select: { id: true },
  })
  return visible && rosterOfLists([listId], now)
}

/**
 * The same over a whole project (ADEV-1684), each agent once; null when the caller is not in it. It
 * reads only the project's lists whose tasks they may see, since it names tasks.
 */
export async function loadProjectAgentRoster(projectId: string, userId: string, now = new Date()): Promise<ListAgentRoster | null> {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { ownerId: true, members: { select: { userId: true, role: true } } },
  })
  if (!project || !getUserRoleInProject({ id: userId }, project)) return null
  const lists = await prisma.taskList.findMany({
    where: { AND: [{ projectId }, listTasksByIdWhere(userId, await getVisiblePublicWhere(userId))] },
    select: { id: true },
  })
  return rosterOfLists(lists.map(list => list.id), now)
}

const later = (a: Date | null, b: Date | null) => (a && b ? (a > b ? a : b) : a ?? b)

/** Callers have checked that the reader may see these lists' tasks. */
async function rosterOfLists(listIds: string[], now: Date): Promise<ListAgentRoster> {
  const onLists = { lists: { some: { id: { in: listIds } } }, completed: false }
  const [rows, ready] = await Promise.all([
    prisma.agentListPresence.findMany({
      where: { listId: { in: listIds } },
      include: { agent: { select: { id: true, name: true, email: true, image: true } } },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.task.findMany({ where: { ...onLists, statusRole: READY_STATUS_ROLE }, select: { updatedAt: true } }),
  ])
  // An agent that works several of the lists was last seen when it was last on any of them.
  const seen = new Map<string, { agent: ListAgentPresence['agent']; times: AgentPresenceTimes }>()
  for (const { agentId, agent, lastQueueCheckAt, lastHeartbeatAt } of rows) {
    const before = seen.get(agentId)?.times
    seen.set(agentId, {
      agent,
      times: {
        lastQueueCheckAt: later(lastQueueCheckAt, before?.lastQueueCheckAt ?? null),
        lastHeartbeatAt: later(lastHeartbeatAt, before?.lastHeartbeatAt ?? null),
      },
    })
  }
  const doing = seen.size === 0 ? [] : await prisma.task.findMany({
    where: { ...onLists, statusRole: DOING_STATUS_ROLE, assigneeId: { in: [...seen.keys()] } },
    select: { id: true, identifier: true, title: true, assigneeId: true },
    orderBy: { updatedAt: 'desc' },
  })

  const agents = [...seen].map(([agentId, { agent, times }]): ListAgentPresence => {
    const held = doing.find(task => task.assigneeId === agentId)
    return {
      agent,
      lastQueueCheckAt: times.lastQueueCheckAt?.toISOString() ?? null,
      lastHeartbeatAt: times.lastHeartbeatAt?.toISOString() ?? null,
      lastSeenAt: lastSeenAt(times)?.toISOString() ?? null,
      state: agentPresenceState(times, now),
      heldTask: held ? { id: held.id, identifier: held.identifier, title: held.title } : null,
    }
  })

  const flag = readyWaitFlag({ readySince: ready.map(task => task.updatedAt), agents: [...seen.values()] }, now)

  return {
    expectedIntervalSeconds: AGENT_EXPECTED_INTERVAL_SECONDS,
    agents,
    readyWait: flag ? { ...flag, oldestSince: flag.oldestSince.toISOString() } : null,
  }
}

export interface QuietAgentReport {
  scanned: number
  notified: number
}

/**
 * Tell each list owner, once, about an agent that has gone quiet. The mark is
 * claimed with a conditional write before the notification is made, so two
 * overlapping cron ticks cannot both notify; the next sign of life clears it.
 */
export async function notifyQuietAgents(now = new Date()): Promise<QuietAgentReport> {
  const quietBefore = new Date(now.getTime() - AGENT_EXPECTED_INTERVAL_SECONDS * 2 * 1000)
  const candidates = await prisma.agentListPresence.findMany({
    where: {
      quietNotifiedAt: null,
      OR: [{ lastQueueCheckAt: { lte: quietBefore } }, { lastHeartbeatAt: { lte: quietBefore } }],
    },
    include: { list: { select: { ownerId: true } } },
    take: 200,
  })

  const report: QuietAgentReport = { scanned: candidates.length, notified: 0 }
  for (const row of candidates) {
    const times = { lastQueueCheckAt: row.lastQueueCheckAt, lastHeartbeatAt: row.lastHeartbeatAt }
    // One signal can be old while the other is fresh.
    if (agentPresenceState(times, now) !== 'quiet') continue
    const claimed = await prisma.agentListPresence.updateMany({
      where: { id: row.id, quietNotifiedAt: null },
      data: { quietNotifiedAt: now },
    })
    if (claimed.count !== 1) continue
    const held = await prisma.task.findFirst({
      where: {
        lists: { some: { id: row.listId } },
        statusRole: DOING_STATUS_ROLE,
        completed: false,
        assigneeId: row.agentId,
      },
      select: { id: true },
    })
    await persistNotifications({
      targets: [{ userId: row.list.ownerId, kind: 'agent_quiet' }],
      context: { taskId: held?.id ?? null, actorId: row.agentId },
    })
    report.notified += 1
  }
  return report
}
