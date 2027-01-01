import React from "react"
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { act, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { NotificationBell } from "@/components/notification-bell"

const push = vi.fn()
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }))

const sse = vi.hoisted(() => ({ notify: undefined as ((event: unknown) => void) | undefined }))
vi.mock("@/hooks/use-sse-subscription", () => ({
  useSSESubscription: (type: string, callback: (event: unknown) => void) => {
    if (type === 'notifications_updated') sse.notify = callback
  },
}))

/** The OS notifications this browser is showing. */
function showInBrowser() {
  const shown = {
    chat: { data: { channelId: 'chat-1', action: 'chat_mention' }, close: vi.fn() },
    comment: { data: { taskId: 'task-1', action: 'comment' }, close: vi.fn() },
    reminder: { data: { taskId: 'task-1', action: 'task_reminder' }, close: vi.fn() },
    otherTask: { data: { taskId: 'task-2', action: 'comment' }, close: vi.fn() },
  }
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { getRegistration: async () => ({ getNotifications: async () => Object.values(shown) }) },
  })
  return shown
}

const notificationResponse = {
  notifications: [
    {
      id: "n1",
      kind: "assigned",
      readAt: null,
      createdAt: "2026-08-21T23:00:00.000Z",
      title: "Assigned",
      body: "AST-1 · Ship the thing",
      task: {
        id: "task-1",
        identifier: "AST-1",
        title: "Ship the thing",
        completed: false,
      },
    },
  ],
  unreadCount: 1,
}

describe('NotificationBell', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    Reflect.deleteProperty(navigator, 'serviceWorker')
  })

  it('loads unread notifications and marks them read', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (init?.method === 'PUT') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ updated: 1 }),
        } as Response
      }

      expect(url).toContain('/api/v1/notifications')
      return {
        ok: true,
        status: 200,
        json: async () => notificationResponse,
      } as Response
    })

    const user = userEvent.setup()
    render(<NotificationBell />)

    await waitFor(() => expect(screen.getByTitle('Notifications')).toHaveTextContent('1'))

    await user.click(screen.getByTitle('Notifications'))
    expect(await screen.findByText(/Ship the thing/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /mark all read/i }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/notifications',
      expect.objectContaining({ method: 'PUT' })
    ))
  })

  it('links a notification to its task (ADEV-917)', async () => {
    fetchMock.mockImplementation(async () => ({
      ok: true,
      status: 200,
      json: async () => notificationResponse,
    }) as Response)

    const user = userEvent.setup()
    render(<NotificationBell />)
    await waitFor(() => expect(screen.getByTitle('Notifications')).toHaveTextContent('1'))
    await user.click(screen.getByTitle('Notifications'))

    const link = await screen.findByRole('link', { name: /Ship the thing/ })
    expect(link).toHaveAttribute('href', '/t/AST-1')

    // A tap routes in-app and closes the popover (no next/link: it is in every first load).
    push.mockReset()
    await user.click(link)
    expect(push).toHaveBeenCalledWith('/t/AST-1')
    await waitFor(() => expect(screen.queryByRole('link', { name: /Ship the thing/ })).toBeNull())
  })

  // What each kind says is the server's to write: tests/lib/notification-copy-adev-1695.test.ts.
  it("clears a task's notifications everywhere when its row is opened (ADEV-1695)", async () => {
    fetchMock.mockImplementation(async () => ({ ok: true, status: 200, json: async () => notificationResponse }) as Response)
    const shown = showInBrowser()

    const user = userEvent.setup()
    render(<NotificationBell />)
    await user.click(screen.getByTitle('Notifications'))
    await user.click(await screen.findByRole('link', { name: /Ship the thing/ }))

    await waitFor(() => expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'PUT').map(([, init]) => JSON.parse(init.body)))
      .toEqual([{ taskIds: ['task-1'] }]))
    await waitFor(() => expect(shown.comment.close).toHaveBeenCalled())
    expect(shown.reminder.close).not.toHaveBeenCalled()
    expect(shown.otherTask.close).not.toHaveBeenCalled()
  })

  it('catches up when they are cleared on another device (ADEV-1695)', async () => {
    let body: unknown = notificationResponse
    fetchMock.mockImplementation(async () => ({ ok: true, status: 200, json: async () => body }) as Response)
    const shown = showInBrowser()
    render(<NotificationBell />)
    await waitFor(() => expect(screen.getByTitle('Notifications')).toHaveTextContent('1'))
    expect(shown.comment.close).not.toHaveBeenCalled()

    body = { notifications: [], unreadCount: 0 }
    act(() => sse.notify?.({ data: { cleared: { all: true, taskIds: [], unreadCount: 0 } } }))

    await waitFor(() => expect(screen.getByTitle('Notifications')).not.toHaveTextContent('1'))
    await waitFor(() => expect(shown.comment.close).toHaveBeenCalled())
    expect(shown.otherTask.close).toHaveBeenCalled()
    expect(shown.reminder.close).not.toHaveBeenCalled()
  })

  it('opens the messages a chat mention was said in, and clears that chat (ADEV-1701)', async () => {
    const mention = {
      id: 'n2', kind: 'mentioned', readAt: null, createdAt: '2026-08-21T23:00:00.000Z', task: null,
      title: 'Ana mentioned you in chat', body: '"lunch?" in Trip', chat: { channelId: 'chat-1', messageId: 'm1', listId: 'list-1' },
    }
    fetchMock.mockImplementation(async () =>
      ({ ok: true, status: 200, json: async () => ({ notifications: [mention], unreadCount: 1 }) }) as Response)
    const shown = showInBrowser()

    const user = userEvent.setup()
    render(<NotificationBell />)
    await user.click(screen.getByTitle('Notifications'))
    push.mockReset()
    await user.click(await screen.findByRole('link', { name: /lunch/ }))

    expect(push).toHaveBeenCalledWith('/lists/list-1?messages=1')
    await waitFor(() => expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'PUT').map(([, init]) => JSON.parse(init.body)))
      .toEqual([{ channelIds: ['chat-1'] }]))
    await waitFor(() => expect(shown.chat.close).toHaveBeenCalled())
    expect(shown.comment.close).not.toHaveBeenCalled()
  })

  // Sizes and wrapping are measured in a browser: e2e/surface-notifications.spec.ts.
  it('reads what happened, then the task, then the time underneath (ADEV-1432)', async () => {
    fetchMock.mockImplementation(async () => ({
      ok: true,
      status: 200,
      json: async () => notificationResponse,
    }) as Response)

    const user = userEvent.setup()
    render(<NotificationBell />)
    await user.click(screen.getByTitle('Notifications'))

    const link = await screen.findByRole('link', { name: /Ship the thing/ })
    const title = within(link).getByText('AST-1 · Ship the thing')
    const time = within(link).getByText(/Aug 2\d/)
    expect(within(link).getByText('Assigned').nextElementSibling).toBe(title)
    expect(title.nextElementSibling).toBe(time)
  })
})
