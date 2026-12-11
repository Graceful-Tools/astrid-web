/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-835: a drag that crosses a row from its lower edge to its upper edge drops ABOVE it,
 * however fast the pointer moved.
 *
 * Entering a row from below reports "below" first (its lower 35%), then "above" once the pointer
 * reaches its upper 35%. The hover handler used to ignore a same-row flip within 40 ms of the last
 * update, so a quick drag to the top edge of the target, released at once, kept "below" and saved
 * the task one row lower than where it was dropped. Taller rows (ADEV-835's row padding) moved the
 * crossing into that window and e2e/list-drag-and-subtasks.spec.ts went red. The 35%-65% dead band
 * already stops a row flickering between the two; the timer only lost the last position.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'
import { useTaskDragDrop } from '@/hooks/task-manager/useTaskDragDrop'
import type { Task, TaskList } from '@/types/task'

const apiPost = vi.fn()
vi.mock('@/lib/api', () => ({ apiPost: (...args: unknown[]) => apiPost(...args), apiPut: vi.fn() }))
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }))

const inList = [{ id: 'L', name: 'L' }]
// The list draws C, B, A (newest first), as in the e2e spec.
const tasks = [
  { id: 'A', title: 'A', createdAt: '2026-01-01T00:00:01Z', lists: inList },
  { id: 'B', title: 'B', createdAt: '2026-01-01T00:00:02Z', lists: inList },
  { id: 'C', title: 'C', createdAt: '2026-01-01T00:00:03Z', lists: inList },
] as unknown as Task[]
const list = { id: 'L', name: 'L', isVirtual: false, manualSortOrder: null } as unknown as TaskList

describe('ADEV-835: a quick below-to-above flip on one row drops above it', () => {
  let clock = 1000
  beforeEach(() => {
    vi.clearAllMocks()
    apiPost.mockResolvedValue({ ok: true, json: async () => ({ id: 'L' }) })
    clock = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('keeps the last position the pointer reported, even 10 ms after the previous one', async () => {
    const { result } = renderHook(() =>
      useTaskDragDrop({
        tasks,
        lists: [list],
        selectedListId: 'L',
        currentUserId: 'u1',
        manualSortActive: true,
        myTasksManualSortOrder: undefined,
        setMyTasksManualSortOrder: vi.fn(),
        setTasks: vi.fn(),
        setLists: vi.fn(),
        setSelectedTaskId: vi.fn(),
        newTaskOperations: { current: null } as never,
      }),
    )

    // Pick up A (last), move up through C: its lower edge first, its upper edge 10 ms later.
    act(() => result.current.handleTaskDragStart('A'))
    act(() => result.current.handleTaskDragHover('C', 'below'))
    clock += 10
    act(() => result.current.handleTaskDragHover('C', 'above'))
    expect(result.current.dragTargetPosition).toBe('above')
    act(() => result.current.handleTaskDragEnd())

    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(1))
    expect(apiPost).toHaveBeenCalledWith('/api/lists/L/manual-order', { order: ['A', 'C', 'B'] })
  })
})
