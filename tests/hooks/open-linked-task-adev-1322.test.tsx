/**
 * ADEV-1322: on a phone, a link to a task (`/lists/<id>?task=<id>`, as reminders and emails send)
 * showed the list with the row selected and never the details. The selection starts as the linked
 * task, and the switch to the details waited for the two to differ.
 */
import { useState } from 'react'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useOpenLinkedTask } from '@/hooks/task-manager/useOpenLinkedTask'
import type { Task } from '@/types/task'

const task = (id: string) => ({ id, title: id }) as Task

type Props = { linkedTaskId?: string; tasks: Task[]; loading?: boolean; isMobile?: boolean }

/** Selection starts as the linked task, as the controller's does. */
function open(initialProps: Props) {
  const setMobileView = vi.fn()
  const view = renderHook((props: Props) => {
    const [selectedTaskId, setSelectedTaskId] = useState(props.linkedTaskId ?? '')
    useOpenLinkedTask({ loading: false, isMobile: true, ...props, selectedTaskId, setSelectedTaskId, setMobileView })
    return { selectedTaskId, setSelectedTaskId }
  }, { initialProps })
  return { ...view, setMobileView }
}

describe('a link to a task opens its details on a phone (ADEV-1322)', () => {
  beforeEach(() => {
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(run => { run(0); return 0 })
  })
  afterEach(() => { vi.restoreAllMocks() })

  it('shows the details once the linked task has loaded, not before', () => {
    const { rerender, setMobileView } = open({ linkedTaskId: 'a', tasks: [], loading: true })
    expect(setMobileView).not.toHaveBeenCalled()

    rerender({ linkedTaskId: 'a', tasks: [task('a')] })
    expect(setMobileView.mock.calls).toEqual([['task']])
  })

  it('does not reopen them when the tasks refresh after the person went back', () => {
    const { rerender, setMobileView } = open({ linkedTaskId: 'a', tasks: [task('a')] })
    setMobileView.mockClear()

    rerender({ linkedTaskId: 'a', tasks: [task('a'), task('b')] })
    expect(setMobileView).not.toHaveBeenCalled()
  })

  it('stays on the list when the linked task is not there', () => {
    const { setMobileView } = open({ linkedTaskId: 'gone', tasks: [task('a')] })
    expect(setMobileView).not.toHaveBeenCalled()
  })

  it('leaves the phone view alone on a wider layout', () => {
    const { setMobileView } = open({ linkedTaskId: 'a', tasks: [task('a')], isMobile: false })
    expect(setMobileView).not.toHaveBeenCalled()
  })

  it('does not act on a row selected after the page opened without a link', () => {
    const { result, rerender, setMobileView } = open({ tasks: [task('a')] })
    act(() => result.current.setSelectedTaskId('a'))
    rerender({ linkedTaskId: 'a', tasks: [task('a')] })
    expect(setMobileView).not.toHaveBeenCalled()
  })

  it('opens a second link followed without a page load', () => {
    const { result, rerender, setMobileView } = open({ linkedTaskId: 'a', tasks: [task('a'), task('b')] })
    setMobileView.mockClear()

    rerender({ linkedTaskId: 'b', tasks: [task('a'), task('b')] })
    expect(result.current.selectedTaskId).toBe('b')
    expect(setMobileView.mock.calls).toEqual([['task']])
  })
})
