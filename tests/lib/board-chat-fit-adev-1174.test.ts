import { describe, expect, it } from 'vitest'
import { boardFitsBesideChat } from '@/lib/board-chat-fit'

describe('ADEV-1174: the message panel yields to a board that needs the room', () => {
  it('hides the panel at 1100 wide when the default columns do not all fit beside it', () => {
    expect(boardFitsBesideChat({ viewportWidth: 1100, columnCount: 5 })).toBe(false)
  })

  it('shows the panel on a wide window', () => {
    expect(boardFitsBesideChat({ viewportWidth: 2200, columnCount: 5 })).toBe(true)
  })

  it('fits exactly at the boundary', () => {
    const needs = 4 * 250 + 3 * 12
    expect(boardFitsBesideChat({ viewportWidth: needs + 640, columnCount: 4 })).toBe(true)
    expect(boardFitsBesideChat({ viewportWidth: needs + 639, columnCount: 4 })).toBe(false)
  })

  it('gives the room back when the sidebar is collapsed', () => {
    expect(boardFitsBesideChat({ viewportWidth: 1100, columnCount: 2, sidebarCollapsed: true })).toBe(true)
  })
})
