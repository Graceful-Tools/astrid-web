/**
 * In-memory rows for the digest pass (AWTD-1453, AWTD-1454): the fake Prisma 8 client answers each
 * query's conditions against them instead of returning canned values, so a test can run the cron
 * minute by minute and see what really goes out. It also counts the statements issued and the rows
 * each read hands back, which is what the query-budget test pins.
 */
import { prisma8, type FakeCall } from '@/tests/helpers/fake-prisma8'

type Row = Record<string, any>

export interface FakeDigestUser {
  id: string
  email: string
  name: string | null
  /** Null: the user has no ReminderSettings row. */
  settings: Row | null
  /** `User.locale` (AWTD-1592); absent reads as null. */
  locale?: string | null
}

export interface FakeTask {
  id: string
  title: string
  dueDateTime: Date
  isAllDay: boolean
  assigneeId: string
  completed: boolean
  lists: { name: string }[]
}

const at = (value: unknown) => (value instanceof Date ? value.getTime() : value)

const OPERATORS: Record<string, (field: any, wanted: any) => boolean> = {
  eq: (field, wanted) => field === wanted,
  lt: (field, wanted) => field !== null && field < wanted,
  lte: (field, wanted) => field !== null && field <= wanted,
  gte: (field, wanted) => field !== null && field >= wanted,
  isNull: field => field === null,
}

/** Does the row meet a condition as the fake client records it? An operator not listed above fails. */
function meets(row: Row, condition: Row): boolean {
  return Object.entries(condition).every(([key, wanted]) => {
    if (key === 'or') return (wanted as Row[]).some(one => meets(row, one))
    if (key === 'and') return (wanted as Row[]).every(one => meets(row, one))
    if (wanted === null || typeof wanted !== 'object' || wanted instanceof Date) return at(row[key] ?? null) === at(wanted)
    return Object.entries(wanted as Row).every(([operator, value]) => {
      if (!OPERATORS[operator]) throw new Error(`The digest fake does not know ${key}.${operator}`)
      return OPERATORS[operator](at(row[key] ?? null), at(value))
    })
  })
}

const matching = <T extends Row>(rows: T[], call: FakeCall): T[] =>
  rows.filter(row => call.where.every(condition => meets(row, condition as Row)))

/** Replaces whatever the fake client answered before. */
export function fakeDigestRows(users: FakeDigestUser[], tasks: FakeTask[]) {
  const stats = { statements: 0, rowsRead: 0, log: [] as string[] }
  const settings = users.flatMap(({ settings: row, id, email, name, locale }) =>
    (row ? [{ row, user: { id, email, name, locale: locale ?? null } }] : []))
  const read = <T>(name: string, rows: T[]): T[] => {
    stats.statements++
    stats.rowsRead += rows.length
    stats.log.push(`${name} → ${rows.length}`)
    return rows
  }

  prisma8.reset()
  prisma8.answer('ReminderSettings.all', (call: FakeCall) => read('ReminderSettings.all', settings
    .filter(({ row }) => matching([row], call).length > 0)
    .slice(0, call.limit)
    .map(({ row, user }) => ({ ...row, user }))))
  prisma8.answer('ReminderSettings.updateAndCount', (call: FakeCall) => {
    stats.statements++
    stats.log.push('ReminderSettings.updateAndCount')
    const rows = matching(settings.map(({ row }) => row), call)
    for (const row of rows) Object.assign(row, call.args[0])
    return rows.length
  })
  prisma8.answer('Task.all', (call: FakeCall) => read('Task.all', matching(tasks, call)))
  return { stats }
}

export function digestSettings(userId: string, overrides: Row = {}): Row {
  return {
    id: `settings-${userId}`,
    userId,
    enablePushReminders: true,
    enableEmailReminders: true,
    defaultReminderTime: 60,
    enableDailyDigest: true,
    dailyDigestTime: '09:00',
    dailyDigestTimezone: 'UTC',
    enableCalendarSync: false,
    calendarSyncType: 'all',
    quietHoursStart: null,
    quietHoursEnd: null,
    nextDailyDigestAt: null,
    nextWeeklyDigestAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  }
}
