/**
 * "I am `claude`", said with a key whose owner has a Claude of their own (ADEV-1378).
 *
 * Loops name a tool, not an account, and the shared `claude@` is one account for the whole
 * deployment. So where a loop says `claude`, this decides which Claude it is for each task: the
 * caller's own when the task is that agent's, else the shared one, as before. A caller with no
 * personal agent of that kind gets the shared one everywhere, unchanged.
 */
import { agentEmail } from '@/lib/brand/agent-emails'
import {
  PERSONAL_AGENT_SELECT,
  PERSONAL_AGENT_TYPE,
  isAgentKind,
  refuseAgentWork,
  type PersonalAgentRow,
} from '@/lib/custom-agents/personal-agent'
import { prisma } from '@/lib/prisma'
import { routingNamesAgent } from '@/services/orchestration-policy.service'

/** `claude` or `claude@<agent domain>` as a kind, or null for anything else. */
export function kindAsked(agent: string | null | undefined): string | null {
  const asked = agent?.trim().toLowerCase() ?? ''
  const mailbox = asked.split('@')[0]
  if (!isAgentKind(mailbox) || mailbox === 'custom') return null
  return asked === mailbox || asked === agentEmail(mailbox).toLowerCase() ? mailbox : null
}

/** The part of the address before the `@`: what claims and routing rules call the agent. */
export const agentLocalPart = (agent: { email: string }): string => agent.email.slice(0, agent.email.lastIndexOf('@')).toLowerCase()

/** The caller's own agents of the kind asked for, oldest first. An agent's own key finds itself. */
export async function personalAgentsOfKind(userId: string, agent: string | null | undefined): Promise<PersonalAgentRow[]> {
  const kind = kindAsked(agent)
  if (!kind) return []
  return prisma.user.findMany({
    where: {
      isAIAgent: true, isActive: true, aiAgentType: PERSONAL_AGENT_TYPE, agentKind: kind,
      OR: [{ agentOwnerId: userId }, { id: userId }],
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: PERSONAL_AGENT_SELECT,
  })
}

/**
 * Which of the caller's own agents a claim as `mailbox` is for, or null for the shared one: the one
 * that holds the task, that asked the question being answered, or that a routing rule names for a
 * task nobody holds.
 */
export async function personalClaimant(args: {
  userId: string
  mailbox: string
  taskId: string
  handbackCommentId?: string
}): Promise<PersonalAgentRow | null> {
  const { userId, mailbox, taskId, handbackCommentId } = args
  const mine = await personalAgentsOfKind(userId, mailbox)
  if (mine.length === 0) return null
  const itself = mine.find(agent => agent.id === userId)
  if (itself) return itself

  const task = await prisma.task.findUnique({ where: { id: taskId }, select: { assigneeId: true, lists: { select: { id: true } } } })
  if (!task) return null
  if (handbackCommentId) {
    const asked = await prisma.comment.findFirst({ where: { id: handbackCommentId, taskId }, select: { authorId: true } })
    return mine.find(agent => agent.id === asked?.authorId) ?? null
  }
  if (task.assigneeId) return mine.find(agent => agent.id === task.assigneeId) ?? null

  const listIds = task.lists.map(list => list.id)
  for (const agent of mine) {
    const named = await Promise.all(listIds.map(id => routingNamesAgent(id, agentLocalPart(agent))))
    if (named.some(Boolean) && !(await refuseAgentWork(agent, userId, listIds))) return agent
  }
  return null
}

/**
 * Who signs a write the caller makes as the shared agent at `sharedEmail`: their own agent of that
 * kind when it holds the task, so its work does not carry another agent's name.
 */
export async function personalSigner(userId: string, sharedEmail: string | null | undefined, taskId: string): Promise<PersonalAgentRow | null> {
  const mine = await personalAgentsOfKind(userId, sharedEmail)
  if (mine.length === 0) return null
  const task = await prisma.task.findUnique({ where: { id: taskId }, select: { assigneeId: true, claimHolderId: true } })
  return mine.find(agent => agent.id === task?.assigneeId) ?? mine.find(agent => agent.id === task?.claimHolderId) ?? null
}
