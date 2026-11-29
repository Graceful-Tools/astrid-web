'use client'

/**
 * The project's data sources (connectors) by name, for the goal and guardrail "Read it from" picker
 * (ADEV-434). `null` while loading and when the read is refused (Goal Signals off, or not an owner or
 * admin), so the editor falls back to a plain field rather than offering an empty picker.
 */
import { useEffect, useState } from 'react'
import { apiGet } from '@/lib/api'

export interface DataSourceOption {
  id: string
  name: string
}

export function useProjectDataSources(projectId: string | null): DataSourceOption[] | null {
  const [sources, setSources] = useState<DataSourceOption[] | null>(null)

  useEffect(() => {
    if (!projectId) return
    let active = true
    ;(async () => {
      try {
        const response = await apiGet(`/api/v1/projects/${encodeURIComponent(projectId)}/connectors`)
        const body = await response.json()
        if (!active) return
        const rows: unknown[] = Array.isArray(body?.connectors) ? body.connectors : []
        setSources(
          rows.flatMap(row => {
            const { id, name } = (row ?? {}) as { id?: unknown; name?: unknown }
            return typeof id === 'string' ? [{ id, name: typeof name === 'string' && name ? name : id }] : []
          }),
        )
      } catch {
        if (active) setSources(null)
      }
    })()
    return () => {
      active = false
    }
  }, [projectId])

  return sources
}
