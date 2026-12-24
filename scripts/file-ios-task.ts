/**
 * File a task on the iOS To-do board, by list ID (ADEV-1217: the board's name changes).
 *
 *   npx tsx scripts/file-ios-task.ts "<title>" "<description>" [-p 0-3] [--from <taskId> --agent <mailbox>] [--dry-run]
 *
 * `--from <taskId>` (uuid or identifier like AWTD-1686) makes it a HANDOFF — the command, not a
 * convention (AWTD-1686): `POST /api/v1/tasks/<taskId>/handoff` files the iOS half Ready, makes the
 * source wait on it, and remembers who held the source, so when the iOS half is done the source
 * wakes to Ready assigned back to the agent that handed it off. Use it whenever this side's task
 * cannot finish until iOS does its half. Without `--from` it files a standalone task (a finding
 * with no web task waiting on it).
 *
 * Written for the `/fixall` and `/fixstuff` loops running against astrid-web.
 * Those loops may only edit this repo, so any fix that needs a Swift change has
 * to be handed to the board whose loop can work it. Until now the docs said
 * "file the iOS companion" without naming a command, and the only iOS-creating
 * script was `create-ios-tasks.ts`, which takes a JSON file and writes through
 * Prisma with a PRODUCTION DATABASE_URL. That is a heavy, risky tool to reach
 * for when you want to file one follow-up.
 *
 * (`create-ios-tasks.ts` is gone, replaced by this script and the handoff command.)
 *
 * This one goes through the OAuth API instead — same path as
 * `move-task-to-list.ts`, and no direct production database access.
 *
 * It borrows that script's hard-won failure mode: resolve the list by NAME and
 * fail loudly if it is missing, rather than writing with an id that turns out
 * to be undefined. A create with `listIds: [undefined]` would land a task on no
 * board at all, which looks like success and is invisible until someone goes
 * looking for a companion that was never filed.
 *
 * It also refuses to file a duplicate title that is already open on the board,
 * because these loops re-run on a schedule and would otherwise file the same
 * companion every pass.
 */

export {}

import { loadScriptEnv } from './lib/load-env'
import { agentSignature } from './lib/agent-author'
import { FILE_IOS_TASK_USAGE, IOS_BOARD_ID, findIosBoard, parseFileIosTaskArgs } from './lib/file-ios-task-args'

loadScriptEnv()

const ASTRID_API_BASE = process.env.ASTRID_API_BASE || 'https://astrid.cc'

async function main() {
  const { title, description, priority, dryRun, from, help } = parseFileIosTaskArgs(process.argv.slice(2))

  if (help) {
    console.log(FILE_IOS_TASK_USAGE)
    return
  }
  if (!title) {
    console.error(FILE_IOS_TASK_USAGE)
    process.exit(1)
  }

  const clientId = process.env.ASTRID_OAUTH_CLIENT_ID
  const clientSecret = process.env.ASTRID_OAUTH_CLIENT_SECRET
  if (!clientId || !clientSecret) {
    console.error('❌ ASTRID_OAUTH_CLIENT_ID / ASTRID_OAUTH_CLIENT_SECRET missing from .env.local')
    process.exit(1)
  }

  const tokenResponse = await fetch(`${ASTRID_API_BASE}/api/v1/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret }),
  })
  if (!tokenResponse.ok) {
    console.error('❌ Failed to obtain access token:', await tokenResponse.text())
    process.exit(1)
  }
  const { access_token: token } = await tokenResponse.json()
  const auth = { 'X-OAuth-Token': token, 'Content-Type': 'application/json' }

  // Resolve by id (ADEV-1217: the board was renamed, so a name lookup failed every handoff).
  // A board the caller cannot see writes nothing — never "filed somewhere".
  const listsResponse = await fetch(`${ASTRID_API_BASE}/api/v1/lists`, { headers: auth })
  const target = findIosBoard(await listsResponse.json())

  if (!target) {
    console.error(`❌ The iOS board (${IOS_BOARD_ID}) is not visible to this account. Nothing written.`)
    process.exit(1)
  }
  const IOS_LIST_NAME = target.name ?? 'the iOS board'

  // Duplicate guard: these loops re-run on a schedule.
  const existingResponse = await fetch(
    `${ASTRID_API_BASE}/api/v1/tasks?listId=${target.id}&completed=false&limit=200`,
    { headers: auth },
  )
  if (existingResponse.ok) {
    const existingBody = await existingResponse.json()
    const existing = existingBody.tasks ?? existingBody.data ?? []
    const clash = (Array.isArray(existing) ? existing : []).find(
      (t: { title?: string }) => (t.title ?? '').trim().toLowerCase() === title.trim().toLowerCase(),
    )
    if (clash) {
      console.log(`⏭️  Already open on ${IOS_LIST_NAME}: "${title}"`)
      console.log(`   Task ID: ${clash.id} — nothing written.`)
      return
    }
  }

  if (dryRun) {
    console.log(`🔎 dry run — would ${from ? `hand off ${from} to` : 'file on'} "${IOS_LIST_NAME}" (${target.id}):`)
    console.log(`   title:    ${title}`)
    console.log(`   priority: ${priority}`)
    console.log(`   description: ${description ? `${description.slice(0, 80)}…` : '(none)'}`)
    return
  }

  if (from) {
    // The handoff command: half filed Ready, source waits on it and comes back to its holder.
    const handoff = await fetch(`${ASTRID_API_BASE}/api/v1/tasks/${encodeURIComponent(from)}/handoff`, {
      method: 'POST',
      headers: auth,
      // The move and the link are activity lines on the board: say who made them (AWTD-1311).
      body: JSON.stringify({ targetListId: target.id, title, description, priority, ...(await agentSignature(token)) }),
    })
    if (!handoff.ok) {
      console.error(`❌ Handoff refused: ${handoff.status}`, await handoff.text())
      process.exit(1)
    }
    const result = await handoff.json()
    console.log(`✅ Handed off to ${IOS_LIST_NAME}`)
    console.log(`   Half:     ${result.half?.id} ${result.half?.identifier ?? ''}`.trimEnd())
    console.log(`   Lists:    ${(result.half?.listIds ?? []).join(', ') || '(none — investigate)'}`)
    console.log(`   Source:   ${from} now ${result.source?.statusRole ?? '(unknown)'}; returns to its holder when the half is done`)
    return
  }

  const response = await fetch(`${ASTRID_API_BASE}/api/v1/tasks`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ title, description, priority, listIds: [target.id], statusRole: 'ready' }),
  })

  if (!response.ok) {
    console.error(`❌ Failed to create task: ${response.status}`, await response.text())
    process.exit(1)
  }

  const { task } = await response.json()
  console.log(`✅ Filed on ${IOS_LIST_NAME}`)
  console.log(`   Task ID:  ${task.id}`)
  console.log(`   Title:    ${task.title}`)
  // Read the memberships back: a task that landed on no board looks like
  // success from the POST alone.
  console.log(`   Lists:    ${(task.lists ?? []).map((l: { name?: string }) => l.name).join(', ') || '(none — investigate)'}`)
}

main().catch((error) => {
  console.error('❌ Error:', error instanceof Error ? error.message : error)
  process.exit(1)
})
