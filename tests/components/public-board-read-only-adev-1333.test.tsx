/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-1333: someone else's public board was blank. The board looked for its project only in the
 * viewer's own lists, which never hold a list they have no role on, and drew nothing.
 */
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { resetBrowserCoreRulesForTests } from '@/lib/core-rules/browser'
import * as composer from '@/lib/core-rules/composer-adapter'
import { loadCoreRulesFrom } from '@/lib/core-rules/wasm'
import { installTestListPermissionsCore } from '../helpers/list-permissions-core'
import { buildTask,buildTaskList, buildUser } from '../fixtures/domain'
import { setFirstLoad } from '@/hooks/use-first-load'
import { ProjectStatusBoard } from '@/components/project-status-board'
import type { Task, TaskList } from '@/types/task'

const me = buildUser({ id: 'me' })
const owner = buildUser({ id: 'owner' })

const onCopyTask = vi.fn(async () => {})

const publicList =(overrides: Partial<TaskList> = {}) => buildTaskList({
  id: 'pub', name: 'Open board', privacy: 'PUBLIC', publicListType: 'copy_only',
  owner, projectId: 'project-1', listType: 'regular', listMembers: [], ...overrides,
})

const card = (list: TaskList, overrides: Partial<Task> = {}) =>
  buildTask({ id: 't1', title: 'Public card', creator: owner, lists: [list], ...overrides })

function draw(list: TaskList, task: Task, lists: TaskList[] = []) {
  const onUpdateTask = vi.fn()
  const onOpenTask = vi.fn()
  render(
    <ProjectStatusBoard
      allTasks={[task]} lists={lists} openList={list} selectedListId="pub" currentUser={me}
      onUpdateTask={onUpdateTask} onOpenTask={onOpenTask} onCopyTask={onCopyTask} onCreateTask={async () => null}
    />,
  )
  return { onUpdateTask, onOpenTask }
}

const drop = (taskId: string) =>
  fireEvent.drop(screen.getByTestId('status-column-ready'), { dataTransfer: { getData: () => taskId } })

// Who may add is the core's `composer` rule, asked through the vendored build as the browser asks it.
const core = loadCoreRulesFrom(path.join(process.cwd(), 'packages', 'astrid-rules'))

describe("someone else's public board (ADEV-1333)", () => {
  // The reset also removes the permission rule, and without one every check is a refusal: put it
  // back, or "read-only" would pass for that reason alone.
  const reset = (...args: Parameters<typeof resetBrowserCoreRulesForTests>) => {
    resetBrowserCoreRulesForTests(...args)
    installTestListPermissionsCore()
  }
  beforeEach(() => reset({ runJson: core.runJson, answers: kind => ['composer', 'quickAddDefaults', 'copyOnly'].includes(kind) }, { composer }))
  afterEach(() => reset())

  it('draws its columns and cards, and a card opens', () => {
    const list = publicList()
    const { onOpenTask } = draw(list, card(list))
    expect(screen.getByTestId('status-column-inbox')).toHaveTextContent('Public card')
    fireEvent.click(screen.getByTestId('status-card-t1'))
    expect(onOpenTask).toHaveBeenCalledWith('t1', expect.anything(), expect.anything())
  })

  it('a copy-only board is read-only: no add bars, and a card neither drags nor drops', () => {
    const list = publicList()
    const { onUpdateTask } = draw(list, card(list))
    expect(screen.queryAllByRole('textbox')).toHaveLength(0)
    expect(screen.getByTestId('status-card-t1')).toHaveAttribute('draggable', 'false')
    drop('t1')
    expect(onUpdateTask).not.toHaveBeenCalled()
  })

  it('a read-only card offers Copy, not the status and complete controls', () => {
    const list = publicList()
    // As the API sends it: a task's own copy of its list does not say the list is public.
    const { privacy: _privacy, publicListType: _type, ...bare } = list
    draw(list, card(list, { lists: [bare as TaskList] }))
    const buttons = within(screen.getByTestId('status-card-t1')).getAllByRole('button')
    expect(buttons).toHaveLength(1)
    fireEvent.click(buttons[0])
    expect(onCopyTask).toHaveBeenCalledWith('t1')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('a collaborative board takes new cards,and only your own cards move', () => {
    const list = publicList({ publicListType: 'collaborative' })
    const { onUpdateTask } = draw(list, card(list, { creator: me }))
    expect(screen.queryAllByRole('textbox').length).toBeGreaterThan(0)
    expect(screen.getByTestId('status-card-t1')).toHaveAttribute('draggable', 'true')
    drop('t1')
    expect(onUpdateTask).toHaveBeenCalledWith(expect.objectContaining({ id: 't1', statusRole: 'ready' }))
  })

  it("someone else's card on a collaborative board stays put", () => {
    const list = publicList({ publicListType: 'collaborative' })
    const { onUpdateTask } = draw(list, card(list))
    expect(screen.getByTestId('status-card-t1')).toHaveAttribute('draggable', 'false')
    drop('t1')
    expect(onUpdateTask).not.toHaveBeenCalled()
  })

  it("says the tasks could not be loaded when this list's own read failed, though the account loaded (ADEV-1332)", () => {
    const list = publicList()
    const retry = vi.fn()
    setFirstLoad('ready', retry)
    setFirstLoad('failed', retry, 'pub')
    render(
      <ProjectStatusBoard
        allTasks={[]} lists={[]} openList={list} selectedListId="pub" currentUser={me}
        onUpdateTask={vi.fn()} onCreateTask={async () => null}
      />,
    )
    expect(screen.getByText("I couldn't load your tasks. Check your connection and try again.")).toBeInTheDocument()
    expect(screen.queryByTestId('status-column-ready')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(retry).toHaveBeenCalledTimes(1)
  })

  it('a board in your own lists keeps its cards movable: a project member is not on the list itself', () => {
    const list = publicList()
    const { onUpdateTask } = draw(list, card(list), [list])
    expect(screen.getByTestId('status-card-t1')).toHaveAttribute('draggable', 'true')
    drop('t1')
    expect(onUpdateTask).toHaveBeenCalledTimes(1)
  })
})
