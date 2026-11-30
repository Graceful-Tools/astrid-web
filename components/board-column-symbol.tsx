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
export const HOURGLASS_FLIP_MS = 4000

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
 * Laid over the empathy frame's top-right prop on an empty Doing or Waiting column (the progress
 * bar, the clock): a white patch hides the painted prop and a turning gear or an hourglass with
 * sand pouring takes its place. Both stand still under `prefers-reduced-motion`
 * (`.board-empty-glyph-*` in styles/components.css).
 */
export function BoardEmptyGlyph({ name }: { name: "doing" | "waiting" }) {
  return (
    <div
      data-testid="board-empty-glyph"
      data-symbol={name}
      aria-hidden="true"
      className="board-empty-glyph-patch"
      style={{
        "--board-empty-gear-turn": `${GEAR_TURN_MS}ms`,
        "--board-empty-hourglass-flip": `${HOURGLASS_FLIP_MS}ms`,
      } as React.CSSProperties}
    >
      {name === "doing" ? (
        <svg viewBox="0 0 24 24" className="board-empty-glyph board-empty-glyph-gear">
          <Glyph name="doing" />
        </svg>
      ) : (
        <svg viewBox="0 0 24 24" className="board-empty-glyph board-empty-glyph-hourglass">
          <Glyph name="waiting" />
          <path className="board-empty-sand-top" d="M9.5 5h5c-.3 1.6-1.2 2.6-2.5 4.2C10.700 7.600 9.800 6.600 9.500 5z" />
          <path className="board-empty-sand-stream" d="M12 11v8" />
          <path className="board-empty-sand-pile" d="M9 19.500c1.200-1.300 1.800-2.500 3-2.500s1.800 1.200 3 2.500z" />
        </svg>
      )}
    </div>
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
