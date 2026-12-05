/**
 * /api/internal/uitest-runs — the UI-test suites' narrow login (ADEV-390).
 *
 * The iOS and Mac UI suites run against production with a throwaway account per run
 * (`uitest+<runId>@…`, AWTD-1328). Minting one used to need the production database URL and
 * NEXTAUTH_SECRET on the machine running the tests, so the unattended second Mac could not be
 * dev-only (docs/AGENT_FLEET.md, "Secrets by machine role"). This route does the mint on the
 * server instead, and the machine holds one secret that can do exactly two things:
 *
 *   POST   { runId }   create (or reset) that run's two accounts and fixtures; returns
 *                      { cookie, expires, fixtures }, the same JSON `uitest-account.ts --run` prints
 *   DELETE ?runId=…    remove that run's accounts and everything they hold
 *
 * Both act only on `uitest+<runId>` accounts: the run id is validated and the delete refuses any
 * other email (`assertUITestAccount`). Fails closed: with no UITEST_MINT_SECRET configured nobody
 * gets in. Header only, compared in constant time.
 */

import { type NextRequest, NextResponse } from 'next/server'
import { timingSafeEqual } from 'crypto'
import { prisma } from '@/lib/prisma'
import { createLogger } from '@/lib/logger'
import { isValidUITestRunId } from '@/lib/uitest-fixtures'
import {
  UITEST_RUN_STALE_HOURS,
  deleteStaleUITestRuns,
  deleteUITestRun,
  mintUITestRun,
} from '@/lib/uitest-run-accounts'
import { mintUITestSessionCookie } from '@/lib/uitest-session-cookie'

const log = createLogger('internal.uitest-runs')

export const maxDuration = 60

function authorized(request: NextRequest): boolean {
  const secret = process.env.UITEST_MINT_SECRET
  if (!secret) return false
  const given = Buffer.from(request.headers.get('authorization') ?? '')
  const expected = Buffer.from(`Bearer ${secret}`)
  return given.length === expected.length && timingSafeEqual(given, expected)
}

const unauthorized = () => NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
const badRunId = () => NextResponse.json({ error: 'Invalid runId' }, { status: 400 })

export async function POST(request: NextRequest) {
  if (!authorized(request)) return unauthorized()
  const body = await request.json().catch(() => null) as { runId?: unknown } | null
  const runId = typeof body?.runId === 'string' ? body.runId : null
  if (!isValidUITestRunId(runId)) return badRunId()

  const nextAuthSecret = process.env.NEXTAUTH_SECRET
  if (!nextAuthSecret) return NextResponse.json({ error: 'Server cannot mint sessions' }, { status: 503 })

  const reaped = await deleteStaleUITestRuns(prisma, UITEST_RUN_STALE_HOURS)
  const fixtures = await mintUITestRun(prisma, runId)
  const { cookie, exp } = await mintUITestSessionCookie(
    { id: fixtures.user.id, email: fixtures.user.email, name: `UI Test ${runId}` }, nextAuthSecret)
  log.info({ runId, reaped: reaped.length }, 'Minted UI-test run')
  return NextResponse.json({ cookie, expires: new Date(exp * 1000).toISOString(), fixtures, reaped })
}

export async function DELETE(request: NextRequest) {
  if (!authorized(request)) return unauthorized()
  const runId = request.nextUrl.searchParams.get('runId')
  if (!isValidUITestRunId(runId)) return badRunId()
  const removed = await deleteUITestRun(prisma, runId)
  log.info({ runId, removed }, 'Deleted UI-test run')
  return NextResponse.json({ removed })
}
