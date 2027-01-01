/**
 * The link that opens a list's messages: a chat mention's row and push go here (ADEV-1701).
 * A chat with no list is one person's own, beside My Tasks. Client-safe.
 */
export const MESSAGES_PARAM = 'messages'

export function messagesHref(listId: string | null | undefined): string {
  return listId ? `/lists/${encodeURIComponent(listId)}?${MESSAGES_PARAM}=1` : '/'
}
