/**
 * Keeping list rosters in step with the agents a user has turned off (ADEV-1184).
 *
 * An agent that is Off is out of every picker, so it must not linger as a member of
 * the user's lists either. Scoped to lists the user owns: another owner's roster is
 * theirs to manage.
 */

import { prisma } from '@/lib/prisma'
import { agentEmail } from '@/lib/brand/agent-emails'
import { mapWithConcurrency } from '@/lib/concurrency'
import { SEAT_LIST_SELECT } from '@/lib/custom-agents/agent-list-seats'
import { removeListMember, type MemberActor } from '@/services/list-member.service'
import { removeProjectMember } from '@/services/project-member.service'

const REMOVE_CONCURRENCY = 5

/**
 * Each seat goes the way any member's does, so caches, open apps and the list's default assignee
 * all follow (ADEV-1653). Answers how many seats were removed. It leaves the projects the user owns
 * as well (ADEV-1683), or it would still be on every list in them.
 */
export async function removeAgentFromOwnedLists(owner: MemberActor, mailbox: string): Promise<number> {
  // Codex and OpenAI are one option with two identities; off silences both.
  const mailboxes = mailbox === 'codex' || mailbox === 'openai' ? ['codex', 'openai'] : [mailbox]
  const user = { isAIAgent: true, email: { in: mailboxes.map(agentEmail) } }
  const inProjects = await prisma.projectMember.findMany({
    // GitHub decides who is on a mirrored board.
    where: { user, project: { ownerId: owner.id, goalsOnly: false, githubBinding: { is: null } } },
    select: { projectId: true, userId: true },
  })
  for (const { projectId, userId } of inProjects) await removeProjectMember({ projectId, userId, actor: owner })

  const seats = await prisma.listMember.findMany({
    where: { list: { ownerId: owner.id }, user },
    select: { user: { select: { id: true, name: true, email: true } }, list: { select: SEAT_LIST_SELECT } },
  })
  const removed = await mapWithConcurrency(seats, REMOVE_CONCURRENCY, ({ list, user }) =>
    removeListMember({ list, member: user, actor: owner }),
  )
  return removed.filter(Boolean).length
}
