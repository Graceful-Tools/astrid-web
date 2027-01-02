/**
 * Who gave a task to whoever holds it: what "Assigned by" filters on (ADEV-1747).
 *
 * astrid-core owns the rule (`Task::giver_id`, ADEV-1742) and answers it wherever web asks core for
 * rows. This is the same rule for web's own matchers: the stand-in until the browser door loads, the
 * saved filters and the sidebar counts. tests/lib/core-rules-assigned-by-adev-1747.test.ts replays
 * core's fixture through both.
 */
import type { Task } from '@/types/task'

type Held = Pick<Task, 'assignee' | 'assigneeId'>
type Given = Held & Pick<Task, 'assignedBy' | 'creatorId'>
type Assigned = Held & Pick<Task, 'assignedBy' | 'assignedAt'>

const holderId = (task: Held) => task.assigneeId ?? task.assignee?.id ?? null

/**
 * Who last assigned it, else who made it. Taking a task is not giving it: somebody who assigned it
 * to themselves leaves the creator as the giver, so "I've Assigned" keeps a task an agent picked up.
 */
export function taskGiverId(task: Given): string | undefined {
  const assigner = task.assignedBy?.id
  return assigner && assigner !== holderId(task) ? assigner : task.creatorId
}

/**
 * `task` with `edit` applied. If that gives it to somebody else, the assigner it still carries (the
 * same object) is who gave it to the last person: null until the server names the new one.
 */
export function withEdit<T extends Partial<Assigned>, E extends object>(task: T, edit: E): T & E {
  const next = { ...task, ...edit }
  if (
    next.assignedBy === task.assignedBy &&
    ((next.assigneeId ?? null) !== (task.assigneeId ?? null) || (next.assignee?.id ?? null) !== (task.assignee?.id ?? null))
  ) {
    next.assignedBy = next.assignedAt = null
  }
  return next
}
