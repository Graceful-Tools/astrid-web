/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-746: a swipe right on mobile Safari could leave the panel half-dragged.
 * Safari fires touchcancel (not touchend) when it takes over a gesture, so the
 * drag offset set by onSwipeProgress was never reset.
 */

import React from 'react'
import { describe, it, expect, vi } from 'vitest'
import { render, fireEvent } from '@testing-library/react'
import { useSwipe } from '@/hooks/use-swipe'

function Panel(props: { onSwipeProgress: () => void; onSwipeCancel: () => void; onSwipeRight: () => void }) {
  const handlers = useSwipe(props, { threshold: 50 })
  return <div data-testid="panel" {...handlers} />
}

describe('useSwipe touchcancel (ADEV-746)', () => {
  it('springs back and does not fire a swipe when the touch is cancelled', () => {
    const onSwipeCancel = vi.fn()
    const onSwipeRight = vi.fn()
    const { getByTestId } = render(
      <Panel onSwipeProgress={vi.fn()} onSwipeCancel={onSwipeCancel} onSwipeRight={onSwipeRight} />,
    )
    const el = getByTestId('panel')
    fireEvent.touchStart(el, { touches: [{ clientX: 100, clientY: 100 }] })
    fireEvent.touchMove(el, { touches: [{ clientX: 160, clientY: 102 }] })
    fireEvent.touchCancel(el)
    expect(onSwipeCancel).toHaveBeenCalledTimes(1)
    expect(onSwipeRight).not.toHaveBeenCalled()

    // A stale start point must not turn the next bare touchend into a swipe.
    fireEvent.touchEnd(el, { changedTouches: [{ clientX: 300, clientY: 100 }] })
    expect(onSwipeRight).not.toHaveBeenCalled()
  })
})
