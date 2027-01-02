/**
 * The Prisma 8 client, beside the Prisma 7 one in lib/prisma.ts (ADEV-1720).
 *
 * Reads move here one at a time. Both clients use one connection pool (lib/prisma-adapter.ts), and
 * Prisma 7 still owns the schema and every migration. The contract is generated from
 * prisma/schema.prisma by scripts/emit-prisma8-contract.mts, which `npm run db:generate` runs.
 *
 * Built on first use, not on import: the contract is large, and a route that never asks Prisma 8
 * for anything should not pay to load it. That also keeps a build without a DATABASE_URL working,
 * as the stand-in client in lib/prisma.ts does: nothing fails until something queries.
 */
import { appPgPool } from '@/lib/prisma-adapter'

async function createClient() {
  if (!process.env.DATABASE_URL) {
    throw new Error('Database not available - DATABASE_URL not configured')
  }
  // Prisma 8 checks its input with arktype, which by default writes and compiles a function for
  // every check as it loads. That was about a third of the delay on a fresh server's first request,
  // so Jon chose to turn it off. It must be set before anything loads arktype, and an upgrade can
  // undo it silently: tests/lib/prisma8-adev-1720.test.ts checks that it still takes effect.
  const { configure } = await import('arktype/config')
  configure({ jitless: true })
  const [{ default: postgres }, { contractFromJson }, { default: contractJson }] = await Promise.all([
    import('@prisma/orm-postgres/runtime'),
    import('@prisma/orm-postgres/static'),
    import('@/generated/prisma8/contract.json'),
  ])
  type Contract = import('@/generated/prisma8/contract').Contract
  return postgres({
    contract: contractFromJson<Contract>(contractJson),
    pg: appPgPool(),
    // The signature is a row Prisma 8 writes to the database to say which contract it matches.
    // Prisma 7 owns this database and never writes one, so the check can only cost a query and a
    // warning on every start. Turn it on when Prisma 8 takes over the migrations.
    verifyContractSignature: false,
  })
}

export type Prisma8Client = Awaited<ReturnType<typeof createClient>>

const globalForPrisma8 = globalThis as unknown as { prisma8: Promise<Prisma8Client> | undefined }

/** One client per process. A failed start is forgotten, so the next caller tries again. */
export function getPrisma8(): Promise<Prisma8Client> {
  globalForPrisma8.prisma8 ??= createClient().catch(error => {
    globalForPrisma8.prisma8 = undefined
    throw error
  })
  return globalForPrisma8.prisma8
}
