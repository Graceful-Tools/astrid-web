/**
 * My Tasks Preferences Hook
 *
 * Manages My Tasks filter preferences synced across devices via database + SSE.
 * This replaces localStorage-based persistence with server-side sync.
 */

import { useState, useCallback, useMemo, useEffect, useRef } from 'react'
import { useSSESubscription } from './use-sse-subscription'
import {
  MY_TASKS_DEFAULTS,
  myTasksPatch,
  myTasksView,
  normalizeMyTasksPreferences,
  type MyTasksPreferences,
  type MyTasksView,
} from '@/lib/my-tasks-preferences'
import { VIEW_FILTER_KEYS, VIEW_NO_FILTER } from '@/lib/view-filters'

const DEFAULT_PREFERENCES: MyTasksPreferences = MY_TASKS_DEFAULTS
/** Long enough for a change to be saved: the debounce below and the request. */
const SAVE_SETTLE_MS = 5000

export function useMyTasksPreferences() {
  const [preferences, setPreferences] = useState<MyTasksPreferences>(DEFAULT_PREFERENCES)
  const [isLoading, setIsLoading] = useState(true)
  const updateTimeoutRef = useRef<NodeJS.Timeout | null>(null)
  /** Changes shown but not sent yet. What the server says never undoes one. */
  const unsavedRef = useRef<Partial<MyTasksPreferences>>({})
  const changedAtRef = useRef(0)

  // Fetch initial preferences from API
  useEffect(() => {
    const fetchPreferences = async () => {
      try {
        const response = await fetch('/api/v1/users/me/my-tasks-preferences')
        if (response.ok) {
          const data = await response.json()
          // Retired windows and orders read as their nearest current value (AWTD-1583).
          setPreferences(normalizeMyTasksPreferences(data))
        }
      } catch (error) {
        console.error('Failed to fetch My Tasks preferences:', error)
      } finally {
        setIsLoading(false)
      }
    }

    fetchPreferences()
  }, [])

  // How a rejected save is undone: the optimistic value is replaced by the
  // stored one rather than kept until reload (AWTD-1324).
  const reloadPreferences = useCallback(async ({ unlessJustChanged = false } = {}) => {
    try {
      const response = await fetch('/api/v1/users/me/my-tasks-preferences')
      if (response.ok) {
        const stored = normalizeMyTasksPreferences(await response.json())
        // A save in flight is in neither `stored` nor `unsavedRef`.
        if (unlessJustChanged && Date.now() - changedAtRef.current < SAVE_SETTLE_MS) return
        setPreferences({ ...stored, ...unsavedRef.current })
      }
    } catch (error) {
      console.error('Failed to reload My Tasks preferences:', error)
    }
  }, [])

  // Listen for SSE updates from other devices/sessions
  useSSESubscription(
    'my_tasks_preferences_updated',
    useCallback((event) => {
      if (event.data) {
        setPreferences({ ...normalizeMyTasksPreferences(event.data), ...unsavedRef.current })
      }
    }, []),
    { componentName: 'MyTasksPreferences', onChangesMissed: () => void reloadPreferences({ unlessJustChanged: true }) }
  )

  // Update preferences on server with debouncing
  const updatePreferences = useCallback(async (updates: Partial<MyTasksPreferences>) => {
    // Optimistically update local state
    changedAtRef.current = Date.now()
    setPreferences(prev => ({ ...prev, ...updates }))
    unsavedRef.current = { ...unsavedRef.current, ...updates }

    // Debounce API call (300ms)
    if (updateTimeoutRef.current) {
      clearTimeout(updateTimeoutRef.current)
    }

    updateTimeoutRef.current = setTimeout(async () => {
      // Everything changed since the last save, not only the last change (ADEV-1560).
      const updates = unsavedRef.current
      unsavedRef.current = {}
      try {
        const response = await fetch('/api/v1/users/me/my-tasks-preferences', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(updates),
        })

        if (!response.ok) {
          // A rejected save must not look kept (AWTD-1324): show what is stored.
          console.error('[MyTasksPrefs] Failed to update preferences:', response.status)
          await reloadPreferences()
        }
      } catch (error) {
        console.error('[MyTasksPrefs] Error updating preferences:', error)
      }
    }, 300)
  }, [reloadPreferences])

  /** My Tasks as Sort & Filters shows it, and a change made there (ADEV-1560). */
  const view = useMemo(() => myTasksView(preferences), [preferences])
  const setView = useCallback((patch: Partial<MyTasksView>) => {
    updatePreferences(myTasksPatch(patch))
  }, [updatePreferences])

  // Individual setters
  const setFilterPriority = useCallback((value: number[]) => {
    updatePreferences({ filterPriority: value })
  }, [updatePreferences])

  const setFilterAssignee = useCallback((value: string[]) => {
    updatePreferences({ filterAssignee: value })
  }, [updatePreferences])

  const setFilterDueDate = useCallback((value: string) => {
    updatePreferences({ filterDueDate: value })
  }, [updatePreferences])

  const setFilterCompletion = useCallback((value: string) => {
    updatePreferences({ filterCompletion: value })
  }, [updatePreferences])

  const setSortBy = useCallback((value: string) => {
    updatePreferences({ sortBy: value })
  }, [updatePreferences])

  const setManualSortOrder = useCallback((value: string[]) => {
    updatePreferences({ manualSortOrder: value })
  }, [updatePreferences])

  // Clear all filters. "Assigned to me by others" is not one (ADEV-1741), so it stays as chosen.
  const clearAllFilters = useCallback(() => {
    const { includeAssigned: _kept, ...cleared } = DEFAULT_PREFERENCES
    updatePreferences(cleared)
  }, [updatePreferences])

  // Whether anything but the sort narrows My Tasks. The view never counts filterAssignee, which
  // My Tasks does not apply (AWTD-1583, astrid-core D25).
  const isFiltered = VIEW_FILTER_KEYS.some(key => view[key] !== VIEW_NO_FILTER[key])
  const hasActiveFilters = isFiltered || view.sortBy !== "auto"

  // Memoized filter values
  const filters = useMemo(() => ({
    priority: preferences.filterPriority ?? [],
    assignee: preferences.filterAssignee ?? [],
    dueDate: preferences.filterDueDate ?? 'all',
    completion: preferences.filterCompletion ?? 'default',
    sortBy: preferences.sortBy ?? 'auto',
    manualSortOrder: preferences.manualSortOrder ?? []
  }), [preferences])

  // Memoized setters
  const setters = useMemo(() => ({
    setFilterPriority,
    setFilterAssignee,
    setFilterDueDate,
    setFilterCompletion,
    setSortBy,
    setManualSortOrder
  }), [setFilterPriority, setFilterAssignee, setFilterDueDate, setFilterCompletion, setSortBy, setManualSortOrder])

  return {
    filters,
    setters,
    view,
    setView,
    hasActiveFilters,
    isFiltered,
    clearAllFilters,
    isLoading
  }
}
