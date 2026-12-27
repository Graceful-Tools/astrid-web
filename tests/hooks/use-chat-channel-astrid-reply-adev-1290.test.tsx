// @vitest-environment jsdom
/**
 * ADEV-1290: a message typed to Astrid on web got no answer.
 *
 * The server answers only when a client asks it to
 * (POST /api/v1/chat/channels/:id/astrid-response), and web never asked. These
 * send a message through the hook both message surfaces use, and look at what
 * reached the server.
 */
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useChatChannel } from '@/hooks/use-chat-channel'
import { BRAND } from '@/lib/brand/config'
import type { TaskList, User } from '@/types/task'

const ME = 'user-me'
const ASTRID = { id: 'agent-astrid', name: 'Astrid', email: `astrid@${BRAND.agentEmailDomain}`, isAIAgent: true } as User
// List members reach the panel without isAIAgent, so an agent is known by its address.
const CLAUDE = { id: 'agent-claude', name: 'Claude', email: `claude@${BRAND.agentEmailDomain}` } as User
const FRIEND = { id: 'user-friend', name: 'Sam', email: 'sam@example.test' } as User
const members = [ASTRID, CLAUDE, FRIEND]

const mention = (user: User) => `@[${user.name}](${user.id})`

const list = (over: Partial<TaskList> = {}) =>
  ({ id: 'list-1', name: 'Groceries', ownerId: ME, privacy: 'PRIVATE', listMembers: [], ...over }) as TaskList

const shared = list({
  listMembers: [{ id: 'm1', listId: 'list-1', userId: FRIEND.id, role: 'member' }] as TaskList['listMembers'],
})

const fetchMock = vi.fn()
let askStatus = 202
let postStatus = 201

beforeEach(() => {
  askStatus = 202
  postStatus = 201
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/astrid-response')) return new Response('{}', { status: askStatus })
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body))
      return new Response(
        JSON.stringify({ message: { id: 'msg-1', channelId: 'c1', authorId: ME, ...body } }),
        { status: postStatus },
      )
    }
    return new Response(JSON.stringify({ messages: [], hasMore: false, nextCursor: null }))
  })
  vi.stubGlobal('fetch', fetchMock)
})

const asks = () =>
  fetchMock.mock.calls
    .filter(([url]) => String(url).endsWith('/astrid-response'))
    .map(([url, init]) => ({ url, body: JSON.parse(String(init.body)) }))

async function send(content: string, where: { listId: string | null; lists?: TaskList[] }) {
  const { result } = renderHook(() =>
    useChatChannel({ channelId: 'c1', currentUserId: ME, listId: where.listId, lists: where.lists ?? [], members }),
  )
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  await act(() => result.current.sendMessage(content))
  return result
}

describe('ADEV-1290: web asks the server for Astrid’s reply', () => {
  it('asks once, about the saved message, in My Tasks', async () => {
    await send('what is due today?', { listId: null })
    expect(asks()).toEqual([
      {
        url: '/api/v1/chat/channels/c1/astrid-response',
        body: { message_id: 'msg-1', content: 'what is due today?' },
      },
    ])
  })

  it('asks in a private list nobody else is in', async () => {
    await send('plan the week', { listId: 'list-1', lists: [list()] })
    expect(asks()).toHaveLength(1)
  })

  it('asks in a shared list when Astrid is mentioned', async () => {
    const content = `${mention(ASTRID)} what is left?`
    await send(content, { listId: 'list-1', lists: [shared] })
    expect(asks().map(a => a.body)).toEqual([{ message_id: 'msg-1', content }])
  })

  it.each([
    ['a shared list', shared],
    ['a public list', list({ privacy: 'PUBLIC' })],
    ['a list someone else owns', list({ ownerId: FRIEND.id })],
  ])('stays quiet in %s when nobody mentioned Astrid', async (_name, where) => {
    await send(`hi ${mention(FRIEND)}`, { listId: 'list-1', lists: [where] })
    expect(asks()).toEqual([])
  })

  it('stays quiet in a list it has not loaded, which may be shared', async () => {
    await send('hello', { listId: 'list-1', lists: [] })
    expect(asks()).toEqual([])
  })

  it('leaves a message to another agent to that agent', async () => {
    // The message POST already told Claude; Astrid answering too would be a second reply.
    await send(`${mention(CLAUDE)} take a look`, { listId: null })
    expect(asks()).toEqual([])
  })

  it('keeps the message when the ask fails', async () => {
    askStatus = 500
    const result = await send('hello', { listId: null })
    expect(asks()).toHaveLength(1)
    expect(result.current.messages.map(m => m.id)).toEqual(['msg-1'])
  })

  it('does not ask about a message that was not saved', async () => {
    postStatus = 500
    await expect(send('hello', { listId: null })).rejects.toThrow()
    expect(asks()).toEqual([])
  })
})
