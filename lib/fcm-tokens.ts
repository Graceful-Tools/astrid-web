/** ADEV-1509: storage for the FCM device tokens the Android app registers. On Prisma 8 (ADEV-1722). */
import { getPrisma8 } from '@/lib/prisma8'
import { prisma8Transaction } from '@/lib/prisma8-transaction'
import { definedOnly } from '@/lib/prisma-values'

export interface FcmTokenInput {
  token: string
  packageName?: string
  /** This build takes its notifications down when they are cleared elsewhere (ADEV-1695). */
  clearsNotifications?: boolean
}

/** Upsert on (user, token), reactivating a token that was deactivated. */
export async function registerFcmToken(userId: string, { token, packageName, clearsNotifications = false }: FcmTokenInput) {
  const saved = { ...definedOnly({ packageName }), clearsNotifications }
  return prisma8Transaction(async tx => {
    // As ADEV-929 for Apple: a token is one install, so whoever was signed in on it before
    // (a sign-out whose DELETE never arrived) stops receiving pushes there.
    await tx.orm.public.FcmDeviceToken
      .where({ token, isActive: true })
      .where(device => device.userId.neq(userId))
      .updateAndCount({ isActive: false })
    return tx.orm.public.FcmDeviceToken.upsert({
      conflictOn: ['userId', 'token'],
      update: { ...saved, isActive: true },
      create: { userId, token, ...saved },
    })
  })
}

/** Scoped to the caller, so one user cannot silence another's device. */
export async function deactivateFcmToken(userId: string, token: string) {
  const db = await getPrisma8()
  return { count: await db.orm.public.FcmDeviceToken.where({ userId, token }).updateAndCount({ isActive: false }) }
}
