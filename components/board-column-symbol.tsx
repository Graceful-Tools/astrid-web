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
import type { EmpathyMarker as EmpathyMarkerKind, EmpathyMarkerBox } from "@/lib/empathy-art/manifest"

export const GEAR_TURN_MS = 8000
export const HOURGLASS_CYCLE_MS = 5000

/** A negative delay puts the animation where the shared clock says it is. */
export function gearAnimationDelayMs(nowMs: number): number {
  return -(nowMs % GEAR_TURN_MS)
}

// astrid-ios `BoardSymbols.xcassets/board-state-*.svg` (ADEV-497): the same drawing on every
// platform, in the current colour so the theme's muted ink shows through.
const STROKE = { fill: "none", stroke: "currentColor", strokeWidth: 1.75, strokeLinecap: "round", strokeLinejoin: "round" } as const

function Glyph({ name }: { name: BoardColumnSymbolName }) {
  switch (name) {
    case "ideas":
      return (
        <g {...STROKE}>
          <path d="M9 17.5h6" />
          <path d="M10 20.5h4" />
          <path d="M12 3.5a6 6 0 0 0-3.6 10.8c.7.5 1.1 1.3 1.1 2.1v1.1h5v-1.1c0-.8.4-1.6 1.1-2.1A6 6 0 0 0 12 3.5z" />
          <path d="M12 7.5a2.5 2.5 0 0 0-2.5 2.5" />
        </g>
      )
    case "ready":
      return (
        <g {...STROKE}>
          <rect x="7.5" y="2.5" width="9" height="19" rx="3" />
          <circle cx="12" cy="7" r="1.6" />
          <circle cx="12" cy="12" r="1.6" />
          <circle cx="12" cy="17" r="2.1" fill="currentColor" />
        </g>
      )
    case "doing":
      return (
        <g {...STROKE}>
          <path d="M10.3 3.2h3.4l.5 2.3 1.6.7 2-1.3 2.4 2.4-1.3 2 .7 1.6 2.3.5v3.4l-2.3.5-.7 1.6 1.3 2-2.4 2.4-2-1.3-1.6.7-.5 2.3h-3.4l-.5-2.3-1.6-.7-2 1.3-2.4-2.4 1.3-2-.7-1.6-2.3-.5v-3.4l2.3-.5.7-1.6-1.3-2 2.4-2.4 2 1.3 1.6-.7z" />
          <circle cx="12" cy="12" r="3" />
        </g>
      )
    case "waiting":
      return (
        <g {...STROKE}>
          <path d="M6.5 3h11" />
          <path d="M6.5 21h11" />
          <path d="M7.5 3v2.5c0 2.3 1.7 4.2 4.5 6.5 2.8-2.3 4.5-4.2 4.5-6.5V3" />
          <path d="M7.5 21v-2.5c0-2.3 1.7-4.2 4.5-6.5 2.8 2.3 4.5 4.2 4.5 6.5V21" />
          <path d="M9.5 19.5h5" />
        </g>
      )
    case "results":
      return (
        <g {...STROKE}>
          <path d="M3 17.5 6 6.5l3 11" />
          <path d="M4.1 13.5h3.8" />
          <path d="M12 4v16" />
          <path d="M15 6.5h3.2a2.6 2.6 0 0 1 0 5.2H15z" />
          <path d="M15 11.7h3.7a2.9 2.9 0 0 1 0 5.8H15z" />
        </g>
      )
    case "testing":
      return (
        <g {...STROKE}>
          <path d="M12 20.5V14" />
          <path d="M12 14c0-4-5.5-4.5-5.5-9.5" />
          <path d="M12 14c0-4 5.5-4.5 5.5-9.5" />
          <path d="M4 7l2.5-2.5L9 7" />
          <path d="M15 7l2.5-2.5L20 7" />
        </g>
      )
    case "done":
      return (
        <g {...STROKE}>
          <path d="M4.5 12.5 9.5 17.5 19.5 6.5" />
        </g>
      )
  }
}

/**
 * The moving marker over an empty column's frame (ADEV-604): Inbox's bulb blinks, Doing's gear
 * turns, Waiting's hourglass runs through its sand and flips. The column draws the frame without
 * its marker (`bareSrc`) and this lays the marker's 3D sprites in the very square the still frame
 * has it painted in, so nothing shows through and the picture is the same one, moving. It replaces
 * ADEV-501's flat gear and hourglass on a patch. Every marker on the page keeps the same time, and
 * all stand still under `prefers-reduced-motion`, showing the painted pose (`.empathy-marker-*` in
 * styles/components.css).
 */
export const BULB_BLINK_MS = 4000

export function EmpathyMarker({
  kind,
  sprites,
  box,
}: {
  kind: EmpathyMarkerKind
  /** The marker's sprites, the first being the still pose: bulb lit/off, gear, hourglass half/full/empty. */
  sprites: string[]
  box: EmpathyMarkerBox
}) {
  // Read once on mount: a server render and the first client render must agree.
  const [now, setNow] = React.useState<number | null>(null)
  React.useEffect(() => setNow(Date.now()), [])
  const cycle = kind === "gear" ? GEAR_TURN_MS : kind === "hourglass" ? HOURGLASS_CYCLE_MS : BULB_BLINK_MS
  const style = {
    left: `${box.left * 100}%`,
    top: `${box.top * 100}%`,
    width: `${box.size * 100}%`,
    "--empathy-marker-cycle": `${cycle}ms`,
    ...(now !== null ? { "--empathy-marker-delay": `${-(now % cycle)}ms` } : {}),
  } as React.CSSProperties
  return (
    <span data-testid="empathy-marker" data-marker={kind} aria-hidden="true" className={`empathy-marker empathy-marker-${kind}`} style={style}>
      <span className="empathy-marker-turn">
        {sprites.map((src, index) => (
          <img key={src} src={src} alt="" draggable={false} data-sprite={index} />
        ))}
      </span>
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
