"use client"

/**
 * The one bottom sheet (ADEV-1088): a phone's sheet rises from the bottom edge, a tablet's is the
 * same sheet centred at a card width, as the iPhone and iPad apps do. Detent, backdrop dim,
 * present time and the drag-to-dismiss distance all come from core's pinned tokens
 * (lib/design/sheet-tokens.ts, gesture-tokens.ts), never from a literal here.
 *
 * It owns what every sheet had its own copy of: the portal to `document.body` (a transformed
 * ancestor, such as a task row, would otherwise become `position: fixed`'s containing block), the
 * tap on the backdrop, Escape, the drag handle, and keeping a tap from reaching the row that
 * opened it (React events bubble through the React tree, not the DOM tree). The body scrolls and
 * the height is in `dvh`, so the on-screen keyboard does not push the sheet off screen.
 */
import * as React from "react"
import { createPortal } from "react-dom"
import { GESTURE } from "@/lib/design/gesture-tokens"
import { SHEET } from "@/lib/design/motion-tokens"

export interface BottomSheetProps {
  open: boolean
  onClose: () => void
  children: React.ReactNode
  /** The sheet's accessible name. */
  ariaLabel?: string
  /** Extra classes for the sheet's card. */
  className?: string
  /** A hook for e2e: the card carries it, the backdrop `${testId}-backdrop`. */
  testId?: string
}

/** Pure: should a drag of `dy` px carry a sheet `height` px tall away? */
export function sheetDragDismisses(dy: number, height: number): boolean {
  return height > 0 && dy / height >= GESTURE.sheetDismissFraction
}

const MAX_HEIGHT = `${SHEET.detent * 100}dvh`

export function BottomSheet({ open, onClose, children, ariaLabel, className = "", testId = "bottom-sheet" }: BottomSheetProps) {
  const [closing, setClosing] = React.useState(false)
  const [drag, setDrag] = React.useState<number | null>(null)
  const cardRef = React.useRef<HTMLDivElement>(null)
  const dragStart = React.useRef<number | null>(null)

  React.useEffect(() => {
    if (open) setClosing(false)
  }, [open])

  const dismiss = React.useCallback(() => {
    setClosing(true)
    setDrag(null)
    window.setTimeout(() => {
      onClose()
      setClosing(false)
    }, SHEET.presentMs)
  }, [onClose])

  React.useEffect(() => {
    if (!open || closing) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismiss()
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [open, closing, dismiss])

  if ((!open && !closing) || typeof window === "undefined") return null

  const stopLeaking = (event: React.SyntheticEvent) => event.stopPropagation()

  const onHandleDown = (event: React.PointerEvent) => {
    dragStart.current = event.clientY
    event.currentTarget.setPointerCapture?.(event.pointerId)
    setDrag(0)
  }
  const onHandleMove = (event: React.PointerEvent) => {
    if (dragStart.current === null) return
    setDrag(Math.max(0, event.clientY - dragStart.current))
  }
  const onHandleUp = (event: React.PointerEvent) => {
    if (dragStart.current === null) return
    const dy = Math.max(0, event.clientY - dragStart.current)
    dragStart.current = null
    const height = cardRef.current?.getBoundingClientRect().height ?? 0
    if (sheetDragDismisses(dy, height)) dismiss()
    else setDrag(null)
  }

  const dragging = drag !== null
  const transform = closing ? "translateY(100%)" : dragging ? `translateY(${drag}px)` : "translateY(0)"
  const transition = dragging ? "none" : `transform ${SHEET.presentMs}ms ease-out`

  return createPortal(
    <div className="fixed inset-0 z-50" onClick={stopLeaking} data-testid={`${testId}-root`}>
      <div
        data-testid={`${testId}-backdrop`}
        aria-hidden="true"
        className="absolute inset-0 bg-black"
        style={{
          opacity: closing ? 0 : SHEET.backdropDim,
          transition: `opacity ${SHEET.presentMs}ms ease-out`,
        }}
        onClick={event => {
          stopLeaking(event)
          dismiss()
        }}
      />
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        data-testid={testId}
        className={`absolute inset-x-0 bottom-0 mx-auto flex w-full max-w-md flex-col rounded-t-[var(--picker-sheet-radius)] bg-theme-surface shadow-xl sm:bottom-4 sm:rounded-[var(--picker-sheet-radius)] ${className}`}
        style={{ maxHeight: MAX_HEIGHT, transform, transition }}
      >
        <div
          data-testid={`${testId}-handle`}
          className="flex shrink-0 cursor-grab touch-none justify-center pb-2 pt-3"
          onPointerDown={onHandleDown}
          onPointerMove={onHandleMove}
          onPointerUp={onHandleUp}
          onPointerCancel={() => {
            dragStart.current = null
            setDrag(null)
          }}
        >
          <div className="h-1 w-10 rounded-full bg-theme-active" />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {children}
          <div className="h-safe-area-inset-bottom pb-6" />
        </div>
      </div>
    </div>,
    document.body,
  )
}

export default BottomSheet
