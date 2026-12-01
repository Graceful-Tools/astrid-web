"use client"

/**
 * The state symbol at the head of a board column (ADEV-500, ADEV-497): monochrome line art in
 * the theme's muted ink, a light bulb for Ideas, a green light for Ready, a gear for Doing, an
 * hourglass for Waiting, A|B for Pending results and a check mark for Done.
 *
 * Doing's gear turns once every GEAR_TURN_MS, timed from the clock so every gear on the page
 * agrees whenever it mounted, and stands still under `prefers-reduced-motion`
 * (`.board-symbol-gear` in styles/components.css).
 */
import React from "react"
import type { BoardColumnSymbolName } from "@/lib/board-column-symbol"

export const GEAR_TURN_MS = 8000
export const HOURGLASS_CYCLE_MS = 5000

/** A negative delay puts the animation where the shared clock says it is. */
export function gearAnimationDelayMs(nowMs: number): number {
  return -(nowMs % GEAR_TURN_MS)
}

const STROKE = { fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round", strokeLinejoin: "round" } as const

function Glyph({ name }: { name: BoardColumnSymbolName }) {
  switch (name) {
    case "ideas":
      return (
        <g {...STROKE}>
          <path d="M9 18h6M10 21h4" />
          <path d="M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z" />
        </g>
      )
    case "ready":
      return (
        <g {...STROKE}>
          <circle cx="12" cy="12" r="8" />
          <circle cx="12" cy="12" r="3.5" fill="rgb(var(--astrid-success))" stroke="none" />
        </g>
      )
    case "doing": {
      const teeth = Array.from({ length: 8 }, (_, i) => (
        <path key={i} d="M12 2.5v3" transform={`rotate(${i * 45} 12 12)`} />
      ))
      return (
        <g {...STROKE}>
          <circle cx="12" cy="12" r="6.5" />
          <circle cx="12" cy="12" r="2.5" />
          {teeth}
        </g>
      )
    }
    case "waiting":
      return (
        <g {...STROKE}>
          <path d="M7 3h10M7 21h10" />
          <path d="M8 3v3.5c0 1.5 1 2.5 4 5.5-3 3-4 4-4 5.5V21M16 3v3.5c0 1.5-1 2.5-4 5.5 3 3 4 4 4 5.5V21" />
        </g>
      )
    case "results":
      return (
        <g {...STROKE}>
          <path d="M3.5 17l2.5-9 2.5 9M4.5 14h3" />
          <path d="M12 5v14" />
          <path d="M15.5 8h3a2 2 0 0 1 0 4h-3m0 0h3.3a2.2 2.2 0 0 1 0 4.5h-3.3z" />
        </g>
      )
    case "done":
      return (
        <g {...STROKE}>
          <path d="M5 12.5l4.5 4.5L19 7.5" />
        </g>
      )
  }
}

/**
 * The badge an empty Doing or Waiting column lays over the mascot frame's top-right corner
 * (ADEV-501). The frames bake in a progress bar (Doing) and a clock (Waiting); a patch the colour
 * of the frame's background covers them and a living picture takes their place: a gear that turns,
 * an hourglass whose sand pours and which then flips. Both stand still under
 * `prefers-reduced-motion` (`.board-empty-badge-*` in styles/components.css).
 */
export function BoardEmptyBadge({ name }: { name: "doing" | "waiting" }) {
  return (
    <span data-testid="board-empty-badge" data-symbol={name} aria-hidden="true" className="board-empty-badge">
      <svg
        viewBox="0 0 24 24"
        className={name === "doing" ? "board-empty-badge-gear" : "board-empty-badge-hourglass"}
        style={{
          "--board-empty-gear-turn": `${GEAR_TURN_MS}ms`,
          "--board-empty-hourglass-cycle": `${HOURGLASS_CYCLE_MS}ms`,
        } as React.CSSProperties}
      >
        <Glyph name={name} />
        {name === "waiting" ? (
          <g stroke="none" fill="currentColor">
            <polygon className="board-empty-sand-top" points="8.6,5 15.4,5 12,11.6" />
            <rect className="board-empty-sand-stream" x="11.7" y="12" width="0.6" height="6.5" />
            <polygon className="board-empty-sand-bottom" points="8,20.4 16,20.4 12,14.6" />
          </g>
        ) : null}
      </svg>
    </span>
  )
}

export function BoardColumnSymbol({ name }: { name: BoardColumnSymbolName }) {
  // Read once on mount: a server render and the first client render must agree.
  const [delay, setDelay] = React.useState<number | null>(null)
  React.useEffect(() => {
    if (name === "doing") setDelay(gearAnimationDelayMs(Date.now()))
  }, [name])

  return (
    <svg
      data-testid="board-column-symbol"
      data-symbol={name}
      aria-hidden="true"
      viewBox="0 0 24 24"
      className={`board-column-symbol${name === "doing" ? " board-symbol-gear" : ""}`}
      style={
        name === "doing"
          ? { animationDuration: `${GEAR_TURN_MS}ms`, ...(delay !== null ? { animationDelay: `${delay}ms` } : {}) }
          : undefined
      }
    >
      <Glyph name={name} />
    </svg>
  )
}
