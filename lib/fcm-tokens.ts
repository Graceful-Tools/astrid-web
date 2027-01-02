/** ADEV-1509: storage for the FCM device tokens the Android app registers. */
import { prisma } from '@/lib/prisma'
import { definedOnly } from '@/lib/prisma-values'

export interface FcmTokenInput {
  token: string
  packageName?: string
  /** This build takes its notifications down when they are cleared elsewhere (ADEV-1695). */
  clearsNotifications?: boolean
}

/** Upsert on (user, token), reactivating a token that was deactivated. */
export async function registerFcmToken(userId: string, { token, packageName, clearsNotifications = false }: FcmTokenInput) {
  // As ADEV-929 for Apple: a token is one install, so whoever was signed in on it before
  // (a sign-out whose DELETE never arrived) stops receiving pushes there.
  const [, row] = await prisma.$transaction([
    prisma.fcmDeviceToken.updateMany({
      where: { token, userId: { not: userId }, isActive: true },
      data: { isActive: false },
    }),
    prisma.fcmDeviceToken.upsert({
      where: { userId_token: { userId, token } },
      update: { ...definedOnly({ packageName }), clearsNotifications, isActive: true },
      create: { userId, token, ...definedOnly({ packageName }), clearsNotifications },
    }),
  ])
  return row
}

/** Scoped to the caller, so one user cannot silence another's device. */
export async function deactivateFcmToken(userId: string, token: string) {
  return prisma.fcmDeviceToken.updateMany({ where: { userId, token }, data: { isActive: false } })
}
