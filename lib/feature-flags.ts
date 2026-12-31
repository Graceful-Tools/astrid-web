import { createHash } from 'crypto'
import { prisma } from '@/lib/prisma'
import { isProjectModeAllowlisted } from '@/lib/project-mode-allowlist'

export const FEATURE_KEYS = ['google_tasks', 'project_mode', 'task_cost', 'goal_signals', 'public_lists', 'instant_updates', 'messages_own_computer', 'project_members'] as const
export type FeatureKey = typeof FEATURE_KEYS[number]

/**
 * Keys that are ON when no row exists (ADEV-884). Every other key is a grant, so a
 * missing row means off; public lists are a long-shipped feature that an admin
 * REMOVES, so a missing row (an unmigrated database, a cold test) must not turn
 * them off for everyone. Turning them off is an explicit row: OFF, or enabled=false.
 */
export const DEFAULT_ON_FEATURE_KEYS: readonly FeatureKey[] = ['public_lists']
export type RolloutMode = 'OFF' | 'ALL' | 'PERCENTAGE' | 'SELECTED_USERS'
export type Treatment = 'INCLUDE' | 'EXCLUDE'

export interface EvaluatedFeatureFlag {
  key: string
  enabled: boolean
  rolloutMode: RolloutMode
  rolloutPercentage: number
  targets: Array<{ userId: string; treatment: Treatment }>
}

export function stableRolloutBucket(featureKey: string, userId: string): number {
  const prefix = createHash('sha256').update(`${featureKey}:${userId}`).digest().readUInt32BE(0)
  return prefix % 100
}

export function evaluateFeatureFlag(flag: EvaluatedFeatureFlag | null, userId: string): boolean {
  if (!flag?.enabled) return false
  // OFF is an absolute rollout mode. Saved targets remain available for a
  // later Selected Users rollout, but cannot punch through Nobody.
  if (flag.rolloutMode === 'OFF') return false
  const target = flag.targets.find(item => item.userId === userId)
  if (target?.treatment === 'EXCLUDE') return false
  if (target?.treatment === 'INCLUDE') return true
  if (flag.rolloutMode === 'ALL') return true
  if (flag.rolloutMode === 'PERCENTAGE') {
    return stableRolloutBucket(flag.key, userId) < Math.max(0, Math.min(100, flag.rolloutPercentage))
  }
  return false
}

type CachedFlags = { expiresAt: number; flags: EvaluatedFeatureFlag[]; version: number }
let cache: CachedFlags | null = null
let inFlight: Promise<CachedFlags> | null = null
const SERVER_CACHE_TTL_MS = 30_000

async function loadFlags(): Promise<CachedFlags> {
  if (cache && cache.expiresAt > Date.now()) return cache
  if (inFlight) return inFlight
  inFlight = (async () => {
    const rows = await prisma.featureFlag.findMany({ include: { targets: true } })
    const next = {
      expiresAt: Date.now() + SERVER_CACHE_TTL_MS,
      // Global monotonic-ish configuration version: per-flag counters do not
      // compose once multiple flags exist, while updatedAt does.
      version: rows.reduce((maximum, row) => Math.max(maximum, row.updatedAt.getTime()), 1),
      flags: rows.map(row => ({
        key: row.key,
        enabled: row.enabled,
        rolloutMode: row.rolloutMode as RolloutMode,
        rolloutPercentage: row.rolloutPercentage,
        targets: row.targets.map(target => ({
          userId: target.userId,
          treatment: target.treatment as Treatment,
        })),
      })),
    }
    cache = next
    return next
  })().finally(() => { inFlight = null })
  return inFlight
}

export function invalidateFeatureFlagCache(): void {
  cache = null
}

function evaluateKey(flags: EvaluatedFeatureFlag[], key: FeatureKey, userId: string): boolean {
  const flag = flags.find(item => item.key === key) ?? null
  if (!flag && DEFAULT_ON_FEATURE_KEYS.includes(key)) return true
  return evaluateFeatureFlag(flag, userId)
}

export async function getEffectiveFeatures(userId: string): Promise<{
  version: number
  features: Record<FeatureKey, boolean>
}> {
  const loaded = await loadFlags()
  const features = Object.fromEntries(FEATURE_KEYS.map(key => [
    key,
    evaluateKey(loaded.flags, key, userId),
  ])) as Record<FeatureKey, boolean>
  if (!features.project_mode) features.project_mode = await projectModeAllowlisted(userId)
  return { version: loaded.version, features }
}

/**
 * The configured allowlist (AWTD-1660, lib/project-mode-allowlist.ts). Asked only
 * when no admin grant applies, and fails closed: a lookup that throws grants
 * nothing.
 */
async function projectModeAllowlisted(userId: string): Promise<boolean> {
  try {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true, emailVerified: true } })
    // Verified only: a passkey signup creates an unverified account for any address.
    return Boolean(user?.emailVerified) && isProjectModeAllowlisted(user?.email)
  } catch {
    return false
  }
}

export async function isFeatureEnabled(key: FeatureKey, userId: string): Promise<boolean> {
  return (await getEffectiveFeatures(userId)).features[key]
}

/**
 * Which of these users have the feature, from the cached flag rows alone: no
 * per-user query, so it is safe on a fan-out path (ADEV-1293). It does not apply
 * the Project Mode allowlist, so that key goes through isFeatureEnabled.
 */
export async function usersWithFeature(
  key: Exclude<FeatureKey, 'project_mode'>,
  userIds: string[],
): Promise<string[]> {
  const { flags } = await loadFlags()
  return userIds.filter(userId => evaluateKey(flags, key, userId))
}

/**
 * Are public lists on for this caller (ADEV-884)? Off hides the public browser and
 * feeds. It never takes a list from its owner or members: they keep their access.
 * Fails open: a flag lookup that throws leaves public lists as they were.
 */
export async function arePublicListsEnabled(userId: string): Promise<boolean> {
  try {
    return await isFeatureEnabled('public_lists', userId)
  } catch {
    return true
  }
}
