/**
 * Idle devices take work from other boards (ADEV-452).
 *
 * A loop names an ordered list of boards and the capabilities of the machine it runs on. The first
 * board is home and always wins. A later board's Ready work is offered only when the home queue and
 * its attention inbox are empty, that board's oldest eligible Ready task has waited past a threshold,
 * and the task's declared needs are within the caller's capabilities. The rule lives here, in the
 * server, so no launcher keeps its own copy of it.
 *
 * Split out of lib/agent-queue.ts, which is on the oversized-files ratchet. The pure parts
 * (needs, thresholds, the verdict) take no database so the tests can reach them directly.
 */

import type { Prisma } from '@prisma/client'
import { listTasksByIdWhere } from '@/lib/list-permissions'
import { getVisiblePublicWhere } from '@/lib/public-list-org-access'
import { prisma } from '@/lib/prisma'
import { selectAgentQueueTasks } from '@/lib/agent-queue-due-first'
import { READY_STATUS_ROLE } from '@/lib/task-status'
import {
  CLOUD_CAPABILITIES,
  HANDOFF_RESULT_PREFIX,
  MAC_DONE_MARKER,
  NEEDS_MAC_MARKER,
  holdsForMac,
  missingCapabilities,
  normalizeCapabilities,
  parseTaskNeeds,
} from '@/lib/task-needs'

export const DEFAULT_SPILL_THRESHOLD_MINUTES = 45

// The pure half lives in lib/task-needs.ts so scripts can use it without prisma (ADEV-1166).
export { CLOUD_CAPABILITIES, missingCapabilities, normalizeCapabilities, parseTaskNeeds }

/** The ids among `taskIds` whose `NEEDS-MAC:` comment still stands (`holdsForMac`). */
export async function needsMacCommentIds(taskIds: readonly string[]): Promise<Set<string>> {
  if (!taskIds.length) return new Set()
  // `contains`, not `startsWith`: the rule itself ignores leading blank lines.
  const comments = await prisma.comment.findMany({
    where: {
      taskId: { in: [...taskIds] },
      OR: [NEEDS_MAC_MARKER, MAC_DONE_MARKER, HANDOFF_RESULT_PREFIX].map(marker => ({ content: { contains: marker } })),
    },
    select: { taskId: true, content: true, createdAt: true, authorId: true },
  })
  return new Set(taskIds.filter(id => holdsForMac(comments.filter(comment => comment.taskId === id))))
}

/**
 * ADEV-726: drop the tasks whose declared needs the caller lacks. A caller that names no
 * capabilities is not filtered (every older loop); only one that says what it has is narrowed.
 */
export async function withinCapabilities<T extends { id: string; title: string; description: string | null }>(
  tasks: readonly T[],
  capabilities: readonly string[],
): Promise<T[]> {
  if (!capabilities.length) return [...tasks]
  const have = normalizeCapabilities(capabilities)
  const marked = await needsMacCommentIds(tasks.map(t => t.id))
  return tasks.filter(t => missingCapabilities(parseTaskNeeds(t, marked.has(t.id)), have).length === 0)
}

export interface SpillSetting {
  enabled: boolean
  thresholdMinutes: number
}

/**
 * Per-board spill settings. Default: on, 45 minutes. `ASTRID_QUEUE_SPILL` overrides per board id:
 * `{"<listId>":{"enabled":false,"thresholdMinutes":90}}`. An unreadable value is the default, never
 * "off": a typo must not silence every idle device without a word.
 */
export function spillSettingFor(listId: string, env: string | undefined = process.env.ASTRID_QUEUE_SPILL): SpillSetting {
  const fallback: SpillSetting = { enabled: true, thresholdMinutes: DEFAULT_SPILL_THRESHOLD_MINUTES }
  if (!env?.trim()) return fallback
  try {
    const entry = (JSON.parse(env) as Record<string, Partial<SpillSetting> | undefined>)?.[listId]
    if (!entry || typeof entry !== 'object') return fallback
    const minutes = entry.thresholdMinutes
    return {
      enabled: entry.enabled !== false,
      thresholdMinutes:
        typeof minutes === 'number' && Number.isFinite(minutes) && minutes >= 0 ? minutes : fallback.thresholdMinutes,
    }
  } catch {
    return fallback
  }
}

/** Core work never crosses onto or off the Windows board (FIXALL_WORKFLOW.md → astrid-core). */
function isWindowsBoard(name: string | null | undefined): boolean {
  return /windows/i.test(name ?? '')
}

export type SpillReason =
  | 'offered'
  | 'homeHasWork'
  | 'spillDisabled'
  | 'notOnBoard'
  | 'noReadyWork'
  | 'belowThreshold'
  | 'needsExceedCapabilities'

export interface SpillVerdict {
  listId: string
  listName: string | null
  offered: boolean
  reason: SpillReason
  /** Minutes the oldest eligible Ready task has waited, when there was one. */
  oldestWaitMinutes?: number
  thresholdMinutes?: number
  /** Tasks passed over for needs the caller lacks. */
  withheld?: Array<{ id: string; missing: string[] }>
}

export interface SpillCandidate {
  id: string
  updatedAt?: Date | null
  createdAt: Date
  title: string
  description: string | null
  needsMacComment?: boolean
}

