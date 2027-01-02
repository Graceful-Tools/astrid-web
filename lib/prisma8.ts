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
import type { Pool } from 'pg'
import { createCuid } from '@/lib/cuid'
import { appPgPool } from '@/lib/prisma-adapter'

/** How long a transaction may run, as in lib/prisma.ts. lib/prisma8-transaction.ts adds the wait. */
export const TRANSACTION_TIMEOUT_MS = 10_000

const CUID_GENERATOR = 'cuid'

/**
 * Prisma 8 has no generator for the ids Prisma 7 writes, and reads `@default(cuid())` as its own
 * `cuid2`. It refuses a second generator of that name, so ours has its own and the contract is
 * pointed at it (ADEV-1722).
 */
const cuidExtension = {
  kind: 'extension' as const,
  id: 'astrid-cuid',
  version: '1.0.0',
  familyId: 'sql' as const,
  targetId: 'postgres' as const,
  codecs: () => [],
  mutationDefaultGenerators: () => [{ id: CUID_GENERATOR, generate: createCuid, stability: 'field' as const }],
  create: () => ({ familyId: 'sql' as const, targetId: 'postgres' as const }),
}

type ContractJson = typeof import('@/generated/prisma8/contract.json')

function withTodaysIds(contract: ContractJson) {
  const { execution } = contract
  const defaults = execution.mutations.defaults.map(entry =>
    entry.onCreate.id === 'cuid2' ? { ...entry, onCreate: { ...entry.onCreate, id: CUID_GENERATOR } } : entry)
  return { ...contract, execution: { ...execution, mutations: { ...execution.mutations, defaults } } }
}

/** A client on a pool the caller owns and ends. The app wants `getPrisma8()`; scripts come here. */
export async function createPrisma8(pool: Pool) {
  // Prisma 8 checks its input with arktype, which by default writes and compiles a function for
  // every check as it loads. That was about a third of the delay on a fresh server's first request,
  // so Jon chose to turn it off. It must be set before anything loads arktype, and an upgrade can
  // undo it silently: tests/lib/prisma8-adev-1720.test.ts checks that it still takes effect.
  const { configure } = await import('arktype/config')
  configure({ jitless: true })
  const [{ default: postgres }, { contractFromJson }, { default: contractJson }] = await Promise.all([
    import('@prisma/orm-postgres/runtime'),
    import('@prisma/orm-postgres/static'),
    // Playwright leaves this import to Node, which refuses JSON that does not say it is JSON.
    import('@/generated/prisma8/contract.json', { with: { type: 'json' } }),
  ])
  type Contract = import('@/generated/prisma8/contract').Contract
  return postgres({
    contract: contractFromJson<Contract>(withTodaysIds(contractJson)),
    extensions: [cuidExtension],
    transactionOptions: { timeout: TRANSACTION_TIMEOUT_MS },
    pg: pool,
    // The signature is a row Prisma 8 writes to the database to say which contract it matches.
    // Prisma 7 owns this database and never writes one, so the check can only cost a query and a
    // warning on every start. Turn it on when Prisma 8 takes over the migrations.
    verifyContractSignature: false,
  })
}

export type Prisma8Client = Awaited<ReturnType<typeof createPrisma8>>

async function createAppClient(): Promise<Prisma8Client> {
  if (!process.env.DATABASE_URL) {
    throw new Error('Database not available - DATABASE_URL not configured')
  }
  return createPrisma8(appPgPool())
}

const globalForPrisma8 = globalThis as unknown as { prisma8: Promise<Prisma8Client> | undefined }

/** One client per process. A failed start is forgotten, so the next caller tries again. */
export function getPrisma8(): Promise<Prisma8Client> {
  globalForPrisma8.prisma8 ??= createAppClient().catch(error => {
    globalForPrisma8.prisma8 = undefined
    throw error
  })
  return globalForPrisma8.prisma8
}
