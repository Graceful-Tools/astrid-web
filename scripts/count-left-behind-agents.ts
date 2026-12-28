#!/usr/bin/env npx tsx
/**
 * How many custom agents are still on a list their owner has left (ADEV-1374)?
 *
 *   npx tsx scripts/count-left-behind-agents.ts           # local database
 *   npx tsx scripts/count-left-behind-agents.ts --prod    # production
 *
 * READ-ONLY: it counts, prints totals and changes nothing. Since ADEV-1374 an agent leaves with its
 * owner, so these are the seats from before that. Removing them takes access away, which is a
 * person's decision: give them these numbers first.
 */
import { loadScriptEnv } from './lib/load-env'
import { applyDatabaseTarget } from './lib/database-target'

loadScriptEnv()

async function main(): Promise<void> {
  // Before anything imports lib/prisma, which binds its client to DATABASE_URL at module scope.
  const target = applyDatabaseTarget({ useProd: process.argv.includes('--prod') })
  const { installListPermissionsCore, assertListPermissionsCoreInstalled } = await import('../lib/core-rules/list-permissions-core')
  installListPermissionsCore()
  // Without the rule every owner reads as having no role, and every agent as left behind.
  assertListPermissionsCoreInstalled()
  const { findLeftBehindAgents } = await import('../lib/custom-agents/agent-list-seats')
  const { prisma } = await import('../lib/prisma')
  try {
    const found = await findLeftBehindAgents()
    const distinct = (values: string[]) => new Set(values).size
    console.log(`Database: ${target.label}`)
    console.log(`List seats held by an agent whose owner is off the list: ${found.length}`)
    console.log(`  agents: ${distinct(found.map(row => row.agentId))}, lists: ${distinct(found.map(row => row.listId))}`)
    console.log(`  of those seats, owner's account deleted: ${found.filter(row => !row.ownerExists).length}`)
    console.log(`  open tasks those agents hold there: ${found.reduce((sum, row) => sum + row.openTasks, 0)}`)
  } finally {
    await prisma.$disconnect()
  }
}

main().then(
  () => process.exit(0),
  error => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  },
)
