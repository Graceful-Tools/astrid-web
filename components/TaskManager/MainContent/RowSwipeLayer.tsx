"use client"

import React from "react"
import { Trash2 } from "lucide-react"
import { useTranslations } from "@/lib/i18n/client"
import { GESTURE } from "@/lib/design/gesture-tokens"
import { touchOwner } from "@/lib/gestures/swipe-owner"
import { askRowSwipe, type RowSwipeActions } from "@/lib/row-swipe"
import { canUserEditTask } from "@/lib/list-permissions"
import type { Task } from "@/types/task"

/**
 * The one swipe a task row has (ADEV-1089), mounted INSIDE the row it moves.
 *
 * Which actions exist, on which side, and whether a full swipe performs them is core's `rowSwipe`
 * answer (lib/row-swipe.ts); the distances are the `gesture.*` tokens. This layer only moves the row
 * and decides, from where the finger let go, between three outcomes:
 *
 * - **perform**: dragged past `swipeCommitDistance`, or flicked faster than `swipeCommitPredicted`
 *   px/s past `swipeMinDistance`, and the action's `fullSwipePerforms` is true;
 * - **reveal**: past `swipeMinDistance` but not committed: the row rests open on its action;
 * - **cancel**: under `swipeMinDistance`, or the touch was cancelled: the row springs back.
 *
 * Only the trailing side exists (a rightward swipe on a list is the drawer's). The row claims a touch
 * only once it has moved sideways further than up or down, so a vertical scroll that starts on a row
 * still scrolls (`touch-action: pan-y` on the row, and the axis lock below). A touch that starts in a
 * sideways scroller or a portalled dialog is theirs (touchOwner).
 *
 * It is a component, loaded on demand by TaskRow (components/TaskManager/lazy-panels.ts), and moves
 * the row by its own style rather than through React state, so a drag re-renders nothing else and the
 * gesture costs the list route's first load nothing.
 */
