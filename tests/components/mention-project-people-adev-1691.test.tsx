// @vitest-environment jsdom
/**
 * ADEV-1691: typing `@` offers the people who are on the list only through its project, in the comment
 * bar, in a reply and in the list's chat. The task's own list carries ids alone, as /api/v1/tasks
 * sends it, and a guest's answer carries no address for them, as the members route sends it.
 */
import { useState } from 'react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const flags = vi.hoisted(() => new Set<string>())
vi.mock('@/contexts/feature-flag-context', () => ({ useFeatureFlags: () => ({ isEnabled: (key: string) => flags.has(key), isReady: true }) }))
vi.mock('@/hooks/use-sse-subscription', () => ({ useSSESubscription: vi.fn() }))
vi.mock('@/hooks/use-identifier-link-context', () => ({ useIdentifierLinkContext: () => undefined }))
vi.mock('@/hooks/use-chat-computer', () => ({ useChatComputer: () => null }))
vi.mock('@/hooks/use-agent-typing', () => ({ useAgentTyping: () => null }))
vi.mock('@/hooks/use-chat-channel', () => ({
  useChatChannel: () => ({ messages: [], isLoading: false, hasMore: false, error: null, retry: vi.fn(), sendMessage: vi.fn(), loadMore: vi.fn() }),
}))

import { ChatPanel } from '@/components/chat/ChatPanel'
import { CommentInputBar } from '@/components/task-detail/CommentInputBar'
import { CommentSection } from '@/components/task-detail/CommentSection'
import type { Task, TaskList, User } from '@/types/task'

const person = (id: string) => ({ id, name: id, image: null, email: `${id.toLowerCase()}@example.test`, createdAt: new Date(0) }) as User
const me = person('Me')
const list = (id: string, member: string, extra: object = {}) => ({
  id, name: id, ownerId: 'Owner', owner: person('Owner'), privacy: 'PRIVATE', projectId: 'P',
  listMembers: [{ userId: member, role: 'member', user: person(member) }], ...extra,
}) as unknown as TaskList
const LISTS = [list('L1', 'Guest'), list('L2', 'Sibling')]
const TASK = {
  id: 't1', title: 'Plan', creator: me, assignee: me, assigneeId: 'Me', completed: false,
  lists: [{ id: 'L1', name: 'L1', ownerId: 'Owner', listMembers: [{ userId: 'Guest', role: 'member' }] }],
  comments: [{ id: 'c1', content: 'Hello', type: 'TEXT', author: me, authorId: 'Me', taskId: 't1', createdAt: new Date(0), updatedAt: new Date(0) }],
} as unknown as Task

let requests: string[]
let agentsInProject: object[]
beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
  Element.prototype.scrollIntoView ??= () => {}
})
beforeEach(() => {
  flags.clear()
  flags.add('project_members')
  requests = []
  agentsInProject = []
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    requests.push(String(input))
    if (String(input) === '/api/v1/lists/L1/members') {
      return Response.json({
        members: [],
        projectMembers: [
          { user: { id: 'Owner', name: 'Owner', image: null, email: 'owner@example.test' }, projectRole: 'owner', role: 'owner' },
          { user: { id: 'Mia', name: 'Mia', image: null }, projectRole: 'member', role: 'member' },
          { user: { id: 'Me', name: 'Me', image: null, email: 'me@example.test' }, projectRole: 'member', role: 'member' },
          ...agentsInProject,
        ],
      })
    }
    return Response.json({ agents: [] })
  }))
})

const noop = vi.fn()
const files = { uploadingFile: false, setUploadingFile: noop, attachedFiles: [], setAttachedFiles: noop }

function Bar() {
  const [text, setText] = useState('')
  return <CommentInputBar task={TASK} currentUser={me} onUpdate={noop} lists={LISTS} newComment={text} setNewComment={setText} {...files} />
}
function ReplyBox() {
  const [text, setText] = useState('')
  return (
    <CommentSection
      task={TASK} currentUser={me} onUpdate={noop} lists={LISTS} hideInput newComment="" setNewComment={noop} {...files}
      replyingTo="c1" setReplyingTo={noop} replyContent={text} setReplyContent={setText}
      replyAttachedFiles={[]} setReplyAttachedFiles={noop} uploadingReplyFile={false} setUploadingReplyFile={noop}
      showingActionsFor={null} setShowingActionsFor={noop}
    />
  )
}
const Chat = () => (
  <ChatPanel channelId="ch" currentUser={me} listMembers={[person('Owner'), person('Guest')]} lists={LISTS} listId="L1" selectedListId="L1" />
)

const surfaces = [['the comment bar', Bar], ['a reply', ReplyBox], ['list chat', Chat]] as const

/** The rows of the open `@` list, and what they say. */
const rows = () => [...document.querySelectorAll<HTMLElement>('button[data-selected]')]
const offered = () => rows().map(row => row.textContent ?? '')

async function typeAt(Surface: () => React.JSX.Element, text = '@') {
  render(<Surface />)
  await userEvent.setup().type(screen.getByRole('textbox'), text)
}

describe('ADEV-1691 `@` offers the project\'s people', () => {
  it.each(surfaces)('in %s: each person once, after the list\'s own, and nobody from a sibling list', async (_name, Surface) => {
    await typeAt(Surface)
    await waitFor(() => expect(offered().some(row => row.includes('Mia'))).toBe(true))
    const names = offered().map(row => ['Owner', 'Guest', 'Mia', 'Sibling', 'Me'].find(name => row.includes(name)))
    expect(names).toEqual(['Owner', 'Guest', 'Mia'])
  })

  it.each(surfaces)('in %s: shows no address the server left out', async (_name, Surface) => {
    await typeAt(Surface, '@mi')
    await waitFor(() => expect(rows()).toHaveLength(1))
    expect(rows()[0]).toHaveTextContent('Mia')
    expect(within(rows()[0]).queryByText(/@/)).toBeNull()
  })

  it.each(surfaces)('in %s: marks an agent that is in the project as one (ADEV-1683)', async (_name, Surface) => {
    agentsInProject = [{ user: { id: 'Robo', name: 'Robo', image: null, email: 'robo@example.test', isAIAgent: true }, projectRole: 'member', role: 'member' }]
    await typeAt(Surface)
    const row = (name: string) => rows().find(one => one.textContent?.includes(name))
    await waitFor(() => expect(row('Robo')).toBeDefined())
    expect(within(row('Robo')!).getByText('AI')).toBeInTheDocument()
    expect(within(row('Mia')!).queryByText('AI')).toBeNull()
  })

  it.each(surfaces)('in %s: asks for nobody and offers the list\'s own people while the feature is off', async (_name, Surface) => {
    flags.clear()
    await typeAt(Surface)
    await waitFor(() => expect(offered()).toHaveLength(2))
    expect(requests.filter(path => path.includes('/members'))).toEqual([])
  })

  it('asks once for the comment bar and the comments above it', async () => {
    render(<><ReplyBox /><Bar /></>)
    await waitFor(() => expect(requests.filter(path => path.includes('/members'))).toEqual(['/api/v1/lists/L1/members']))
  })
})
