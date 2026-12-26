/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-825 — "Add a comment ui broken on iPad mobile web".
 *
 * Jon (iPad, Chrome, board): tapping "Add a comment" in a board card's details raised the keyboard
 * and the whole details callout vanished, leaving the board and the keyboard.
 *
 * Measured in Safari on an iPad simulator with the on-screen keyboard: iOS scrolls the document to
 * reveal the focused field (html.scrollTop 422, despite `overflow: hidden`) and shrinks innerHeight
 * to the space above the keyboard (312). While it does, a `position: fixed` box is drawn offset by
 * that scroll: the callout at `top: 112.5px` measured at -309. The callout re-measured, rightly
 * wanted to sit at the top of the visible space (8, 296 tall), and wrote 8 into `top` — which iOS
 * drew at 8 - 422 = -414, entirely above the screen.
 *
 * The rule pinned here: the callout's style is written in the box's own coordinates, so whatever
 * offset lies between its `top` and where it is drawn is measured and taken back out.
 */
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render } from '@testing-library/react'

vi.mock('@/components/TaskManager/lazy-panels', () => ({
  LazyTaskDetail: () => <div data-testid="detail" />,
}))

import { BoardTaskCallout } from '@/components/TaskManager/BoardTaskCallout'

type Box = { left: number; top: number; width: number; height: number }
const boxes = new Map<string, Box>()
/** How far iOS has scrolled the document under the fixed callout (0 with no keyboard). */
let documentScroll = 0

function rect({ left, top, width, height }: Box): DOMRect {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) } as DOMRect
}

beforeEach(() => {
  documentScroll = 0
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1180 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 734 })
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.hasAttribute('data-board-task-callout')) {
      // A fixed box is drawn where its style says, less whatever iOS has scrolled the document.
      const el = this as HTMLElement
      const top = (parseFloat(el.style.top) || 0) - documentScroll
      const height = parseFloat(el.style.height) || 0
      return rect({ left: parseFloat(el.style.left) || 0, top, width: 500, height })
    }
    return rect(boxes.get(this.getAttribute('data-box') ?? '') ?? { left: 0, top: 0, width: 0, height: 0 })
  })
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute('data-board-task-callout') ? 500 : 0
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  boxes.clear()
  document.body.innerHTML = ''
})

function mountBoard(card: Box, boardTop: number): HTMLElement {
  boxes.set('board', { left: 0, top: boardTop, width: 1180, height: 734 - boardTop })
  boxes.set('card', card)
  const board = document.createElement('div')
  board.setAttribute('data-board-callout-viewport', '')
  board.setAttribute('data-box', 'board')
  const el = document.createElement('div')
  el.setAttribute('data-task-id', 'task-1')
  el.setAttribute('data-box', 'card')
  board.appendChild(el)
  document.body.appendChild(board)
  return el
}

/** Where the callout is drawn on screen, as the browser reports it. */
function drawn(callout: HTMLElement) {
  const r = callout.getBoundingClientRect()
  return { top: r.top, bottom: r.bottom }
}

describe('ADEV-825: the board callout stays on screen when the iPad keyboard opens', () => {
  it('re-measured after iOS scrolls the document for the keyboard, it is drawn above the keyboard', () => {
    // The simulator's numbers: board under a 104.5px header, the card in the middle column.
    const card = mountBoard({ left: 664, top: 286, width: 300, height: 76 }, 104.5)
    render(<BoardTaskCallout taskId="task-1" anchor={card} onClose={vi.fn()} paneProps={{} as never} />)
    const callout = document.querySelector('[data-board-task-callout]') as HTMLElement
    expect(drawn(callout).top).toBe(112.5)

    // The comment field takes focus: iOS scrolls the document 422 and leaves 312 above the keys.
    documentScroll = 422
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 312 })
    boxes.set('board', { left: 0, top: 104.5 - 422, width: 1180, height: 734 })
    boxes.set('card', { left: 664, top: 286 - 422, width: 300, height: 76 })
    act(() => { window.dispatchEvent(new Event('resize')) })

    // On screen, between the top of the window and the keyboard — not 422 above the screen.
    const box = drawn(callout)
    expect(box.top).toBe(8)
    expect(box.bottom).toBe(312 - 8)
  })

  it('ADEV-1276: when the keyboard only covers the page, the callout ends above it and grows back after', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)')
    const vv = Object.assign(new EventTarget(), { height: 734, offsetTop: 0 })
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv })
    try {
      const card = mountBoard({ left: 664, top: 286, width: 300, height: 76 }, 104.5)
      render(<BoardTaskCallout taskId="task-1" anchor={card} onClose={vi.fn()} paneProps={{} as never} />)
      const callout = document.querySelector('[data-board-task-callout]') as HTMLElement
      expect(drawn(callout).bottom).toBe(734 - 8)

      vv.height = 334
      act(() => { vv.dispatchEvent(new Event('resize')) })
      expect(drawn(callout)).toEqual({ top: 112.5, bottom: 334 - 8 })

      vv.height = 734
      act(() => { vv.dispatchEvent(new Event('resize')) })
      expect(drawn(callout).bottom).toBe(734 - 8)
    } finally {
      Object.defineProperty(window, 'visualViewport', { configurable: true, value: undefined })
    }
  })

  it('with no keyboard there is no offset to take out: top is the placed top', () => {
    const card = mountBoard({ left: 664, top: 286, width: 300, height: 76 }, 104.5)
    render(<BoardTaskCallout taskId="task-1" anchor={card} onClose={vi.fn()} paneProps={{} as never} />)
    const callout = document.querySelector('[data-board-task-callout]') as HTMLElement
    act(() => { window.dispatchEvent(new Event('resize')) })
    expect(callout.style.top).toBe('112.5px')
  })

  it('once the keyboard closes and iOS scrolls back, it returns to its place under the header', () => {
    const card = mountBoard({ left: 664, top: 286, width: 300, height: 76 }, 104.5)
    render(<BoardTaskCallout taskId="task-1" anchor={card} onClose={vi.fn()} paneProps={{} as never} />)
    const callout = document.querySelector('[data-board-task-callout]') as HTMLElement

    documentScroll = 422
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 312 })
    boxes.set('board', { left: 0, top: 104.5 - 422, width: 1180, height: 734 })
    boxes.set('card', { left: 664, top: 286 - 422, width: 300, height: 76 })
    act(() => { window.dispatchEvent(new Event('resize')) })

    documentScroll = 0
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 734 })
    boxes.set('board', { left: 0, top: 104.5, width: 1180, height: 629.5 })
    boxes.set('card', { left: 664, top: 286, width: 300, height: 76 })
    act(() => { window.dispatchEvent(new Event('resize')) })

    expect(drawn(callout).top).toBe(112.5)
    expect(callout.style.top).toBe('112.5px')
  })
})
