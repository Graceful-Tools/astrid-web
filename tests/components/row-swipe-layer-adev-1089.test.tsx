/**
 * ADEV-1089 — the one swipe a task row has, as a person does it: touch, drag, let go. Which actions
 * exist is core's `rowSwipe` answer (tests/lib/core-rules-row-swipe-adev-1089.test.ts); this holds
 * the gesture to core's `gesture.*` distances.
 */
import React from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RowSwipeLayer } from '@/components/TaskManager/MainContent/RowSwipeLayer'
import { GESTURE } from '@/lib/design/gesture-tokens'
import type { RowSwipeActions } from '@/lib/row-swipe'

const OFFERED: RowSwipeActions = {
  leading: [],
  trailing: [{ action: 'delete', tone: 'destructive', fullSwipePerforms: true, labelKey: 'actions.delete' }],
}

function Row({ actions, onPerform, onTap }: { actions: RowSwipeActions; onPerform: (a: string) => void; onTap?: () => void }) {
  return (
    <div data-testid="row" onClick={onTap}>
      <RowSwipeLayer actions={actions} onPerform={onPerform} />
      task
    </div>
  )
}

// Slow by default (~50 px/s), so only the distance decides; `msPerStep` makes a flick.
function drag(row: HTMLElement, from: [number, number], to: [number, number], steps = 4, msPerStep = 150) {
  fireEvent.touchStart(row, { touches: [{ clientX: from[0], clientY: from[1] }] })
  for (let i = 1; i <= steps; i += 1) {
    const x = from[0] + ((to[0] - from[0]) * i) / steps
    const y = from[1] + ((to[1] - from[1]) * i) / steps
    vi.advanceTimersByTime(msPerStep)
    fireEvent.touchMove(row, { touches: [{ clientX: x, clientY: y }] })
  }
  fireEvent.touchEnd(row, { changedTouches: [{ clientX: to[0], clientY: to[1] }] })
}

const home = () => screen.getByTestId('row').style.transform === ''

describe('ADEV-1089 row swipe gesture', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('a full swipe past the commit distance performs the trailing action and leaves the row home', () => {
    const onPerform = vi.fn()
    render(<Row actions={OFFERED} onPerform={onPerform} />)
    drag(screen.getByTestId('row'), [300, 100], [300 - GESTURE.swipeCommitDistance - 10, 100])
    expect(onPerform).toHaveBeenCalledWith('delete')
    expect(home()).toBe(true)
  })

  it('a quick flick past the minimum distance performs it, as the predicted-end token says', () => {
    const onPerform = vi.fn()
    render(<Row actions={OFFERED} onPerform={onPerform} />)
    drag(screen.getByTestId('row'), [300, 100], [300 - GESTURE.swipeMinDistance - 15, 100], 2, 20)
    expect(onPerform).toHaveBeenCalledWith('delete')
  })

  it('a swipe past the minimum but short of commit reveals the action, and tapping it performs it', () => {
    const onPerform = vi.fn()
    render(<Row actions={OFFERED} onPerform={onPerform} />)
    drag(screen.getByTestId('row'), [300, 100], [300 - GESTURE.swipeMinDistance - 10, 100])
    expect(onPerform).not.toHaveBeenCalled()
    expect(screen.getByTestId('row').style.transform).toBe(`translateX(${-GESTURE.swipeCommitDistance}px)`)
    expect(screen.getByTestId('row').dataset.swipeOpen).toBe('true')
    fireEvent.click(screen.getByTestId('row-swipe-action'))
    expect(onPerform).toHaveBeenCalledWith('delete')
    expect(home()).toBe(true)
  })

  it('a tap on a revealed row closes it instead of opening the task', () => {
    const onTap = vi.fn()
    render(<Row actions={OFFERED} onPerform={vi.fn()} onTap={onTap} />)
    drag(screen.getByTestId('row'), [300, 100], [300 - GESTURE.swipeMinDistance - 10, 100])
    // the click that ends the swipe, then a real tap
    fireEvent.click(screen.getByTestId('row'))
    vi.advanceTimersByTime(5)
    fireEvent.click(screen.getByTestId('row'))
    expect(onTap).not.toHaveBeenCalled()
    expect(home()).toBe(true)
    // closed, so the next tap is an ordinary tap
    fireEvent.click(screen.getByTestId('row'))
    expect(onTap).toHaveBeenCalledTimes(1)
  })

  it('cancelling mid-swipe springs back and performs nothing', () => {
    const onPerform = vi.fn()
    render(<Row actions={OFFERED} onPerform={onPerform} />)
    const row = screen.getByTestId('row')
    fireEvent.touchStart(row, { touches: [{ clientX: 300, clientY: 100 }] })
    fireEvent.touchMove(row, { touches: [{ clientX: 300 - GESTURE.swipeCommitDistance - 20, clientY: 100 }] })
    expect(row.style.transform).not.toBe('')
    fireEvent.touchCancel(row)
    expect(onPerform).not.toHaveBeenCalled()
    expect(home()).toBe(true)
  })

  it('a swipe under the minimum distance does nothing', () => {
    const onPerform = vi.fn()
    render(<Row actions={OFFERED} onPerform={onPerform} />)
    drag(screen.getByTestId('row'), [300, 100], [300 - GESTURE.swipeMinDistance + 5, 100])
    expect(onPerform).not.toHaveBeenCalled()
    expect(home()).toBe(true)
  })

  it('a vertical drag is a scroll: the row does not move and nothing is performed', () => {
    const onPerform = vi.fn()
    render(<Row actions={OFFERED} onPerform={onPerform} />)
    drag(screen.getByTestId('row'), [300, 100], [270, 400])
    expect(onPerform).not.toHaveBeenCalled()
    expect(home()).toBe(true)
  })

  it('a rightward swipe has no leading action: the row does not move', () => {
    const onPerform = vi.fn()
    render(<Row actions={OFFERED} onPerform={onPerform} />)
    drag(screen.getByTestId('row'), [100, 100], [300, 100])
    expect(onPerform).not.toHaveBeenCalled()
    expect(home()).toBe(true)
  })

  it('a row core offers no trailing action is inert: no listeners, no touch-action change', () => {
    const onPerform = vi.fn()
    render(<Row actions={{ leading: [], trailing: [] }} onPerform={onPerform} />)
    const row = screen.getByTestId('row')
    drag(row, [300, 100], [100, 100])
    expect(onPerform).not.toHaveBeenCalled()
    expect(home()).toBe(true)
    expect(row.style.touchAction).toBe('')
    expect(screen.queryByTestId('row-swipe-action')).toBeNull()
  })

  it('ADEV-1214: the revealed action is a round trash button with the label beneath, not a red rectangle', () => {
    render(<Row actions={OFFERED} onPerform={vi.fn()} />)
    drag(screen.getByTestId('row'), [300, 100], [300 - GESTURE.swipeMinDistance - 10, 100])
    const action = screen.getByTestId('row-swipe-action')
    expect(action.className).not.toContain('bg-danger')
    expect(action.querySelector('.rounded-full.bg-danger svg')).not.toBeNull()
  })

  it('claims only the vertical pan for the browser while it has an action to offer', () => {
    render(<Row actions={OFFERED} onPerform={vi.fn()} />)
    expect(screen.getByTestId('row').style.touchAction).toBe('pan-y')
  })
})
