/**
 * The database half of `/api/internal/uitest-runs` (ADEV-390): mint or delete one UI-test run
 * against the app's own database, so the route holds no query of its own.
 */

import { prisma } from '@/lib/prisma'
import {
  UITEST_RUN_STALE_HOURS,
  deleteStaleUITestRuns,
  deleteUITestRun,
  mintUITestRun,
  type UITestRunFixtures,
} from '@/lib/uitest-run-accounts'

/** Reap abandoned runs, then create (or reset) `runId`'s accounts and fixtures. */
export async function mintRunInAppDatabase(runId: string): Promise<{ fixtures: UITestRunFixtures; reaped: string[] }> {
  const reaped = await deleteStaleUITestRuns(prisma, UITEST_RUN_STALE_HOURS)
  const fixtures = await mintUITestRun(prisma, runId)
  return { fixtures, reaped }
}

/** Remove `runId`'s accounts and everything they hold; returns how many accounts went. */
export function deleteRunInAppDatabase(runId: string): Promise<number> {
  return deleteUITestRun(prisma, runId)
}