export function RowSwipeLayer({ actions, onPerform }: { actions: RowSwipeActions; onPerform: (action: string) => void }) {
  const { t } = useTranslations()
  const trailing = actions.trailing[0] ?? null
  const holder = React.useRef<HTMLSpanElement>(null)
  const [revealed, setRevealed] = React.useState(false)
  // The latest props, so the listeners below are attached once per row rather than per render.
  const live = React.useRef({ trailing, onPerform })
  live.current = { trailing, onPerform }
  const control = React.useRef<{ close: () => void } | null>(null)

  React.useEffect(() => {
    const row = holder.current?.parentElement
    if (!row || !trailing) return
    row.style.touchAction = "pan-y"

    let origin: { x: number; y: number; from: number } | null = null
    let axis: "x" | "y" | null = null
    let offset = 0
    let swallowClick = false
    let last: { x: number; t: number } | null = null
    let velocity = 0
    let inset = 0

    const move = (next: number, dragging: boolean) => {
      offset = next
      row.style.transform = next ? `translateX(${next}px)` : ""
      // The row follows the finger exactly, and only settles (the card's own transition) on release.
      row.style.transition = dragging ? "none" : ""
      if (next) row.dataset.swipeOpen = dragging ? "dragging" : "true"
      else delete row.dataset.swipeOpen
      setRevealed(next !== 0)
    }
    control.current = { close: () => move(0, false) }

    const onStart = (event: TouchEvent) => {
      const touch = event.touches[0]
      if (!touch || event.touches.length > 1 || touchOwner(event.target, row) !== null) return
      // The row sits inside a padded list, so resting open also clears that inset, or the action's
      // trailing edge would be cut off by the screen.
      if (!row.dataset.swipeOpen) inset = Math.max(0, (row.parentElement?.getBoundingClientRect().right ?? 0) - row.getBoundingClientRect().right)
      origin = { x: touch.clientX, y: touch.clientY, from: row.dataset.swipeOpen === "true" ? -(GESTURE.swipeCommitDistance + inset) : 0 }
      last = { x: touch.clientX, t: Date.now() }
      axis = null
      velocity = 0
    }
    const onMove = (event: TouchEvent) => {
      const touch = event.touches[0]
      if (!origin || !touch || axis === "y") return
      const dx = touch.clientX - origin.x
      const dy = touch.clientY - origin.y
      if (axis === null) {
        if (Math.abs(dx) < GESTURE.swipeMinDistance && Math.abs(dy) < GESTURE.swipeMinDistance) return
        // Decide once: up and down is the list's, and the row stays where it is.
        axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y"
        if (axis === "y") return
      }
      const now = Date.now()
      if (last && now > last.t) velocity = ((last.x - touch.clientX) / (now - last.t)) * 1000
      last = { x: touch.clientX, t: now }
      // Only leftward, and no further than the action is wide plus a little give.
      move(Math.max(-GESTURE.swipeCommitDistance * 2, Math.min(0, origin.from + dx)), true)
    }
    const finish = (cancelled: boolean) => {
      const wasHorizontal = axis === "x"
      origin = null
      axis = null
      if (!wasHorizontal) return
      // The click that ends a swipe is not a tap on the row.
      swallowClick = true
      setTimeout(() => {
        swallowClick = false
      }, 0)
      const distance = -offset
      const flicked = velocity >= GESTURE.swipeCommitPredicted && distance >= GESTURE.swipeMinDistance
      const { trailing: action, onPerform: perform } = live.current
      if (!cancelled && action?.fullSwipePerforms && (distance >= GESTURE.swipeCommitDistance || flicked)) {
        move(0, false)
        perform(action.action)
      } else if (!cancelled && distance >= GESTURE.swipeMinDistance) {
        move(-(GESTURE.swipeCommitDistance + inset), false)
      } else {
        move(0, false)
      }
    }
    const onEnd = () => finish(false)
    const onCancel = () => finish(true)
    // Capture phase: a tap on an open row closes it instead of opening the task.
    const onClick = (event: MouseEvent) => {
      // The action itself is a tap that means what it says.
      if ((event.target as Element | null)?.closest("[data-row-swipe-action]")) return
      const open = row.dataset.swipeOpen === "true"
      if (!swallowClick && !open) return
      event.stopPropagation()
      event.preventDefault()
      if (!swallowClick) move(0, false)
    }

    row.addEventListener("touchstart", onStart, { passive: true })
    row.addEventListener("touchmove", onMove, { passive: true })
    row.addEventListener("touchend", onEnd)
    row.addEventListener("touchcancel", onCancel)
    row.addEventListener("click", onClick, true)
    return () => {
      row.removeEventListener("touchstart", onStart)
      row.removeEventListener("touchmove", onMove)
      row.removeEventListener("touchend", onEnd)
      row.removeEventListener("touchcancel", onCancel)
      row.removeEventListener("click", onClick, true)
      row.style.touchAction = ""
      row.style.transform = ""
      row.style.transition = ""
      delete row.dataset.swipeOpen
      control.current = null
    }
  }, [trailing])

  return (
    <span ref={holder} className="contents">
      {trailing && revealed && (
        // Only in the DOM while revealed: at rest a box past the right edge widens the scrollable area
        // and its label reads as row text. Beside the row's trailing edge, so it travels with the row.
        <button
          type="button"
          data-testid="row-swipe-action"
          data-row-swipe-action={trailing.action}
          aria-label={t(trailing.labelKey)}
          onClick={(event) => {
            // It sits inside the row, so its tap must not also open the task.
            event.stopPropagation()
            control.current?.close()
            live.current.onPerform(trailing.action)
          }}
          className="absolute inset-y-0 left-full flex flex-col items-center justify-center gap-1 text-xs font-medium text-danger"
          style={{ width: GESTURE.swipeCommitDistance }}
        >
          {/* The app's round trash button with its label beneath (ADEV-1214). */}
          <span className="flex h-11 w-11 items-center justify-center rounded-full bg-danger text-danger-foreground">
            <Trash2 className="h-5 w-5" aria-hidden="true" />
          </span>
          <span>{t(trailing.labelKey)}</span>
        </button>
      )}
    </span>
  )
}

/**
 * A task row's swipe. The answer and the permission check live here so they stay out of the list
 * route's first load. The app shell holds its skeleton until the door has loaded
 * (lib/core-rules/browser.ts), so by the time a row renders the answer is there.
 */
export function TaskRowSwipe({ task, viewer, onDelete }: {
  task: Task
  viewer: Parameters<typeof canUserEditTask>[0] | undefined
  onDelete: (taskId: string) => void | Promise<void>
}) {
  const list = task.lists?.[0]
  const canEdit = list ? (viewer ? canUserEditTask(viewer, task, list) : false) : true
  const actions = React.useMemo(() => {
    const offered = askRowSwipe({ id: task.id, canEdit }, 'list')
    return offered?.trailing.length ? offered : null
  }, [task.id, canEdit])
  const perform = React.useCallback(() => { void onDelete(task.id) }, [onDelete, task.id])
  return actions ? <RowSwipeLayer actions={actions} onPerform={perform} /> : null
}
