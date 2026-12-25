/**
 * @vitest-environment jsdom
 */

/**
 * Swiping right on a card in the mobile board did not open the sidebar (ADEV-1228). The board's column
 * carousel scrolls sideways, so it owned every touch. At its first column it has nothing to scroll
 * right, so the swipe belongs to the surface, as it does on the list.
 */

import React from 'react'
import { describe, it, expect, vi } from 'vitest'
import { render, fireEvent } from '@testing-library/react'
import { useSwipe } from '@/hooks/use-swipe'

function Body({ onSwipeRight, onSwipeLeft }: { onSwipeRight: () => void; onSwipeLeft: () => void }) {
  const handlers = useSwipe({ onSwipeRight, onSwipeLeft }, { threshold: 50, yieldAtScrollStart: true })
  return (
    <div data-testid="body" {...handlers}>
      <div data-testid="carousel" style={{ overflowX: 'auto' }}>
        <span data-testid="card">card</span>
      </div>
    </div>
  )
}

function swipe(el: HTMLElement, fromX: number, toX: number) {
  fireEvent.touchStart(el, { touches: [{ clientX: fromX, clientY: 100 }] })
  fireEvent.touchMove(el, { touches: [{ clientX: toX, clientY: 102 }] })
  fireEvent.touchEnd(el, { changedTouches: [{ clientX: toX, clientY: 102 }] })
}

function setup(scrollLeft: number) {
  const onSwipeRight = vi.fn()
  const onSwipeLeft = vi.fn()
  const utils = render(<Body onSwipeRight={onSwipeRight} onSwipeLeft={onSwipeLeft} />)
  const carousel = utils.getByTestId('carousel')
  Object.defineProperty(carousel, 'scrollWidth', { configurable: true, value: 900 })
  Object.defineProperty(carousel, 'clientWidth', { configurable: true, value: 300 })
  carousel.scrollLeft = scrollLeft
  return { ...utils, onSwipeRight, onSwipeLeft }
}

describe('ADEV-1228 board carousel yields a rightward swipe at its first column', () => {
  it('opens on a right swipe over a card when the carousel is at the start', () => {
    const { getByTestId, onSwipeRight } = setup(0)
    swipe(getByTestId('card'), 100, 260)
    expect(onSwipeRight).toHaveBeenCalledTimes(1)
  })

  it('leaves the swipe to the carousel once it has scrolled', () => {
    const { getByTestId, onSwipeRight } = setup(300)
    swipe(getByTestId('card'), 100, 260)
    expect(onSwipeRight).not.toHaveBeenCalled()
  })

  it('leaves a leftward swipe to the carousel even at the start', () => {
    const { getByTestId, onSwipeLeft } = setup(0)
    swipe(getByTestId('card'), 260, 100)
    expect(onSwipeLeft).not.toHaveBeenCalled()
  })
})
