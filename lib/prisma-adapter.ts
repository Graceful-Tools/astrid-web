/**
 * The Postgres connections every Prisma client uses (AWTD-1408), so the app
 * (lib/prisma.ts, lib/prisma8.ts) and repo scripts (scripts/lib/script-prisma.ts)
 * pool the same way.
 *
 * Sized as Prisma 6's engine sized itself, so the upgrade does not change how
 * many connections an instance opens: `max` is 2 × CPUs + 1 (node-postgres
 * would default to 10), and waiting for a free connection gives up after 10 s,
 * Prisma 6's pool_timeout (node-postgres would wait forever). Measured on a
 * throwaway Postgres: 17 connections at peak under both.
 */
import { availableParallelism } from 'os'
import { Pool } from 'pg'
import { PrismaPg } from '@prisma/adapter-pg'
import { createLogger } from '@/lib/logger'

export const poolLog = createLogger('pg-pool')

export const POOL_MAX = availableParallelism() * 2 + 1
export const POOL_WAIT_MS = 10_000

const poolConfig = (connectionString: string | undefined) =>
  ({ connectionString, max: POOL_MAX, connectionTimeoutMillis: POOL_WAIT_MS })

/** An adapter with a pool of its own, closed by the client's `$disconnect()`. For scripts. */
export function createPgAdapter(connectionString: string | undefined): PrismaPg {
  return new PrismaPg(poolConfig(connectionString))
}

const globalForPool = globalThis as unknown as { appPgPool: Pool | undefined }

/**
 * The app's one pool, which Prisma 7 and Prisma 8 share while the app moves between them
 * (ADEV-1720): two pools would double the connections an instance can open.
 *
 * Neither client owns it, so `prisma.$disconnect()` leaves it open. `allowExitOnIdle` is what
 * lets a script or a test that only disconnected still exit.
 */
export function appPgPool(): Pool {
  if (!globalForPool.appPgPool) {
    const pool = new Pool({ ...poolConfig(process.env.DATABASE_URL), allowExitOnIdle: true })
    // Without a listener, a dropped idle connection would end the process. Prisma 7 adds one only
    // once it connects, and Prisma 8 may be the first to use the pool.
    // Message and code only: pg attaches the whole client, connection details included.
    pool.on('error', (err: Error & { code?: string }) =>
      poolLog.warn({ message: err.message, code: err.code }, 'Idle database connection dropped'))
    globalForPool.appPgPool = pool
  }
  return globalForPool.appPgPool
}
