"use client"

/**
 * The modal chrome both list-settings popovers render (task 9377bc2c).
 *
 * They each carried their own copy of it: the same portal-when-mounted dance,
 * the same full-screen-on-mobile / centred-card-on-desktop overlay with the
 * same two hardcoded z-indexes, the same click-outside and Escape handling, the
 * same close button. That is the part of them that genuinely WAS near-identical
 * — and the part where a divergence shows up as a modal you cannot dismiss on
 * one screen and can on another.
 *
 * What is not shared is what is inside: the system-list popover is a flat
 * filter panel keyed off a list id, the user-list one is tabbed over
 * membership, statuses and admin settings and needs a whole TaskList. Merging
 * those into one component would mean a prop set that is half-ignored on every
 * render, so the shell is the seam and the bodies stay apart.
 */

import React, { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { DIALOG_SETTINGS_SHEET } from "@/components/ui/dialog"
import { BottomSheet } from "@/components/ui/bottom-sheet"
import { X } from "lucide-react"

export interface SettingsModalShellProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Title row content — heading plus whatever icons the caller puts beside it. */
  header: React.ReactNode
  /** Optional line under the title. */
  subtitle?: React.ReactNode
  /** Body. Owns its own padding, since the tabbed variant pads inside its tabs. */
  children: React.ReactNode
  /** Actions that stay put under the scrolling body, e.g. Save. */
  footer?: React.ReactNode
  /**
   * `modal` (default) is the settings sheet, sized as on the iPad (ADEV-1233) —
   * right for List Settings, which is a lot of shared configuration.
   * `sheet` is sized to its content: a bottom sheet on mobile and a narrow
   * card on desktop, for a quick panel like Sort & Filters that should not
   * take over the screen (AWTD-1271).
   */
  variant?: "modal" | "sheet"
  testId?: string
}

/**
 * The body is the one scroller. `relative` keeps absolutely positioned controls inside it: a Select's
 * hidden native select otherwise escapes and makes the card behind scroll as well (ADEV-1677).
 */
const BODY = "relative flex-1 min-h-0 overflow-y-auto overscroll-contain touch-pan-y"
const FOOTER = "shrink-0 border-t theme-border p-4 pb-[max(1rem,env(safe-area-inset-bottom))]"

const LAYOUT = {
  modal: {
    overlay: "items-center justify-center",
    card: DIALOG_SETTINGS_SHEET,
  },
  sheet: {
    overlay: "items-end justify-center md:items-center",
    card: "w-full max-h-[85vh] rounded-t-xl rounded-b-none md:max-w-md md:mx-4 md:rounded-lg",
  },
} as const

export function SettingsModalShell({
  open,
  onOpenChange,
  header,
  subtitle,
  children,
  footer,
  variant = "modal",
  testId = "settings-modal-card",
}: SettingsModalShellProps) {
  const layout = LAYOUT[variant]
  // Portals need a document, and this renders during SSR too.
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // A menu open inside the modal takes Escape first and marks it handled.
    if (e.key === "Escape" && !e.defaultPrevented) onOpenChange(false)
  }

  // Dismiss only on a press that both starts and ends on the overlay itself
  // (AWTD-1595). A press that starts inside the card can end outside it when
  // the card resizes under the pointer — Radix tabs switch on mousedown, and
  // Insights' short "Loading…" body shrinks the centred card — and the browser
  // then fires `click` on the overlay, the common ancestor, closing the modal.
  // The click event itself cannot say where the press ended (it lands on the
  // common ancestor either way), so mouseup is recorded too.
  const pressStartedOnOverlay = useRef(false)
  const pressEndedOnOverlay = useRef(false)

  if (variant === "sheet") {
    // The one bottom sheet (ADEV-1088): detents, backdrop, drag to dismiss and Escape are its.
    return (
      <BottomSheet open={open} onClose={() => onOpenChange(false)} testId={testId} className="overflow-hidden">
        <div className="border-b theme-border p-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center space-x-2">{header}</div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onOpenChange(false)}
              className="theme-text-muted hover:theme-text-primary p-1"
            >
              <X className="w-4 h-4" />
            </Button>
          </div>
          {subtitle}
        </div>
        <div className={BODY}>{children}</div>
        {footer && <div className={FOOTER}>{footer}</div>}
      </BottomSheet>
    )
  }

  if (!mounted || !open || typeof document === "undefined") return null

  return createPortal(
    <div
      className={`fixed inset-0 bg-black/50 flex z-modal ${layout.overlay}`}
      onKeyDown={handleKeyDown}
      onMouseDown={e => { pressStartedOnOverlay.current = e.target === e.currentTarget }}
      onMouseUp={e => { pressEndedOnOverlay.current = e.target === e.currentTarget }}
      onClick={e => {
        if (pressStartedOnOverlay.current && pressEndedOnOverlay.current && e.target === e.currentTarget) onOpenChange(false)
        pressStartedOnOverlay.current = false
        pressEndedOnOverlay.current = false
      }}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
    >
      <Card
        className={`theme-bg-primary theme-border p-0 shadow-lg flex flex-col overflow-hidden relative z-modal-card ${layout.card}`}
        data-testid={testId}
        onClick={e => e.stopPropagation()}
      >
        <div className="p-4 border-b theme-border">
          <div className="flex items-center justify-between">
            <div className="flex items-center space-x-2">{header}</div>
            <div className="flex items-center space-x-1">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => onOpenChange(false)}
                className="theme-text-muted hover:theme-text-primary p-1"
              >
                <X className="w-4 h-4" />
              </Button>
            </div>
          </div>
          {subtitle}
        </div>

        <div className={BODY}>{children}</div>
        {footer && <div className={FOOTER}>{footer}</div>}
      </Card>
    </div>,
    document.body
  )
}
