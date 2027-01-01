import { useEffect, useState } from 'react'
import { apiGet } from '@/lib/api'
import { useSSESubscription } from '@/hooks/use-sse-subscription'

type Counts = Record<string, number>

/** Events that can change who a task is assigned to, or whether it is open (ADEV-661). */
const INVALIDATING_EVENTS = ['task_created', 'task_updated', 'task_deleted'] as const
const REFETCH_DEBOUNCE_MS = 1000

// One fetch is shared by every mounted consumer, and its result outlives them, so
// opening task after task makes one request per session, not one per open (ADEV-661).
let cached: Promise<Counts> | null = null
let latest: Counts = {}
const listeners = new Set<(counts: Counts) => void>()
let refetchTimer: ReturnType<typeof setTimeout> | null = null

function load(): Promise<Counts> {
  if (!cached) {
    const request: Promise<Counts> = apiGet('/api/v1/users/me/unconnected-agent-tasks')
      .then((r) => r.json())
      .then((data) => (data?.counts ?? latest) as Counts)
      .catch(() => {
        // A failed request is retried by the next consumer, not cached.
        if (cached === request) cached = null
        return latest
      })
    cached = request
  }
  return cached
}

function publish(counts: Counts) {
  latest = counts
  listeners.forEach((l) => l(counts))
}

function refetchSoon() {
  if (refetchTimer) clearTimeout(refetchTimer)
  refetchTimer = setTimeout(() => {
    refetchTimer = null
    cached = null
    if (listeners.size > 0) load().then(publish)
  }, REFETCH_DEBOUNCE_MS)
}

/** Open tasks assigned to an agent with no connection, by agent email (ADEV-419). */
export function useUnconnectedAgentTaskCounts(enabled = true): Counts {
  const [counts, setCounts] = useState<Counts>(latest)
  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    listeners.add(setCounts)
    load().then((c) => {
      if (!cancelled) setCounts(c)
    })
    return () => {
      cancelled = true
      listeners.delete(setCounts)
    }
  }, [enabled])
  const invalidate = () => {
    // Only a session that has fetched counts has anything stale to refresh.
    if (cached) refetchSoon()
  }
  useSSESubscription(INVALIDATING_EVENTS, invalidate, {
    componentName: 'UnconnectedAgentTaskCounts', enabled, onChangesMissed: invalidate,
  })
  return counts
}

/** Test seam: forget the shared result. */
export function resetUnconnectedAgentTaskCountsCache() {
  cached = null
  latest = {}
  if (refetchTimer) clearTimeout(refetchTimer)
  refetchTimer = null
}
