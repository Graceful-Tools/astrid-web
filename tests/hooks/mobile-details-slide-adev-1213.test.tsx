/**
 * ADEV-1213: on a phone, a tapped task's details slide in from the frame that draws them. The panel
 * used to be drawn off screen, then wait two frames and re-render the whole task manager to start.
 */
import { act, renderHook } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useTaskManagerLayout } from '@/hooks/useTaskManagerLayout'
import { NAV_POP_MS } from '@/lib/design/motion-tokens'

const css = readFileSync(join(process.cwd(), 'styles', 'components.css'), 'utf8')

describe('phone task details slide in at once (ADEV-1213)', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('is open in the render that shows it, with no frame to wait for', () => {
    const frames = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 0)
    const views: Array<[string, boolean]> = []
    const { result } = renderHook(() => {
      const layout = useTaskManagerLayout({})
      views.push([layout.mobileView, layout.isMobileTaskDetailOpen])
      return layout
    })
    expect(result.current.isMobileTaskDetailOpen).toBe(false)

    act(() => result.current.setMobileView('task'))

    expect(views.filter(([view]) => view === 'task')).not.toContainEqual(['task', false])
    expect(frames).not.toHaveBeenCalled()
  })

  it('is no longer open while it slides out, and closed after', () => {
    vi.useFakeTimers()
    const { result } = renderHook(() => useTaskManagerLayout({}))
    act(() => result.current.setMobileView('task'))

    act(() => result.current.handleMobileBack())
    expect(result.current.isMobileTaskDetailOpen).toBe(false)
    expect(result.current.isMobileTaskDetailClosing).toBe(true)

    act(() => { vi.advanceTimersByTime(NAV_POP_MS) })
    expect(result.current.mobileView).toBe('list')
    expect(result.current.isMobileTaskDetailOpen).toBe(false)
    expect(result.current.isMobileTaskDetailClosing).toBe(false)
  })

  it('the stylesheet starts the slide off screen, for task details only', () => {
    // Settings is drawn with the open class too, and has never slid in.
    expect(css).toMatch(
      /@starting-style \{\s*\.task-panel-mobile\.task-panel-mobile-open\[data-task-pane\] \{\s*transform: translateX\(100%\) !important;/,
    )
  })
})
