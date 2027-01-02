/**
 * Who assigned each task, for the rows saved in this browser without it (ADEV-1747).
 *
 * Every task read, live event and save names the assigner now (ADEV-1741), but rows saved before
 * that do not, and reads of recent changes never return to them. One background read fills them, on
 * screen and as saved, so a browser normally does this once. Until then, or if the read fails, a
 * task counts as given by its creator (lib/task-giver.ts).
 *
 * useTaskListState loads this after a sync: it is not needed to open the page.
 */
import { apiGet } from '@/lib/api'
import { fetchAllTasks, TASK_SYNC_URL } from '@/lib/api-paginate'
import { offlineDB } from '@/lib/offline-db'
import type { Task } from '@/types/task'

type TaskAssigner = Pick<Task, 'assigneeId' | 'assignedBy' | 'assignedAt'>

/** Whether nobody has yet said who assigned this task. Null is an answer: nobody is named. */
const lacksAssigner = (task: Task) =>
  Boolean(task.assigneeId) && task.assignedBy === undefined && !task.id.startsWith('temp-')

/**
 * `tasks` with the missing assigners filled in. A row already naming one is newer than the read, and
 * so is a row that has changed hands since; both are left alone, so a late answer does no harm.
 */
export function fillAssigners(tasks: Task[], assigners: ReadonlyMap<string, TaskAssigner>): Task[] {
  let changed = false
  const filled = tasks.map(task => {
    const answer = lacksAssigner(task) ? assigners.get(task.id) : undefined
    if (!answer || answer.assigneeId !== task.assigneeId) return task
    changed = true
    return { ...task, assignedBy: answer.assignedBy ?? null, assignedAt: answer.assignedAt ?? null }
  })
  return changed ? filled : tasks
}

/** The assigners of `missing`. One the server does not return is null, so it is not asked about again. */
async function fetchAssigners(missing: Task[]): Promise<Map<string, TaskAssigner>> {
  const fetchImpl = ((url: string) => apiGet(String(url))) as unknown as typeof fetch
  const { items, truncated } = await fetchAllTasks(`${TASK_SYNC_URL}&omit=description,listMembers`, { fetchImpl })
  const answers = new Map<string, TaskAssigner>()
  if (!truncated) {
    for (const { id, assigneeId } of missing) answers.set(id, { assigneeId, assignedBy: null, assignedAt: null })
  }
  for (const { id, assigneeId, assignedBy, assignedAt } of items) {
    answers.set(id, { assigneeId, assignedBy: assignedBy ?? null, assignedAt: assignedAt ?? null })
  }
  return answers
}

/** Nothing saved from here on lacks one, so a page asks until it has been answered once. */
let answered = false

export async function fillSavedAssigners(setTasks: React.Dispatch<React.SetStateAction<Task[]>>): Promise<void> {
  if (answered) return
  const missing = await offlineDB.safeOperation(() => offlineDB.tasks.filter(lacksAssigner).toArray(), [])
  if (missing.length > 0) {
    const assigners = await fetchAssigners(missing)
    setTasks(prev => fillAssigners(prev, assigners))
    // One transaction, so a save made meanwhile is not undone.
    await offlineDB.safeOperation(() => offlineDB.transaction('rw', offlineDB.tasks, async () => {
      const lacking = await offlineDB.tasks.filter(lacksAssigner).toArray()
      await offlineDB.tasks.bulkPut(fillAssigners(lacking, assigners))
    }), undefined)
  }
  answered = true
}
