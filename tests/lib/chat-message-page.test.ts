/**
 * Task e0613ae5 — chat message paging, shared by /api/chat/channels/:id/messages
 * and its v1 twin.
 *
 * The cursor is the part worth pinning. Paging runs backwards through history,
 * so nextCursor must be the OLDEST message on the page. Taking the newest
 * instead would hand the client a cursor that returns the same page forever.
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { fetchChatMessagePage } from '@/lib/chat-message-page'
import { prisma8 } from '@/tests/helpers/fake-prisma8'

function msg(n: number) {
  // n ascending = newer.
  const d = new Date(Date.UTC(2026, 0, n))
  return { id: `m${n}`, createdAt: d, updatedAt: d }
}

/** The database gives newest first. */
function saved(...ns: number[]) {
  prisma8.answer('ChatMessage.all', ns.map(msg).reverse())
}
const asked = () => prisma8.calls('ChatMessage.all')[0]

beforeEach(() => prisma8.reset())

describe('fetchChatMessagePage (task e0613ae5)', () => {
  it('returns messages oldest-first for rendering', async () => {
    saved(1, 2, 3)

    const page = await fetchChatMessagePage({ channelId: 'c1' })

    expect(page.messages.map(m => m.id)).toEqual(['m1', 'm2', 'm3'])
  })

  it('serialises timestamps to ISO strings', async () => {
    saved(1)

    const page = await fetchChatMessagePage({ channelId: 'c1' })

    expect(page.messages[0].createdAt).toBe('2026-01-01T00:00:00.000Z')
    expect(page.messages[0].updatedAt).toBe('2026-01-01T00:00:00.000Z')
  })

  it('asks for one more than the limit to detect another page', async () => {
    saved()

    await fetchChatMessagePage({ channelId: 'c1', limit: '10' })

    expect(asked().limit).toBe(11)
  })

  it('drops the extra row and reports hasMore', async () => {
    // limit 2, three rows come back
    saved(1, 2, 3)

    const page = await fetchChatMessagePage({ channelId: 'c1', limit: 2 })

    expect(page.hasMore).toBe(true)
    expect(page.messages).toHaveLength(2)
  })

  it('points nextCursor at the OLDEST message on the page', async () => {
    // Paging walks backwards, so the next request wants everything before the
    // oldest thing we just returned. The newest would re-fetch this same page.
    saved(1, 2, 3)

    const page = await fetchChatMessagePage({ channelId: 'c1', limit: 2 })

    expect(page.messages.map(m => m.id)).toEqual(['m2', 'm3'])
    expect(page.nextCursor).toBe('2026-01-02T00:00:00.000Z')
  })

  it('has no cursor on the last page', async () => {
    saved(1, 2)

    const page = await fetchChatMessagePage({ channelId: 'c1', limit: 50 })

    expect(page.hasMore).toBe(false)
    expect(page.nextCursor).toBeNull()
  })

  it('has no cursor on an empty channel', async () => {
    saved()

    const page = await fetchChatMessagePage({ channelId: 'c1' })

    expect(page).toMatchObject({ messages: [], hasMore: false, nextCursor: null })
  })

  it('narrows the query with `before` when given one', async () => {
    saved()

    await fetchChatMessagePage({ channelId: 'c1', before: '2026-01-05T00:00:00.000Z' })

    expect(asked().where).toEqual([{ channelId: 'c1' }, { createdAt: { lt: new Date('2026-01-05T00:00:00.000Z') } }])
  })

  it('omits the timestamp filter entirely on the first page', async () => {
    saved()

    await fetchChatMessagePage({ channelId: 'c1' })

    expect(asked().where).toEqual([{ channelId: 'c1' }])
  })

  describe('limit clamping', () => {
    beforeEach(() => saved())

    it('caps a greedy request at 100', async () => {
      await fetchChatMessagePage({ channelId: 'c1', limit: '5000' })
      expect(asked().limit).toBe(101)
    })

    it('defaults to 50 when absent', async () => {
      await fetchChatMessagePage({ channelId: 'c1' })
      expect(asked().limit).toBe(51)
    })

    it('defaults to 50 rather than NaN on garbage', async () => {
      // parseInt('abc') is NaN; letting that reach the limit would break the query.
      await fetchChatMessagePage({ channelId: 'c1', limit: 'abc' })
      expect(asked().limit).toBe(51)
    })
  })
})
