/**
 * ADEV-1649: a value from a JSON body is text before it reaches a query.
 *
 * Real routes and the real middleware against the prisma mock, so "refused" means the
 * query was never made.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { row } from '../fixtures/prisma-rows'
import { mockGetServerSession, mockPrisma } from '../setup'
import { checkShortcodeTargetAccess } from '@/lib/shortcode-target-access'

const session = vi.hoisted(() => ({ getUnifiedSession: vi.fn() }))
vi.mock('@/lib/session-utils', () => ({ getUnifiedSession: session.getUnifiedSession }))

import { DELETE as removeMember, PATCH as changeMember } from '@/app/api/lists/[id]/members/route'

const USER = { id: 'user-1', email: 'user@example.com', name: 'User', isAIAgent: false }
const FILTERS = [{ not: '' }, { startsWith: 'a' }, ['a'], 1, true]

const request = (path: string, method: string, body: unknown) =>
  new NextRequest(`http://localhost${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

beforeEach(() => {
  mockGetServerSession.mockResolvedValue({ user: USER, expires: '2099-01-01' })
  session.getUnifiedSession.mockResolvedValue({ user: USER })
  mockPrisma.user.findUnique.mockReset().mockResolvedValue(row(USER))
  for (const model of [mockPrisma.task, mockPrisma.taskList]) {
    model.findFirst.mockReset().mockResolvedValue(null)
    model.findMany.mockReset().mockResolvedValue([])
  }
})

describe('ADEV-1649: a share link', () => {
  it.each(FILTERS)('refuses %j as the target', async target => {
    mockPrisma.taskList.findFirst.mockResolvedValue(row({ id: 'l1' }))
    expect(await checkShortcodeTargetAccess('list', target, USER.id)).toMatchObject({ ok: false, status: 400 })
  })
})

describe('ADEV-1649: /api/lists/:id/members', () => {
  const context = { params: Promise.resolve({ id: 'l1' }) } as never

  it.each([
    { memberId: { not: '' } },
    { email: { contains: '@' }, isInvitation: true },
  ])('refuses %j', async body => {
    const path = '/api/lists/l1/members'
    expect((await removeMember(request(path, 'DELETE', body), context)).status).toBe(400)
    expect((await changeMember(request(path, 'PATCH', { ...body, role: 'member' }), context)).status).toBe(400)
  })
})
