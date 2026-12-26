/**
 * ADEV-1279 — a project's lists are in astrid-core's order (ADEV-1278): oldest first, then by id,
 * a list with no readable creation time last. packages/astrid-rules/fixtures/board-rows.json is
 * generated in astrid-core and vendored at the pinned revision.
 *
 * Web still orders the rows itself while the browser door loads (lib/project-board-rows.ts), so
 * every `boardRows` case is replayed through both: were they to differ, the lists would move when
 * core's answer replaces web's. The project view then asks core with nothing saved, and core alone
 * decides the order.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadCoreRulesFrom } from '@/lib/core-rules/wasm'
import { defaultBoardRowListIds, resolveBoardRows } from '@/lib/project-board-rows'
import { askNewTask, askProjectView, NO_SAVED_VIEW, PROJECT_LIST_SORT, setProjectViewCore } from '@/lib/project-view'
import type { TaskList } from '@/types/task'

const PACKAGE_DIR = path.join(process.cwd(), 'packages', 'astrid-rules')
const core = loadCoreRulesFrom(PACKAGE_DIR)

interface Case {
  name: string
  request: { kind: string; projectId: string; savedListIds?: string[] | null; lists: TaskList[] }
  answer: { ok: boolean; value: { rowListIds: string[] } }
}
const fixture = JSON.parse(readFileSync(path.join(PACKAGE_DIR, 'fixtures', 'board-rows.json'), 'utf8')) as { cases: Case[] }
const rowCases = fixture.cases.filter(c => c.request.kind === 'boardRows')
const defaultOrder = rowCases.filter(c => c.name.startsWith('rows/default-order-'))

const ask = (request: unknown) => JSON.parse(core.runJson(JSON.stringify(request)))

describe('ADEV-1279 the lists a project shows (board-rows.json)', () => {
  it('reads the default-order cases, so it cannot pass by matching nothing', () => {
    expect(defaultOrder).toHaveLength(3)
    expect(rowCases.map(c => c.name)).toContain('rows/a-saved-order-ignores-the-lists-ages')
  })

  for (const c of fixture.cases) {
    it(`core: ${c.name}`, () => {
      expect(ask(c.request)).toEqual(c.answer)
    })
  }

  for (const c of rowCases) {
    it(`web: ${c.name}`, () => {
      const rows = resolveBoardRows(c.request.savedListIds ?? null, c.request.projectId, c.request.lists)
      expect(rows.map(row => row.id)).toEqual(c.answer.value.rowListIds)
    })
  }

  it('a creation time of null is unreadable too, not the oldest', () => {
    const lists = [
      { id: 'none', projectId: 'p1', createdAt: null },
      { id: 'made', projectId: 'p1', createdAt: new Date(1000).toISOString() },
    ] as unknown as TaskList[]
    expect(ask({ kind: 'boardRows', projectId: 'p1', lists }).value.rowListIds).toEqual(['made', 'none'])
    expect(defaultBoardRowListIds('p1', lists)).toEqual(['made', 'none'])
  })
})

describe('ADEV-1279 the project view leaves the order to core', () => {
  let asked: Array<{ savedListIds: string[] | null }>
  beforeEach(() => {
    asked = []
    setProjectViewCore(request => {
      asked.push(JSON.parse(request))
      return core.runJson(request)
    })
  })
  afterEach(() => setProjectViewCore(null))

  for (const c of defaultOrder) {
    it(c.name, () => {
      const { projectId, lists } = c.request
      const view = askProjectView({
        projectId, lists, savedListIds: null, tasks: [], customStates: null, wide: true,
        saved: { ...NO_SAVED_VIEW, viewMode: 'list', sortBy: PROJECT_LIST_SORT },
      })
      expect(view?.groups.map(group => group.listId)).toEqual(c.answer.value.rowListIds)
      expect(askNewTask({ projectId, lists, savedListIds: null })?.choices).toEqual(c.answer.value.rowListIds)
      expect(asked.map(request => request.savedListIds)).toEqual([null, null])
    })
  }
})
