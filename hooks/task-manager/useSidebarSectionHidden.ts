"use client"

/**
 * Whether one of the sidebar's public sections is hidden (ADEV-889; core D79).
 * Shown until hidden, remembered per browser, one flag per section — the same
 * mechanism as `useSidebarProjectHidden`. See persisted-flag-store.ts.
 */

import { createPersistedFlagStore, type PersistedFlagStore } from "./persisted-flag-store"

export type SidebarSectionId = "publicSharedLists" | "publicLists" | "lists" | "favorites"

export const SIDEBAR_SECTION_HIDDEN_KEY_PREFIX = "astrid.sidebarSectionHidden."

const stores: Record<SidebarSectionId, PersistedFlagStore> = {
  favorites: createPersistedFlagStore(SIDEBAR_SECTION_HIDDEN_KEY_PREFIX + "favorites"),
  lists: createPersistedFlagStore(SIDEBAR_SECTION_HIDDEN_KEY_PREFIX + "lists"),
  publicSharedLists: createPersistedFlagStore(SIDEBAR_SECTION_HIDDEN_KEY_PREFIX + "publicSharedLists"),
  publicLists: createPersistedFlagStore(SIDEBAR_SECTION_HIDDEN_KEY_PREFIX + "publicLists"),
}

/** [hidden, toggle]. Always shown on the server, so markup matches until hydration. */
export function useSidebarSectionHidden(section: SidebarSectionId): [boolean, () => void] {
  return stores[section].useFlag()
}
