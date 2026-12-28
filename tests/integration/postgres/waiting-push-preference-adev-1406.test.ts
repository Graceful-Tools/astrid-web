import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-1406: the push that says a task is waiting on you was never sent. The preference was
 * selected from User, where it does not exist, so every call threw and was swallowed. Real rows,
 * because the mocked unit test had put the field where the code looked for it. Only delivery is
 * replaced.
 */
const send = vi.hoisted(() => vi.fn(async () => undefined))
vi.mock('@/lib/push-notification-service', () => ({
  PushNotificationService: class {
    sendLocalizedNotification = send
  },
}))

const prefix = runPrefix('waitingpush')

let prisma: PrismaClient
let pushWaitingOnPerson: typeof import('@/services/task-attention.service').pushWaitingOnPerson

async function waitingTask(name: string, reminderSettings?: { enablePushReminders: boolean }) {
  const person = await prisma.user.create({
    data: {
      ...buildUserCreate({ email: `${prefix}-${name}@example.test` }),
      ...(reminderSettings && { reminderSettings: { create: reminderSettings } }),
    },
  })
  const task = await prisma.task.create({ data: { title: `${prefix} task`, creatorId: person.id } })
  return { taskId: task.id, targetId: person.id, actorId: null }
}

beforeAll(async () => {
  prisma = await connectAppPrisma()
  ;({ pushWaitingOnPerson } = await import('@/services/task-attention.service'))
}, 60_000)

beforeEach(() => send.mockClear())

afterAll(async () => {
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

describe('the "a task is waiting on you" push reads the real preference (ADEV-1406)', () => {
  it('is sent to a person who has no reminder settings row', async () => {
    const args = await waitingTask('unset')
    expect(await pushWaitingOnPerson(args)).toBe(true)
    expect(send).toHaveBeenCalledExactlyOnceWith(args.targetId, expect.any(Function))
  })

  it('is sent to a person whose settings leave push on', async () => {
    expect(await pushWaitingOnPerson(await waitingTask('on', { enablePushReminders: true }))).toBe(true)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('is not sent to a person who turned push off', async () => {
    const args = await waitingTask('off', { enablePushReminders: false })
    expect(await pushWaitingOnPerson(args)).toBe(false)
    expect(send).not.toHaveBeenCalled()

    // The preference is what stopped it, not an error: the same person gets it once push is on.
    await prisma.reminderSettings.update({ where: { userId: args.targetId }, data: { enablePushReminders: true } })
    expect(await pushWaitingOnPerson(args)).toBe(true)
  })
})
