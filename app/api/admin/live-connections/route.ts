/**
 * GET /api/admin/live-connections?days=7 — who holds live connections open (ADEV-1426).
 *
 * Admin only, by session or OAuth token. Connections and seconds held per route and client over
 * the last `days` UTC days (1 to 35, default 7). What is counted: lib/realtime/connection-census.ts.
 */
import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/api-auth-wrapper'
import { AdminAuthError, requireAdmin } from '@/lib/admin-auth'
import { CENSUS_MAX_DAYS, readConnectionCensus } from '@/lib/realtime/connection-census'

export const GET = withAuth({ scopes: ['tasks:read'], tag: 'admin.live-connections' }, async (req, auth) => {
  try {
    await requireAdmin(auth.userId)
  } catch (error) {
    if (error instanceof AdminAuthError) return NextResponse.json({ error: error.message }, { status: 403 })
    throw error
  }

  const asked = Math.trunc(Number(new URL(req.url).searchParams.get('days') ?? 7))
  const days = Number.isFinite(asked) ? Math.min(Math.max(asked, 1), CENSUS_MAX_DAYS) : 7
  return NextResponse.json(await readConnectionCensus(days))
})
