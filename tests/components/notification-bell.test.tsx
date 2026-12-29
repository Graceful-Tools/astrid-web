import React from "react"
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { NotificationBell } from "@/components/notification-bell"

const push = vi.fn()
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }))

const notificationResponse = {
  notifications: [
    {
      id: "n1",
      kind: "assigned",
      readAt: null,
      createdAt: "2026-08-21T23:00:00.000Z",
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

  it('says who when the server names them, and keeps the plain words when it does not (ADEV-1433)', async () => {
    const row = (kind: string, name: string | null) => ({
      id: `${kind}-${name}`,
      kind,
      readAt: null,
      createdAt: "2026-12-29T00:00:00.000Z",
      actor: name ? { id: "someone", name } : null,
      task: { id: "task-1", identifier: "AST-1", title: "Ship the thing", completed: false },
    })
    const kinds = ["commented", "replied", "mentioned", "assigned", "status_changed", "completed", "agent_quiet"]
    fetchMock.mockImplementation(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        notifications: [...kinds.map(kind => row(kind, "Jon Paris")), ...kinds.map(kind => row(kind, null))],
        unreadCount: 14,
      }),
    }) as Response)

    const user = userEvent.setup()
    render(<NotificationBell />)
    await user.click(screen.getByTitle('Notifications'))

    const links = await screen.findAllByRole('link', { name: /Ship the thing/ })
    expect(links.map(link => link.textContent?.split("AST-1")[0])).toEqual([
      "Comment from Jon Paris", "Reply from Jon Paris", "Jon Paris mentioned you", "Assigned by Jon Paris",
      "Status changed", "Done", "Agent went quiet",
      "Commented", "Replied", "Mentioned", "Assigned", "Status changed", "Done", "Agent went quiet",
    ])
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
