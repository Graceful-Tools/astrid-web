/**
 * @vitest-environment jsdom
 *
 * ADEV-1337: someone else's public list drew the status control on every row, which a non-member
 * can't use, instead of Copy. The list inside a task's own data carries no `privacy`, so the row
 * needs the open list; who may only copy is astrid-core's `copyOnly`, asked of the vendored build.
 */
import React from 'react'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render } from '@testing-library/react'
import { TaskRow, type TaskRowProps } from '@/components/TaskManager/MainContent/TaskRow'
import { BoardCard } from '@/components/board-card'
import * as composer from '@/lib/core-rules/composer-adapter'
import { resetBrowserCoreRulesForTests } from '@/lib/core-rules/browser'
import { loadCoreRulesFrom } from '@/lib/core-rules/wasm'
import type { Task, TaskList } from '@/types/task'

vi.mock('@/components/TaskManager/lazy-panels', () => ({
  LazyTaskOptionsSheet: () => null,
  preloadTaskDetail: () => undefined,
}))

const core = loadCoreRulesFrom(join(process.cwd(), 'packages', 'astrid-rules'))

// As GET /api/v1/tasks sends it: the task's own copy of the list says nothing about privacy.
const task = {
  id: 't1',
  title: 'Bake bread',
  completed: false,
  priority: 0,
  creatorId: 'owner',
  assigneeId: null,
  repeating: 'never',
  lists: [{ id: 'pub', name: 'Recipes', ownerId: 'owner', listMembers: [{ userId: 'friend', role: 'member' }] }],
} as unknown as Task

const publicList = {
  id: 'pub',
  name: 'Recipes',
  ownerId: 'owner',
  privacy: 'PUBLIC',
  publicListType: 'copy_only',
  listMembers: [{ userId: 'friend', role: 'member' }],
} as unknown as TaskList

function drawRow(userId: string, openList: TaskList | undefined, over: Partial<Task> = {}) {
  const handleCopyTask = vi.fn()
  const { container } = render(
    <TaskRow
      {...({
        task: { ...task, ...over },
        openList,
        currentListId: 'pub',
        controller: { selectedTaskId: '', effectiveSession: { user: { id: userId } }, handleCopyTask, handleTaskClick: vi.fn() },
        dragCapability: { touchDrag: false, html5Drag: false },
        registerTaskRow: () => () => undefined,
        taskMeasurementsRef: { current: new Map() },
      } as unknown as TaskRowProps)}
    />,
  )
  return { container, handleCopyTask }
}

const copyMark = (container: HTMLElement) => container.querySelector('.lucide-copy')
const statusMark = (container: HTMLElement) => container.querySelector('[role="button"], [role="checkbox"]')

beforeEach(() =>
  resetBrowserCoreRulesForTests({ runJson: core.runJson, answers: () => true }, { composer }),
)
afterEach(() => resetBrowserCoreRulesForTests())

describe('ADEV-1337 a public list row', () => {
  it('offers a non-member Copy and no status control, and Copy copies', () => {
    const { container, handleCopyTask } = drawRow('stranger', publicList)
    expect(copyMark(container)).not.toBeNull()
    expect(statusMark(container)).toBeNull()

    fireEvent.click(copyMark(container)!)
    expect(handleCopyTask).toHaveBeenCalledWith('t1')
  })

  it.each(['owner', 'friend'])('keeps the status control for the %s, who can complete it', userId => {
    const { container } = drawRow(userId, publicList)
    expect(copyMark(container)).toBeNull()
    expect(statusMark(container)).not.toBeNull()
  })

  it('on a collaborative list offers Copy only on tasks someone else wrote', () => {
    const collaborative = { ...publicList, publicListType: 'collaborative' } as TaskList
    expect(copyMark(drawRow('stranger', collaborative).container)).not.toBeNull()
    expect(copyMark(drawRow('stranger', collaborative, { creatorId: 'stranger' }).container)).toBeNull()
  })

  it('never offers Copy on a private list', () => {
    const { container } = drawRow('stranger', { ...publicList, privacy: 'PRIVATE' } as TaskList)
    expect(copyMark(container)).toBeNull()
  })

  it.each([
    ['stranger', true],
    ['owner', false],
  ])('a board card answers the same for the %s', (userId, copies) => {
    const { container } = render(
      <BoardCard task={task} lists={[publicList]} currentUserId={userId} currentListId="pub" isSelected={false} isDone={false} onActivate={vi.fn()} onToggleComplete={vi.fn()} />,
    )
    expect(Boolean(copyMark(container))).toBe(copies)
  })
})
