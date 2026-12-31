/** A digest's tasks, as its reader is told of them. Taken out of lib/reminder-service.ts for its size. */
import type { TaskReminderData } from '@/types/reminder'
import { listsShownToEach } from '@/lib/hidden-task-lists'

interface DigestTask {
  id: string
  title: string
  dueDateTime: Date | null
  isAllDay: boolean
  lists: Array<{ id: string; name: string }>
}

/** Each names only the lists its reader can open (ADEV-1623). */
export async function digestTasksFor(readerId: string, tasks: readonly DigestTask[]): Promise<TaskReminderData[]> {
  const lists = await listsShownToEach(tasks.map(task => ({ readerId, lists: (task.lists || []).filter(list => list != null) })))
  return tasks.map((task, index) => ({
    taskId: task.id,
    title: task.title,
    dueDateTime: task.dueDateTime,
    isAllDay: task.isAllDay === true,
    listNames: lists[index].map(list => list.name),
  }) as TaskReminderData)
}
