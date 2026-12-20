/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-1019: a My Tasks manual reorder uses the same membership as the list (isInMyTasksScope).
 * It used to also count unassigned tasks the reader created, which AWTD-1583 removed from the list,
 * so the saved order named tasks My Tasks does not show.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'
import { useTaskDragDrop } from '@/hooks/task-manager/useTaskDragDrop'
import type { Task } from '@/types/task'

const apiPost = vi.fn()
vi.mock('@/lib/api', () => ({ apiPost: (...args: unknown[]) => apiPost(...args), apiPut: vi.fn() }))
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }))

const tasks = [
  { id: 'A', title: 'A', assigneeId: 'u1', creatorId: 'u1', createdAt: '2026-01-01T00:00:01Z', lists: [] },
  { id: 'U', title: 'U', assigneeId: null, creatorId: 'u1', createdAt: '2026-01-01T00:00:02Z', lists: [] },
  { id: 'B', title: 'B', assigneeId: 'u1', creatorId: 'u1', createdAt: '2026-01-01T00:00:03Z', lists: [] },
] as unknown as Task[]

describe('ADEV-1019: My Tasks reorder membership', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    apiPost.mockResolvedValue({ ok: true, json: async () => ({}) })
  })

  it('does not include an unassigned self-created task in the saved order', async () => {
    const setOrder = vi.fn()
    const { result } = renderHook(() =>
      useTaskDragDrop({
        tasks,
        lists: [],
        selectedListId: 'my-tasks',
        currentUserId: 'u1',
        manualSortActive: true,
        myTasksManualSortOrder: undefined,
        setMyTasksManualSortOrder: setOrder,
        setTasks: vi.fn(),
        setLists: vi.fn(),
        setSelectedTaskId: vi.fn(),
        newTaskOperations: { current: null } as never,
      }),
    )

    act(() => result.current.handleTaskDragStart('A'))
    act(() => result.current.handleTaskDragHover('B', 'above'))
    act(() => result.current.handleTaskDragEnd())

    await waitFor(() => expect(setOrder).toHaveBeenCalledTimes(1))
    const order = setOrder.mock.calls[0][0] as string[]
    expect(order).not.toContain('U')
    expect([...order].sort()).toEqual(['A', 'B'])
  })
})
