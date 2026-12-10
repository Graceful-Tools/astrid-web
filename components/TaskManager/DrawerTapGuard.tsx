"use client"

import React from "react"

interface DrawerTapGuardProps {
  /** Is the left drawer open? */
  open: boolean
  /** Tapping the guard closes the drawer. */
  onDismiss: () => void
}

/**
 * The transparent guard over the content area while the left drawer is open: it
 * tints what the drawer is covering and catches the tap that closes it.
 *
 * It stays mounted whether or not the drawer is open, and that is the point
 * (AWTD-1379): a freshly inserted element has no previous computed style to
 * transition from, so mounting it only once the drawer opened painted it at its
 * final position on the first frame. Mounted up front, adding the class is a
 * state change the browser can animate: the CSS slides the guard along with the
 * content, so its tint can appear at once (ADEV-809) and still only ever covers
 * the content. It catches taps once the panel has landed.
 */
export function DrawerTapGuard({ open, onDismiss }: DrawerTapGuardProps) {
  return (
    <div
      className={`ios-drawer-overlay ${open ? 'ios-drawer-overlay-visible' : ''}`}
      // `pointer-events: none` already keeps a closed guard out of the way in a
      // browser; leaving the handler off too means it cannot fire at all.
      onClick={open ? onDismiss : undefined}
      aria-hidden="true"
      data-testid="drawer-tap-guard"
    />
  )
}
