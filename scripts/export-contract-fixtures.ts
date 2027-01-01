#!/usr/bin/env tsx
/**
 * Derive the cross-platform contract fixtures from this repo's canonical sources (AWTD-1031).
 *
 * The JSON under contracts/fixtures/ is what astrid-core's Rust tests compile in, and it is
 * generated — never hand-edited. A rule that is retyped is a rule that drifts, which is the exact
 * failure this whole mechanism exists to prevent.
 *
 * Usage:  npm run export:contract-fixtures          # write the fixtures
 *         npm run check:contract-fixtures           # exit 1 if any is stale (predeploy runs this)
 *
 * This used to live in the consumer, as astrid-core `contracts/export-from-web.mjs` (and before
 * that in astrid-windows). Owning it here means a change to a shared rule fails `--check` in the
 * PR that made it, rather than as a red build in another repo afterwards. The output format did
 * not change in the move; astrid-core reads these files by name and key.
 *
 * Two kinds of export. Some contracts are TABLES, read out of the source here. The rest are
 * ARITHMETIC, and the only honest way to lock those is to RUN the canonical implementation and
 * record what it returns — that is what scripts/contract-fixtures/drivers/*.mjs do, each in its
 * own `node` process (see drivers/alias-loader.mjs for the `@/` alias and the three stubs).
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

const webRoot = join(__dirname, '..')
const driversDir = join(__dirname, 'contract-fixtures', 'drivers')
const fixturesDir = join(webRoot, 'contracts', 'fixtures')
const check = process.argv.includes('--check')

// The drivers import .ts straight from the checkout, with Node's own type stripping, and resolve
// `@/` through a synchronous `registerHooks` hook. Node 20 has neither; without this the failure
// is a resolve error from inside a driver that names nothing useful.
if (typeof registerHooks !== 'function') {
  console.error(`export-contract-fixtures needs Node >= 22.18 (running ${process.version})`)
  process.exit(2)
}

// LF-normalised, here and in `--check` below: a Windows checkout with core.autocrlf has CRLF
// files, so the sources parsed differently and every committed fixture read as out of date
// although git stores them byte-identical (ADEV-816, task ff990d64).
const lf = (text: string) => text.replace(/\r\n/g, '\n')
const read = (rel: string) => lf(readFileSync(join(webRoot, rel), 'utf8'))

// Display keys in the KEYBOARD_SHORTCUTS table vs the KeyboardEvent.key names the switch matches.
const EVENT_KEY: Record<string, string> = { '←': 'ArrowLeft', '→': 'ArrowRight', '↑': 'ArrowUp', '↓': 'ArrowDown' }

function exportShortcuts() {
  const src = read('hooks/useKeyboardShortcuts.ts')

  const tableMatch = src.match(/export const KEYBOARD_SHORTCUTS = \[([\s\S]*?)\n\] as const/)
  if (!tableMatch) throw new Error('KEYBOARD_SHORTCUTS table not found in useKeyboardShortcuts.ts')

  const rows: { key: string; description: string; action: string; param: number | null }[] = []
  const rowRe = /\{\s*key:\s*"([^"]+)",\s*description:\s*"([^"]*)",\s*action:\s*"([^"]+)"(?:,\s*param:\s*(\d+))?\s*\}/g
  for (const m of tableMatch[1].matchAll(rowRe)) {
    rows.push({ key: m[1], description: m[2], action: m[3], param: m[4] === undefined ? null : Number(m[4]) })
  }
  if (rows.length === 0) throw new Error('KEYBOARD_SHORTCUTS parsed to zero rows — the table shape changed')

  // The selection guard is not in the table; it is `if (selectedTask)` in the switch body. Walk the
  // switch so the guard is READ rather than assumed — it is half of the contract.
  // Bounded by markers rather than a shape-sensitive regex: indentation and line endings differ
  // between checkouts, and a brittle match here would fail as "contract missing" rather than
  // "parser stale", which is the worse of the two errors to be handed.
  const switchStart = src.indexOf('switch (key) {')
  const switchEnd = src.indexOf('}, [handlers', switchStart)
  if (switchStart === -1 || switchEnd === -1) {
    throw new Error('shortcut switch not found in useKeyboardShortcuts.ts - parser needs updating')
  }
  const switchBody = src.slice(switchStart, switchEnd)

  const guards = new Map<string, boolean>()
  // Consecutive `case 'a':` labels share the body that follows, up to `break`.
  const caseRe = /((?:\s*case '[^']+':)+)([\s\S]*?)break/g
  for (const m of switchBody.matchAll(caseRe)) {
    const keys = [...m[1].matchAll(/case '([^']+)':/g)].map((c) => c[1])
    const requiresSelection = /if \(selectedTask\)/.test(m[2])
    for (const k of keys) guards.set(k, requiresSelection)
  }

  const shortcuts = rows.map((row) => {
    const eventKey = EVENT_KEY[row.key] ?? row.key
    if (!guards.has(eventKey)) {
      throw new Error(`key '${row.key}' (event '${eventKey}') is in the table but has no switch case`)
    }
    return {
      key: row.key,
      eventKey,
      description: row.description,
      // Matches the `onSetPriority(0)` convention the Mac table already uses for traceability.
      webAction: row.param === null ? row.action : `${row.action}(${row.param})`,
      requiresSelection: guards.get(eventKey),
    }
  })

  return { shortcuts }
}

// TZ is pinned for every driver, not just the repeating one. The custom repeat path uses local
// date methods (astrid-core docs/CONTRACTS.md D4), and a fixture generated in another zone would
// silently encode whoever ran it. Pinning it here means a new driver cannot forget.
function runDriver(file: string, label: string): Record<string, unknown> {
  const run = spawnSync(process.execPath, [join(driversDir, file), webRoot], {
    env: { ...process.env, TZ: 'UTC' },
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  })
  if (run.status !== 0) {
    throw new Error(`${label} driver failed (exit ${run.status}):\n${run.stderr}`)
  }
  return JSON.parse(run.stdout)
}

// Task identifiers (`AWTD-1007`) are the one contract whose canonical form is a hand-authored CASE
// SET rather than an implementation to run: the server is the only minter, so there is no
// client-side arithmetic to execute — only parsing, autolinking and showing, which every client has
// to agree on. docs/specs/TASK_IDENTIFIERS.md says to change the cases here first; copying them
// through rather than by hand is what makes `--check` fail the moment one is edited.
function exportTaskIdentifiers() {
  const { $comment, ...rest } = JSON.parse(read('tests/fixtures/task-identifiers.json'))
  return { $source: $comment, ...rest }
}

// Order is the order they are written and reported in; the names are what astrid-core reads.
const EXPORTS: Record<string, () => Record<string, unknown>> = {
  'shortcuts.json': exportShortcuts,
  // Repeating rollover is arithmetic, not a table: run, not read.
  'repeating.json': () => runDriver('repeating.mjs', 'repeating'),
  // Permission rules branch and have precedence between them. See the driver for which branches
  // are deliberately left out — the ones no client's data can reach.
  // Which column a card is in, and what a move writes — the column id is a role rather than a list
  // id, which web itself got wrong twice.
  'board.json': () => runDriver('board.mjs', 'board'),
  // Writing a board's columns — which role a new one mints, which names are refused, that a rename
  // keeps the role — drifts the same way reading them does (task e5214fba).
  'statuses.json': () => runDriver('statuses.mjs', 'statuses'),
  // "What happens to my edit when I click elsewhere" (docs/PRODUCT_CONTRACT.md §6): four
  // transitions and their interactions, run through scripted sequences.
  'editing.json': () => runDriver('editing.mjs', 'editing'),
  // The quick-add box's natural language, in twelve languages, under a pinned clock, with the
  // keyword tables beside the answers so a client reads the same words.
  'smart.json': () => runDriver('smart.mjs', 'smart'),
  'task-identifiers.json': exportTaskIdentifiers,
  // The three rules the core had ported with no fixture behind them (Phase 0). Each driver runs
  // web's own functions and routes the cases the clients deliberately disagree on — the follow-iOS
  // rule — to a `disputed` array naming the astrid-core docs/CONTRACTS.md entry (drivers/disputed.mjs).
  'manual-order.json': () => runDriver('manual-order.mjs', 'manual-order'),
  'filters.json': () => runDriver('filters.mjs', 'filters'),
  'reminders.json': () => runDriver('reminders.mjs', 'reminders'),
  // The view every client opens on: whose tasks are in My Tasks, and how its saved priority and
  // assignee preferences narrow it (AWTD-1262; D25 is the disagreement).
  'my-tasks.json': () => runDriver('my-tasks.mjs', 'my-tasks'),
  // How a description, comment or chat message reads: web's renderer run in a jsdom window (the
  // browser path, through DOMPurify) and its HTML read back into the core's blocks (AWTD-1064).
  'markdown.json': () => runDriver('markdown.mjs', 'markdown'),
  // Which empathy-state frame an empty board column shows: the daily per-list rotation and the
  // column-to-state map (ADEV-142). iOS ADEV-127 and any web client must pick the same frame.
  'empathy-art.json': () => runDriver('empathy-art.mjs', 'empathy-art'),
  // The mark at a task's leading edge and what a tap on it does, over every assignee × reader ×
  // completion (ADEV-147: completed is always the checked checkbox). astrid-core's
  // LeadingControl::for_row and TaskRow::build answer the same table.
  'leading-control.json': () => runDriver('leading-control.mjs', 'leading-control'),
  // What /api/v1 actually sends for a task and a list, per surface — fixed rows run through the
  // routes' own shapers, so the core's model decodes the real wire rather than a description of
  // it (AWTD-1263; the drift class of D52–D55).
  'wire-shapes.json': () => runDriver('wire-shapes.mjs', 'wire-shapes'),
  // POST /api/v1/sync/existence: the batch "which cached ids are gone" request and answer, run
  // through the route's own parser and shaper (AWTD-1515).
  'sync-existence.json': () => runDriver('sync-existence.mjs', 'sync-existence'),
  // Decision cards and trade-off grids in comments: web's recognisers over the canonical example in
  // docs/DECISIONS.md and the edge cases, so iOS/Mac read the same text the same way (AWTD-1531).
  'decisions.json': () => runDriver('decisions.mjs', 'decisions'),
  // Editing a decision's trade-off grid: the lossless parse ↔ serialise, a decision started from a
  // project's goals, and the chosen-option record (ADEV-180). Clients edit the same markdown.
  'decision-grid.json': () => runDriver('decision-grid.mjs', 'decision-grid'),
  // The agent protocol clients rely on: queue/inbox and held work, settings modes, claim outcomes,
  // and the canonical mailbox/harness registry (AWTD-1566).
  'agent-queue.json': () => runDriver('agent-queue.mjs', 'agent-queue'),
  'agent-modes.json': () => runDriver('agent-modes.mjs', 'agent-modes'),
  'fixall-claim.json': () => runDriver('fixall-claim.mjs', 'fixall-claim'),
  'agent-registry.json': () => runDriver('agent-registry.mjs', 'agent-registry'),
}

/**
 * CORE-OWNED contracts: generated in astrid-core from its own rules (`cargo xtask
 * gen-core-contracts`), not exported from here. Web vendors them with the wasm build
 * (scripts/build-astrid-rules.sh → packages/astrid-rules/fixtures/) and replays them against its
 * TypeScript mirror in a parity test. They must never appear in contracts/fixtures/, where
 * astrid-core would read a web-generated copy as the source of truth.
 *
 *   waiting.json — the Waiting lane (lib/waiting-rules.ts; tests/lib/core-rules-waiting-parity.test.ts)
 *   sidebar-projects.json — the sidebar's Projects section, D70 (lib/sidebar-projects.ts;
 *     tests/lib/sidebar-projects-contract-adev-14.test.ts). Copied from core 886817e7, ahead of
 *     REVISION, without moving the pin (ADEV-14); the next re-vendor brings it in with the rest.
 *   permissions.json — list permissions, astrid-core `listAccess` (ADEV-304, step B: web has no
 *     TypeScript rule left to run; tests/lib/core-rules-permissions-parity.test.ts replays it
 *     through lib/list-permissions.ts with the core installed).
 *   search.json — the search box's grammar, astrid-core `searchParse` (ADEV-305 core half, ADEV-313
 *     step B: web has no TypeScript parser left; tests/lib/core-rules-search-parity.test.ts replays
 *     it through parseSearchQuery with the core installed).
 *   recently-completed-picks.json — the "Recently completed window" presets and which row a stored
 *     window ticks (ADEV-577 core-first; ADEV-663: lib/recently-completed-presets.ts is replayed by
 *     tests/lib/recently-completed-picks-contract-adev-663.test.ts). Copied from core, ahead of
 *     REVISION, without moving the pin; the next re-vendor brings it in with the rest.
 *   live-updates.json — when an unused page's live connection closes, and what it asks for on
 *     return, astrid-core `liveConnection` and `liveResume` (ADEV-1673; lib/realtime/idle-policy.ts
 *     is replayed by tests/lib/live-updates-contract-adev-1678.test.ts).
 */
