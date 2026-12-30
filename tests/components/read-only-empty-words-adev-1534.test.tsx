/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-1534: an empty list or project asked everybody to add a task, the people who may not add one
 * included. Whether it asks is now the answer the add box gives (astrid-core's `composer` rule), so
 * each case draws both and holds them to each other.
 *
 * Asked of the real astrid-core build vendored in packages/astrid-rules, not a stand-in.
 */
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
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
// The tasks have been read, and there are none.
vi.mock('@/hooks/use-first-load', () => ({
  useSurfaceState: ({ hasTasks, filtered }: { hasTasks: boolean; filtered?: boolean }) =>
    ({ state: hasTasks ? 'ready' : filtered ? 'filtered' : 'empty', retry: () => {} }),
}))

import { ListEmptyState } from '@/components/TaskManager/MainContent/ListEmptyState'
import { ProjectBoard } from '@/components/projects/ProjectBoard'
import { TaskComposer } from '@/components/TaskComposer'
import { resetBrowserCoreRulesForTests } from '@/lib/core-rules/browser'
import * as composer from '@/lib/core-rules/composer-adapter'
import { loadCoreRulesFrom } from '@/lib/core-rules/wasm'
import { setEmptyStateCore } from '@/lib/empty-state-rule'
import { setProjectViewCore } from '@/lib/project-view'
import { buildTaskList, buildUser } from '../fixtures/domain'
import { installTestListPermissionsCore } from '../helpers/list-permissions-core'

const core = loadCoreRulesFrom(path.join(process.cwd(), 'packages', 'astrid-rules'))
const me = buildUser({ id: 'me' })
const owner = buildUser({ id: 'owner' })

const READ_ONLY = 'No tasks here yet! When someone adds one, it will show up here.'
const SHARED = 'Start collaborating! Add a task to get this shared list going.'
const PROJECT = 'Nothing in this project yet! Add a task to get it going.'

const seat = (role: 'viewer' | 'member') => [{ userId: 'me', role, user: me }] as never
const theirs = (over: Partial<TaskList> = {}) => buildTaskList({
  id: 'ours', name: 'Ours', owner, ownerId: 'owner', privacy: 'PRIVATE', projectId: 'p1', listType: 'regular', listMembers: [], ...over,
})
const project = (over: object = {}) => ({ id: 'p1', name: 'Astrid', customStates: [], lists: [], ownerId: 'owner', members: [], ...over })

const words = () => screen.getByTestId('empty-state').querySelector('.empty-state-message')?.textContent?.trim()
const box = () => screen.queryByPlaceholderText(/^Add (a )?task/i)

/** The add box and the empty state, as the list view mounts them. `openList` is one that is not the viewer's own. */
function drawList(selectedListId: string, lists: TaskList[], openList?: TaskList) {
  render(
    <>
      <TaskComposer
        context={{ surface: 'list', listId: selectedListId }} layoutType="3-column" lists={lists} listMetadata={openList}
        currentUser={me} onCreateTask={vi.fn()}
      />
      <ListEmptyState selectedListId={selectedListId} lists={lists} openList={openList} currentUserId="me" />
    </>,
  )
}

async function drawProject(lists: TaskList[]) {
  api.apiGet.mockResolvedValue({ ok: true, json: async () => ({ listIds: lists.map(list => list.id), view: { viewMode: 'list' } }) } as Response)
  render(<ProjectBoard projectId="p1" projectName="Astrid" lists={lists} allTasks={[]} currentUser={me} onUpdateTask={vi.fn()} onCreateTask={vi.fn()} />)
  await screen.findByTestId('project-list-empty')
}

beforeEach(() => {
  projects.list = [project()]
  resetBrowserCoreRulesForTests(
    { runJson: core.runJson, answers: kind => ['composer', 'quickAddDefaults', 'copyOnly'].includes(kind) },
    { composer },
  )
  installTestListPermissionsCore()
  setProjectViewCore(core.runJson)
  setEmptyStateCore(core.runJson)
})
afterEach(() => {
  setEmptyStateCore(null)
  setProjectViewCore(null)
  resetBrowserCoreRulesForTests()
  installTestListPermissionsCore()
})

describe('ADEV-1534: an empty list', () => {
  it('does not ask a read-only seat to add a task', () => {
    drawList('ours', [theirs({ listMembers: seat('viewer') })])
    expect(words()).toBe(READ_ONLY)
    expect(box()).toBeNull()
  })

  it('still asks a member', () => {
    drawList('ours', [theirs({ listMembers: seat('member') })])
    expect(words()).toBe(SHARED)
    expect(box()).not.toBeNull()
  })

  it("does not ask somebody reading another person's public list", () => {
    drawList('ours', [], theirs({ privacy: 'PUBLIC', publicListType: 'copy_only', projectId: null }))
    expect(words()).toBe(READ_ONLY)
    expect(box()).toBeNull()
  })

  it('still asks on a public list anybody may add to', () => {
    drawList('ours', [], theirs({ privacy: 'PUBLIC', publicListType: 'collaborative', projectId: null }))
    expect(words()).not.toBe(READ_ONLY)
    expect(box()).not.toBeNull()
  })

  it('still asks a project member with no seat on the list, who may add (ADEV-1526)', () => {
    projects.list = [project({ members: [{ userId: 'me', role: 'member' }] })]
    drawList('ours', [theirs()])
    expect(words()).not.toBe(READ_ONLY)
    expect(box()).not.toBeNull()
  })

  it.each(['my-tasks', 'today', 'assigned', 'not-in-list', 'public'])('%s keeps its own words: the add box shows there', id => {
    drawList(id, [theirs({ listMembers: seat('viewer') })])
    expect(words()).not.toBe(READ_ONLY)
    expect(box()).not.toBeNull()
  })

  it('says the same before core has loaded', () => {
    setEmptyStateCore(null)
    drawList('ours', [theirs({ listMembers: seat('viewer') })])
    expect(words()).toBe(READ_ONLY)
  })
})

describe('ADEV-1534: an empty project', () => {
  const second = (role: 'viewer' | 'member') => theirs({ id: 'more', name: 'More', listMembers: seat(role) })

  it.each([
    ['its one list', () => [theirs({ listMembers: seat('viewer') })]],
    ['every one of its lists', () => [theirs({ listMembers: seat('viewer') }), second('viewer')]],
  ])('does not ask somebody who may only read %s', async (_name, lists) => {
    await drawProject(lists())
    expect(words()).toBe(READ_ONLY)
    expect(box()).toBeNull()
  })

  it.each([
    ['a member of its one list', () => [theirs({ listMembers: seat('member') })]],
    ['somebody who may add to one of its lists and only read another', () => [theirs({ listMembers: seat('viewer') }), second('member')]],
  ])('still asks %s', async (_name, lists) => {
    await drawProject(lists())
    expect(words()).toBe(PROJECT)
    expect(box()).not.toBeNull()
  })
})
