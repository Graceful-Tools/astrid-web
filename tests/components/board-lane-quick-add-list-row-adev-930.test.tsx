/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-930 (Jon, 2026-12-18): the board's quick add offers the List row too. A lane starts on its
 * own list; a pick files the task in the picked list and does not move any other composer's pick.
 */

import { describe, it, expect, vi } from 'vitest'
import { render, act } from '@testing-library/react'
import { BoardColumnQuickAdd } from '@/components/board-column-quick-add'
import type { TaskList } from '@/types/task'

type InputProps = {
  selectedListId: string
  listPicker?: { choices: TaskList[]; onPick: (id: string) => void }
  onCreateTask: (title: string, options?: object) => Promise<string | null>
}
const seen: InputProps[] = []

vi.mock('@/components/add-task-input', () => ({
  AddTaskInput: (props: InputProps) => {
    seen.push(props)
    return null
  },
}))

const web = { id: 'web', name: 'Web', color: '#ef4444' } as TaskList
const ios = { id: 'ios', name: 'iOS', color: '#3b82f6' } as TaskList
const column = { id: 'ready', kind: 'status', role: 'ready' } as never

describe('ADEV-930: a lane column offers the List row', () => {
  it('starts on the lane list, and a pick files the task in the picked list', () => {
    seen.length = 0
    const onCreateTask = vi.fn().mockResolvedValue('t1')
    const sharedPick = vi.fn()
    render(
      <BoardColumnQuickAdd
        listId="web"
        lists={[web, ios]}
        column={column}
        onCreateTask={onCreateTask}
        listPicker={{ choices: [web, ios], onPick: sharedPick }}
        pickInColumn
      />,
    )
    expect(seen.at(-1)!.selectedListId).toBe('web')
    act(() => seen.at(-1)!.listPicker!.onPick('ios'))
    expect(seen.at(-1)!.selectedListId).toBe('ios')
    expect(sharedPick).not.toHaveBeenCalled()
  })
})