/**
 * The verdict for one board, from what was read. Pure: the caller read the candidates (due, Ready,
 * unclaimed or this agent's) in queue order.
 */
export function judgeSpillBoard(input: {
  board: { listId: string; listName: string | null; homeListName?: string | null }
  candidates: readonly SpillCandidate[]
  capabilities: ReadonlySet<string>
  setting: SpillSetting
  now: Date
}): { verdict: SpillVerdict; offeredIds: string[] } {
  const { board, candidates, capabilities, setting, now } = input
  const base = { listId: board.listId, listName: board.listName }
  if (!setting.enabled) return { verdict: { ...base, offered: false, reason: 'spillDisabled' }, offeredIds: [] }
  if (!candidates.length) return { verdict: { ...base, offered: false, reason: 'noReadyWork' }, offeredIds: [] }

  const windows = isWindowsBoard(board.listName) || isWindowsBoard(board.homeListName)
  const withheld: Array<{ id: string; missing: string[] }> = []
  const eligible = candidates.filter(task => {
    const needs = parseTaskNeeds(task, task.needsMacComment)
    const missing = missingCapabilities(needs, capabilities)
    if (windows && needs.includes('cargo') && !missing.includes('cargo')) missing.push('not-across-windows')
    if (missing.length) withheld.push({ id: task.id, missing })
    return missing.length === 0
  })
  const extra = withheld.length ? { withheld } : {}
  if (!eligible.length) {
    return { verdict: { ...base, offered: false, reason: 'needsExceedCapabilities', ...extra }, offeredIds: [] }
  }

  const oldest = Math.min(...eligible.map(task => (task.updatedAt ?? task.createdAt).getTime()))
  const oldestWaitMinutes = Math.floor((now.getTime() - oldest) / 60_000)
  const thresholdMinutes = setting.thresholdMinutes
  if (oldestWaitMinutes < thresholdMinutes) {
    return {
      verdict: { ...base, offered: false, reason: 'belowThreshold', oldestWaitMinutes, thresholdMinutes, ...extra },
      offeredIds: [],
    }
  }
  return {
    verdict: { ...base, offered: true, reason: 'offered', oldestWaitMinutes, thresholdMinutes, ...extra },
    offeredIds: eligible.map(task => task.id),
  }
}

type DueTask = Awaited<ReturnType<typeof selectAgentQueueTasks>>['dueTasks'][number]

export interface SpillResult {
  /** Offered tasks, in board order then queue order. */
  tasks: Array<{ task: DueTask; boardListId: string }>
  boards: SpillVerdict[]
}

/**
 * Read each later board in order and stop at the first that offers work, so one poll never hands a
 * device two boards' worth of overflow.
 */
export async function resolveSpill(input: {
  agentId: string
  userId: string
  homeListId: string
  spillListIds: readonly string[]
  capabilities: readonly string[]
  boundScope: object
  now?: Date
}): Promise<SpillResult> {
  const now = input.now ?? new Date()
  const capabilities = normalizeCapabilities(input.capabilities)
  const home = await prisma.taskList.findUnique({ where: { id: input.homeListId }, select: { name: true } })
  const boards: SpillVerdict[] = []
  const tasks: SpillResult['tasks'] = []

  const publicWhere = await getVisiblePublicWhere(input.userId)
  for (const listId of input.spillListIds) {
    if (listId === input.homeListId) continue
    const list = await prisma.taskList.findFirst({
      where: { id: listId, ...listTasksByIdWhere(input.userId, publicWhere) },
      select: { id: true, name: true },
    })
    if (!list) {
      boards.push({ listId, listName: null, offered: false, reason: 'notOnBoard' })
      continue
    }
    const setting = spillSettingFor(listId)
    if (!setting.enabled) {
      boards.push({ listId, listName: list.name, offered: false, reason: 'spillDisabled' })
      continue
    }
    const where: Prisma.TaskWhereInput = {
      completed: false,
      statusRole: READY_STATUS_ROLE,
      OR: [{ assigneeId: null }, { assigneeId: input.agentId }],
      lists: { some: { id: listId }, ...input.boundScope },
    }
    const { dueTasks } = await selectAgentQueueTasks(where)
    const markedIds = await needsMacCommentIds(dueTasks.map(t => t.id))
    const { verdict, offeredIds } = judgeSpillBoard({
      board: { listId, listName: list.name, homeListName: home?.name ?? null },
      candidates: dueTasks.map(t => ({ ...t, needsMacComment: markedIds.has(t.id) })),
      capabilities,
      setting,
      now,
    })
    boards.push(verdict)
    if (verdict.offered) {
      const offered = new Set(offeredIds)
      for (const task of dueTasks) if (offered.has(task.id)) tasks.push({ task, boardListId: listId })
      break
    }
  }
  return { tasks, boards }
}

/** Why spill was not even asked, when the home board had work. */
export function homeHasWorkVerdicts(spillListIds: readonly string[], homeListId: string): SpillVerdict[] {
  return spillListIds
    .filter(id => id !== homeListId)
    .map(listId => ({ listId, listName: null, offered: false, reason: 'homeHasWork' as const }))
}
