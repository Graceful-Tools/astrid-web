#!/usr/bin/env npx tsx
/**
 * The daily credential check (ADEV-381). credential-expiry.yml runs it after probing the
 * credentials only the runner can test (the Claude token, the app key). It probes the rest
 * here, and files one task per problem credential for the board's owner. The decisions live
 * in scripts/lib/credential-expiry.ts.
 *
 * It prints names, dates and HTTP statuses, never a value.
 *
 * Inputs (environment):
 *   CLAUDE_CONFIGURED=true|false, CLAUDE_PROBE=ok|limited|refused|<other>, CLAUDE_CODE_OAUTH_TOKEN_ISSUED=YYYY-MM-DD
 *   APP_CONFIGURED=true|false, APP_PROBE=<steps.app.outcome>
 *   CODEX_AUTH_JSON, SOCKET_API_TOKEN (read, never printed)
 *   ASTRID_OAUTH_CLIENT_ID, ASTRID_OAUTH_CLIENT_SECRET (to file tasks)
 *
 * Usage: npx tsx scripts/check-agent-credentials.ts --list <boardId> --run-url <url> [--dry-run]
 */
import { loadScriptEnv } from './lib/load-env'
import { scriptApiOrigin, scriptClient } from './lib/script-client'
import { SOCKET_API } from './lib/socket-package-gate.mjs'
import {
  CREDENTIALS,
  type CredentialId,
  type ProbeResult,
  appProbe,
  claudeProbe,
  codexProbe,
  httpProbe,
  openTaskFor,
  taskFor,
  verdictFor,
} from './lib/credential-expiry'

loadScriptEnv()

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : undefined
}

async function socketProbe(token: string | undefined): Promise<ProbeResult> {
  if (!token?.trim()) return { state: 'unset' }
  try {
    const response = await fetch(`${SOCKET_API}/quota`, { headers: { authorization: `Bearer ${token}` } })
    return httpProbe(response.status)
  } catch {
    return httpProbe('network-error')
  }
}

async function main() {
  const listId = arg('--list')
  const runUrl = arg('--run-url') ?? '(run URL unknown)'
  const dryRun = process.argv.includes('--dry-run')
  if (!listId) throw new Error('Usage: check-agent-credentials.ts --list <boardId> --run-url <url> [--dry-run]')

  const env = process.env
  const probes: Record<CredentialId, ProbeResult> = {
    'claude-code-token': claudeProbe({
      configured: env.CLAUDE_CONFIGURED === 'true',
      outcome: env.CLAUDE_PROBE,
      issued: env.CLAUDE_CODE_OAUTH_TOKEN_ISSUED,
    }),
    'agent-coder-app': appProbe({ configured: env.APP_CONFIGURED === 'true', outcome: env.APP_PROBE }),
    'codex-auth': codexProbe(env.CODEX_AUTH_JSON),
    'socket-token': await socketProbe(env.SOCKET_API_TOKEN),
  }

  const now = new Date()
  const toFile: Array<{ id: CredentialId; verdict: Extract<ReturnType<typeof verdictFor>, { action: 'file' }> }> = []
  for (const [id, result] of Object.entries(probes) as Array<[CredentialId, ProbeResult]>) {
    const verdict = verdictFor(result, now)
    if (verdict.action === 'none') {
      console.log(`${id}: ${verdict.reason}`)
      if (result.state === 'unknown') console.log(`::warning title=${id} could not be checked::${verdict.reason}`)
      continue
    }
    console.log(`${id}: ${verdict.urgency}: ${verdict.detail}`)
    toFile.push({ id, verdict })
  }
  if (toFile.length === 0) {
    console.log('All configured credentials are good for more than a week.')
    return
  }
  if (dryRun) {
    for (const { id } of toFile) console.log(`would file: ${CREDENTIALS[id].title}`)
    return
  }

  const clientId = env.ASTRID_OAUTH_CLIENT_ID
  const clientSecret = env.ASTRID_OAUTH_CLIENT_SECRET
  if (!clientId || !clientSecret) throw new Error('ASTRID_OAUTH_CLIENT_ID / ASTRID_OAUTH_CLIENT_SECRET are not set; cannot file tasks')
  const client = scriptClient({ clientId, clientSecret })
  const { tasks } = await client.getBoardTasks({ listId, limit: 500 })
  const listsBody = (await client.getLists()) as { lists?: unknown[] } | unknown[]
  const lists = (Array.isArray(listsBody) ? listsBody : listsBody.lists ?? []) as Array<{ id: string; ownerId?: string }>
  const ownerId = lists.find(list => list.id === listId)?.ownerId
  if (!ownerId) throw new Error('Board owner not found; cannot assign the renewal task')
  const token = await client.accessToken()

  let failedToFile = false
  for (const { id, verdict } of toFile) {
    const open = openTaskFor(tasks, id)
    if (open) {
      console.log(`${id}: task already open (${open.identifier ?? open.title}); not filing another`)
      continue
    }
    const fields = taskFor(id, verdict, { now, runUrl })
    const created = await fetch(`${scriptApiOrigin()}/api/v1/tasks`, {
      method: 'POST',
      headers: { 'X-OAuth-Token': token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...fields, listIds: [listId], assigneeId: ownerId, statusRole: null }),
    })
    if (!created.ok) {
      console.error(`${id}: filing the task failed: HTTP ${created.status}`)
      failedToFile = true
      continue
    }
    const body = (await created.json()) as { task?: { identifier?: string } }
    console.log(`${id}: filed ${body.task?.identifier ?? 'a task'} for the board's owner`)
  }
  // A credential that needs renewing turns the run red too, so GitHub's own failure email
  // still reaches the owner if filing failed.
  process.exit(failedToFile || toFile.some(item => item.verdict.urgency === 'failed') ? 1 : 0)
}

main().catch(error => {
  console.error(`check-agent-credentials failed: ${error instanceof Error ? error.message : error}`)
  process.exit(1)
})
