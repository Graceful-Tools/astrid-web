/** Whether a person's devices ring for a kind of notification. Its row in the app's list is written either way. */
import { prisma } from '@/lib/prisma'
import { shouldDeliverExternally, type NotificationKind } from '@/lib/notifications'

/** Never an agent, and only as their push setting allows. */
export async function wantsPush(userId: string, kind: NotificationKind): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { isAIAgent: true, reminderSettings: { select: { enablePushReminders: true } } },
  })
  return Boolean(user && !user.isAIAgent && shouldDeliverExternally(kind, user.reminderSettings).push)
}
