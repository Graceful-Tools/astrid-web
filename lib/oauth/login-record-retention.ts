/**
 * Nightly removal of login records that can no longer be used (ADEV-1424).
 *
 * Every OAuth login inserts an `OAuthToken` row, and scripts and agents make
 * about 4,000 a day, so the table grew without bound.
 *
 * ONE ROW HOLDS TWO CREDENTIALS: an access token that lasts an hour and, for an
 * app approved on the consent page, a refresh token that lasts 30 days. Judging
 * the row by its access token alone signs out every app unused for a week. So a
 * row goes only when nothing in it can be used again.
 *
 * Revoked rows need no longer grace: nothing detects refresh-token reuse, and
 * every lookup asks for `revokedAt: null`. Their one reader is the "Created" date
 * in lib/connections/list-connections.ts, which is why each person and app's
 * oldest refresh-token row is never deleted.
 *
 * COUNTS ONLY UNLESS `OAUTH_TOKEN_PRUNE=delete`. It has its own switch, so the
 * first run is sized even where HISTORY_RETENTION_PRUNE is already on.
 */

import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { createLogger } from '@/lib/logger'
import type { HistoryPruneMode } from '@/lib/history-retention'
import { pruneTable } from '@/lib/history-retention-service'

const log = createLogger('oauth.login-record-retention')

/** Days a token row is kept after the last credential in it stopped working. */
export const OAUTH_TOKEN_RETENTION_DAYS = 7
/** Days an authorization code is kept after it expired or was used. */
export const OAUTH_CODE_RETENTION_DAYS = 1

/**
 * Batches per table per night. 25,000 rows is six times the daily login rate, so
 * a backlog drains over several nights without crowding the cron's time limit.
 */
export const OAUTH_PRUNE_MAX_BATCHES = 5

/** The switch. Exactly `delete` deletes; anything else (unset included) counts only. */
export const OAUTH_TOKEN_PRUNE_ENV = 'OAUTH_TOKEN_PRUNE'

export interface LoginRecordPruneSummary {
  mode: HistoryPruneMode
  /** Rows deleted or, in dry-run, rows that WOULD be deleted. */
  deletedTokens: number
  /** Authorization codes and short-code sign-ins together. */
  deletedCodes: number
}

const daysBefore = (now: Date, days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000)

/**
 * SQL because "not the oldest row of its person and app" is not a Prisma filter.
 * The columns are zone-less UTC, so the cutoff is converted rather than left to
 * the session's time zone.
 */
function unusableTokens(cutoff: Date): Prisma.Sql {
  const before = Prisma.sql`(${cutoff.toISOString()}::timestamptz AT TIME ZONE 'UTC')`
  return Prisma.sql`
    FROM "OAuthToken" t
    WHERE t."expiresAt" < ${before}
      AND (t."refreshToken" IS NULL OR t."refreshExpiresAt" < ${before} OR t."revokedAt" < ${before})
      AND t."id" NOT IN (
        SELECT DISTINCT ON (g."userId", g."clientId") g."id"
        FROM "OAuthToken" g
        WHERE g."refreshToken" IS NOT NULL
        ORDER BY g."userId", g."clientId", g."createdAt", g."id"
      )`
}

/** Never throws: pruneTable logs a failure and reads it as zero. */
export async function cleanupExpiredTokens(
  { now = new Date(), env = process.env }: { now?: Date; env?: Record<string, string | undefined> } = {},
): Promise<LoginRecordPruneSummary> {
  const mode: HistoryPruneMode = env[OAUTH_TOKEN_PRUNE_ENV] === 'delete' ? 'delete' : 'dry-run'
  const tokens = unusableTokens(daysBefore(now, OAUTH_TOKEN_RETENTION_DAYS))
  const codeCutoff = daysBefore(now, OAUTH_CODE_RETENTION_DAYS)
  const codes: Prisma.OAuthAuthorizationCodeWhereInput = {
    OR: [{ expiresAt: { lt: codeCutoff } }, { usedAt: { lt: codeCutoff } }],
  }

  const deletedTokens = await pruneTable(
    'OAuthToken',
    {
      count: async () => {
        const [row] = await prisma.$queryRaw<Array<{ count: number }>>`SELECT COUNT(*)::int AS count ${tokens}`
        return row.count
      },
      findIds: take => prisma.$queryRaw<Array<{ id: string }>>`SELECT t."id" ${tokens} LIMIT ${take}`,
      deleteIds: ids => prisma.oAuthToken.deleteMany({ where: { id: { in: ids } } }),
    },
    mode,
    OAUTH_PRUNE_MAX_BATCHES,
  )
  const deletedCodes = await pruneTable(
    'OAuthAuthorizationCode',
    {
      count: () => prisma.oAuthAuthorizationCode.count({ where: codes }),
      findIds: take => prisma.oAuthAuthorizationCode.findMany({ where: codes, select: { id: true }, take }),
      deleteIds: ids => prisma.oAuthAuthorizationCode.deleteMany({ where: { id: { in: ids } } }),
    },
    mode,
    OAUTH_PRUNE_MAX_BATCHES,
  )

  // Short-code sign-ins (ADEV-1618). A code outlives its use by minutes, so its
  // expiry alone decides.
  const deviceCodes: Prisma.OAuthDeviceCodeWhereInput = { expiresAt: { lt: codeCutoff } }
  const deletedDeviceCodes = await pruneTable(
    'OAuthDeviceCode',
    {
      count: () => prisma.oAuthDeviceCode.count({ where: deviceCodes }),
      findIds: take => prisma.oAuthDeviceCode.findMany({ where: deviceCodes, select: { id: true }, take }),
      deleteIds: ids => prisma.oAuthDeviceCode.deleteMany({ where: { id: { in: ids } } }),
    },
    mode,
    OAUTH_PRUNE_MAX_BATCHES,
  )

  const summary: LoginRecordPruneSummary = { mode, deletedTokens, deletedCodes: deletedCodes + deletedDeviceCodes }
  log.info(
    summary,
    mode === 'dry-run'
      ? 'Login record retention DRY RUN — counted, deleted nothing (set OAUTH_TOKEN_PRUNE=delete to prune)'
      : 'Login record retention pruned',
  )
  return summary
}
