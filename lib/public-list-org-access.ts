import { prisma } from '@/lib/prisma'

/**
 * The installation ids a user can act on: their organizations (ADEV-886). Empty for a
 * personal user. Server-only: the pure clauses live in `public-list-org-scope.ts`, which
 * `list-permissions.ts` shares with client bundles.
 */
export async function getUserInstallationIds(userId: string | null | undefined): Promise<number[]> {
  if (!userId) return []
  const rows = await prisma.gitHubInstallationAccess.findMany({
    where: { userId },
    select: { installationId: true },
  })
  return rows.map(r => r.installationId).sort((a, b) => a - b)
}
