/**
 * May this person use project membership (ADEV-1581, docs/specs/PROJECT_MEMBERSHIP.md)? The single
 * place that answers it.
 *
 * Project Mode first (lib/project-mode.ts: the deployment, then the person), then the
 * `project_members` runtime flag, which starts off: a missing row means off. The flag gates seeing
 * and changing who is in a project. It never takes access away: somebody already in a project keeps
 * its lists while it is off (row B9).
 */
import { NextResponse } from 'next/server'
import { isFeatureEnabled } from '@/lib/feature-flags'
import { canUseProjectMode, projectModeGate } from '@/lib/project-mode'
import { PROJECT_MEMBERS_FEATURE_KEY } from '@/lib/project-members-shared'

export { PROJECT_MEMBERS_FEATURE_KEY }

export async function canUseProjectMembers(userId: string): Promise<boolean> {
  return (await canUseProjectMode(userId)) && isFeatureEnabled(PROJECT_MEMBERS_FEATURE_KEY, userId)
}

/** Guard for the project-member routes: a Response to return at once, or null to continue. */
export async function projectMembersGate(userId: string): Promise<NextResponse | null> {
  const gated = await projectModeGate(userId)
  if (gated) return gated
  if (await isFeatureEnabled(PROJECT_MEMBERS_FEATURE_KEY, userId)) return null
  return NextResponse.json(
    {
      error: 'Project members are not enabled for this account',
      reason: 'not_granted',
      featureKey: PROJECT_MEMBERS_FEATURE_KEY,
    },
    { status: 403 },
  )
}
