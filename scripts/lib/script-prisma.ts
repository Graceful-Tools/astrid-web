/**
 * The one place a repo script opens the database (AWTD-1393), on Prisma 8 (ADEV-1728).
 *
 *   await withScriptPrisma(async ({ models }) => {
 *     console.log(await models.User.where({ isAIAgent: true }).all())
 *   }, { url })
 *
 * It closes the connections when the work ends, also when it fails: a script that leaves one open
 * hangs instead of finishing. So do the work inside, and do not keep `db` for later.
 *
 * THE CALLER CHOOSES THE DATABASE. Operational scripts point at production, staging or a throwaway
 * cluster on purpose (scripts/lib/database-target.ts), so this never uses the app's own client and
 * never picks a URL of its own. Without `url` it uses DATABASE_URL as it is when this is called, so
 * load the env file first. With neither, it refuses.
 */
import { types as pgTypes, type Pool } from 'pg'
import { createPgPool } from '../../lib/prisma-adapter'
import { createPrisma8, type Prisma8Client } from '../../lib/prisma8'
import type { RawDb } from '../../lib/uitest-run-accounts'

export interface ScriptDatabase {
  /** The Prisma 8 client, for `db.transaction(…)`. */
  db: Prisma8Client
  /** Its models: `models.User.where({ email }).first()`. */
  models: Prisma8Client['orm']['public']
  /** SQL as text, for a statement no model covers. */
  raw: RawDb
}

export async function withScriptPrisma<T>(
  run: (database: ScriptDatabase) => Promise<T>,
  { url }: { /** Connection string. Undefined means DATABASE_URL. */ url?: string } = {},
): Promise<T> {
  const connectionString = url ?? process.env.DATABASE_URL
  // node-postgres would otherwise quietly try a database on this machine.
  if (!connectionString) throw new Error('No database to connect to: DATABASE_URL is not set')
  const pool = createPgPool(connectionString)
  try {
    const db = await createPrisma8(pool)
    return await run({ db, models: db.orm.public, raw: rawSql(pool) })
  } finally {
    await pool.end()
  }
}

const TIMESTAMP_WITHOUT_ZONE = 1114

/**
 * Our timestamp columns hold UTC and carry no zone, and node-postgres reads and writes those in the
 * zone of the machine. Prisma uses UTC, so this does too: a script must do the same on a laptop as on
 * a server.
 */
const utcTypes = {
  getTypeParser: ((oid: number, format?: 'text') =>
    oid === TIMESTAMP_WITHOUT_ZONE
      ? (value: string) => new Date(`${value.replace(' ', 'T')}Z`)
      : pgTypes.getTypeParser(oid, format)) as typeof pgTypes.getTypeParser,
}
const utcValue = (value: unknown) => (value instanceof Date ? value.toISOString() : value)

function rawSql(pool: Pool): RawDb {
  const send = (text: string, values: unknown[]) =>
    pool.query({ text, values: values.map(utcValue), types: utcTypes })
  return {
    $queryRawUnsafe: async <R>(text: string, ...values: unknown[]) => (await send(text, values)).rows as R,
    $executeRawUnsafe: async (text, ...values) => (await send(text, values)).rowCount ?? 0,
  }
}
