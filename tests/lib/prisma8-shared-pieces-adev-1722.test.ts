// @vitest-environment node
/**
 * ADEV-1722: the shared Prisma 8 pieces, as far as no database is needed. What they promise about real
 * rows is in tests/integration/postgres/prisma8-shared-pieces-adev-1722.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/prisma8', async () => (await import('@/tests/helpers/fake-prisma8')).fakePrisma8Module())
const { broadcast } = vi.hoisted(() => ({ broadcast: vi.fn() }))
vi.mock('@/lib/sse-utils', () => ({ broadcastToUsers: broadcast }))
vi.mock('@/lib/chat-access', () => ({ getChatChannelRecipients: async () => ['reader', 'astrid'] }))

import { postChatReply } from '@/lib/astrid-agent/post-chat-reply'
import { createCuid } from '@/lib/cuid'
import { isNotFoundError, isUniqueConstraintError } from '@/lib/prisma-errors'
import { getPrisma8 } from '@/lib/prisma8'
import { prisma8Transaction, TRANSACTION_WAIT_MS } from '@/lib/prisma8-transaction'
import { duplicateError, prisma8 } from '@/tests/helpers/fake-prisma8'

beforeEach(() => {
  prisma8.reset()
  vi.clearAllMocks()
})
afterEach(() => vi.useRealTimers())

describe('errors (ADEV-1722)', () => {
  it('reads either client, and no other failure, as a duplicate or a missing row', () => {
    expect([{ code: 'P2002' }, duplicateError()].map(isUniqueConstraintError)).toEqual([true, true])
    expect([{ code: 'P2025' }, { code: 'ORM.RELATION_ROW_MISSING' }].map(isNotFoundError)).toEqual([true, true])
    for (const other of [{ code: 'P2003' }, { name: 'SqlQueryError', sqlState: '23503' }, new Error('P2002'), null, undefined, 'P2002']) {
      expect([isUniqueConstraintError(other), isNotFoundError(other)]).toEqual([false, false])
    }
  })
})

describe('ids (ADEV-1722)', () => {
  it('look like the ones Prisma 7 makes, and do not repeat', () => {
    const ids = Array.from({ length: 50_000 }, createCuid)
    expect(ids.find(id => !/^c[a-z0-9]{24}$/.test(id))).toBeUndefined()
    expect(new Set(ids).size).toBe(ids.length)
  })
})

describe('the wait for a transaction (ADEV-1722)', () => {
  it('ends at the limit, and a connection that comes free later runs nothing', async () => {
    vi.useFakeTimers()
    const db = await getPrisma8()
    let connectionFree: () => Promise<unknown> = async () => undefined
    vi.spyOn(db, 'transaction').mockImplementation(((run: (tx: unknown) => Promise<unknown>) =>
      new Promise((resolve, reject) => {
        connectionFree = () => run({}).then(resolve, reject)
      })) as never)
    vi.spyOn(await import('@/lib/prisma8'), 'getPrisma8').mockResolvedValue(db)

    const work = vi.fn(async () => 'done')
    const refused = expect(prisma8Transaction(work)).rejects.toThrow('could not start')
    await vi.advanceTimersByTimeAsync(TRANSACTION_WAIT_MS)
    await refused
    await connectionFree()
    expect(work).not.toHaveBeenCalled()
    vi.restoreAllMocks()
  })

  it('does not limit work that has started', async () => {
    vi.useFakeTimers()
    const result = prisma8Transaction(() => new Promise(resolve => setTimeout(() => resolve('done'), TRANSACTION_WAIT_MS * 1.5)))
    await vi.advanceTimersByTimeAsync(TRANSACTION_WAIT_MS * 1.5)
    await expect(result).resolves.toBe('done')
  })
})

describe('the fake client (ADEV-1722)', () => {
  it('records a whole query, conditions in callbacks included', async () => {
    prisma8.answer('Task.all', [])
    const db = await getPrisma8()
    await db.orm.public.Task
      .where({ completed: false })
      .where(task => task.title.neq('x'))
      .include('comments', comments => comments.select('id').limit(2))
      .orderBy(task => task.createdAt.desc())
      .limit(5)
      .all()
    expect(prisma8.calls('Task.all')).toEqual([{
      where: [{ completed: false }, { title: { neq: 'x' } }],
      include: { comments: { where: [], select: ['id'], limit: 2 } },
      orderBy: [{ createdAt: { desc: true } }],
      limit: 5,
      args: [],
      inTransaction: false,
    }])
  })

  it('fails a query the test did not expect, by name', async () => {
    const db = await getPrisma8()
    await expect(db.orm.public.Task.where({ id: 't1' }).first()).rejects.toThrow('no answer for Task.first')
  })
})

describe("Astrid's chat reply (ADEV-1722)", () => {
  const reply = { channelId: 'c1', authorId: 'astrid', content: 'Hello', clientRequestId: 'r1' }

  it('is saved with its author and sent to everyone else', async () => {
    const at = new Date('2027-01-02T00:00:00Z')
    prisma8.answer('ChatMessage.create', { id: 'm1', createdAt: at, updatedAt: at })
    await postChatReply(reply)
    expect(prisma8.calls('ChatMessage.create')).toMatchObject([{
      args: [{ ...reply, type: 'MARKDOWN' }],
      include: { author: { select: ['id', 'name', 'email', 'image', 'isAIAgent', 'aiAgentType'] } },
    }])
    expect(broadcast).toHaveBeenCalledExactlyOnceWith(['reader'], expect.objectContaining({
      data: { channelId: 'c1', message: { id: 'm1', createdAt: at.toISOString(), updatedAt: at.toISOString() } },
    }))
  })

  it('is dropped quietly when it was already posted, and any other failure is not', async () => {
    prisma8.answer('ChatMessage.create', () => { throw duplicateError() })
    await expect(postChatReply(reply)).resolves.toBeUndefined()
    prisma8.answer('ChatMessage.create', () => { throw new Error('connection lost') })
    await expect(postChatReply(reply)).rejects.toThrow('connection lost')
    expect(broadcast).not.toHaveBeenCalled()
  })
})
