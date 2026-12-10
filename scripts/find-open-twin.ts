#!/usr/bin/env tsx
/**
 * Run before filing a found issue (ADEV-774): is there an open task about the same thing?
 *
 * Usage: npx tsx scripts/find-open-twin.ts "<words, paths, failing check>" --list <board-id>
 *
 * Exit 0 with `NO_TWIN` — file it. Exit 4 with `POSSIBLE_TWIN <identifier> — <title>` lines —
 * comment on that task instead of filing. Exit 1: could not tell.
 */

import { loadScriptEnv } from './lib/load-env'
import { findOpenTwins } from './lib/find-open-twin'
import { scriptClient } from './lib/script-client'

loadScriptEnv()

async function main() {
  const listIdx = process.argv.indexOf('--list')
  const listId = listIdx === -1 ? undefined : process.argv[listIdx + 1]
  const hint = process.argv.slice(2).filter((a, i, all) => !a.startsWith('--') && all[i - 1] !== '--list').join(' ')
  const clientId = process.env.ASTRID_OAUTH_CLIENT_ID
  const clientSecret = process.env.ASTRID_OAUTH_CLIENT_SECRET
  if (!hint || !listId || !clientId || !clientSecret) {
    console.error('Usage: find-open-twin.ts "<words>" --list <board-id> (needs ASTRID_OAUTH_CLIENT_ID/SECRET)')
    process.exit(1)
  }
  const client = scriptClient({ clientId, clientSecret })
  const { tasks } = await client.getBoardTasks({ listId, limit: 500 })
  // The lean board read omits descriptions; titles and paths in titles are what it matches.
  const twins = findOpenTwins(tasks as unknown as Parameters<typeof findOpenTwins>[0], hint)
  if (twins.length === 0) {
    console.log('NO_TWIN: nothing open and recent matches; file it')
    return
  }
  for (const t of twins) console.log(`POSSIBLE_TWIN ${t.identifier ?? t.id} — ${t.title}`)
  process.exit(4)
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
