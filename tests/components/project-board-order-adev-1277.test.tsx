/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-1277 — a project board's lists keep their places whatever order they arrive in. The server's
 * query had no order, so the board opened with a different list on top from one visit to the next,
 * and the browser spec that expected the first list on top failed about one run in four.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { TaskList } from '@/types/task'

const projects = vi.hoisted(() => [{ id: 'p1', name: 'Astrid', customStates: [], lists: [] }])
vi.mock('@/lib/client-projects', () => ({
  loadProjectsOnce: vi.fn(async () => projects),
  peekLoadedProjects: vi.fn(() => projects),
  subscribeLoadedProjects: vi.fn(() => () => {}),
  __clearLoadedProjectsCache: vi.fn(),
}))
const api = vi.hoisted(() => ({ apiGet: vi.fn(), apiPut: vi.fn() }))
vi.mock('@/lib/api', () => api)

import { ProjectBoard } from '@/components/projects/ProjectBoard'
import { defaultBoardRowListIds, resolveBoardRows } from '@/lib/project-board-rows'
import { askNewTask, askProjectView, NO_SAVED_VIEW, setProjectViewCore } from '@/lib/project-view'

const list = (id: string, createdAt: Date | string) => ({
  id, name: id, color: '#000', ownerId: 'u1', privacy: 'PRIVATE', listType: 'regular',
  projectId: 'p1', createdAt, updatedAt: new Date(),
}) as unknown as TaskList

// The older list has the later id, so id order and age disagree. One date is a string, as the API sends it.
const older = list('zeta', '2026-01-01T00:00:00.000Z')
const newer = list('alpha', new Date('2026-02-01T00:00:00.000Z'))

const board = (lists: TaskList[]) => (
  <ProjectBoard
    projectId="p1"
    projectName="Astrid"
    lists={lists}
    allTasks={[]}
    currentUser={{ id: 'u1' } as never}
    onUpdateTask={vi.fn()}
    onCreateTask={vi.fn(async () => null)}
  />
)
const HEADER = 'project-board-row-header-'
const drawn = () => screen.getAllByTestId(/^project-board-row-header-/).map(el => el.dataset.testid!.replace(HEADER, ''))

beforeEach(() => {
  api.apiGet.mockResolvedValue({ ok: true, json: async () => ({ listIds: null }) } as Response)
})
afterEach(() => setProjectViewCore(null))

describe('ADEV-1277: the lists of a project have one order', () => {
  it('the board does not reorder its lists when they arrive again in another order', async () => {
    const { rerender } = render(board([newer, older]))
    await screen.findByTestId(`${HEADER}zeta`)
    const before = drawn()
    rerender(board([older, newer]))
    expect(drawn()).toEqual(before)
    expect(before).toEqual(['zeta', 'alpha'])
  })

  it('oldest first, then by id, whatever order they arrive in', () => {
    const twin = list('beta', '2026-02-01T00:00:00.000Z')
    for (const lists of [[newer, older, twin], [twin, newer, older], [older, twin, newer]]) {
      expect(defaultBoardRowListIds('p1', lists)).toEqual(['zeta', 'alpha', 'beta'])
    }
  })

  it('a saved order is still the person\'s own', () => {
    expect(resolveBoardRows(['alpha', 'zeta'], 'p1', [older, newer]).map(row => row.id)).toEqual(['alpha', 'zeta'])
  })

  it('core is asked with the order the board draws, and with a saved one untouched', () => {
    const asked: Array<{ savedListIds: string[] }> = []
    setProjectViewCore(request => {
      asked.push(JSON.parse(request))
      return JSON.stringify({ ok: true, value: {} })
    })
    const lists = [newer, older]
    const view = { projectId: 'p1', tasks: [], saved: NO_SAVED_VIEW, customStates: null, wide: true, lists }
    askProjectView({ ...view, savedListIds: null })
    askNewTask({ projectId: 'p1', lists, savedListIds: null })
    askProjectView({ ...view, savedListIds: ['alpha'] })
    askNewTask({ projectId: 'p1', lists, savedListIds: [] })
    expect(asked.map(request => request.savedListIds)).toEqual([['zeta', 'alpha'], ['zeta', 'alpha'], ['alpha'], []])
  })
})
