/**
 * Whether a message just sent in chat is Astrid's to answer: astrid-core's `astridReply`
 * (ADEV-1296), the rule iOS and the Mac follow. There is no TypeScript copy of it.
 */
import { BRAND } from '@/lib/brand/config'
import { askCore } from '@/lib/selection'

export interface AstridReply {
  /** Never `onDevice` here: no model runs in the browser, and web says so by offering none. */
  responder: 'onDevice' | 'server' | 'nobody'
  /** The message without its mentions; what she is asked. */
  prompt: string
}

/** Core knows her by this name only; a white-label brand's assistant has its own. */
const CORE_MENTION = '@[astrid]('

/** `listId` is null in a personal channel (My Tasks). Null when the core cannot answer. */
export function astridReply(content: string, listId: string | null): AstridReply | null {
  return askCore<AstridReply>('astridReply', {
    content: content.replaceAll(`@[${BRAND.agentIdentityName}](`, CORE_MENTION),
    listId,
  })
}