const CORE_OWNED = ['waiting.json', 'sidebar-projects.json', 'permissions.json', 'search.json', 'recently-completed-picks.json', 'live-updates.json'] as const
const vendoredDir = join(webRoot, 'packages', 'astrid-rules', 'fixtures')

let failed = false
mkdirSync(fixturesDir, { recursive: true })

// Every file here is either exported below or an orphan nobody regenerates; a core-owned name here
// is a copy that would shadow the core's. Core-owned fixtures must be vendored instead.
for (const name of readdirSync(fixturesDir).filter(file => file.endsWith('.json'))) {
  if ((CORE_OWNED as readonly string[]).includes(name)) {
    console.error(`core-owned fixture in contracts/fixtures/${name}: it is generated in astrid-core and vendored in packages/astrid-rules/fixtures/ — delete this copy`)
    failed = true
  } else if (!(name in EXPORTS)) {
    console.error(`orphaned fixture: contracts/fixtures/${name} is not exported by this script (add it to EXPORTS, or to CORE_OWNED if astrid-core generates it)`)
    failed = true
  }
}
for (const name of CORE_OWNED) {
  if (!existsSync(join(vendoredDir, name))) {
    console.error(`core-owned fixture missing: packages/astrid-rules/fixtures/${name} (run scripts/build-astrid-rules.sh)`)
    failed = true
  } else if (check) {
    console.log(`ok  packages/astrid-rules/fixtures/${name} (core-owned, vendored)`)
  }
}
for (const [name, build] of Object.entries(EXPORTS)) {
  const payload = {
    $comment: 'GENERATED by scripts/export-contract-fixtures.ts — do not edit. Source of truth: astrid-web.',
    ...build(),
  }
  const text = JSON.stringify(payload, null, 2) + '\n'
  const path = join(fixturesDir, name)
  if (check) {
    const current = existsSync(path) ? lf(readFileSync(path, 'utf8')) : ''
    if (current !== text) {
      console.error(`fixture out of date: contracts/fixtures/${name} (run npm run export:contract-fixtures)`)
      failed = true
    } else {
      console.log(`ok  contracts/fixtures/${name}`)
    }
  } else {
    writeFileSync(path, text)
    console.log(`wrote contracts/fixtures/${name}`)
  }
}
process.exit(failed ? 1 : 0)
