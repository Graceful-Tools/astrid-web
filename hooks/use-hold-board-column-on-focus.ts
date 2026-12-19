import { useEffect, type RefObject } from "react"

/** How long after a tap the carousel is held. The keyboard settles inside this. */
export const HOLD_COLUMN_MS = 1200

/**
 * Keep a phone board on the column the person tapped (ADEV-980).
 *
 * Tapping a column's add input opens the keyboard, which resizes the page. The
 * browser then re-snaps or scrolls the focused field into view, and the snap
 * carousel can land on another column (the report: Inbox). While the keyboard
 * settles, any scroll that leaves the position the tap happened at is put back.
 */
export function useHoldBoardColumnOnFocus(
  scrollRef: RefObject<HTMLElement | null>,
  enabled: boolean,
  isReady: boolean,
) {
  useEffect(() => {
    const container = scrollRef.current
    if (!enabled || !container) return
    let held: number | null = null
    let timer: number | null = null

    const release = () => {
      held = null
      if (timer !== null) window.clearTimeout(timer)
      timer = null
    }
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as HTMLElement | null
      if (!target?.closest?.("input, textarea, [contenteditable=true]")) return
      release()
      held = container.scrollLeft
      timer = window.setTimeout(release, HOLD_COLUMN_MS)
    }
    const onScroll = () => {
      if (held === null || Math.abs(container.scrollLeft - held) <= 1) return
      container.scrollLeft = held
    }

    container.addEventListener("focusin", onFocusIn)
    container.addEventListener("scroll", onScroll)
    return () => {
      release()
      container.removeEventListener("focusin", onFocusIn)
      container.removeEventListener("scroll", onScroll)
    }
  }, [scrollRef, enabled, isReady])
}
