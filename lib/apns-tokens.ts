/** ADEV-798: storage for the Apple device tokens the apps register. */
import { getPrisma8 } from '@/lib/prisma8'
import { prisma8Transaction } from '@/lib/prisma8-transaction'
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
  return prisma8Transaction(async tx => {
    // ADEV-929: a token is one physical install, so another user's active row for it
    // (a sign-out whose DELETE never arrived) must stop receiving this user's pushes.
    await tx.orm.public.ApnsDeviceToken
      .where({ token, isActive: true })
      .where(device => device.userId.neq(userId))
      .updateAndCount({ isActive: false })
    return tx.orm.public.ApnsDeviceToken.upsert({
      conflictOn: ['userId', 'token'],
      update: { ...fields, isActive: true },
      create: { userId, token, ...fields },
    })
  })
}

/** Scoped to the caller, so one user cannot silence another's device. */
export async function deactivateApnsToken(userId: string, token: string) {
  const db = await getPrisma8()
  const device = db.orm.public.ApnsDeviceToken.where({ userId, token: token.toLowerCase() })
  return { count: await device.updateAndCount({ isActive: false }) }
}
