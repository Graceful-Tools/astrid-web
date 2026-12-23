/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-1088: one bottom sheet, reading core's detent, backdrop dim and drag-to-dismiss fraction
 * from the pinned tokens. Its backdrop is visibly translucent (ADEV-981: Tailwind 4 dropped
 * `bg-opacity-*`, so a class-based dim rendered solid or not at all).
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { BottomSheet, sheetDragDismisses } from '@/components/ui/bottom-sheet'
import { SHEET } from '@/lib/design/sheet-tokens'
import { GESTURE } from '@/lib/design/gesture-tokens'

afterEach(() => vi.useRealTimers())

function open(onClose = vi.fn(), onRowClick = vi.fn()) {
  render(
    <div onClick={onRowClick}>
      <BottomSheet open onClose={onClose} testId="s">
        <input data-testid="field" />
      </BottomSheet>
    </div>,
  )
  return { onClose, onRowClick }
}

describe('BottomSheet (ADEV-1088)', () => {
  it('dims the backdrop by core’s token, visibly translucent', () => {
    open()
    const backdrop = screen.getByTestId('s-backdrop')
    expect(backdrop.className).toContain('bg-black')
    expect(backdrop.style.opacity).toBe(String(SHEET.backdropDim))
    expect(SHEET.backdropDim).toBeGreaterThan(0)
    expect(SHEET.backdropDim).toBeLessThan(1)
  })

  it('takes at most core’s detent of the viewport', () => {
    open()
    expect(screen.getByTestId('s').style.maxHeight).toBe(`${SHEET.detent * 100}dvh`)
  })

  it('a tap on the backdrop dismisses after the present time, without reaching the row', () => {
    vi.useFakeTimers()
    const { onClose, onRowClick } = open()
    fireEvent.click(screen.getByTestId('s-backdrop'))
    expect(onClose).not.toHaveBeenCalled()
    act(() => void vi.advanceTimersByTime(SHEET.presentMs + 1))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onRowClick).not.toHaveBeenCalled()
  })

  it('a tap inside the sheet does not dismiss it or reach the row', () => {
    const { onClose, onRowClick } = open()
    fireEvent.click(screen.getByTestId('field'))
    expect(onClose).not.toHaveBeenCalled()
    expect(onRowClick).not.toHaveBeenCalled()
  })

  it('drag decides by the gesture token', () => {
    expect(sheetDragDismisses(100 * GESTURE.sheetDismissFraction, 100)).toBe(true)
    expect(sheetDragDismisses(100 * GESTURE.sheetDismissFraction - 1, 100)).toBe(false)
    expect(sheetDragDismisses(10, 0)).toBe(false)
  })

  it('dragging the handle past the fraction dismisses; a short drag springs back', () => {
    vi.useFakeTimers()
    const { onClose } = open()
    const card = screen.getByTestId('s')
    card.getBoundingClientRect = () => ({ height: 400 }) as DOMRect
    const handle = screen.getByTestId('s-handle')

    fireEvent.pointerDown(handle, { clientY: 0, pointerId: 1 })
    fireEvent.pointerMove(handle, { clientY: 400 * GESTURE.sheetDismissFraction - 10, pointerId: 1 })
    expect(card.style.transform).toContain('translateY(')
    fireEvent.pointerUp(handle, { clientY: 400 * GESTURE.sheetDismissFraction - 10, pointerId: 1 })
    act(() => void vi.advanceTimersByTime(SHEET.presentMs + 1))
    expect(onClose).not.toHaveBeenCalled()
    expect(card.style.transform).toBe('translateY(0px)')

    fireEvent.pointerDown(handle, { clientY: 0, pointerId: 1 })
    fireEvent.pointerUp(handle, { clientY: 400 * GESTURE.sheetDismissFraction + 10, pointerId: 1 })
    act(() => void vi.advanceTimersByTime(SHEET.presentMs + 1))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('Escape dismisses', () => {
    vi.useFakeTimers()
    const { onClose } = open()
    fireEvent.keyDown(document, { key: 'Escape' })
    act(() => void vi.advanceTimersByTime(SHEET.presentMs + 1))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
