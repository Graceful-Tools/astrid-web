"use client"

/**
 * Whether the "Filtered" line is put away on a view (ADEV-1750; the Apple apps' half is ADEV-1740).
 *
 * Hide remembers, in this browser, the filters that were on. The line stays away while every filter
 * that is on is one of those, so an added or changed one brings it back, whoever changed it, and
 * taking one off does not. One taken off is forgotten, so adding it again brings the line back too.
 *
 * A refresh shows a hidden line again for a moment: that is when somebody is looking for a task a
 * filter may be hiding. A page reload and a pull down on the task list are both a refresh.
 */
import { useEffect, useMemo, useSyncExternalStore } from "react"
import { REFRESHED_EVENT } from "@/lib/refresh-signal"

export const FILTERED_LINE_HIDDEN_KEY = "astrid-filtered-line-hidden"
export const SHOWN_AFTER_REFRESH_MS = 8000
/** A line that can first be drawn this long after a reload is not part of that reload any more. */
const RELOAD_WINDOW_MS = 30_000
/** A view's filters can lag a switch of view by a render, so they are believed once they hold still. */
const SETTLE_MS = 300

/** The filters that were on when each view's line was hidden. */
type HiddenLines = Record<string, string[]>

const listeners = new Set<() => void>()
const emit = () => listeners.forEach(listener => listener())
/** What is remembered when storage is blocked: this session only. */
let sessionCopy = "{}"
let shownAgain = false
let shownAgainTimer: ReturnType<typeof setTimeout> | undefined
let reloadHandled = false

function readRaw(): string {
  try {
    return window.localStorage.getItem(FILTERED_LINE_HIDDEN_KEY) ?? "{}"
  } catch {
    return sessionCopy
  }
}

function parse(raw: string): HiddenLines {
  try {
    const value: unknown = JSON.parse(raw)
    return value && typeof value === "object" ? (value as HiddenLines) : {}
  } catch {
    return {}
  }
}

/** Remembers `filters` for the view; none forgets it. */
function remember(viewKey: string, filters: string[]) {
  const { [viewKey]: _replaced, ...others } = parse(readRaw())
  sessionCopy = JSON.stringify(filters.length ? { ...others, [viewKey]: filters } : others)
  try {
    window.localStorage.setItem(FILTERED_LINE_HIDDEN_KEY, sessionCopy)
  } catch {
    // Remembered for this session only.
  }
  emit()
}

function setShownAgain(next: boolean) {
  clearTimeout(shownAgainTimer)
  shownAgain = next
  if (next) shownAgainTimer = setTimeout(() => setShownAgain(false), SHOWN_AFTER_REFRESH_MS)
  emit()
}

const pageWasReloaded = () => {
  const [navigation] = (performance.getEntriesByType?.("navigation") ?? []) as PerformanceNavigationTiming[]
  return navigation?.type === "reload" && performance.now() < RELOAD_WINDOW_MS
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  window.addEventListener("storage", listener)
  return () => {
    listeners.delete(listener)
    window.removeEventListener("storage", listener)
  }
}

export interface FilteredLineHiddenInput {
  /** The list, project or My Tasks the line is over. */
  viewKey: string
  /** Each filter that is on, with its value. */
  filters: readonly string[]
  /** False while the view's own filters are still being read, when `filters` says nothing. */
  loaded: boolean
  /** The line has all it needs to be drawn, so the moment it is shown for can start. */
  drawable: boolean
}

export function useFilteredLineHidden({ viewKey, filters, loaded, drawable }: FilteredLineHiddenInput) {
  const raw = useSyncExternalStore(subscribe, readRaw, () => "{}")
  const again = useSyncExternalStore(subscribe, () => shownAgain, () => false)
  const remembered = useMemo(() => {
    const saved = parse(raw)[viewKey]
    return Array.isArray(saved) ? saved : null
  }, [raw, viewKey])
  const putAway = remembered !== null && filters.every(filter => remembered.includes(filter))

  useEffect(() => {
    const onRefreshed = () => setShownAgain(true)
    window.addEventListener(REFRESHED_EVENT, onRefreshed)
    return () => window.removeEventListener(REFRESHED_EVENT, onRefreshed)
  }, [])

  useEffect(() => {
    if (!putAway || !drawable || reloadHandled) return
    reloadHandled = true
    if (pageWasReloaded()) setShownAgain(true)
  }, [putAway, drawable])

  useEffect(() => {
    if (!loaded || !remembered || remembered.every(filter => filters.includes(filter))) return
    const timer = setTimeout(() => remember(viewKey, remembered.filter(filter => filters.includes(filter))), SETTLE_MS)
    return () => clearTimeout(timer)
  }, [loaded, remembered, filters, viewKey])

  return {
    hidden: putAway && !again,
    hide: () => {
      setShownAgain(false)
      remember(viewKey, [...filters])
    },
  }
}
