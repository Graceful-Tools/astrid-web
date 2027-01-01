/**
 * The browser notifications this device is showing, closed when they are cleared somewhere else
 * (ADEV-1695). The service worker shows one per task. A due reminder is not an inbox row, so
 * clearing the inbox never takes one down.
 */
export async function closeOsNotifications(cleared: { all?: boolean; taskIds?: readonly string[] }): Promise<void> {
  const taskIds = new Set(cleared.taskIds)
  if (!cleared.all && taskIds.size === 0) return
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
  try {
    const registration = await navigator.serviceWorker.getRegistration()
    for (const shown of (await registration?.getNotifications()) ?? []) {
      const { taskId, action } = (shown.data ?? {}) as { taskId?: string; action?: string }
      if (!taskId || action === 'task_reminder') continue
      if (cleared.all || taskIds.has(taskId)) shown.close()
    }
  } catch {
    // Not every browser lets a page read them; the notification then stays until it is dismissed.
  }
}

/** Tasks the list shows only read rows for: cleared elsewhere while this device was away. */
export function tasksAllRead(
  rows: ReadonlyArray<{ readAt: string | null; task?: { id: string } | null }>,
): string[] {
  const unread = new Set(rows.flatMap(row => (row.readAt ? [] : row.task?.id ?? [])))
  return [...new Set(rows.flatMap(row => row.task?.id ?? []))].filter(id => !unread.has(id))
}
