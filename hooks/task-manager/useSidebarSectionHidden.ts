"use client"

/**
 * Whether one of the sidebar's public sections is hidden (ADEV-889; core D79).
 * Shown until hidden, remembered per browser, one flag per section — the same
 * mechanism as `useSidebarProjectHidden`. See persisted-flag-store.ts.
 */

import { createPersistedFlagStore, type PersistedFlagStore } from "./persisted-flag-store"

export type SidebarSectionId = "publicSharedLists" | "publicLists"

export const SIDEBAR_SECTION_HIDDEN_KEY_PREFIX = "astrid.sidebarSectionHidden."

const stores = new Map<SidebarSectionId, PersistedFlagStore>()

/** [hidden, toggle]. Always shown on the server, so markup matches until hydration. */
export function useSidebarSectionHidden(section: SidebarSectionId): [boolean, () => void] {
  let store = stores.get(section)
  if (!store) {
    store = createPersistedFlagStore(SIDEBAR_SECTION_HIDDEN_KEY_PREFIX + section)
    stores.set(section, store)
  }
  return store.useFlag()
}
