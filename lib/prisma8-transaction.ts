/**
 * A Prisma 8 transaction with the limits Prisma 7's has (ADEV-1722): 5 seconds to start, then 10 to
 * finish. lib/prisma8.ts sets the second. Prisma 8 has no setting for the first, and without one a
 * busy pool would hold a request for the pool's own 10 seconds.
 *
 * Every query inside must go through `tx`. One made on the client itself runs on another connection,
 * outside the transaction, and does not roll back with it. A Prisma 7 query is never part of it, so
 * a transaction and every helper that takes its `tx` move in one pull request.
 *
 * For a row lock, end the read with `.forUpdate()`, which is today's `SELECT … FOR UPDATE`. It cannot
 * be combined with `.include()`: lock the row first, then read its relations.
 */
import { getPrisma8, type Prisma8Client } from '@/lib/prisma8'

/** How long a transaction may wait to start, as `maxWait` in lib/prisma.ts. */
export const TRANSACTION_WAIT_MS = 5_000

/** What a transaction's callback gets. Take this type in a helper that runs inside one. */
export type Prisma8Transaction = Parameters<Parameters<Prisma8Client['transaction']>[0]>[0]

export class TransactionWaitError extends Error {
  constructor() {
    super(`The transaction could not start within ${TRANSACTION_WAIT_MS} ms`)
    this.name = 'TransactionWaitError'
  }
}

/** `timeout` is for a transaction that may need longer than the usual 10 seconds to finish. */
export async function prisma8Transaction<R>(
  run: (tx: Prisma8Transaction) => Promise<R>,
  options?: { timeout: number },
): Promise<R> {
  const db = await getPrisma8()
  return new Promise<R>((resolve, reject) => {
    let gaveUp = false
    const waiting = setTimeout(() => {
      gaveUp = true
      reject(new TransactionWaitError())
    }, TRANSACTION_WAIT_MS)
    db.transaction(async tx => {
      // The caller has been told it failed, so a connection that comes free now must write nothing.
      if (gaveUp) throw new TransactionWaitError()
      clearTimeout(waiting)
      return run(tx)
    }, options).then(resolve, reject).finally(() => clearTimeout(waiting))
  })
}
