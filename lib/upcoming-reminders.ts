/**
 * A person's reminders still to come, as both routes that list them answer: GET /api/v1/reminders and
 * the older GET /api/reminders/status. Each keeps its own sign-in and envelope.
 */
import { getPrisma8 } from '@/lib/prisma8'
import { hideProjectAddresses } from '@/lib/project-addresses'

export async function upcomingReminders({ userId, type, limit }: { userId: string; type: string | null; limit: number }) {
  const db = await getPrisma8()
  const now = new Date()
  const upcoming = db.orm.public.ReminderQueue
    .where({ userId, status: 'pending' })
    .where(reminder => reminder.scheduledFor.gte(now))

  const rows = await hideProjectAddresses(userId, await (type ? upcoming.where({ type }) : upcoming)
    .include('task', task => task
      .select('id', 'title', 'description', 'dueDateTime', 'priority', 'completed')
      .include('lists', lists => lists.select('id', 'name')))
    .orderBy(reminder => reminder.scheduledFor.asc())
    .limit(limit)
    .all())

  // Counted over every type, whichever one was asked for.
  const counts = await upcoming.groupBy('type').aggregate(aggregate => ({ count: aggregate.count() }))

  const reminders = rows.map(({ id, type, scheduledFor, retryCount, data, task }) => ({
    id,
    type,
    scheduledFor,
    retryCount,
    snoozeCount: (data as { snoozeCount?: number } | null)?.snoozeCount ?? 0,
    task: task ? {
      id: task.id,
      title: task.title,
      description: task.description,
      dueDateTime: task.dueDateTime,
      priority: task.priority,
      completed: task.completed,
      listNames: task.lists.map(list => list.name),
    } : null,
  }))
  const summary: Record<string, number> = Object.fromEntries(counts.map(({ type, count }) => [type, count]))
  return { reminders, summary, total: reminders.length }
}
