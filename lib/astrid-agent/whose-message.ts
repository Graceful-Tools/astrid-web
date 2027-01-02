/**
 * What the server has to know about who a chat message is for (ADEV-1561). The client decides
 * whether to ask for Astrid; these two questions are left for the server, and both are put to the
 * rule the client asked, astrid-core's `astridReply`. When core or the database cannot answer, the
 * answer is no: the default agent stands, and she asks to be mentioned.
 */
import type { AstridReply, AstridReplyContext } from '@/lib/astrid-reply'
import { astridReplyQuestion } from '@/lib/astrid-reply'
import { loadCoreRules } from '@/lib/core-rules/wasm'
import { projectPeopleIds } from '@/lib/list-people'
import { createLogger } from '@/lib/logger'
import { getPrisma8 } from '@/lib/prisma8'

const log = createLogger('astrid-agent.whose-message')

function isHers(content: string, listId: string, context: AstridReplyContext): boolean {
  const core = loadCoreRules()
  if (!core) return false
  const question = { kind: 'astridReply', ...astridReplyQuestion(content, listId, context) }
  const reply = JSON.parse(core.runJson(JSON.stringify(question))) as { ok: boolean; value?: AstridReply }
  return reply.ok && reply.value !== undefined && reply.value.responder !== 'nobody'
}

/** Whether this message answers a question Astrid asked just before it, in a list or in My Tasks. */
export async function answersHerQuestion(message: {
  id: string
  channelId: string
  content: string
  createdAt: Date
  replyToId: string | null
}): Promise<boolean> {
  try {
    const db = await getPrisma8()
    const inChannel = db.orm.public.ChatMessage.where({ channelId: message.channelId })
    const earlier = message.replyToId
      ? inChannel.where({ id: message.replyToId })
      : inChannel.where(row => row.id.neq(message.id)).where(row => row.createdAt.lt(message.createdAt))
    const previous = await earlier
      .orderBy(row => row.createdAt.desc())
      .select('content', 'clientRequestId')
      .include('author', user => user.select('isAIAgent', 'aiAgentType'))
      .first()
    // Asked as a list's message whatever the channel: everything in My Tasks is hers to core, and
    // the question here is only whether this answers her.
    return previous !== null && isHers(message.content, message.channelId, { previous })
  } catch (err) {
    log.error({ err, messageId: message.id }, 'Could not tell whether a message answers a question')
    return false
  }
}

/**
 * Whether a "yes" to her "reply yes to delete" has to @mention her. It does for someone who had to
 * name her to reach her, and for everyone in a shared list: those words are not a question, so a
 * plain yes after them is not hers. In My Tasks and in a list of one, a plain yes is enough.
 */
export async function mustMentionHer({ mentioned, listId }: { mentioned?: boolean; listId: string | null }): Promise<boolean> {
  if (mentioned) return true
  return listId !== null && !(await plainMessagesReachHer(listId))
}

async function plainMessagesReachHer(listId: string): Promise<boolean> {
  try {
    const db = await getPrisma8()
    const list = await db.orm.public.TaskList
      .where({ id: listId })
      .select('ownerId', 'privacy', 'publicListType')
      .include('listMembers', members => members.select('userId').include('user', user => user.select('isAIAgent')))
      .include('project', project => project
        .select('ownerId')
        .include('members', members => members.select('userId').include('user', user => user.select('isAIAgent'))))
      .first()
    if (list === null) return false
    // The project's people are in the conversation too, so a list in a shared project is not a list
    // of one (ADEV-1580). An agent in the project is no more company than one with a seat (ADEV-1683).
    const { project, ...own } = list
    const agents = new Set((project?.members ?? []).filter(({ user }) => user?.isAIAgent).map(({ userId }) => userId))
    const inProject = projectPeopleIds(project).map(userId => ({ userId, user: { isAIAgent: agents.has(userId) } }))
    return isHers('yes', listId, { list: { ...own, listMembers: [...(own.listMembers ?? []), ...inProject] } })
  } catch (err) {
    log.error({ err, listId }, 'Could not tell who is in a list')
    return false
  }
}
