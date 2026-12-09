import type { Task } from "@/types/task"

/**
 * The Sort & Filters "in lists" filter, one matcher for the list view and the board (ADEV-701).
 * Mirrors astrid-core's `filters::matches_in_lists` (D76): `in_list`, `not_in_list`, and
 * `list:<id>` for "also in that list" — a regular list or a label, since a label is a flavour of
 * list. A value this build does not know keeps the card.
 */
const NAMED_LIST_PREFIX = "list:"

export function inListsFilterFor(listId: string): string {
  return `${NAMED_LIST_PREFIX}${listId}`
}

/** The list a `list:<id>` value names, or null for every other value. */
export function inListsFilterListId(value: string | null | undefined): string | null {
  return value?.startsWith(NAMED_LIST_PREFIX) ? value.slice(NAMED_LIST_PREFIX.length) : null
}

function listIdsOf(task: Task): string[] {
  return (task.lists ?? []).flatMap(list => (list?.id ? [list.id] : []))
}

export function matchesInListsFilter(task: Task, value: string | null | undefined): boolean {
  if (!value || value === "dont_filter") return true
  if (value === "in_list") return listIdsOf(task).length > 0
  if (value === "not_in_list") return listIdsOf(task).length === 0
  const listId = inListsFilterListId(value)
  return listId === null ? true : listIdsOf(task).includes(listId)
}
