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
import { AGENT_SEAT_COLUMNS } from '@/lib/custom-agents/agent-list-seats'
import { isPersonalAgent, personalAgentOwnerId } from '@/lib/custom-agents/personal-agent'
import { canUserManageList, getUserRoleInProject, managesListOnlyThroughProject } from '@/lib/list-permissions'
import { getPrisma8 } from '@/lib/prisma8'
import { seatList } from '@/lib/prisma8-shapes'

/** The refusal as a response body, sent with a 403. */
export const OWN_SEAT_VIA_PROJECT_BODY = {
  error: 'You manage this list through its project. Ask the list owner or one of its own admins to add you to the list.',
  code: 'OWN_SEAT_VIA_PROJECT',
} as const

/**
 * The same rule for somebody's agent in the project, whoever asks (ADEV-1682): its key is in its
 * owner's hands, so making it an admin would make them one.
 */
export const AGENT_ADMIN_VIA_PROJECT_BODY = {
  error: 'This agent is here through the project. It can be an admin of this list only when the person it belongs to owns the list, or is one of its own admins.',
  code: 'AGENT_ADMIN_VIA_PROJECT',
} as const

export class OwnSeatViaProjectError extends Error {
  readonly code: string
  constructor(readonly body: { error: string; code: string } = OWN_SEAT_VIA_PROJECT_BODY) {
    super(body.error)
    this.code = body.code
  }
}

/**
 * Throws when `actorId` would be giving the seat to themselves and manages the list only through its
 * project. An admin seat for their own agent counts as theirs: the agent could then add them. And
 * throws for an admin seat for anybody's agent in the project that its owner could not hold.
 */
export async function assertNotOwnSeatViaProject(args: {
  listId: string
  actorId: string
  memberId: string
  role: string
}): Promise<void> {
  const { listId, actorId, memberId, role } = args
  const db = await getPrisma8()
  const agent = role === 'admin'
    ? await db.orm.public.User.where({ id: memberId }).select(...AGENT_SEAT_COLUMNS).first()
    : null
  const isAgent = isPersonalAgent(agent)
  if (memberId !== actorId && !isAgent) return

  const list = await db.orm.public.TaskList.with(seatList(db.orm.public)).where({ id: listId }).first()
  if (!list) return
  const ownerId = personalAgentOwnerId(agent)
  if ((memberId === actorId || ownerId === actorId) && managesListOnlyThroughProject({ id: actorId }, list)) {
    throw new OwnSeatViaProjectError()
  }
  if (isAgent && getUserRoleInProject({ id: memberId }, list.project)) {
    const managesByThemselves = !!ownerId && canUserManageList({ id: ownerId }, { ...list, project: null } as never)
    if (!managesByThemselves) throw new OwnSeatViaProjectError(AGENT_ADMIN_VIA_PROJECT_BODY)
  }
}
