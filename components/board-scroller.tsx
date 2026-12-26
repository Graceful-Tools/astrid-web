"use client"

/**
 * The columns of one board, side by side in their own sideways scroller. The list board is one of
 * these; a project board sorted by List is one per list (ADEV-1270), as the Mac app draws it. Column
 * widths, padding, snapping and wheel paging are decided here only, so the two boards cannot differ.
 */
import React from "react"
import { scrollBehavior } from "@/lib/design/reduced-motion"
import { boardPageTarget, createWheelPager } from "@/lib/board-page-scroll"

/**
 * Wide layouts page: a horizontal wheel or trackpad swipe slides to the next set of columns and
 * snaps, instead of scrolling gradually (ADEV-287). Inertia keeps firing wheel events, so one swipe
 * is one page: further events are swallowed until the stream goes quiet.
 */
function useWheelPaging(scrollRef: React.RefObject<HTMLDivElement | null>, enabled: boolean) {
  React.useEffect(() => {
    const container = scrollRef.current
    if (!enabled || !container) return
    const shouldPage = createWheelPager()
    const onWheel = (event: WheelEvent) => {
      if (Math.abs(event.deltaX) <= Math.abs(event.deltaY) || event.deltaX === 0) return
      event.preventDefault()
      if (!shouldPage(event.timeStamp, event.deltaX)) return
      const origin = container.getBoundingClientRect().left - container.scrollLeft
      const columnLefts = Array.from(container.querySelectorAll<HTMLElement>(".board-column"))
        .map((column) => column.getBoundingClientRect().left - origin - 16)
      container.scrollTo({
        left: boardPageTarget({
          columnLefts: columnLefts.map((left) => Math.max(0, left)),
          scrollLeft: container.scrollLeft,
          clientWidth: container.clientWidth,
          direction: event.deltaX > 0 ? 1 : -1,
          maxScroll: container.scrollWidth - container.clientWidth,
        }),
        behavior: scrollBehavior(),
      })
    }
    container.addEventListener("wheel", onWheel, { passive: false })
    return () => container.removeEventListener("wheel", onWheel)
  }, [scrollRef, enabled])
}

interface BoardScrollerProps {
  /** The columns (`BoardColumn`). */
  children: React.ReactNode
  isOneColumn?: boolean
  /** A name sits directly above the board, so it starts closer to it (a project's list). */
  underTitle?: boolean
  scrollRef?: React.RefObject<HTMLDivElement | null>
  testId?: string
}

export function BoardScroller({ children, isOneColumn = false, underTitle = false, scrollRef, testId }: BoardScrollerProps) {
  const ownRef = React.useRef<HTMLDivElement | null>(null)
  const ref = scrollRef ?? ownRef
  useWheelPaging(ref, !isOneColumn)

  return (
    <div
      ref={ref}
      className={`board-scroller flex-1 min-h-0 overflow-x-auto overflow-y-hidden scrollbar-hide ${
        // The phone's column meets the page header's edges, 8 below it, and ends at the screen's foot, as the iPhone app's does.
        isOneColumn ? "px-2 pb-2 pt-2 scroll-px-2" : `px-4 pb-6 ${underTitle ? "pt-2" : "pt-4"} scroll-px-4`
      } snap-x snap-mandatory overscroll-x-contain`}
      data-testid={testId}
      data-board-callout-viewport
    >
      {/*
        One-column (mobile) is a snap carousel, and its columns are sized from
        the SCROLLER, never from the viewport (AWTD-1305). `min-w-max` plus a
        `calc(100vw - 2rem)` column made the column's width a promise about
        the viewport that only held while the board happened to span it — and
        a column wider than the snapport is, per the scroll-snap spec, a snap
        area the scrollport can sit anywhere inside. The board then rests
        off-centre, by exactly the overflow. Letting the row stay at the
        scroller's width and each column fill it makes area and snapport equal
        whatever the shell does.
      */}
      <div className={`board-row flex h-full ${isOneColumn ? "" : "w-full"}`}>
        {children}
      </div>
    </div>
  )
}
