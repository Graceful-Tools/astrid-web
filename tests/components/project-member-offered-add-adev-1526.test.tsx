/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-1526: a project's owner and members may add tasks to its lists without being on those lists
 * by name. The server took the task (ADEV-1508) while the app offered no box to type it in.
 *
 * Asked of the real astrid-core build vendored in packages/astrid-rules, not a stand-in.
 */
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { TaskList } from '@/types/task'

const projects = vi.hoisted(() => ({ list: [] as unknown[] }))
vi.mock('@/lib/client-projects', () => ({
  loadProjectsOnce: vi.fn(async () => projects.list),
  peekLoadedProjects: vi.fn(() => projects.list),
  subscribeLoadedProjects: vi.fn(() => () => {}),
  __clearLoadedProjectsCache: vi.fn(),
}))
const api = vi.hoisted(() => ({ apiGet: vi.fn(), apiPut: vi.fn() }))
vi.mock('@/lib/api', () => api)

import { ProjectBoard } from '@/components/projects/ProjectBoard'
import { ProjectStatusBoard } from '@/components/project-status-board'
import { TaskComposer } from '@/components/TaskComposer'
import { resetBrowserCoreRulesForTests } from '@/lib/core-rules/browser'
import * as composer from '@/lib/core-rules/composer-adapter'
import { loadCoreRulesFrom } from '@/lib/core-rules/wasm'
import { setProjectViewCore } from '@/lib/project-view'
import { buildTask, buildTaskList, buildUser } from '../fixtures/domain'
import { installTestListPermissionsCore } from '../helpers/list-permissions-core'

const core = loadCoreRulesFrom(path.join(process.cwd(), 'packages', 'astrid-rules'))
const me = buildUser({ id: 'me' })
const owner = buildUser({ id: 'owner' })

/** A list of the project, with nobody on it by name but its owner. */
const inProject = (over: Partial<TaskList> = {}) =>
  buildTaskList({ id: 'ours', name: 'Ours', owner, privacy: 'PRIVATE', projectId: 'p1', listType: 'regular', listMembers: [], ...over })

const project = (over: object = {}) => ({ id: 'p1', name: 'Astrid', customStates: [], lists: [], ownerId: 'owner', members: [], ...over })

const onCreateTask = vi.fn(async () => 'new-id')

type Draw = (list: TaskList) => Promise<void>

async function drawProject(list: TaskList, viewMode: 'list' | 'board') {
  api.apiGet.mockResolvedValue({ ok: true, json: async () => ({ listIds: [list.id], view: { viewMode } }) } as Response)
  render(
    <ProjectBoard
      projectId="p1" projectName="Astrid" lists={[list]} allTasks={[buildTask({ id: 't1', title: 'Theirs', creator: owner, lists: [list] })]}
      currentUser={me} onUpdateTask={vi.fn()} onCreateTask={onCreateTask}
    />,
  )
  await screen.findByTestId(viewMode === 'list' ? 'project-list-view' : 'project-board-row-ours')
}

const SURFACES: Array<[string, Draw]> = [
  ['a list', async list => {
    render(<TaskComposer context={{ surface: 'list', listId: list.id }} layoutType="3-column" lists={[list]} currentUser={me} onCreateTask={onCreateTask} />)
  }],
  ["a list's board", async list => {
    render(
      <ProjectStatusBoard
        allTasks={[buildTask({ id: 't1', title: 'Theirs', creator: owner, lists: [list] })]} lists={[list]} selectedListId={list.id}
        currentUser={me} onUpdateTask={vi.fn()} onCreateTask={onCreateTask}
      />,
    )
    await screen.findByTestId('status-column-ready')
  }],
  ["the project's list", list => drawProject(list, 'list')],
  ["the project's board", list => drawProject(list, 'board')],
]

const boxes = () => screen.queryAllByPlaceholderText(/^Add (a )?task/i)

beforeEach(() => {
  onCreateTask.mockClear()
  resetBrowserCoreRulesForTests(
    { runJson: core.runJson, answers: kind => ['composer', 'quickAddDefaults', 'copyOnly'].includes(kind) },
    { composer },
  )
  installTestListPermissionsCore()
  setProjectViewCore(core.runJson)
})
afterEach(() => {
  setProjectViewCore(null)
  resetBrowserCoreRulesForTests()
  installTestListPermissionsCore()
})

describe.each(SURFACES)('ADEV-1526: adding a task on %s', (_name, draw) => {
  it.each([
    ['a project member', { members: [{ userId: 'me', role: 'member' }] }],
    ["the project's owner", { ownerId: 'me' }],
  ])('%s with no seat on the list sees the box and adds a task', async (_who, role) => {
    projects.list = [project(role)]
    await draw(inProject())
    await waitFor(() => expect(boxes().length).toBeGreaterThan(0))
    fireEvent.change(boxes()[0], { target: { value: 'Ship it' } })
    fireEvent.keyDown(boxes()[0], { key: 'Enter' })
    await waitFor(() => expect(onCreateTask).toHaveBeenCalledWith('Ship it', expect.anything()))
  })

  it.each([
    ['a read-only seat and no role in the project', [project()]],
    ['a read-only seat, before the projects have loaded', []],
    ['a read-only seat, and a role in another project', [project(), project({ id: 'p2', members: [{ userId: 'me', role: 'member' }] })]],
  ])('%s sees no box', async (_who, loaded) => {
    projects.list = loaded
    await draw(inProject({ listMembers: [{ userId: 'me', role: 'viewer' }] as never }))
    expect(boxes()).toHaveLength(0)
  })
})
