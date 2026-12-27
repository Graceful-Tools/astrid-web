import type { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildListCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-1343: two tabs opening Messages for the first time both create its channel.
 * Only a real unique index shows what the request that loses the race gets.
 */
const signedIn = vi.hoisted(() => ({ userId: '' }))
vi.mock('@/lib/api-auth-middleware', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api-auth-middleware')>()),
  authenticateAPI: async () => ({ userId: signedIn.userId, source: 'session', scopes: ['*'] }),
}))

let prisma: PrismaClient
let POST: typeof import('@/app/api/v1/chat/channels/route').POST
const prefix = runPrefix('chatchannelrace')
const channels = new Set<string>()

beforeAll(async () => {
  prisma = await connectAppPrisma()
  ;({ POST } = await import('@/app/api/v1/chat/channels/route'))
})

beforeEach(async () => {
  const user = await prisma.user.create({
    data: buildUserCreate({ email: `${prefix}-${Math.random().toString(36).slice(2)}@example.test` }),
  })
  signedIn.userId = user.id
})

afterAll(async () => {
  if (!prisma) return
  await prisma.chatChannel.deleteMany({ where: { id: { in: [...channels] } } })
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

async function openAtOnce(body: object, tabs = 8) {
  const responses = await Promise.all(
    Array.from({ length: tabs }, () =>
      POST(
        new NextRequest('http://localhost/api/v1/chat/channels', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
      )
    )
  )
  const answers = await Promise.all(responses.map(async r => ({ status: r.status, body: await r.json() })))
  for (const answer of answers) if (answer.body.channel) channels.add(answer.body.channel.id)
  return answers
}

function expectOneChannel(answers: Awaited<ReturnType<typeof openAtOnce>>) {
  expect(answers.map(a => a.status)).toEqual(answers.map(() => 200))
  expect(new Set(answers.map(a => a.body.channel.id)).size).toBe(1)
}

// Several rounds, because one round can happen to run in order.
const ROUNDS = 10

describe('opening the same new Messages channel at once (ADEV-1343)', () => {
  it('gives every request the same channel for a new virtualKey', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const answers = await openAtOnce({ virtualKey: `virtual-chat:${signedIn.userId}:my-tasks` })
      expectOneChannel(answers)
      await prisma.chatChannel.delete({ where: { id: answers[0].body.channel.id } })
    }
  })

  it('gives every request the same channel for a new listId', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const list = await prisma.taskList.create({ data: buildListCreate(signedIn.userId) })
      expectOneChannel(await openAtOnce({ listId: list.id }))
    }
  })
})
