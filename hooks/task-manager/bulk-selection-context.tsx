"use client"

import React, { createContext, useContext, useMemo } from "react"

interface BulkSelected {
  /** In selection order. Empty unless several tasks are selected: a lone selection is `selectedTaskId`'s. */
  ids: readonly string[]
  set: ReadonlySet<string>
}

const NONE: BulkSelected = { ids: [], set: new Set() }
const BulkSelectedIds = createContext<BulkSelected>(NONE)

/**
 * Which tasks are in the extended selection (ADEV-705), for the rows and cards that draw the
 * existing selected style and for a drag that carries the rest of the selection. A context rather
 * than a prop: the list, both boards and their cards all read it, and none should pass it down.
 */
export function BulkSelectionProvider({ ids, children }: { ids: readonly string[]; children: React.ReactNode }) {
  const value = useMemo<BulkSelected>(() => (ids.length > 1 ? { ids, set: new Set(ids) } : NONE), [ids])
  return <BulkSelectedIds.Provider value={value}>{children}</BulkSelectedIds.Provider>
}

/** True when this task is one of several selected. */
export function useIsBulkSelected(taskId: string): boolean {
  return useContext(BulkSelectedIds).set.has(taskId)
}

/** The several selected tasks in selection order; empty when there is one or none. */
export function useBulkSelectedIds(): readonly string[] {
  return useContext(BulkSelectedIds).ids
}
