/**
 * Nobody turns "I manage this list through its project" into a seat of their own (ADEV-1592).
 *
 * A project owner or admin counts as an admin of every list in the project, its people included.
 * Taking a list out of the project needs a seat on the list itself (docs/specs/PROJECT_MEMBERSHIP.md,
 * M6), so somebody who could seat themselves could always take it out, and everyone else in the
 * project would lose it. The list's owner, or an admin with a seat, can give them one.
 *
 * services/list-member.service.ts asks this before it writes a seat, so every route is covered.
 */
import { AGENT_SEAT_SELECT, SEAT_LIST_SELECT } from '@/lib/custom-agents/agent-list-seats'
import { personalAgentOwnerId } from '@/lib/custom-agents/personal-agent'
import { managesListOnlyThroughProject } from '@/lib/list-permissions'
import { prisma } from '@/lib/prisma'

/** The refusal as a response body, sent with a 403. */
export const OWN_SEAT_VIA_PROJECT_BODY = {
  error: 'You manage this list through its project. Ask the list owner or one of its own admins to add you to the list.',
  code: 'OWN_SEAT_VIA_PROJECT',
} as const

export class OwnSeatViaProjectError extends Error {
  readonly code = OWN_SEAT_VIA_PROJECT_BODY.code
  constructor() {
    super(OWN_SEAT_VIA_PROJECT_BODY.error)
  }
}

/**
 * Throws when `actorId` would be giving the seat to themselves and manages the list only through its
 * project. An admin seat for their own agent counts as theirs: the agent could then add them.
 */
export async function assertNotOwnSeatViaProject(args: {
  listId: string
  actorId: string
  memberId: string
  role: string
}): Promise<void> {
  const { listId, actorId, memberId, role } = args
  if (memberId !== actorId) {
    if (role !== 'admin') return
    const member = await prisma.user.findUnique({ where: { id: memberId }, select: AGENT_SEAT_SELECT })
    if (personalAgentOwnerId(member) !== actorId) return
  }
  const list = await prisma.taskList.findUnique({ where: { id: listId }, select: SEAT_LIST_SELECT })
  if (list && managesListOnlyThroughProject({ id: actorId }, list)) throw new OwnSeatViaProjectError()
}
