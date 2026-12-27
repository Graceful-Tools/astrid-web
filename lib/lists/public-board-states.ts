/**
 * A public list's board columns, for a reader outside its project (ADEV-1334).
 *
 * Columns live on the project, and `GET /api/v1/projects` answers only for its owner and members.
 * Anyone else reading a public list got no columns, so a card in a custom one sat in Inbox. Only
 * each column's role, name and order go out: a column's description, and everything else about the
 * project, stay with its members.
 */
import { prisma } from '@/lib/prisma'
import { createLogger } from '@/lib/logger'
import { parseCustomStates } from '@/lib/task-status'

const log = createLogger('lists.public-board-states')

export interface ListBoardState {
  role: string
  name: string
  order: number
}

/** What goes out of a project's stored `customStates`: each column's role, name and order, no more. */
export function boardStatesFrom(customStates: unknown): ListBoardState[] {
  return parseCustomStates(customStates).map(({ role, name, order }) => ({ role, name, order }))
}

/** Sets `boardStates` on a public list that is on a board; any other list is left without the key. */
export async function hydratePublicBoardStates(list: {
  privacy: string
  projectId?: string | null
  boardStates?: ListBoardState[]
}): Promise<void> {
  if (list.privacy !== 'PUBLIC' || !list.projectId) return
  try {
    const project = await prisma.project.findUnique({
      where: { id: list.projectId },
      select: { customStates: true },
    })
    list.boardStates = boardStatesFrom(project?.customStates)
  } catch (err) {
    // The list is still worth answering without its column names.
    log.error({ err, projectId: list.projectId }, 'Failed to read the board columns of a public list')
  }
}
