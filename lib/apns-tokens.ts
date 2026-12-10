/** ADEV-798: storage for the Apple device tokens the apps register. */
import { prisma } from '@/lib/prisma'

export interface ApnsTokenInput {
  token: string
  environment: 'production' | 'sandbox'
  platform: 'ios' | 'macos'
  bundleId?: string
}

/** Upsert on (user, token), reactivating a token that was deactivated. */
export async function registerApnsToken(userId: string, input: ApnsTokenInput) {
  const token = input.token.toLowerCase()
  const fields = { environment: input.environment, platform: input.platform, bundleId: input.bundleId }
  return prisma.apnsDeviceToken.upsert({
    where: { userId_token: { userId, token } },
    update: { ...fields, isActive: true },
    create: { userId, token, ...fields },
  })
}

/** Scoped to the caller, so one user cannot silence another's device. */
export async function deactivateApnsToken(userId: string, token: string) {
  return prisma.apnsDeviceToken.updateMany({
    where: { userId, token: token.toLowerCase() },
    data: { isActive: false },
  })
}
