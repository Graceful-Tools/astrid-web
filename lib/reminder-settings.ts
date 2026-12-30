import type { ReminderSettings } from '@prisma/client'
import { prisma } from '@/lib/prisma'

/**
 * A person's reminder settings, made with the schema's defaults on first use.
 *
 * Not `upsert`: with nothing to update, Prisma runs one as a read then an insert, so of several
 * tabs opening a new account at once all but one got a unique-constraint error (ADEV-1574).
 * `skipDuplicates` is ON CONFLICT DO NOTHING, so the loser reads the winner's row.
 */
export async function getOrCreateReminderSettings(userId: string): Promise<ReminderSettings> {
  const existing = await prisma.reminderSettings.findUnique({ where: { userId } })
  if (existing) return existing
  await prisma.reminderSettings.createMany({ data: [{ userId }], skipDuplicates: true })
  return prisma.reminderSettings.findUniqueOrThrow({ where: { userId } })
}
