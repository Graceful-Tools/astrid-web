/**
 * POST /api/v1/reminders/:id/dismiss and /snooze — authorization (AWTD-1341).
 *
 * A reminder belongs to one user. Another signed-in user (with the right
 * scope) must get 403 from both routes and the reminder must be untouched;
 * an unknown id is 404. Runs the real lib/reminder-dismiss and
 * lib/reminder-snooze against a mocked prisma.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const caller = vi.hoisted(() => ({ userId: 'owner-1' }))

vi.mock('@/lib/api-auth-wrapper', () => ({
  withAuth: (_opts: unknown, handler: (...args: unknown[]) => unknown) =>
    (req: NextRequest, ctx: unknown) =>
      handler(req, { userId: caller.userId, scopes: ['user:write'], source: 'oauth' }, ctx),
}))

import { POST as dismiss } from '@/app/api/v1/reminders/[id]/dismiss/route'
import { POST as snooze } from '@/app/api/v1/reminders/[id]/snooze/route'
import { prisma8, type FakeCall } from '@/tests/helpers/fake-prisma8'

const REMINDER = {
  id: 'rem-1',
  userId: 'owner-1',
  taskId: 'task-1',
  status: 'pending',
  scheduledFor: new Date('2026-10-01T00:00:00Z'),
  retryCount: 0,
  data: {},
}

const ctx = (id = 'rem-1') => ({ params: Promise.resolve({ id }) }) as never
const req = (path: string, body: unknown) =>
  new NextRequest(`http://localhost/api/v1/reminders/rem-1/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

const WRITES = ['ReminderQueue.updateFirst', 'ReminderQueue.deleteFirst', 'ReminderQueue.deleteAndCount', 'Task.updateFirst']

/** Any other write would fail the request, having no answer. */
function expectUntouched() {
  expect(WRITES.flatMap(name => prisma8.calls(name))).toEqual([])
}

beforeEach(() => {
  caller.userId = 'owner-1'
  prisma8.reset()
  // By id, or the task's other pending reminders: there are none.
  prisma8.answer('ReminderQueue.first', ({ where }: FakeCall) => ((where[0] as { id?: string }).id === 'rem-1' ? REMINDER : null))
  prisma8.answer('ReminderQueue.deleteAndCount', 1)
  for (const name of ['ReminderQueue.updateFirst', 'ReminderQueue.deleteFirst', 'Task.updateFirst']) prisma8.answer(name, REMINDER)
})

describe('POST /api/v1/reminders/:id/dismiss authorization (AWTD-1341)', () => {
  it("AWTD-1341: another user cannot dismiss someone else's reminder (403)", async () => {
    caller.userId = 'intruder-1'
    expect((await dismiss(req('dismiss', {}), ctx())).status).toBe(403)
    expectUntouched()
  })

  it("AWTD-1341: another user cannot dismissAll on someone else's task reminders (403)", async () => {
    caller.userId = 'intruder-1'
    expect((await dismiss(req('dismiss', { dismissAll: true }), ctx())).status).toBe(403)
    expectUntouched()
  })

  it('AWTD-1341: an unknown reminder is 404', async () => {
    expect((await dismiss(req('dismiss', {}), ctx('rem-missing'))).status).toBe(404)
    expectUntouched()
  })

  it('AWTD-1341: the owner can dismiss (control)', async () => {
    const res = await dismiss(req('dismiss', {}), ctx())
    expect(res.status).toBe(200)
    expect(prisma8.calls('ReminderQueue.deleteFirst').map(({ where }) => where)).toEqual([[{ id: 'rem-1' }]])
  })
})

describe('POST /api/v1/reminders/:id/snooze authorization (AWTD-1341)', () => {
  it("AWTD-1341: another user cannot snooze someone else's reminder (403)", async () => {
    caller.userId = 'intruder-1'
    expect((await snooze(req('snooze', { minutes: 10 }), ctx())).status).toBe(403)
    expectUntouched()
  })

  it('AWTD-1341: an unknown reminder is 404', async () => {
    expect((await snooze(req('snooze', { minutes: 10 }), ctx('rem-missing'))).status).toBe(404)
    expectUntouched()
  })

  it('AWTD-1341: the owner can snooze (control)', async () => {
    const res = await snooze(req('snooze', { minutes: 10 }), ctx())
    expect(res.status).toBe(200)
    expect(prisma8.calls('ReminderQueue.updateFirst').map(({ where }) => where)).toEqual([[{ id: 'rem-1' }]])
  })
})
