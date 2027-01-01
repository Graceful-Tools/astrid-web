/**
 * ADEV-1428: the live connection now closes while nobody uses the page, and the server replays only
 * 15 minutes. So what listens to it reads its data again after an absence, and not after the
 * server's own refresh every few minutes. The hooks are real; the connection and server are not.
 */
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.unmock('@/hooks/use-sse-subscription')
const live = vi.hoisted(() => ({ listeners: new Set<(gap: { planned: boolean }) => void>() }))
vi.mock('@/lib/sse-manager', () => ({
  SSEManager: {
    subscribe: () => () => undefined,
    onConnectionChange: () => () => undefined,
    onReconnection: (listener: (gap: { planned: boolean }) => void) => {
      live.listeners.add(listener)
      return () => live.listeners.delete(listener)
    },
    getConnectionStatus: () => ({}),
  },
}))
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }))

import { useCacheSync } from '@/hooks/use-cache-sync'
import { useChatChannel } from '@/hooks/use-chat-channel'
import { useMyTasksPreferences } from '@/hooks/useMyTasksPreferences'
import { useUserSettings } from '@/hooks/useUserSettings'

const server = { messages: [] as string[], settings: {} as object, preferences: {} as object, reads: [] as string[] }
const message = (id: string) => ({ id, channelId: 'c1', content: id, author: {}, createdAt: '2027-01-01T12:00:00.000Z' })

const reconnect = (planned: boolean) => act(async () => { live.listeners.forEach(listener => listener({ planned })) })
const ids = (chat: { current: { messages: { id: string }[] } }) => chat.current.messages.map(m => m.id)

beforeEach(() => {
  live.listeners.clear()
  Object.assign(server, { messages: ['m1', 'm2', 'm3'], settings: {}, preferences: {}, reads: [] })
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method) return new Promise(() => undefined) // a save still on its way
    server.reads.push(url)
    if (url.includes('/messages')) {
      const older = url.includes('before=')
      return Response.json({
        messages: (older ? ['m0'] : server.messages).map(message),
        hasMore: !older, nextCursor: older ? null : server.messages[0],
      })
    }
    return Response.json(url.includes('smart-tasks') ? server.settings : server.preferences)
  }))
})
afterEach(() => vi.unstubAllGlobals())

describe('Messages after an absence (ADEV-1428)', () => {
  const open = async () => {
    const { result } = renderHook(() => { useCacheSync(); return useChatChannel({ channelId: 'c1', currentUserId: 'me' }) })
    await waitFor(() => expect(ids(result)).toEqual(['m1', 'm2', 'm3']))
    return result
  }

  it('shows what was written and drops what was deleted, keeping older ones already loaded', async () => {
    const chat = await open()
    await act(() => chat.current.loadMore())
    expect(ids(chat)).toEqual(['m0', 'm1', 'm2', 'm3'])

    server.messages = ['m1', 'm3', 'm4']
    await reconnect(false)
    await waitFor(() => expect(ids(chat)).toEqual(['m0', 'm1', 'm3', 'm4']))
  })

  it('keeps older messages in place when they load while it catches up', async () => {
    const chat = await open()
    server.messages = ['m1', 'm2', 'm3', 'm4']
    await act(async () => {
      live.listeners.forEach(listener => listener({ planned: false }))
      await chat.current.loadMore()
    })
    await waitFor(() => expect(ids(chat)).toEqual(['m0', 'm1', 'm2', 'm3', 'm4']))
  })

  it('leaves no hole when more was written than one page holds', async () => {
    const chat = await open()
    server.messages = ['m60', 'm61']
    await reconnect(false)
    await waitFor(() => expect(ids(chat)).toEqual(['m60', 'm61']))
    expect(chat.current.hasMore).toBe(true)
  })

  it('reads nothing again after the planned refresh', async () => {
    await open()
    const reads = server.reads.length
    await reconnect(true)
    expect(server.reads).toHaveLength(reads)
  })
})

describe('settings after an absence (ADEV-1428)', () => {
  it('shows a setting changed on another device', async () => {
    const { result } = renderHook(() => useUserSettings())
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    server.settings = { smartTaskCreationEnabled: false }
    await reconnect(false)
    await waitFor(() => expect(result.current.smartTaskCreationEnabled).toBe(false))
  })

  it('does not undo the switch whose tap brought the page back', async () => {
    const { result } = renderHook(() => useUserSettings())
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    server.settings = { smartTaskCreationEnabled: true }
    act(() => result.current.setSmartTaskCreationEnabled(false))
    await reconnect(false)
    await waitFor(() => expect(server.reads).toHaveLength(2))
    expect(result.current.smartTaskCreationEnabled).toBe(false)
  })

  it('shows a My Tasks filter changed on another device', async () => {
    const { result } = renderHook(() => useMyTasksPreferences())
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    server.preferences = { filterPriority: [3] }
    await reconnect(false)
    await waitFor(() => expect(result.current.filters.priority).toEqual([3]))
  })
})
