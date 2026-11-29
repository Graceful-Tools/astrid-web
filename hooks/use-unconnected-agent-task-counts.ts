import { useEffect, useState } from 'react'
import { apiGet } from '@/lib/api'

/** Open tasks assigned to an agent with no connection, by agent email (ADEV-419). */
export function useUnconnectedAgentTaskCounts(enabled = true): Record<string, number> {
  const [counts, setCounts] = useState<Record<string, number>>({})
  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    apiGet('/api/v1/users/me/unconnected-agent-tasks')
      .then((r) => r.json())
      .then((data) => {
        if (!cancelled && data?.counts) setCounts(data.counts)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [enabled])
  return counts
}
