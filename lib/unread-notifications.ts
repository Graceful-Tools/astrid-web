/**
 * How many notifications a person has not read: the bell's badge, read every time the inbox loads
 * or is cleared. The first read served by Prisma 8 (ADEV-1720).
 */
import { getPrisma8 } from '@/lib/prisma8'

export async function countUnreadNotifications(userId: string): Promise<number> {
  const db = await getPrisma8()
  const { unread } = await db.orm.public.Notification
    .where({ userId, readAt: null })
    .aggregate(aggregate => ({ unread: aggregate.count() }))
  return unread
}
