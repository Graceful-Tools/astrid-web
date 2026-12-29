"use client"

/**
 * One person's chosen rows for one project board (AWTD-1660), read from and
 * saved to `GET/PUT /api/v1/projects/:id/board-rows` so the choice follows
 * them across devices.
 *
 * The same row also holds the person's project view (ADEV-710): list or board,
 * the sort, every filter (ADEV-1442) and the default list. `saveView` writes
 * any of them.
 *
 * Saves are optimistic: the board redraws at once and goes back to what it
 * had if the write fails, with `saveFailed` set so the board can say so.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { apiGet, apiPut } from '@/lib/api'
import { NO_SAVED_VIEW, type ProjectViewSaved } from '@/lib/project-view'
import { VIEW_FILTER_KEYS } from '@/lib/view-filters'

export interface ProjectBoardRowsState {
  /** null = nothing saved, draw the project's own lists. */
  listIds: string[] | null
  /** What the person saved of the project view; each null = the screen's default. */
  view: ProjectViewSaved
  loaded: boolean
  saveFailed: boolean
  save: (next: string[]) => Promise<void>
  saveView: (patch: Partial<ProjectViewSaved>) => Promise<void>
}

const endpoint = (projectId: string) => `/api/v1/projects/${encodeURIComponent(projectId)}/board-rows`

function savedViewFrom(value: unknown): ProjectViewSaved {
  const view = (value ?? {}) as Partial<ProjectViewSaved>
  const saved: ProjectViewSaved = {
    ...NO_SAVED_VIEW,
    viewMode: view.viewMode === 'list' || view.viewMode === 'board' ? view.viewMode : null,
  }
  for (const key of ['sortBy', 'defaultListId', ...VIEW_FILTER_KEYS] as const) {
    const value = view[key]
    if (typeof value === 'string') saved[key] = value
  }
  return saved
}

export function useProjectBoardRows(projectId: string): ProjectBoardRowsState {
  const [listIds, setListIds] = useState<string[] | null>(null)
  const [view, setView] = useState<ProjectViewSaved>(NO_SAVED_VIEW)
  const [loaded, setLoaded] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  const current = useRef<string[] | null>(null)
  current.current = listIds
  const currentView = useRef<ProjectViewSaved>(view)
  currentView.current = view

  useEffect(() => {
    let active = true
    setLoaded(false)
    setListIds(null)
    setView(NO_SAVED_VIEW)
    apiGet(endpoint(projectId))
      .then(response => response.json())
      .then(body => {
        if (!active) return
        setListIds(Array.isArray(body?.listIds) ? body.listIds : null)
        setView(savedViewFrom(body?.view))
      })
      .catch(() => {
        // A failed read draws the default rows rather than nothing.
      })
      .finally(() => {
        if (active) setLoaded(true)
      })
    return () => {
      active = false
    }
  }, [projectId])

  const save = useCallback(async (next: string[]) => {
    const previous = current.current
    setListIds(next)
    setSaveFailed(false)
    try {
      await apiPut(endpoint(projectId), { listIds: next })
    } catch {
      setListIds(previous)
      setSaveFailed(true)
    }
  }, [projectId])

  const saveView = useCallback(async (patch: Partial<ProjectViewSaved>) => {
    const previous = currentView.current
    setView({ ...previous, ...patch })
    setSaveFailed(false)
    try {
      await apiPut(endpoint(projectId), patch)
    } catch {
      setView(previous)
      setSaveFailed(true)
    }
  }, [projectId])

  return { listIds, view, loaded, saveFailed, save, saveView }
}
