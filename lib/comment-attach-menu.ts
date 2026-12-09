/**
 * The entries under the comment bar's paperclip, asked of astrid-core's `commentAttachMenu` rule
 * (ADEV-755; web's half is ADEV-757). iOS and web each hardcoded the menu and the order drifted;
 * the core now says which entries there are and in what order, and the bar draws them. Web keeps
 * only the action behind each id and its icon, and keeps no copy of the rule.
 *
 * Web declares no camera and no photo library, so the answer is `decision` (task comments only)
 * then the single `file` entry. Null until the browser door has loaded, when the build predates the
 * rule, and when core cannot answer: the bar then draws its plain paperclip, which attaches a file.
 */
import { browserCoreRules } from '@/lib/core-rules/browser'

export type CommentAttachSurface = 'taskComment' | 'listChat'

export type CommentAttachId = 'decision' | 'camera' | 'documents' | 'photos' | 'file'

/** One entry: a stable id and the catalog key for its words (`comment_attach.<id>`). */
export interface CommentAttachEntry {
  id: CommentAttachId
  labelKey: string
}

/** What this client can do. A mobile browser may declare `camera: true` once it opens one. */
const WEB_CAPABILITIES = { camera: false, photoLibrary: false }

export function commentAttachMenu(surface: CommentAttachSurface): CommentAttachEntry[] | null {
  const door = browserCoreRules()
  if (!door?.answers('commentAttachMenu')) return null
  try {
    const reply = JSON.parse(
      door.runJson(JSON.stringify({ kind: 'commentAttachMenu', surface, capabilities: WEB_CAPABILITIES })),
    ) as { ok?: boolean; value?: CommentAttachEntry[] }
    return reply.ok === true && Array.isArray(reply.value) ? reply.value : null
  } catch {
    return null
  }
}
