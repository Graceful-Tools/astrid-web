/**
 * ADEV-1334, ADEV-1624: a list on a board carries the board's column names, so someone outside the
 * project sees the same columns as a member, and nothing else about the project.
 */
import { beforeEach, describe, expect, it } from 'vitest'

import { hydrateBoardStates } from '@/lib/lists/board-states'
import { shapeV1List } from '@/lib/lists/v1-list-shape'
import { prisma8 } from '@/tests/helpers/fake-prisma8'

const publicList = {
  id: 'l1', name: 'Roadmap', privacy: 'PUBLIC', projectId: 'p1', ownerId: 'owner-1',
  owner: { id: 'owner-1' }, listMembers: [], listInvites: [], _count: { tasks: 0 },
}

async function read(list: object) {
  const row = { ...list }
  await hydrateBoardStates(row as never)
  return shapeV1List(row as never, new Map(), new Map(), 'stranger')
}

beforeEach(() => {
  prisma8.reset()
  prisma8.answer('Project.first', {
    name: 'Secret project',
    ownerId: 'owner-1',
    customStates: [
      { role: 'custom-review', name: 'Review', description: 'Ask Sam first', order: 1, note: 'internal' },
      { role: 'doing', name: 'In progress', order: 0 },
    ],
  })
})

describe('ADEV-1334 board columns on a list', () => {
  it('sends each column by role, name and order, renames included', async () => {
    expect((await read(publicList)).boardStates).toEqual([
      { role: 'doing', name: 'In progress', order: 0 },
      { role: 'custom-review', name: 'Review', order: 1 },
    ])
  })

  it('asks for the columns alone and sends nothing else about the project', async () => {
    const body = JSON.stringify(await read(publicList))
    expect(prisma8.calls('Project.first')).toMatchObject([{ where: [{ id: 'p1' }], select: ['customStates'] }])
    for (const secret of ['Secret project', 'Ask Sam first', 'internal']) expect(body).not.toContain(secret)
  })

  it('says a board has no columns of its own, so a removed one goes away', async () => {
    prisma8.answer('Project.first', { customStates: null })
    expect((await read(publicList)).boardStates).toEqual([])
  })

  it.each(['PRIVATE', 'SHARED'])('ADEV-1624: sends the same for a %s list', async privacy => {
    expect((await read({ ...publicList, privacy })).boardStates).toEqual([
      { role: 'doing', name: 'In progress', order: 0 },
      { role: 'custom-review', name: 'Review', order: 1 },
    ])
  })

  it('sends no key, and reads nothing, for a list that has no board', async () => {
    expect(await read({ ...publicList, projectId: null })).not.toHaveProperty('boardStates')
    expect(prisma8.calls('Project.first')).toEqual([])
  })

  it('still answers the list when the columns cannot be read', async () => {
    prisma8.answer('Project.first', () => { throw new Error('down') })
    const body = await read(publicList)
    expect(body.id).toBe('l1')
    expect(body).not.toHaveProperty('boardStates')
  })
})
