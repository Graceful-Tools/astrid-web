/**
 * The browser notifications this device is showing, closed when they are cleared somewhere else
 * (ADEV-1695). The service worker shows one per task, and one per chat (ADEV-1701). A due reminder
 * is not an inbox row, so clearing the inbox never takes one down.
 */
export async function closeOsNotifications(
  cleared: { all?: boolean; taskIds?: readonly string[]; channelIds?: readonly string[] },
): Promise<void> {
  const subjects = new Set([...(cleared.taskIds ?? []), ...(cleared.channelIds ?? [])])
  if (!cleared.all && subjects.size === 0) return
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
  try {
    const registration = await navigator.serviceWorker.getRegistration()
    for (const shown of (await registration?.getNotifications()) ?? []) {
      const { taskId, channelId, action } = (shown.data ?? {}) as { taskId?: string; channelId?: string; action?: string }
      const subject = taskId ?? channelId
      if (!subject || action === 'task_reminder') continue
      if (cleared.all || subjects.has(subject)) shown.close()
    }
  } catch {
    // Not every browser lets a page read them; the notification then stays until it is dismissed.
  }
}

type Row = { readAt: string | null; task?: { id: string } | null; chat?: { channelId: string } | null }

/** Tasks and chats the list shows only read rows for: cleared elsewhere while this device was away. */
export function allRead(rows: readonly Row[]): { taskIds: string[]; channelIds: string[] } {
  const readOnly = (idOf: (row: Row) => string | undefined) => {
    const unread = new Set(rows.flatMap(row => (row.readAt ? [] : idOf(row) ?? [])))
    return [...new Set(rows.flatMap(row => idOf(row) ?? []))].filter(id => !unread.has(id))
  }
  return { taskIds: readOnly(row => row.task?.id), channelIds: readOnly(row => row.chat?.channelId) }
}
