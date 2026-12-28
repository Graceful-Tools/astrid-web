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
import { instantOfWallClock, isKnownTimeZone, wallClockIn } from '@/types/repeating'

export const DEFAULT_OPEN_TASKS_LIMIT = 15
export const MAX_OPEN_TASKS_LIMIT = 50

const DAY_MS = 24 * 60 * 60 * 1000
const MAX_TITLE_CHARS = 200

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

const SELECT = {
  id: true,
  title: true,
  priority: true,
  dueDateTime: true,
  isAllDay: true,
  statusRole: true,
  lists: { select: { name: true } },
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
    return {
      total,
      tasks: rows.map(row => {
        const due = dueOnClock(row, timeZone)
        return {
          id: row.id,
          title: row.title.length > MAX_TITLE_CHARS ? `${row.title.slice(0, MAX_TITLE_CHARS)}…` : row.title,
          priority: row.priority,
          due,
          ...(due && due.slice(0, 10) < today ? { overdue: true as const } : {}),
          ...(row.statusRole ? { status: row.statusRole } : {}),
          lists: row.lists.map(list => list.name),
        }
      }),
    }
  }

  const [overdueOrDueToday, laterOrNoDate] = await Promise.all([part(dueByToday), part(afterToday)])
  return { today, timeZone, overdueOrDueToday, laterOrNoDate }
}
