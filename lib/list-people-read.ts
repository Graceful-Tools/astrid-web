/**
 * Who is on some lists, for a caller whose rows may not carry the project (ADEV-1580).
 *
 * A write returns the row it goes on to send, so loading the project there would put its people on
 * the wire. Those callers ask here instead: the project is read on the side, and only when a list is
 * in one and the row does not have it already.
 */

import { createLogger } from '@/lib/logger'
import { getPrisma8 } from '@/lib/prisma8'
import {
  listPeopleIds,
  type ListWithPeople,
  type ProjectWithPeople,
} from '@/lib/list-people'

const log = createLogger('list-people')

export type LoadedList = Omit<ListWithPeople, 'project'> & {
  id: string
  /** Left out means unknown, so the project is looked for. `null` is a list in no project. */
  projectId?: string | null
  /** Used as it is when the row has it. */
  project?: ProjectWithPeople | null
}

/**
 * Everyone on each list, by list id.
 *
 * Never throws: it runs after a write that has already happened, and failing to work out who to
 * tell must not report that write as failed. If the project cannot be read, the list's own people
 * still hear.
 */
export async function readPeopleOnLists(lists: ReadonlyArray<LoadedList>): Promise<Map<string, string[]>> {
  const projects = new Map<string, ProjectWithPeople | null>()
  const unread = [...new Set(lists.filter(list => list.project === undefined && list.projectId !== null).map(list => list.id))]
  if (unread.length > 0) {
    try {
      const db = await getPrisma8()
      const rows = await db.orm.public.TaskList
        .where(list => list.id.in(unread))
        .where(list => list.projectId.isNotNull())
        .select('id')
        .include('project', project => project
          .select('ownerId')
          .include('members', members => members.select('userId')))
        .all()
      for (const row of rows) projects.set(row.id, row.project)
    } catch (err) {
      log.error({ err, listIds: unread }, "Failed to read a list's project people")
    }
  }
  return new Map(lists.map(list => [
    list.id,
    listPeopleIds({ ...list, project: list.project ?? projects.get(list.id) ?? null }),
  ]))
}

/**
 * Everyone on any of the lists, once each. `alreadyRead` is the same lists as loaded earlier in the
 * request: a project found there is not read again.
 */
export async function readPeopleOnAnyList(
  lists: ReadonlyArray<LoadedList>,
  alreadyRead: ReadonlyArray<Pick<LoadedList, 'id' | 'project'>> = [],
): Promise<string[]> {
  const known = new Map(alreadyRead.map(list => [list.id, list.project]))
  const withProjects = lists.map(list => (list.project === undefined ? { ...list, project: known.get(list.id) } : list))
  return [...new Set([...(await readPeopleOnLists(withProjects)).values()].flat())]
}
