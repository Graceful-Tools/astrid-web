/**
 * ADEV-1741 — My Tasks' "Assigned to me by others" is astrid-core's rule (ADEV-1731):
 * packages/astrid-rules/fixtures/my-tasks-include-assigned.json is generated there. Every case is
 * replayed through the browser build, and then through the hook that draws My Tasks, which must show
 * what core says although web applies the date filter itself.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as glue from '@/packages/astrid-rules/web/astrid_rules_wasm.js'
import { fetchSyncPayload } from '@/hooks/task-manager/sync-fetch'
import { applyUpdateEvent } from '@/hooks/task-manager/sse-task-update'
import { useFilterState } from '@/hooks/useFilterState'
import { coreOrderedIds, savedViewFor } from '@/lib/core-rules/rows-core'
import type { MyTasksPreferences } from '@/lib/my-tasks-preferences'
import { setProjectViewCore } from '@/lib/project-view'
import type { Task } from '@/types/task'

const prefs = vi.hoisted(() => ({ current: {} as Record<string, unknown> }))
vi.mock('@/hooks/useMyTasksPreferences', async () => {
  const { MY_TASKS_DEFAULTS: defaults, myTasksView: view } = await import('@/lib/my-tasks-preferences')
  return {
    useMyTasksPreferences: () => {
      const saved = { ...defaults, ...prefs.current } as MyTasksPreferences
      return {
        filters: {
          priority: saved.filterPriority, assignee: [], dueDate: saved.filterDueDate,
          completion: saved.filterCompletion, sortBy: saved.sortBy, manualSortOrder: [],
        },
        view: view(saved),
        setView: () => {},
        setters: {},
        isFiltered: false,
        hasActiveFilters: false,
        clearAllFilters: () => {},
      }
    },
  }
})

const root = process.cwd()
glue.initSync({ module: readFileSync(join(root, 'packages/astrid-rules/web/astrid_rules_wasm_bg.wasm')) })

interface Case {
  name: string
  request: { kind: string; now: string; currentUserId: string; myTasks: MyTasksPreferences; tasks: Task[] }
  answer: { ok: boolean; value: { ids: string[] } | null }
}
const { cases } = JSON.parse(
  readFileSync(join(root, 'packages/astrid-rules/fixtures/my-tasks-include-assigned.json'), 'utf8'),
) as { cases: Case[] }
const rows = cases.filter(c => c.request.kind === 'rows')

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(rows[0].request.now))
})
afterEach(() => {
  setProjectViewCore(null)
  prefs.current = {}
  vi.useRealTimers()
})

const shownBy = (result: { current: ReturnType<typeof useFilterState> }, { request }: Case) =>
  result.current.applyFiltersToTasks(request.tasks, request.currentUserId, [], false).map(task => task.id).sort()
const open = () => renderHook(() => useFilterState({ selectedListId: 'my-tasks', currentUserId: 'me' }))

describe('ADEV-1741: "Assigned to me by others" is astrid-core\'s', () => {
  it.each(cases.map(c => [c.name, c] as const))('the browser build answers %s', (_name, c) => {
    expect(JSON.parse(glue.runJson(JSON.stringify(c.request)))).toEqual(c.answer)
  })

  it.each(rows.map(c => [c.name, c] as const))('My Tasks shows what core says: %s', (_name, c) => {
    setProjectViewCore(glue.runJson)
    prefs.current = { ...c.request.myTasks }
    expect(shownBy(open().result, c)).toEqual([...c.answer.value!.ids].sort())
  })

  it('follows the date filter alone until core has loaded, then shows the rest', () => {
    const recent = rows.find(c => c.name === 'rows/recent-adds-what-others-gave-me-in-the-last-day')!
    prefs.current = { ...recent.request.myTasks }
    const { result } = open()
    expect(shownBy(result, recent)).toEqual(['due-today'])
    act(() => setProjectViewCore(glue.runJson))
    expect(shownBy(result, recent)).toContain('handed-back-now')
  })

  it('core orders the tasks it adds too, rather than naming fewer than are shown', () => {
    const all = rows.find(c => c.name === 'rows/all-adds-it-whenever-it-was')!
    const { tasks, myTasks, now } = all.request
    const expected = all.answer.value!.ids
    const view = savedViewFor({
      selectedListId: 'my-tasks',
      currentList: undefined,
      filters: { search: '', completed: 'default', priority: [], assignee: [], dueDate: myTasks.filterDueDate!, sortBy: 'when' },
      savedCompletion: 'default',
      savedSortBy: 'auto',
      includeAssigned: myTasks.includeAssigned,
    })!
    const candidates = tasks.filter(task => expected.includes(task.id))
    expect(coreOrderedIds({ runJson: glue.runJson, view, candidates, currentUserId: 'me', now: new Date(now) })).toEqual(expected)
  })
})

describe('ADEV-1741: the page knows who assigned a task', () => {
  const agent = { id: 'ai-agent-claude', name: 'Claude Agent', image: null, isAIAgent: true }

  it.each([
    ['a full sync', {}],
    ['a catch-up', { task: { entity: 'task' as const, cursor: '2026-11-12T11:00:00.000Z', lastSync: Date.parse('2026-11-12T11:00:00.000Z') } }],
  ])('%s asks for it', async (_name, cursors) => {
    const asked: string[] = []
    const fetchImpl = vi.fn(async (url: string) => {
      asked.push(url)
      return new Response(JSON.stringify({ tasks: [], lists: [], nextCursor: null }))
    })
    await fetchSyncPayload({ fetchImpl: fetchImpl as never, cursors })
    const url = new URL(asked.find(address => address.startsWith('/api/v1/tasks'))!, 'http://t')
    expect(url.searchParams.get('include')).toBe('assignedBy')
    expect(url.searchParams.has('updatedSince')).toBe('task' in cursors)
  })

  it('a live hand-back names the agent, and a later short event does not lose it', () => {
    const mine = { ...rows[0].request.tasks[1], assignedBy: null, assignedAt: null } as Task
    const [handed] = applyUpdateEvent([mine], { v1Task: { id: mine.id, assignedBy: agent, assignedAt: '2026-11-12T11:59:00.000Z' } })
    expect(handed).toMatchObject({ assignedBy: agent, assignedAt: '2026-11-12T11:59:00.000Z' })
    expect(applyUpdateEvent([handed], { task: { id: mine.id, title: 'Renamed' } })[0]).toMatchObject({ title: 'Renamed', assignedBy: agent })
  })
})
