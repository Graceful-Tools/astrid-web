/**
 * Task 017a569a, service-layer slice 1.
 *
 * These pin the access rule itself, which two routes had been re-implementing
 * and one route had skipped entirely. The include-shape case is the important
 * one: it is the failure that has already shipped twice, and it is invisible
 * because it fails CLOSED for members and open for nobody — so it looks like a
 * permissions quirk rather than a missing relation.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

import { getTaskForUser } from '@/services/task.service'
import { prisma8 } from '@/tests/helpers/fake-prisma8'

const USER = 'user-1'
const OTHER = 'user-2'

function task(overrides: Record<string, unknown> = {}) {
  return {
    id: 'task-1',
    creatorId: OTHER,
    assigneeId: null,
    lists: [],
    ...overrides,
  }
}

/** A list on which `userId` is a plain member, in the shape the rule reads. */
function listWithMember(userId: string) {
  return {
    id: 'list-1',
    ownerId: 'someone-else',
    owner: { id: 'someone-else' },
    listMembers: [{ userId, role: 'member', user: { id: userId } }],
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  prisma8.reset()
})

describe('getTaskForUser (task 017a569a)', () => {
  it('404s a task that does not exist', async () => {
    prisma8.answer('Task.first',null)

    expect(await getTaskForUser('nope', USER)).toEqual({
      ok: false,
      status: 404,
      error: 'Task not found',
    })
  })

  it('allows the creator', async () => {
    prisma8.answer('Task.first',task({ creatorId: USER }))

    const result = await getTaskForUser('task-1', USER)
    expect(result.ok).toBe(true)
  })

  it('allows the assignee', async () => {
    prisma8.answer('Task.first',task({ assigneeId: USER }))

    expect((await getTaskForUser('task-1', USER)).ok).toBe(true)
  })

  it('allows a plain MEMBER of a list the task is on', async () => {
    prisma8.answer('Task.first',task({ lists: [listWithMember(USER)] }))

    // The regression that has shipped twice: this only works when the fetch
    // included lists.listMembers. The service owns the include, so a caller
    // cannot get this wrong by fetching a thinner shape.
    expect((await getTaskForUser('task-1', USER)).ok).toBe(true)
  })

  it('allows the owner of a list the task is on', async () => {
    prisma8.answer('Task.first',
      task({ lists: [{ id: 'list-1', ownerId: USER, owner: { id: USER }, listMembers: [] }] })
    )

    expect((await getTaskForUser('task-1', USER)).ok).toBe(true)
  })

  it('403s a stranger', async () => {
    prisma8.answer('Task.first',task({ lists: [listWithMember(OTHER)] }))

    expect(await getTaskForUser('task-1', USER)).toEqual({
      ok: false,
      status: 403,
      error: 'Access denied',
    })
  })

  it('403s on a PUBLIC list rather than treating public as access', async () => {
    // Deliberate: every caller so far ACTS on the task. Public-list readability
    // is a read concern and would need its own function — a flag here would let
    // a caller widen a write to public readers by passing the wrong argument.
    prisma8.answer('Task.first',
      task({
        lists: [{ id: 'list-1', ownerId: OTHER, owner: { id: OTHER }, privacy: 'PUBLIC', listMembers: [] }],
      })
    )

    expect((await getTaskForUser('task-1', USER)).ok).toBe(false)
  })

  it('fetches with the relations the rule reads', async () => {
    prisma8.answer('Task.first',task({ creatorId: USER }))

    await getTaskForUser('task-1', USER)

    const lists = prisma8.calls('Task.first')[0].include?.lists
    // Asserted structurally: dropping listMembers here is precisely the bug of
    // task 73733c3d, and it would otherwise only show as a member being denied.
    expect(lists?.include?.listMembers).toBeTruthy()
    expect(lists?.include?.owner).toBeTruthy()
    // The project's people have a role on each of its lists (ADEV-1525).
    expect(lists?.include?.project.include?.members).toBeTruthy()
  })
})

/**
 * Slice 2 — the rule as a predicate, for callers that already hold the task.
 *
 * The interesting cases are not the allow/deny ones (those are covered above
 * through getTaskForUser); they are the SHAPE ones. Exporting a predicate lets
 * a caller pass a task fetched without its membership relation, which is the
 * bug of task 73733c3d, and which fails CLOSED — a denied member reads as a
 * permissions quirk rather than a missing include.
 */
describe('userCanAccessTask (task 017a569a, slice 2)', () => {
  it('allows a plain member when the relation is loaded', async () => {
    const { userCanAccessTask } = await import('@/services/task.service')

    expect(userCanAccessTask(task({ lists: [listWithMember(USER)] }), USER)).toBe(true)
  })

  it('denies a stranger', async () => {
    const { userCanAccessTask } = await import('@/services/task.service')

    expect(userCanAccessTask(task({ lists: [listWithMember(OTHER)] }), USER)).toBe(false)
  })

  it('THROWS when lists were loaded without listMembers, instead of silently denying', async () => {
    const { userCanAccessTask } = await import('@/services/task.service')

    // `lists: true` — the shape that caused task 73733c3d. Without the guard
    // this returns false and a member is told they have no access to a task
    // they can see in the UI.
    const thin = { creatorId: OTHER, assigneeId: null, lists: [{ ownerId: 'someone-else' }] }

    expect(() => userCanAccessTask(thin, USER)).toThrow(/listMembers/)
  })

  it('does not throw for a task on no lists', async () => {
    const { userCanAccessTask } = await import('@/services/task.service')

    // Nothing to check the shape of, and creator/assignee still decide it.
    expect(userCanAccessTask({ creatorId: USER, assigneeId: null, lists: [] }, USER)).toBe(true)
    expect(userCanAccessTask({ creatorId: OTHER, assigneeId: null, lists: [] }, USER)).toBe(false)
  })

  it('treats an EMPTY listMembers array as loaded, not as missing', async () => {
    const { userCanAccessTask } = await import('@/services/task.service')

    // A list genuinely having no members is a normal state. Only `undefined`
    // means "not fetched" — conflating the two would make the guard fire on
    // correct code, which is how guards get removed.
    const empty = {
      creatorId: OTHER,
      assigneeId: null,
      lists: [{ ownerId: 'someone-else', listMembers: [] }],
    }

    expect(() => userCanAccessTask(empty, USER)).not.toThrow()
    expect(userCanAccessTask(empty, USER)).toBe(false)
  })
})
