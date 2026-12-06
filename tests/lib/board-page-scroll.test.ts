import { describe, it, expect } from "vitest"
import { boardPageTarget, createWheelPager } from "@/lib/board-page-scroll"

// ADEV-287: horizontal wheel/trackpad scroll on the web board slides one page of
// columns and snaps, instead of scrolling gradually.
describe("boardPageTarget (ADEV-287)", () => {
  const cols = [0, 300, 600, 900, 1200, 1500]
  it("pages forward by the columns that fit", () => {
    expect(boardPageTarget({ columnLefts: cols, scrollLeft: 0, clientWidth: 650, direction: 1, maxScroll: 900 })).toBe(600)
  })
  it("pages back by the columns that fit", () => {
    expect(boardPageTarget({ columnLefts: cols, scrollLeft: 900, clientWidth: 650, direction: -1, maxScroll: 900 })).toBe(300)
  })
  it("clamps to the scroll range", () => {
    expect(boardPageTarget({ columnLefts: cols, scrollLeft: 600, clientWidth: 650, direction: 1, maxScroll: 900 })).toBe(900)
    expect(boardPageTarget({ columnLefts: cols, scrollLeft: 0, clientWidth: 650, direction: -1, maxScroll: 900 })).toBe(0)
  })
})

// ADEV-636: a mouse tilt that opens with a sub-4px event must not leave the pager
// swallowing the next stream (same flaw as ADEV-635 on the Mac).
describe("createWheelPager (ADEV-636)", () => {
  it("pages once for a swipe and swallows its inertia", () => {
    const pager = createWheelPager()
    expect(pager(1000, 40)).toBe(true)
    expect(pager(1016, 30)).toBe(false)
    expect(pager(1032, 20)).toBe(false)
  })
  it("pages again once the stream has gone quiet", () => {
    const pager = createWheelPager()
    expect(pager(1000, 40)).toBe(true)
    expect(pager(2000, 40)).toBe(true)
  })
  it("pages after a tiny opener, then a ~100ms stream (ADEV-636)", () => {
    const pager = createWheelPager()
    expect(pager(1000, 40)).toBe(true)
    // Quiet again; the tilt opens with 0.1px, which is too small to page.
    expect(pager(2000, 0.1)).toBe(false)
    // The stream that follows arrives under 120ms apart and must still page.
    expect(pager(2100, 12)).toBe(true)
    expect(pager(2200, 20)).toBe(false)
  })
})
