/**
 * Tests for useMyTasksPreferences hook
 * Ensures cross-device My Tasks filter sync works correctly
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import { useMyTasksPreferences } from '@/hooks/useMyTasksPreferences'

// Mock fetch
global.fetch = vi.fn()

// Mock SSE subscription
vi.mock('@/hooks/use-sse-subscription', () => ({
  useSSESubscription: vi.fn((eventType, callback) => {
    // Store callback for later invocation in tests
    ;(global as any).__sseCallback = callback
  }),
}))

describe('useMyTasksPreferences', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(global as any).__sseCallback = null
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  describe('Initial Load', () => {
    it('should fetch preferences on mount', async () => {
      const mockPreferences = {
        filterPriority: [2, 3],
        filterAssignee: ['user-123'],
        filterDueDate: 'today',
        filterCompletion: 'incomplete',
        sortBy: 'when',
      }

      vi.mocked(fetch).mockResolvedValueOnce({
        ok: true,
        json: async () => mockPreferences,
      } as Response)

      const { result } = renderHook(() => useMyTasksPreferences())

      expect(result.current.isLoading).toBe(true)

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      expect(fetch).toHaveBeenCalledWith('/api/v1/users/me/my-tasks-preferences')
      expect(result.current.filters).toEqual({
        priority: [2, 3],
        assignee: ['user-123'],
        dueDate: 'today',
        completion: 'incomplete',
        sortBy: 'when',
        manualSortOrder: [],
      })
    })

    it('should use default preferences when fetch fails', async () => {
      vi.mocked(fetch).mockResolvedValueOnce({
        ok: false,
        status: 500,
      } as Response)

      const { result } = renderHook(() => useMyTasksPreferences())

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      expect(result.current.filters).toEqual({
        priority: [],
        assignee: [],
        dueDate: 'all',
        completion: 'default',
        sortBy: 'auto',
        manualSortOrder: [],
      })
    })
  })

  describe('SSE Updates', () => {
    it('should update preferences when SSE event is received', async () => {
      const initialPreferences = {
        filterPriority: [0, 1, 2, 3],
        filterAssignee: [],
        filterDueDate: 'all',
        filterCompletion: 'default',
        sortBy: 'auto',
      }

      vi.mocked(fetch).mockResolvedValueOnce({
        ok: true,
        json: async () => initialPreferences,
      } as Response)

      const { result } = renderHook(() => useMyTasksPreferences())

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      // Simulate SSE event from another device
      const updatedPreferences = {
        filterPriority: [3],
        filterAssignee: ['user-456'],
        filterDueDate: 'today',
        filterCompletion: 'incomplete',
        sortBy: 'priority',
      }

      act(() => {
        const sseCallback = (global as any).__sseCallback
        if (sseCallback) {
          sseCallback({ data: updatedPreferences })
        }
      })

      expect(result.current.filters).toEqual({
        priority: [3],
        assignee: ['user-456'],
        dueDate: 'today',
        completion: 'incomplete',
        sortBy: 'priority',
        manualSortOrder: [],
      })
    })
  })

  describe('Optimistic Updates', () => {
    it('should optimistically update filter priority', async () => {
      vi.mocked(fetch).mockResolvedValue({
        ok: true,
        json: async () => ({}),
      } as Response)

      const { result } = renderHook(() => useMyTasksPreferences())

      await waitFor(() => expect(result.current.isLoading).toBe(false))

      act(() => {
        result.current.setters.setFilterPriority([1, 2])
      })

      // Should update immediately (optimistic)
      expect(result.current.filters.priority).toEqual([1, 2])
    })

    it('should optimistically update all filter types', async () => {
      vi.mocked(fetch).mockResolvedValue({
        ok: true,
        json: async () => ({}),
      } as Response)

      const { result } = renderHook(() => useMyTasksPreferences())

      await waitFor(() => expect(result.current.isLoading).toBe(false))

      // Update various filters
      act(() => {
        result.current.setters.setFilterAssignee(['user-123'])
        result.current.setters.setFilterDueDate('today')
        result.current.setters.setFilterCompletion('incomplete')
        result.current.setters.setSortBy('priority')
      })

      // All should update optimistically
      expect(result.current.filters.assignee).toEqual(['user-123'])
      expect(result.current.filters.dueDate).toBe('today')
      expect(result.current.filters.completion).toBe('incomplete')
      expect(result.current.filters.sortBy).toBe('priority')
    })

    it('should reset all filters to defaults', async () => {
      const customPreferences = {
        filterPriority: [2, 3],
        filterAssignee: ['user-123'],
        filterDueDate: 'today',
        filterCompletion: 'incomplete',
        sortBy: 'when',
      }

      vi.mocked(fetch).mockResolvedValue({
        ok: true,
        json: async () => customPreferences,
      } as Response)

      const { result } = renderHook(() => useMyTasksPreferences())

      await waitFor(() => expect(result.current.isLoading).toBe(false))

      act(() => {
        result.current.clearAllFilters()
      })

      expect(result.current.filters).toEqual({
        priority: [],
        assignee: [],
        dueDate: 'all',
        completion: 'default',
        sortBy: 'auto',
        manualSortOrder: [],
      })
    })
  })

  describe('Has Active Filters', () => {
    it('should return false for default preferences', async () => {
      vi.mocked(fetch).mockResolvedValue({
        ok: true,
        json: async () => ({
          filterPriority: [],
          filterAssignee: [],
          filterDueDate: 'all',
          filterCompletion: 'default',
          sortBy: 'auto',
        }),
      } as Response)

      const { result } = renderHook(() => useMyTasksPreferences())

      await waitFor(() => expect(result.current.isLoading).toBe(false))

      expect(result.current.hasActiveFilters).toBe(false)
    })

    it('should return true when filters are active', async () => {
      vi.mocked(fetch).mockResolvedValue({
        ok: true,
        json: async () => ({
          filterPriority: [2, 3],
          filterAssignee: [],
          filterDueDate: 'all',
          filterCompletion: 'default',
          sortBy: 'auto',
        }),
      } as Response)

      const { result } = renderHook(() => useMyTasksPreferences())

      await waitFor(() => expect(result.current.isLoading).toBe(false))

      expect(result.current.hasActiveFilters).toBe(true)
    })
  })
})

describe('ADEV-1560: changes made in Sort & Filters', () => {
  const server = { filterPriority: [], filterDueDate: 'all', filterCompletion: 'default', sortBy: 'auto' }
  const saves = () => vi.mocked(fetch).mock.calls
    .filter(([, init]) => (init as RequestInit | undefined)?.method === 'PATCH')
    .map(([, init]) => JSON.parse((init as RequestInit).body as string))

  const draw = async (stored: Record<string, unknown> = server) => {
    // Let the previous test's delayed save go out before counting this one's.
    await new Promise(resolve => setTimeout(resolve, 350))
    vi.mocked(fetch).mockReset()
    vi.mocked(fetch).mockImplementation(async () => ({ ok: true, json: async () => stored }) as Response)
    const hook = renderHook(() => useMyTasksPreferences())
    await waitFor(() => expect(hook.result.current.isLoading).toBe(false))
    return hook.result
  }

  it('two filters changed quickly are both saved', async () => {
    const result = await draw()
    act(() => result.current.setView({ filterRepeating: 'daily' }))
    act(() => result.current.setView({ filterPriority: '3' }))
    await waitFor(() => expect(saves()).toHaveLength(1), { timeout: 2000 })
    expect(saves()[0]).toEqual({ filterRepeating: 'daily', filterPriority: [3] })
  })

  it('an update from another device keeps a change that is not saved yet', async () => {
    const result = await draw()
    act(() => result.current.setView({ filterHiddenStatuses: 'waiting' }))
    act(() => (global as any).__sseCallback({ data: { ...server, filterDueDate: 'today' } }))
    expect(result.current.view).toMatchObject({ filterHiddenStatuses: 'waiting', filterDueDate: 'today' })
  })

  it.each([
    { filterAssignedBy: 'not_current_user' },
    { filterHiddenStatuses: 'waiting' },
    { filterRepeating: 'daily' },
    { filterInLists: 'in_list' },
  ])('%o counts as a filter, and Clear all turns it off', async saved => {
    const result = await draw({ ...server, ...saved })
    expect(result.current.isFiltered).toBe(true)
    act(() => result.current.clearAllFilters())
    expect(result.current.isFiltered).toBe(false)
    await waitFor(() => expect(saves()).toHaveLength(1), { timeout: 2000 })
    expect(saves()[0]).toMatchObject({ filterAssignedBy: 'all', filterHiddenStatuses: '', filterRepeating: 'all', filterInLists: 'dont_filter' })
  })
})

describe('a rejected save is not silently kept (AWTD-1324)', () => {
  it('reverts to what the server holds when PATCH fails', async () => {
    const server = { filterPriority: [], filterAssignee: [], filterDueDate: 'all', filterCompletion: 'default', sortBy: 'auto' }
    vi.mocked(fetch).mockImplementation(async (_url, init) => {
      if ((init as RequestInit | undefined)?.method === 'PATCH') {
        return { ok: false, status: 400, json: async () => ({ error: 'Invalid sortBy value' }) } as Response
      }
      return { ok: true, json: async () => server } as Response
    })

    const { result } = renderHook(() => useMyTasksPreferences())
    await waitFor(() => expect(result.current.isLoading).toBe(false))

    act(() => {
      result.current.setters.setSortBy('completedAt')
    })
    expect(result.current.filters.sortBy).toBe('completedAt')

    await waitFor(() => expect(result.current.filters.sortBy).toBe('auto'), { timeout: 2000 })
  })
})
