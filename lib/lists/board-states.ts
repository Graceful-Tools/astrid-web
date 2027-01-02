/**
 * A list's board columns, for a reader outside its project (ADEV-1334, ADEV-1624).
 *
 * Columns live on the project, and `GET /api/v1/projects` answers only for its owner and members.
 * Anyone else on a list in it, or reading a public one, got no columns, so a card in a custom one
 * sat in Inbox. Whoever may read the list may read these (docs/specs/PROJECT_MEMBERSHIP.md, R9), so
 * this asks nothing about the reader. Only each column's role, name and order go out: a column's
 * description, and everything else about the project, stay with its members.
 */
import { createLogger } from '@/lib/logger'
import { getPrisma8 } from '@/lib/prisma8'
import { parseCustomStates } from '@/lib/task-status'

const log = createLogger('lists.board-states')

export interface ListBoardState {
  role: string
  name: string
  order: number
}

/** What goes out of a project's stored `customStates`: each column's role, name and order, no more. */
export function boardStatesFrom(customStates: unknown): ListBoardState[] {
  return parseCustomStates(customStates).map(({ role, name, order }) => ({ role, name, order }))
}

/** Sets `boardStates` on a list that is in a project; any other list is left without the key. */
export async function hydrateBoardStates(list: {
  projectId?: string | null
  boardStates?: ListBoardState[]
}): Promise<void> {
  if (!list.projectId) return
  try {
    const db = await getPrisma8()
    const project = await db.orm.public.Project.where({ id: list.projectId }).select('customStates').first()
    list.boardStates = boardStatesFrom(project?.customStates)
  } catch (err) {
    // The list is still worth answering without its column names.
    log.error({ err, projectId: list.projectId }, 'Failed to read the board columns of a list')
  }
}
