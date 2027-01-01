/**
 * A list's saved filters as the live ones on screen (ADEV-91). Their own file so that what loads later
 * (the "Filtered" line, ADEV-1707) can read them without opening up `useFilterState`, which is in the
 * first load.
 */
import { coreDueDateWindow, type DueDateWindow } from '@/lib/date-filter-utils'

/** A list's saved priority ("all" | "0".."3") as the live filter (task ADEV-91). */
export const savedPriorityFilter = (value?: string | null): number[] => {
  // "all" and other words are NaN; the empty string would read as 0.
  const n = Number(value)
  return value && n >= 0 && n <= 3 && n % 1 === 0 ? [n] : []
}

/**
 * A list's saved assignee as the live filter (task ADEV-91). `not_current_user` has no
 * list-of-ids form and, like a `current_user` with nobody signed in, stays unfiltered.
 */
export const savedAssigneeFilter = (value?: string | null, currentUserId?: string | null): string[] => {
  if (!value || value === "all" || value === "not_current_user") return []
  if (value === "current_user") return currentUserId ? [currentUserId] : []
  return [value]
}

export const savedDueDateFilter = (value?: string | null): DueDateWindow =>
  coreDueDateWindow(value || "all") as DueDateWindow
