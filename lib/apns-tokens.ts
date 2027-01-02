/** ADEV-798: storage for the Apple device tokens the apps register. */
import { prisma } from '@/lib/prisma'
import { definedOnly } from '@/lib/prisma-values'

export interface ApnsTokenInput {
  token: string
  environment: 'production' | 'sandbox'
  platform: 'ios' | 'macos'
  bundleId?: string
  /** This build takes its notifications down when they are cleared elsewhere (ADEV-1695). */
  clearsNotifications?: boolean
}

/** Upsert on (user, token), reactivating a token that was deactivated. */
export async function registerApnsToken(userId: string, input: ApnsTokenInput) {
  const token = input.token.toLowerCase()
  const fields = definedOnly({
    environment: input.environment,
    platform: input.platform,
    bundleId: input.bundleId,
    clearsNotifications: input.clearsNotifications ?? false,
  })
  // ADEV-929: a token is one physical install, so another user's active row for it
  // (a sign-out whose DELETE never arrived) must stop receiving this user's pushes.
  const [, row] = await prisma.$transaction([
    prisma.apnsDeviceToken.updateMany({
      where: { token, userId: { not: userId }, isActive: true },
      data: { isActive: false },
    }),
    prisma.apnsDeviceToken.upsert({
      where: { userId_token: { userId, token } },
      update: { ...fields, isActive: true },
      create: { userId, token, ...fields },
    }),
  ])
  return row
}

/** Scoped to the caller, so one user cannot silence another's device. */
export async function deactivateApnsToken(userId: string, token: string) {
  return prisma.apnsDeviceToken.updateMany({
    where: { userId, token: token.toLowerCase() },
    data: { isActive: false },
  })
}
