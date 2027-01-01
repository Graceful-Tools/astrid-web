/**
 * What a notification says (ADEV-1695). The one answer for both places it is read: the push an OS
 * shows, and the row in the app's own list (GET /api/v1/notifications sends it as `title` and
 * `body`). They used to be written separately, so one event read two ways. Pure.
 */
import { BRAND } from '@/lib/brand/config'
import type { NotificationKind } from '@/lib/notifications'
import type { NotificationBellTranslator, NotificationTranslator } from '@/lib/i18n/user-locale'
import { questionFirstLine } from '@/lib/task-attention'

export interface NotificationWords {
  title: string
  body: string
}

export interface NotificationCopyInput {
  kind: NotificationKind
  /** Who caused it, as the reader knows them; null when nobody can be named. */
  actorName?: string | null
  task?: { title: string; identifier?: string | null } | null
  /** The comment it is about. Leave it out when the reader may not read it. */
  comment?: string | null
  /** The task now waits on the reader; `comment` is then the question. */
  waiting?: boolean
  /** A message in a chat, not a comment on a task: where it was said, and its text if the reader may open it. */
  chat?: { place: string | null; message?: string | null }
}

interface Translators {
  t: NotificationTranslator
  bell: NotificationBellTranslator
}

const QUOTE_MAX = 80

/** Reference markup as a person reads it: `@[Ana](id)` is `@Ana`. */
export function plainReferences(content: string): string {
  return content.replace(/([@#!])\[([^\]]+)\]\([^)]+\)/g, '$1$2')
}

function titleFor({ t, bell }: Translators, { kind, actorName: name, waiting, chat }: NotificationCopyInput): string {
  if (chat && name) return t('push.chatMentionTitle', { name })
  // With nobody to name, the app itself is asking: a task its rules put in front of a person.
  if (waiting) return t('push.waitingTitle', { name: name || BRAND.appName })
  switch (kind) {
    case 'assigned': return name ? bell('from.assigned', { name }) : bell('kinds.assigned')
    case 'mentioned': return name ? bell('from.mentioned', { name }) : bell('kinds.mentioned')
    case 'replied': return name ? bell('from.replied', { name }) : bell('kinds.replied')
    case 'commented': return name ? bell('from.commented', { name }) : bell('kinds.commented')
    case 'completed': return t('worker.completedTitle')
    case 'agent_quiet': return bell('kinds.agentQuiet')
    default: return bell('kinds.statusChanged')
  }
}

export function notificationCopy(translators: Translators, input: NotificationCopyInput): NotificationWords {
  const { task, waiting, chat } = input
  const comment = chat ? chat.message : input.comment
  const label = chat
    ? chat.place || BRAND.appName
    : task ? [task.identifier, task.title].filter(Boolean).join(' · ') : translators.bell('taskUpdate')
  const text = comment ? plainReferences(comment) : null
  const title = titleFor(translators, input)

  // A question is the news itself; any other comment is quoted with the task it is on.
  if (waiting) return { title, body: questionFirstLine(text) ?? label }
  const excerpt = questionFirstLine(text, QUOTE_MAX)
  return { title, body: excerpt ? translators.t('push.mentionBody', { excerpt, task: label }) : label }
}
