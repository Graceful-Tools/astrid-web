#!/usr/bin/env tsx

import { withScriptPrisma, type ScriptDatabase } from './lib/script-prisma'
import { loadScriptEnv } from './lib/load-env'

loadScriptEnv()

/** Takes the models so the counting and the clearing, which runs in a transaction, ask the same thing. */
function expired(models: ScriptDatabase['models'], now: Date) {
  return {
    invitations: models.Invitation.where({ status: 'PENDING' }).where(row => row.expiresAt.lt(now)),
    tokens: models.User
      .where(row => row.emailTokenExpiresAt.lt(now))
      .where(row => row.emailVerificationToken.isNotNull()),
  }
}

async function main({ db, models }: ScriptDatabase) {
  const apply = process.argv.includes('--apply')
  const now = new Date()

  const found = expired(models, now)
  const [invitations, tokens] = await Promise.all([
    found.invitations.aggregate(rows => ({ count: rows.count() })),
    found.tokens.aggregate(rows => ({ count: rows.count() })),
  ])

  console.log(`Expired invitations: ${invitations.count}`)
  console.log(`Expired verification tokens: ${tokens.count}`)
  if (!apply) {
    console.log('Dry run only. Pass --apply to update these records.')
    return
  }

  const [expiredInvitations, clearedTokens] = await db.transaction(async tx => {
    const stale = expired(tx.orm.public, now)
    return [
      await stale.invitations.updateAndCount({ status: 'EXPIRED' }),
      await stale.tokens.updateAndCount({ emailVerificationToken: null, emailTokenExpiresAt: null }),
    ]
  })

  console.log(`Marked ${expiredInvitations} invitations expired.`)
  console.log(`Cleared ${clearedTokens} verification tokens.`)
}

withScriptPrisma(main)
  .catch(error => {
    console.error(error)
    process.exitCode = 1
  })
