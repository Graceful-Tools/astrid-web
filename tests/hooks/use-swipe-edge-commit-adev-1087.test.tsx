/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-1087: an edge swipe back commits by core's pop rule — past `nav-pop-commit-fraction` of the
 * screen width, or at `edge-commit-velocity` px/s — not on a few pixels of travel.
 */

import React from 'react'
import { describe, it, expect, vi } from 'vitest'
import { render, fireEvent, createEvent } from '@testing-library/react'
import { useSwipe } from '@/hooks/use-swipe'
import { GESTURE } from '@/lib/design/gesture-tokens'

function Surface({ onSwipeRight }: { onSwipeRight: () => void }) {
  const handlers = useSwipe({ onSwipeRight }, {
    edgeZone: GESTURE.edgeZone,
    edgeCommit: { fraction: GESTURE.navPopCommitFraction, velocity: GESTURE.edgeCommitVelocity },
  })
  return <div data-testid="surface" {...handlers} />
}

/** jsdom stamps events with the real clock, so give each one the time the gesture says. */
function touch(type: 'touchStart' | 'touchMove' | 'touchEnd', el: HTMLElement, init: object, timeStamp: number) {
  const event = createEvent[type](el, init)
  Object.defineProperty(event, 'timeStamp', { value: timeStamp })
  fireEvent(el, event)
}

function drag(el: HTMLElement, toX: number, ms: number) {
  // Not from 0: React falls back to the real clock for a falsy timeStamp.
  const t0 = 1000
  touch('touchStart', el, { touches: [{ clientX: 5, clientY: 100 }] }, t0)
  touch('touchMove', el, { touches: [{ clientX: toX, clientY: 100 }] }, t0 + ms / 2)
  touch('touchEnd', el, { changedTouches: [{ clientX: toX, clientY: 100 }] }, t0 + ms)
}

describe('edge swipe back commit (ADEV-1087)', () => {
  const width = () => window.innerWidth

  it('does not commit a slow drag short of half the width', () => {
    const onSwipeRight = vi.fn()
    const { getByTestId } = render(<Surface onSwipeRight={onSwipeRight} />)
    drag(getByTestId('surface'), width() * GESTURE.navPopCommitFraction * 0.5, 4000)
    expect(onSwipeRight).not.toHaveBeenCalled()
  })

  it('commits a slow drag past half the width', () => {
    const onSwipeRight = vi.fn()
    const { getByTestId } = render(<Surface onSwipeRight={onSwipeRight} />)
    drag(getByTestId('surface'), width() * GESTURE.navPopCommitFraction + 10, 4000)
    expect(onSwipeRight).toHaveBeenCalledTimes(1)
  })

  it('commits a short fast flick', () => {
    const onSwipeRight = vi.fn()
    const { getByTestId } = render(<Surface onSwipeRight={onSwipeRight} />)
    drag(getByTestId('surface'), 120, 100)
    expect(onSwipeRight).toHaveBeenCalledTimes(1)
  })
})
