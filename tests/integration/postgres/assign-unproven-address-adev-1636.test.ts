/**
 * ADEV-1636: giving a task to an email address must not give it to whoever registered that address
 * first. Registering a passkey creates an account on any unused address without proving it, so each
 * way of assigning by address is tried against such an account, then through the emailed link.
 *
 * Real rows and the real routes and services; only the signed-in person and the mail transport are
 * replaced.
 */
import type { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { BRAND } from '@/lib/brand/config'
import { buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

const caller = vi.hoisted(() => ({ userId: '', email: '' }))
const mails = vi.hoisted(() => [] as Array<{ email: string; token: string; type: string }>)

vi.mock('@/lib/session-utils', () => ({
  getUnifiedSession: vi.fn(async () => ({ user: { id: caller.userId, email: caller.email, name: null } })),
}))
vi.mock('@/lib/email', () => ({
  sendInvitationEmail: vi.fn(async (mail: { email: string; token: string; type: string }) => { mails.push(mail) }),
}))

interface Person { id: string; email: string }

let prisma: PrismaClient
let createTask: typeof import('@/app/api/tasks/route').POST
let acceptInvitation: typeof import('@/app/api/invitations/[token]/route').POST
let emailToTaskService: typeof import('@/lib/email-to-task-service').emailToTaskService
const prefix = runPrefix('unproven1636').toLowerCase()
let people = 0

beforeAll(async () => {
  prisma = await connectAppPrisma()
  ;({ POST: createTask } = await import('@/app/api/tasks/route'))
  ;({ POST: acceptInvitation } = await import('@/app/api/invitations/[token]/route'))
  ;({ emailToTaskService } = await import('@/lib/email-to-task-service'))
})

afterAll(async () => {
  if (!prisma) return
  // Placeholders carry the prefix too, and invitations go with their sender.
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

beforeEach(() => { mails.length = 0 })

/** Never the same twice: a repeated create within seconds answers with the first task. */
const title = () => `${prefix} task ${++people}`
const address = (tag: string) => `${prefix}-${++people}-${tag}@example.test`
const person = (tag: string, emailVerified: Date | null): Promise<Person> =>
  prisma.user.create({
    data: { ...buildUserCreate({ email: address(tag) }), emailVerified },
    select: { id: true, email: true },
  })
const verified = (tag: string) => person(tag, new Date())
/** What registering a passkey on somebody else's address leaves behind. */
const squatter = () => person('squatter', null)

const as = (who: Person) => { caller.userId = who.id; caller.email = who.email }

const assignOverHttp = async (sender: Person, body: Record<string, unknown>) => {
  as(sender)
  return createTask(new NextRequest('http://localhost/api/tasks', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: title(), ...body }),
  }))
}
const sendEmail = (sender: Person, to: string[], cc: string[] = []) =>
  emailToTaskService.processEmail({
    senderAuth: { spf: 'pass', dkim: 'pass' },
    from: sender.email, to, cc: [`remindme@${BRAND.domain}`, ...cc], bcc: [],
    subject: title(), body: 'secret plans',
  })
const accept = async (who: Person, token: string) => {
  as(who)
  return acceptInvitation(new NextRequest('http://localhost/x', { method: 'POST' }), {
    params: Promise.resolve({ token }),
  })
}

const tasksOf = async (who: Person) =>
  (await prisma.task.findMany({ where: { assigneeId: who.id }, select: { id: true } })).map(task => task.id)
const seatsOf = (who: Person) =>
  prisma.listMember.findMany({ where: { userId: who.id }, select: { listId: true, role: true } })
const assigneeOf = async (taskId: string) =>
  (await prisma.task.findUniqueOrThrow({ where: { id: taskId } })).assigneeId

/** The two paths that give one address one task. */
const ONE_ADDRESS = {
  'POST /api/tasks': async (sender: Person, email: string) => {
    const response = await assignOverHttp(sender, { assigneeEmail: email })
    expect(response.status).toBe(200)
    return (await response.json()).id as string
  },
  'an email with one recipient': async (sender: Person, email: string) => (await sendEmail(sender, [email]))!.task.id,
}

describe.each(Object.entries(ONE_ADDRESS))('ADEV-1636: assigning an address through %s', (_name, assign) => {
  it('gives an unverified account nothing until the emailed link is used', async () => {
    const [sender, holder] = [await verified('sender'), await squatter()]

    const taskId = await assign(sender, holder.email)

    expect(await assigneeOf(taskId)).toBeNull()
    expect(await tasksOf(holder)).toEqual([])
    expect(mails).toEqual([expect.objectContaining({ email: holder.email, type: 'TASK_ASSIGNMENT' })])

    expect((await accept(holder, mails[0].token)).status).toBe(200)
    expect(await tasksOf(holder)).toEqual([taskId])
  })

  it('still assigns a verified account at once, with no invitation', async () => {
    const [sender, friend] = [await verified('sender'), await verified('friend')]
    const taskId = await assign(sender, friend.email)
    expect(await assigneeOf(taskId)).toBe(friend.id)
    expect(mails).toEqual([])
  })

  it('still lets an unverified account give itself a task by its own address', async () => {
    const holder = await squatter()
    const taskId = await assign(holder, holder.email)
    expect(await assigneeOf(taskId)).toBe(holder.id)
    expect(mails).toEqual([])
  })

  it('still assigns a placeholder, new or already made', async () => {
    const [sender, email] = [await verified('sender'), address('nobody')]
    const first = await assign(sender, email)
    const second = await assign(sender, email)
    const placeholder = await prisma.user.findUniqueOrThrow({ where: { email } })
    expect(placeholder.isPlaceholder).toBe(true)
    expect((await tasksOf(placeholder)).sort()).toEqual([first, second].sort())
    expect(mails).toHaveLength(1)
  })
})

describe('ADEV-1636: an email with several recipients', () => {
  it('keeps an unverified account off the list and the task until the emailed link is used', async () => {
    const [sender, holder, friend] = [await verified('sender'), await squatter(), await verified('friend')]

    const result = await sendEmail(sender, [holder.email, friend.email])
    const listId = result!.list!.id

    expect(await seatsOf(holder)).toEqual([])
    expect(await tasksOf(holder)).toEqual([])
    expect(await seatsOf(friend)).toEqual([{ listId, role: 'admin' }])
    // The first recipient was meant to have it, so nobody else is handed it.
    expect(await assigneeOf(result!.task.id)).toBeNull()
    expect(mails).toEqual([expect.objectContaining({ email: holder.email, type: 'LIST_SHARING' })])

    expect((await accept(holder, mails[0].token)).status).toBe(200)
    expect(await seatsOf(holder)).toEqual([{ listId, role: 'admin' }])
  })

  it('does not pass the task to the next person when everybody is only copied', async () => {
    const [sender, holder, friend] = [await verified('sender'), await squatter(), await verified('friend')]
    const result = await sendEmail(sender, [], [holder.email, friend.email])
    expect(await assigneeOf(result!.task.id)).toBeNull()
    expect(await seatsOf(holder)).toEqual([])
  })
})

describe('ADEV-1636: the debug field testUserEmail', () => {
  it('answers for an unverified account as for an address nobody has', async () => {
    const [sender, holder] = [await verified('sender'), await squatter()]
    for (const testUserEmail of [holder.email, address('nobody')]) {
      const response = await assignOverHttp(sender, { testUserEmail })
      expect(response.status).toBe(404)
      expect(await response.json()).toEqual({ error: `Test user not found: ${testUserEmail}` })
    }
    expect(await tasksOf(holder)).toEqual([])
  })
})
