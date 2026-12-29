import { useState, useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from "react"

/**
 * Status of the async data fetch
 */
export type AsyncStatus = "idle" | "loading" | "success" | "error"

/**
 * Result object returned by useAsyncData hook
 */
export interface AsyncDataResult<T> {
  /** The fetched data, null if not yet loaded or on error */
  data: T | null
  /** Whether data is currently being fetched */
  isLoading: boolean
  /** Error if fetch failed, null otherwise */
  error: Error | null
  /** Current status of the fetch operation */
  status: AsyncStatus
  /** Manually trigger a refetch */
  refetch: () => Promise<void>
  /**
   * Change the data here, after a write whose result is already known. With a
   * `queryKey`, an answer still on its way is dropped: it was read before the change.
   */
  setData: Dispatch<SetStateAction<T | null>>
  /** Reset state to initial values */
  reset: () => void
  /** Whether fetch has completed at least once (success or error) */
  isSettled: boolean
  /** Whether data was successfully fetched */
  isSuccess: boolean
  /** Whether fetch resulted in an error */
  isError: boolean
}

/**
 * Options for useAsyncData hook
 */
export interface AsyncDataOptions<T> {
  /** Skip fetching (useful for conditional fetches) */
  skip?: boolean
  /** Initial data value */
  initialData?: T | null
  /** Callback when data changes */
  onSuccess?: (data: T) => void
  /** Callback when error occurs */
  onError?: (error: Error) => void
  /** Dependencies that trigger refetch when changed */
  deps?: unknown[]
  /** Whether to fetch immediately on mount (default: true) */
  immediate?: boolean
  /**
   * What the data is about: a list, a channel, a URL. Passing one opts in to (ADEV-1471):
   * - the latest request wins, and one that is replaced, skipped or unmounted is cancelled
   *   through the signal the fetcher receives;
   * - data belongs to its key: under a new key the hook starts from `initialData`, so one
   *   list's answer never shows under another;
   * - `data` and `error` stay as they were while a refresh runs, and data survives one that fails.
   *
   * Something that refines the same question (a search term) goes in `deps` instead: the
   * previous answer then stays on screen until the new one arrives.
   */
  queryKey?: string
}

/**
 * A reusable hook for handling async data fetching with loading and error states.
 *
 * Eliminates the common pattern of:
 * - useState for data, loading, error
 * - try/catch/finally boilerplate
 * - Manual loading state management
 *
 * @param fetcher - Async function that returns the data
 * @param options - Configuration options
 *
 * @example
 * // Basic usage
 * const { data, isLoading, error } = useAsyncData(
 *   () => fetch('/api/tasks').then(r => r.json())
 * )
 *
 * @example
 * // With skip condition
 * const { data, isLoading } = useAsyncData(
 *   () => fetchTask(taskId),
 *   { skip: !taskId }
 * )
 *
 * @example
 * // With refetch on dependency change
 * const { data, refetch } = useAsyncData(
 *   () => fetchTasks(listId),
 *   { deps: [listId] }
 * )
 *
 * @example
 * // With callbacks
 * const { data } = useAsyncData(
 *   () => saveSettings(settings),
 *   {
 *     onSuccess: (data) => toast.success('Saved!'),
 *     onError: (error) => toast.error(error.message)
 *   }
 * )
 *
 * @example
 * // With a query key: no late answers, and never one list's members under another
 * const { data } = useAsyncData(
 *   signal => apiGet(membersUrl(listId), { signal }).then(r => r.json()),
 *   { queryKey: listId }
 * )
 */
export function useAsyncData<T>(
  fetcher: (signal?: AbortSignal) => Promise<T>,
  options: AsyncDataOptions<T> = {}
): AsyncDataResult<T> {
  const {
    skip = false,
    initialData = null,
    onSuccess,
    onError,
    deps = [],
    immediate = true,
    queryKey
  } = options
  const keyed = queryKey !== undefined

  const [data, setData] = useState<T | null>(initialData)
  const [isLoading, setIsLoading] = useState(!skip && immediate)
  const [error, setError] = useState<Error | null>(null)
  const [status, setStatus] = useState<AsyncStatus>(
    skip ? "idle" : immediate ? "loading" : "idle"
  )

  // A new key starts over during render, so the old key's data is never drawn under it.
  const [dataKey, setDataKey] = useState(queryKey)
  if (dataKey !== queryKey) {
    setDataKey(queryKey)
    setData(initialData)
    setError(null)
    setIsLoading(!skip && immediate)
    setStatus(!skip && immediate ? "loading" : "idle")
  }

  // Track if component is mounted to prevent state updates after unmount
  const mountedRef = useRef(true)
  // Before the fetch effect, which must find a remounted component mounted.
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  // Track the fetcher to handle stale closures
  const fetcherRef = useRef(fetcher)
  fetcherRef.current = fetcher
  // With a query key, a refetch kept from an earlier render obeys the current `skip`.
  const skipRef = useRef(skip)
  skipRef.current = skip
  // With a query key, the one request whose answer counts.
  const requestRef = useRef<AbortController | null>(null)
  const cancel = useCallback(() => {
    requestRef.current?.abort()
    requestRef.current = null
  }, [])

  const execute = useCallback(async () => {
    if (keyed && !mountedRef.current) return
    if (keyed ? skipRef.current : skip) {
      setStatus("idle")
      setIsLoading(false)
      return
    }

    let request: AbortController | null = null
    if (keyed) {
      cancel()
      request = requestRef.current = new AbortController()
    }
    const counts = () => (request ? requestRef.current === request : mountedRef.current)

    setIsLoading(true)
    if (!keyed) setError(null)
    setStatus("loading")

    try {
      const result = await (request ? fetcherRef.current(request.signal) : fetcherRef.current())

      if (counts()) {
        setData(result)
        if (keyed) setError(null)
        setStatus("success")
        onSuccess?.(result)
      }
    } catch (err) {
      if (counts()) {
        const error = err instanceof Error ? err : new Error(String(err))
        setError(error)
        setStatus("error")
        onError?.(error)
      }
    } finally {
      if (counts()) {
        setIsLoading(false)
      }
    }
  }, [skip, onSuccess, onError, keyed, cancel])

  const changeData = useCallback<Dispatch<SetStateAction<T | null>>>(change => {
    if (keyed) {
      cancel()
      setIsLoading(false)
      setError(null)
      setStatus("success")
    }
    setData(change)
  }, [keyed, cancel])

  const reset = useCallback(() => {
    if (keyed) cancel()
    setData(initialData)
    setError(null)
    setStatus("idle")
    setIsLoading(false)
  }, [initialData, keyed, cancel])

  // Initial fetch and refetch on deps change
  useEffect(() => {
    // Skipping a keyed query also settles the request it cancelled.
    if (skip ? keyed : immediate) {
      execute()
    }
    return keyed ? cancel : undefined
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [skip, immediate, queryKey, ...deps])

  return {
    data,
    isLoading,
    error,
    status,
    refetch: execute,
    setData: changeData,
    reset,
    isSettled: status === "success" || status === "error",
    isSuccess: status === "success",
    isError: status === "error"
  }
}

/**
 * Hook for managing multiple async operations with individual loading states.
 *
 * Useful when you have multiple items that can be independently loading/erroring.
 *
 * @example
 * const { execute, isLoading, error, reset } = useAsyncAction<string>()
 *
 * const handleDelete = async (taskId: string) => {
 *   await execute(taskId, () => deleteTask(taskId))
 * }
 *
 * // In render:
 * {tasks.map(task => (
 *   <button
 *     disabled={isLoading(task.id)}
 *     onClick={() => handleDelete(task.id)}
 *   >
 *     {isLoading(task.id) ? 'Deleting...' : 'Delete'}
 *   </button>
 * ))}
 */
export function useAsyncAction<K extends string | number = string>() {
  const [loadingMap, setLoadingMap] = useState<Record<K, boolean>>({} as Record<K, boolean>)
  const [errorMap, setErrorMap] = useState<Record<K, Error | null>>({} as Record<K, Error | null>)

  const execute = useCallback(async <T>(
    key: K,
    action: () => Promise<T>,
    options?: { onSuccess?: (data: T) => void; onError?: (error: Error) => void }
  ): Promise<T | null> => {
    setLoadingMap(prev => ({ ...prev, [key]: true }))
    setErrorMap(prev => ({ ...prev, [key]: null }))

    try {
      const result = await action()
      options?.onSuccess?.(result)
      return result
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err))
      setErrorMap(prev => ({ ...prev, [key]: error }))
      options?.onError?.(error)
      return null
    } finally {
      setLoadingMap(prev => ({ ...prev, [key]: false }))
    }
  }, [])

  const isLoading = useCallback((key: K) => loadingMap[key] ?? false, [loadingMap])
  const getError = useCallback((key: K) => errorMap[key] ?? null, [errorMap])

  const reset = useCallback((key?: K) => {
    if (key !== undefined) {
      setLoadingMap(prev => ({ ...prev, [key]: false }))
      setErrorMap(prev => ({ ...prev, [key]: null }))
    } else {
      setLoadingMap({} as Record<K, boolean>)
      setErrorMap({} as Record<K, Error | null>)
    }
  }, [])

  return {
    execute,
    isLoading,
    getError,
    reset,
    anyLoading: Object.values(loadingMap).some(Boolean)
  }
}
