/**
 * Keeping list rosters in step with the agents a user has turned off (ADEV-1184).
 *
 * An agent that is Off is out of every picker, so it must not linger as a member of
 * the user's lists either. Scoped to lists the user owns: another owner's roster is
 * theirs to manage.
 */

import { prisma } from '@/lib/prisma'
import { agentEmail } from '@/lib/brand/agent-emails'

export async function removeAgentFromOwnedLists(userId: string, mailbox: string): Promise<number> {
  // Codex and OpenAI are one option with two identities; off silences both.
  const mailboxes = mailbox === 'codex' || mailbox === 'openai' ? ['codex', 'openai'] : [mailbox]
  const result = await prisma.listMember.deleteMany({
    where: {
      list: { ownerId: userId },
      user: { isAIAgent: true, email: { in: mailboxes.map(agentEmail) } },
    },
  })
  return result.count
}
