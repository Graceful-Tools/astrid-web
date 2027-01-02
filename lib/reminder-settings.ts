import { getPrisma8 } from '@/lib/prisma8'

/**
 * A person's reminder settings, made with the schema's defaults on first use.
 *
 * Not one `upsert`, which would write on every read. Several tabs opening a new account at once all
 * find nothing (ADEV-1574): the losers' insert is ON CONFLICT DO NOTHING, and they read the winner's row.
 */
export async function getOrCreateReminderSettings(userId: string) {
  const db = await getPrisma8()
  const settings = db.orm.public.ReminderSettings.where({ userId })
  const existing = await settings.first()
  if (existing) return existing
  await db.orm.public.ReminderSettings.createAndCount([{ userId }], { onConflict: 'skip', conflictOn: ['userId'] })
  return settings.firstOrThrow()
}
