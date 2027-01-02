/**
 * For a test of a route that creates or saves a list: the answers those writes need on Prisma 8
 * (ADEV-1770), and what was written.
 *
 *   beforeEach(() => answerListWrites(listRow))
 *   await PUT(…)
 *   expect(savedColumns()).toMatchObject({ name: 'Renamed' })
 *
 * The row comes back with the written columns on it, as from the database. Nobody else is involved:
 * no project, no agents, no claimed picture. Give `prisma8.answer(…)` after this for a test that
 * needs one.
 */
import { prisma8 } from '@/tests/helpers/fake-prisma8'

type Columns = Record<string, unknown>

export function answerListWrites(row: object, { tasks = 0 }: { tasks?: number } = {}) {
  prisma8.reset()
  const stored = { listMembers: [], listInvites: [], owner: null, project: null, ...row, tasks }
  const written = (columns: unknown): Columns => Object.fromEntries(
    Object.entries(columns as Columns).filter(([, value]) => typeof value !== 'function'),
  )
  prisma8.answer('TaskList.first', stored)
  prisma8.answer('TaskList.all', [])
  prisma8.answer('TaskList.updateFirst', call => ({ ...stored, ...written(call.args[0]) }))
  prisma8.answer('TaskList.create', call => ({ ...stored, ...written(call.args[0]) }))
  prisma8.answer('TaskList.deleteFirst', stored)
  prisma8.answer('TaskList.updateAndCount', 0)
  prisma8.answer('Project.first', null)
  prisma8.answer('Project.all', [])
  prisma8.answer('User.all', [])
  prisma8.answer('SecureFile.first', null)
  prisma8.answer('SecureFile.updateAndCount', 1)
  prisma8.answer('ExternalListLink.all', [])
  prisma8.answer('UserListViewPreference.upsert', {})
  prisma8.answer('UserListViewPreference.deleteAndCount', 1)
}

interface Seat { id?: string; role?: string; user?: object }

/**
 * The same for a route that gives or ends a seat on `list`. Nobody has an agent and the list is in
 * no project. `seat` is the one of whoever the route asks about, `ownerSeat` the list owner's own
 * admin seat.
 */
export function answerMemberWrites(
  list: object | null,
  { seat = null, ownerSeat = null, admins = 0 }: { seat?: Seat | null; ownerSeat?: Seat | null; admins?: number } = {},
) {
  prisma8.reset()
  // The saved-filter guard (ADEV-697) asks for the list only if it holds tasks: none does.
  prisma8.answer('TaskList.first', ({ where }) => (where as Columns[]).some(condition => condition.isVirtual) ? null : list)
  prisma8.answer('TaskList.updateFirst', list)
  prisma8.answer('TaskList.updateAndCount', 0)
  prisma8.answer('ListMember.first', ({ where }) => (where as Columns[]).some(condition => condition.role === 'admin') ? ownerSeat : seat)
  prisma8.answer('ListMember.aggregate', { adminCount: admins })
  prisma8.answer('ListMember.create', { id: 'new-seat' })
  prisma8.answer('ListMember.updateAndCount', 1)
  prisma8.answer('ListMember.deleteAndCount', 1)
  prisma8.answer('ListInvite.deleteAndCount', 0)
  prisma8.answer('User.first', null)
  prisma8.answer('User.all', [])
}

/** The columns the first save wrote, or undefined when nothing was saved. */
export const savedColumns = () => prisma8.calls('TaskList.updateFirst')[0]?.args[0] as Columns | undefined

/** The columns of the first list created, or undefined when none was. */
export const createdColumns = () => prisma8.calls('TaskList.create')[0]?.args[0] as Columns | undefined
