#!/usr/bin/env tsx
/**
 * Who holds live connections open (ADEV-1426), as a markdown table for a task comment.
 *
 *   npm run live:connections [-- --days 7]
 *
 * Reads GET /api/admin/live-connections, so the OAuth client's owner must be an admin.
 */
import { loadScriptEnv } from './lib/load-env'
import { scriptClient } from './lib/script-client'
import type { ConnectionCensus } from '../lib/realtime/connection-census'

loadScriptEnv()

async function main() {
  const clientId = process.env.ASTRID_OAUTH_CLIENT_ID
  const clientSecret = process.env.ASTRID_OAUTH_CLIENT_SECRET
  if (!clientId || !clientSecret) throw new Error('ASTRID_OAUTH_CLIENT_ID and ASTRID_OAUTH_CLIENT_SECRET are required')
  const flag = process.argv.indexOf('--days')
  const days = flag === -1 ? '7' : process.argv[flag + 1] ?? '7'

  const client = scriptClient({ clientId, clientSecret })
  const response = await fetch(`${client.origin}/api/admin/live-connections?days=${encodeURIComponent(days)}`, {
    headers: { 'X-OAuth-Token': await client.accessToken() },
  })
  if (!response.ok) throw new Error(`HTTP ${response.status} from /api/admin/live-connections`)
  const census = (await response.json()) as ConnectionCensus
  if (!census.available) throw new Error('This deployment has no Redis, so connections are not counted')

  console.log(`Live connections, ${census.from} to ${census.to} (UTC)\n`)
  console.log('| Route | Client | Opened | Hours held | Share |\n|---|---|---|---|---|')
  for (const row of census.rows) {
    console.log(`| \`${row.route}\` | ${row.client} | ${row.opened} | ${(row.heldSeconds / 3600).toFixed(1)} | ${Math.round(row.share * 100)}% |`)
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
