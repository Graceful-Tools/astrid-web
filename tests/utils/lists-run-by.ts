/**
 * A `prisma.taskList.findMany` in which `userId` runs every list asked for by id.
 *
 * A task's reader is told only about lists they can open (ADEV-1623, lib/hidden-task-lists.ts), and
 * a list the database does not have counts as one they cannot. A mock-based test about something
 * else uses this so its lists are there and open.
 */
type ByIds = { where?: { id?: { in?: string[] } } }

export const listsRunBy = (userId: string) => async (query?: ByIds) =>
  (query?.where?.id?.in ?? []).map(id => ({
    id, name: id, ownerId: userId, privacy: 'PRIVATE', listType: null, listMembers: [], project: null,
  }))
