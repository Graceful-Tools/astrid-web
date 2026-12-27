/**
 * ADEV-1341: a list with no messages for this person (someone else's copy-only public list, or a
 * channel the server refuses) shows no Messages pane and no button that opens one. Asking for the
 * channel and failing says so. Both used to draw a spinner that never ended.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, renderHook, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { useListChatChannel } from '@/hooks/use-list-chat-channel'
import { ListChatAvailableContext } from '@/hooks/list-chat-available-context'
import {
  useTaskManagerLayoutRouter,
  type TaskManagerLayoutRouterInput,
} from '@/hooks/task-manager/useTaskManagerLayoutRouter'
import { setChatPaneCollapsed } from '@/hooks/task-manager/useChatPaneCollapsed'
import { ListHeaderControls } from '@/components/TaskManager/MainContent/ListHeaderActions'
import { ChatPanel } from '@/components/chat/ChatPanel'

const answer = (status: number, body: unknown = {}) =>
  vi.fn().mockResolvedValue({ ok: status < 400, status, json: async () => body })

const channel = (listId: string, enabled = true) => ({ listId, userId: 'viewer', enabled })

describe('ADEV-1341: does this list have messages for you', () => {
  beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => {}))
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('no, when the page already knows, and nothing is asked', () => {
    const fetchMock = answer(200)
    vi.stubGlobal('fetch', fetchMock)
    const { result } = renderHook(() => useListChatChannel(channel('copy-only', false)))
    expect(result.current.available).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([403, 404])('no, when the server answers %i', async (status) => {
    vi.stubGlobal('fetch', answer(status))
    const { result } = renderHook(() => useListChatChannel(channel('refused')))
    expect(result.current.available).toBe(true)
    await waitFor(() => expect(result.current.available).toBe(false))
  })

  it('a refusal on one list does not hide the messages of the next', async () => {
    vi.stubGlobal('fetch', answer(403))
    const { result, rerender } = renderHook((props) => useListChatChannel(props), {
      initialProps: channel('refused'),
    })
    await waitFor(() => expect(result.current.available).toBe(false))
    vi.stubGlobal('fetch', answer(200, { channel: { id: 'channel-1' } }))
    rerender(channel('mine'))
    expect(result.current.available).toBe(true)
    await waitFor(() => expect(result.current).toMatchObject({ channelId: 'channel-1', state: 'ready', available: true }))
  })

  it('a server error keeps the pane and is reported as failed', async () => {
    vi.stubGlobal('fetch', answer(500))
    const { result } = renderHook(() => useListChatChannel(channel('mine')))
    await waitFor(() => expect(result.current.state).toBe('failed'))
    expect(result.current.available).toBe(true)
  })
})

describe('ADEV-1341: the surfaces that show messages', () => {
  const wrapper = (available: boolean) =>
    function Wrapper({ children }: { children: ReactNode }) {
      return <ListChatAvailableContext.Provider value={available}>{children}</ListChatAvailableContext.Provider>
    }
  const DESKTOP: TaskManagerLayoutRouterInput = {
    isMobile: false, isBoardMode: false, is1Column: false, is2Column: false, is3Column: true,
    isSettingsActive: false, isSettingsPaneClosing: false, settingsSubPage: null, isSearchActive: false,
    activePanel: 'tasks', mobileView: 'list', taskViewMode: 'list', showHamburgerMenu: false, hasUser: true,
    hasSelectedTask: false, isTaskPaneClosing: false, isMobileTaskDetailClosing: false, boardFitsBesideChat: true,
  }

  afterEach(() => act(() => setChatPaneCollapsed(false)))

  it.each([
    ['desktop', {}],
    ['iPad', { is3Column: false, is2Column: true, showHamburgerMenu: true }],
    ['a board', { isBoardMode: true, taskViewMode: 'board' as const }],
  ])('the pane beside the tasks goes on %s', (_name, over) => {
    const pane = (available: boolean) =>
      renderHook(() => useTaskManagerLayoutRouter({ ...DESKTOP, ...over }), { wrapper: wrapper(available) })
        .result.current.showDesktopChatPanel
    expect(pane(true)).toBe(true)
    expect(pane(false)).toBe(false)
  })

  it('a phone left on messages shows the tasks instead', () => {
    const surface = (available: boolean) =>
      renderHook(
        () => useTaskManagerLayoutRouter({ ...DESKTOP, isMobile: true, is1Column: true, is3Column: false, activePanel: 'chat' }),
        { wrapper: wrapper(available) },
      ).result.current.mainSurface
    expect(surface(true)).toBe('mobileChat')
    expect(surface(false)).toBe('content')
  })

  it('a hidden pane offers "Show messages" only where there are some', () => {
    act(() => setChatPaneCollapsed(true))
    const header = (available: boolean) =>
      render(
        <ListHeaderControls surface="list" access={{ canManage: false, public: true }} hasBoard={false} boardMode={false}
          isSearching={false} onCopy={() => {}} onOpenSettings={() => {}} onOpenSortFilters={() => {}} />,
        { wrapper: wrapper(available) },
      )
    const shown = header(true)
    expect(screen.getByTestId('header-show-messages')).toBeInTheDocument()
    shown.unmount()
    header(false)
    expect(screen.queryByTestId('header-show-messages')).toBeNull()
  })

  it('a channel that failed to load says so instead of spinning', () => {
    const { container } = render(
      <ChatPanel channelId={null} channelState="failed" currentUser={{ id: 'viewer', email: 'v@example.test' }} listMembers={[]} />,
    )
    expect(container.querySelector('.animate-spin')).toBeNull()
    // Said with the Astrid bubble and Retry since ADEV-1343, not a line of red text.
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument()
  })
})
