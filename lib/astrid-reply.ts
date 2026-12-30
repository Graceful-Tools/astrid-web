/**
 * Whether a message just sent in chat is Astrid's to answer: astrid-core's `astridReply`
 * (ADEV-1296), the rule iOS and the Mac follow. There is no TypeScript copy of it. The server asks
 * the same rule in lib/astrid-agent/whose-message.ts.
 */
import { BRAND } from '@/lib/brand/config'
import { askCore } from '@/lib/selection'

export interface AstridReply {
  /** Never `onDevice` here: no model runs in the browser, and web says so by offering none. */
  responder: 'onDevice' | 'server' | 'nobody'
  /** The message without its mentions; what she is asked. */
  prompt: string
}

interface Speaker {
  isAIAgent?: boolean | null
  aiAgentType?: string | null
}

/** What makes a list message hers without a mention (ADEV-1561). */
export interface AstridReplyContext {
  /** Who is in the conversation. Leave it out unless the members are known: core reads none as a list of one. */
  list?: {
    ownerId?: string | null
    privacy?: string | null
    publicListType?: string | null
    listMembers?: Array<{ userId: string; user?: Speaker | null }> | null
  }
  /** The message just before this one. */
  previous?: { content: string; clientRequestId?: string | null; author?: Speaker | null }
}

/** Core knows her by this name only; a white-label brand's assistant has its own. */
const CORE_MENTION = '@[astrid]('

/** What core is asked. `listId` is null in a personal channel (My Tasks). */
export function astridReplyQuestion(content: string, listId: string | null, { list, previous }: AstridReplyContext = {}) {
  return {
    content: content.replaceAll(`@[${BRAND.agentIdentityName}](`, CORE_MENTION),
    listId,
    // Only what the rule reads: a list can carry all its tasks.
    list: list && {
      ownerId: list.ownerId,
      privacy: list.privacy,
      publicListType: list.publicListType,
      listMembers: list.listMembers?.map(({ userId, user }) => ({ userId, user: user && { isAIAgent: user.isAIAgent } })),
    },
    previous: previous && {
      content: previous.content,
      clientRequestId: previous.clientRequestId,
      author: previous.author && { isAIAgent: previous.author.isAIAgent, aiAgentType: previous.author.aiAgentType },
    },
  }
}

/** Null when the core cannot answer. */
export function astridReply(content: string, listId: string | null, context?: AstridReplyContext): AstridReply | null {
  return askCore<AstridReply>('astridReply', astridReplyQuestion(content, listId, context))
}
