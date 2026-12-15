"use client"

/**
 * What the open project board hands the top header (ADEV-905). On a narrow window the header's
 * funnel and gear sit above the board's own toolbar, and they acted on whichever list was last
 * selected underneath the project (the screenshot's "double header"). The board registers its own
 * Sort & Filters and settings here while that header is showing; the header reads them and drops
 * the board's duplicates.
 */
import { useSyncExternalStore } from 'react'

export interface ProjectHeaderActions {
  openSortFilters: () => void
  /** Absent when the person cannot edit the project's settings. */
  openSettings?: () => void
  filtersOn: boolean
  /** The board's List/Board switch, so the header carries it and the board needs no second row (ADEV-911). */
  viewMode: 'list' | 'board'
  onViewModeChange: (mode: 'list' | 'board') => void
}

const listeners = new Set<() => void>()
let current: ProjectHeaderActions | null = null

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function setProjectHeaderActions(actions: ProjectHeaderActions | null) {
  current = actions
  for (const listener of listeners) listener()
}

export function useProjectHeaderActions(): ProjectHeaderActions | null {
  return useSyncExternalStore(subscribe, () => current, () => null)
}
