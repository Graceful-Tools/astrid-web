/**
 * A person's own open tasks across every list, short enough for an assistant to read (ADEV-1364).
 *
 * "What are my most important tasks today?" had no lookup behind it: tasks could be read one list
 * at a time, and the list of lists was too large to open. This answers it in one read, for the MCP
 * tool `get_my_tasks` (Claude Code on the person's computer, and any other MCP client) and for the
 * Astrid the server runs.
 *
 * "Own" is My Tasks: assigned to the person (lib/my-tasks-scope.ts). What is overdue or due today
 * comes back apart from the rest, each part by priority and then date, so neither can crowd the
 * other out of a short answer. Days are the person's, never the server's.
 */

import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { digestZone } from '@/lib/digest-schedule'
import { listsShownToEach } from '@/lib/hidden-task-lists'
import { instantOfWallClock, isKnownTimeZone, wallClockIn } from '@/types/repeating'

/** Enough for most people's every open task: when little is due today, the rest has to be weighed. */
export const DEFAULT_OPEN_TASKS_LIMIT = 30
export const MAX_OPEN_TASKS_LIMIT = 50

const DAY_MS = 24 * 60 * 60 * 1000
const MAX_TITLE_CHARS = 200
const MAX_ABOUT_CHARS = 200

export interface OpenTask {
  id: string
  title: string
  /** 0 none, 1 low, 2 medium, 3 high. */
  priority: number
  /** The person's clock: `2026-12-28` for an all-day task, `2026-12-28 17:00` for a timed one. */
  due: string | null
  /** The day it was due is over. */
  overdue?: true
  /** The board column, when it is on one. */
  status?: string
  lists: string[]
  /** How the description starts. */
  about?: string
  /** Why the task needs the person now, such as a question an agent asked (lib/task-attention.ts). */
  needsYou?: string
  /** Open tasks that cannot start until this one is done. */
  blocksOthers?: number
  /** Open tasks this one has to wait for. */
  waitsForOthers?: number
}

export interface OpenTasksPart {
  /** How many there are, however few are in `tasks`. */
  total: number
  tasks: OpenTask[]
}

export interface MyOpenTasks {
  today: string
  timeZone: string
  overdueOrDueToday: OpenTasksPart
  /** Due later, or not dated. */
  laterOrNoDate: OpenTasksPart
}

/**
 * The zone to read a person's days in: the one they saved, else `hint` (where their request came
 * from), else UTC. A saved UTC is the column's default, so it does not count as a choice.
 */
export async function personTimeZone(userId: string, hint?: string | null): Promise<string> {
  const settings = await prisma.reminderSettings.findUnique({
    where: { userId },
    select: { dailyDigestTimezone: true },
  })
  const saved = digestZone(settings?.dailyDigestTimezone)
  return saved === 'UTC' && isKnownTimeZone(hint) ? hint : saved
}

/** A due date on the person's clock. An all-day date is stored at UTC midnight of its own day. */
export function dueOnClock(task: { dueDateTime: Date | null; isAllDay: boolean }, timeZone: string): string | null {
  if (!task.dueDateTime) return null
  if (task.isAllDay) return task.dueDateTime.toISOString().slice(0, 10)
  return wallClockIn(task.dueDateTime, timeZone).toISOString().slice(0, 16).replace('T', ' ')
}

/** `text` on one line, cut to `max` characters. */
function short(text: string, max: number): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > max ? `${line.slice(0, max)}…` : line
}

const SELECT = {
  id: true,
  title: true,
  description: true,
  attentionReason: true,
  _count: {
    select: {
      blocks: { where: { blockedTask: { completed: false } } },
      blockedBy: { where: { blockingTask: { completed: false } } },
    },
  },
  priority: true,
  dueDateTime: true,
  isAllDay: true,
  statusRole: true,
  lists: { select: { id: true, name: true } },
} satisfies Prisma.TaskSelect

export async function loadMyOpenTasks(args: {
  userId: string
  timeZone: string
  /** Tasks in each part, up to MAX_OPEN_TASKS_LIMIT. */
  limit?: number
  /** Only the person's tasks in this list. */
  listId?: string | null
  now?: Date
}): Promise<MyOpenTasks> {
  const { userId, timeZone, listId, now = new Date() } = args
  const take = Math.min(Math.max(1, Math.floor(args.limit ?? DEFAULT_OPEN_TASKS_LIMIT)), MAX_OPEN_TASKS_LIMIT)

  const today = wallClockIn(now, timeZone).toISOString().slice(0, 10)
  const tomorrow = new Date(Date.parse(today) + DAY_MS)
  const tomorrowStarts = instantOfWallClock(tomorrow, timeZone)

  const mine: Prisma.TaskWhereInput = {
    assigneeId: userId,
    completed: false,
    ...(listId ? { lists: { some: { id: listId } } } : {}),
  }
  const dueByToday: Prisma.TaskWhereInput = {
    ...mine,
    OR: [
      { isAllDay: true, dueDateTime: { lt: tomorrow } },
      { isAllDay: false, dueDateTime: { lt: tomorrowStarts } },
    ],
  }
  // Written out rather than NOT-ed: in SQL a null date is in neither a comparison nor its negation.
  const afterToday: Prisma.TaskWhereInput = {
    ...mine,
    OR: [
      { dueDateTime: null },
      { isAllDay: true, dueDateTime: { gte: tomorrow } },
      { isAllDay: false, dueDateTime: { gte: tomorrowStarts } },
    ],
  }

  const part = async (where: Prisma.TaskWhereInput): Promise<OpenTasksPart> => {
    const [rows, total] = await Promise.all([
      prisma.task.findMany({
        where,
        select: SELECT,
        orderBy: [{ priority: 'desc' }, { dueDateTime: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }],
        take,
      }),
      prisma.task.count({ where }),
    ])
    const lists = await listsShownToEach(rows.map(row => ({ readerId: userId, lists: row.lists })))
    return {
      total,
      tasks: rows.map((row, index) => {
        const due = dueOnClock(row, timeZone)
        const about = short(row.description ?? '', MAX_ABOUT_CHARS)
        return {
          id: row.id,
          title: short(row.title, MAX_TITLE_CHARS),
          priority: row.priority,
          due,
          ...(due && due.slice(0, 10) < today ? { overdue: true as const } : {}),
          ...(row.statusRole ? { status: row.statusRole } : {}),
          lists: lists[index].map(list => list.name),
          ...(about ? { about } : {}),
          ...(row.attentionReason ? { needsYou: row.attentionReason } : {}),
          ...(row._count.blocks ? { blocksOthers: row._count.blocks } : {}),
          ...(row._count.blockedBy ? { waitsForOthers: row._count.blockedBy } : {}),
        }
      }),
    }
  }

  const [overdueOrDueToday, laterOrNoDate] = await Promise.all([part(dueByToday), part(afterToday)])
  return { today, timeZone, overdueOrDueToday, laterOrNoDate }
}
