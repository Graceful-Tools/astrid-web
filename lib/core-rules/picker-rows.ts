/**
 * The rows of task detail's time, repeat and list pickers, from astrid-core (ADEV-1188).
 *
 * The iPhone, iPad and Mac draw these from core's `dueDateOptions`, `repeatOptions` and
 * `listPicks`; the browser door answers `repeatOptions` and `listToggles` (the second is `listPicks`
 * as toggles). `dueDateOptions` needs the zone table, so it is server-only (astrid-core
 * docs/BROWSER_DOOR.md): the four quick times below are pinned to its answer by
 * tests/lib/picker-rows-adev-1188.test.ts instead of being asked at runtime.
 *
 * Until the door has loaded the TypeScript fallbacks give the same rows, so a picker never opens empty.
 */
import { isIterationList, isMilestoneList } from '@/lib/list-flavors'
import { DEFAULT_LIST_COLOR } from '@/lib/brand/colors'
import type { TaskList } from '@/types/task'
import { browserCoreRules } from './browser'

export { QUICK_TIMES } from './quick-times'

export type RepeatValue = 'never' | 'daily' | 'weekly' | 'monthly' | 'yearly' | 'custom'

export interface RepeatRow {
  value: RepeatValue
  /** The web `repeating.*` string. */
  key: string
  isSelected: boolean
}

const REPEAT_KEYS: Record<RepeatValue, string> = {
  never: 'repeating.oneTimeOnly',
  daily: 'repeating.daily',
  weekly: 'repeating.weekly',
  monthly: 'repeating.monthly',
  yearly: 'repeating.yearly',
  custom: 'repeating.custom',
}

function ask<T>(request: { kind: string }): T | null {
  const door = browserCoreRules()
  if (!door || !door.answers(request.kind)) return null
  try {
    const reply = JSON.parse(door.runJson(JSON.stringify(request))) as { ok?: boolean; value?: T }
    return reply.ok === true && reply.value ? reply.value : null
  } catch {
    return null
  }
}

/** The repeat picker's rows: one tap each, the current one marked. */
export function repeatRows(selected: string | null | undefined): RepeatRow[] {
  const current = (selected && selected in REPEAT_KEYS ? selected : 'never') as RepeatValue
  const answer = ask<{ value: string }[]>({ kind: 'repeatOptions', selected: current } as { kind: string })
  const values = answer?.map(row => row.value).filter((v): v is RepeatValue => v in REPEAT_KEYS)
  return (values?.length ? values : (Object.keys(REPEAT_KEYS) as RepeatValue[])).map(value => ({
    value,
    key: REPEAT_KEYS[value],
    isSelected: value === current,
  }))
}

export interface ListToggleRow {
  id: string
  name: string
  color: string
  isSelected: boolean
}

/** Every list the task can be filed in, its own ticked, favourites first (core's `listPicks` as toggles). */
export function listToggleRows(taskListIds: string[], lists: TaskList[], query: string): ListToggleRow[] {
  const destinations = lists.filter(list => list && !list.isVirtual && !isMilestoneList(list) && !isIterationList(list))
  const answer = ask<{ options: ListToggleRow[] }>({
    kind: 'listToggles',
    taskListIds,
    query,
    lists: destinations.map(list => ({
      id: list.id,
      name: list.name,
      ...(list.color ? { color: list.color } : {}),
      ...(list.isFavorite ? { isFavorite: true } : {}),
    })),
  } as { kind: string })
  if (answer) return answer.options
  const needle = query.trim().toLowerCase()
  return destinations
    .filter(list => !needle || list.name.toLowerCase().includes(needle))
    .sort((a, b) => Number(!!b.isFavorite) - Number(!!a.isFavorite) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.id.localeCompare(b.id))
    .map(list => ({ id: list.id, name: list.name, color: list.color || DEFAULT_LIST_COLOR, isSelected: taskListIds.includes(list.id) }))
}
