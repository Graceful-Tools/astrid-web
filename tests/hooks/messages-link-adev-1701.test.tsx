/**
 * ADEV-1701: a chat mention opens its list's messages, from the bell or an OS notification. The list
 * may not be the one on screen, and on a phone its board would open over the messages (ADEV-1203).
 */
import React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { MessagesLinkContext } from '@/hooks/messages-link-context'
import { useOpenBoardOnListChoice } from '@/hooks/task-manager/useOpenBoardOnListChoice'

vi.mock('@/hooks/use-coarse-pointer', () => ({ useCoarsePointer: () => true }))

const messages = {
  setSelectedListId: vi.fn(), closeTaskDetail: vi.fn(), handleMobileBack: vi.fn(),
  setShowMobileSidebar: vi.fn(), setActivePanel: vi.fn(),
}
const setTaskViewMode = vi.fn()
let link: string | null

const open = (selectedListId: string) => renderHook(
  (props: { selectedListId: string }) => useOpenBoardOnListChoice({
    ...props, selectedTaskId: '', hasProjectBoard: true, isWideLayout: false, taskViewMode: 'list', setTaskViewMode, messages: { ...messages },
  }),
  {
    initialProps: { selectedListId },
    wrapper: ({ children }) => <MessagesLinkContext.Provider value={link}>{children}</MessagesLinkContext.Provider>,
  },
)

describe("a link to a list's messages (ADEV-1701)", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.history.replaceState(null, '', '/lists/trip?messages=1')
  })

  it('chooses the list, then opens its messages once, and not its board', () => {
    link = 'trip'
    const view = open('my-tasks')
    expect(messages.setSelectedListId).toHaveBeenCalledWith('trip')
    expect(messages.setActivePanel).not.toHaveBeenCalled()

    setTaskViewMode.mockClear()
    view.rerender({ selectedListId: 'trip' })
    view.rerender({ selectedListId: 'trip' })
    expect(messages.setActivePanel).toHaveBeenCalledExactlyOnceWith('chat')
    expect(messages.setShowMobileSidebar).toHaveBeenCalledWith(false)
    expect(setTaskViewMode).not.toHaveBeenCalledWith('board')
    expect(window.location.pathname + window.location.search).toBe('/lists/trip')
  })

  it('opens them again from a second mention', () => {
    link = 'trip'
    const view = open('trip')
    link = null
    view.rerender({ selectedListId: 'trip' })
    link = 'trip'
    view.rerender({ selectedListId: 'trip' })
    expect(messages.setActivePanel).toHaveBeenCalledTimes(2)
  })

  it('without one, the list still opens on its board', () => {
    link = null
    open('trip')
    expect(setTaskViewMode).toHaveBeenCalledWith('board')
    expect(messages.setActivePanel).not.toHaveBeenCalled()
  })
})
