/**
 * Astrid asks before she deletes (ADEV-1283).
 *
 * The gate is code, not a line in the prompt: the tool holds every DELETE
 * (api-request-tool.ts), the reply asks, and only a plain "yes" from the same
 * person in the same channel or task runs it. No model reads the answer, so
 * nothing in a task title or a file can talk her into it. Any other message
 * cancels the request.
 *
 * Held in Redis for an hour. If Redis loses it, the delete does not happen and
 * the person is asked again.
 */

import { BRAND } from '@/lib/brand/config'
import { RedisCache } from '@/lib/redis'
import { getBaseUrl } from '@/lib/base-url'
import { broadcastToUsers } from '@/lib/sse-utils'
import { loadAgentMessages, type AgentMessages } from '@/lib/astrid-agent/agent-copy'
import { callApi } from '@/lib/astrid-agent/api-request-tool'
import { describeActions, describeItem, type HeldDelete, type RunAction } from '@/lib/astrid-agent/tool-run'

const HOLD_SECONDS = 60 * 60

export interface ReplyPlace {
  userId: string
  scope: 'channel' | 'task'
  scopeId: string
  /** Only a message that @mentions Astrid reaches her here, so the answer must too. */
  needsMention: boolean
}

interface Held {
  deletes: HeldDelete[]
  yes: string
}

const keyFor = ({ userId, scope, scopeId }: ReplyPlace) => `astrid-held-delete:${userId}:${scope}:${scopeId}`

/** Hold the deletes and return the question to post. */
export async function askBeforeDeleting(
  deletes: HeldDelete[], place: ReplyPlace, messages: AgentMessages,
): Promise<string> {
  const { yes, confirmDelete } = messages.astridAgent.reply
  await RedisCache.set(keyFor(place), { deletes, yes } satisfies Held, HOLD_SECONDS)
  const reply = place.needsMention ? `@${BRAND.agentIdentityName} ${yes}` : yes
  const items = deletes.map(item => `- ${describeItem(item, messages)}`).join('\n')
  return `${confirmDelete.replace('{reply}', () => reply)}\n\n${items}`
}

/** Exactly a yes. "Yes, but keep the first one" is not one. */
function isYes(message: string, yes: string): boolean {
  const words = message
    .replace(/@\[[^\]]+\]\([^)]+\)/g, ' ')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .trim()
    .split(/\s+/)
  if (words[0] === BRAND.agentIdentityName.toLowerCase()) words.shift()
  return [yes, 'yes', 'y', 'yes please', 'yes delete it', 'yes delete them'].includes(words.join(' '))
}

/**
 * Settle a held delete with the person's next message. Returns the reply when
 * that message was the yes; null when there was nothing held or it was not.
 */
export async function answerHeldDelete(place: ReplyPlace, message: string, locale: string): Promise<string | null> {
  const key = keyFor(place)
  const held = await RedisCache.get<Held>(key)
  if (!held) return null
  // Spent either way: a later, unrelated "yes" must not find it.
  await RedisCache.del(key)
  if (!isYes(message, held.yes)) return null

  const actions: RunAction[] = []
  for (const item of held.deletes) {
    const ok = await callApi(place.userId, 'DELETE', `${getBaseUrl()}${item.path}`).then(res => res.ok, () => false)
    actions.push({ kind: ok ? 'deleted' : 'failed', item, request: item.path })
    if (ok) {
      // The route tells everyone but the person who deleted, and here that is
      // someone looking at the chat with the item still on screen.
      broadcastToUsers([place.userId], {
        type: item.type === 'task' ? 'task_deleted' : 'list_deleted',
        timestamp: new Date().toISOString(),
        data: { id: item.id, ...(item.type === 'task' ? { taskId: item.id } : { listId: item.id }) },
      }).catch(() => {})
    }
  }
  return describeActions(actions, await loadAgentMessages(locale))
}
