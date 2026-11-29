#!/usr/bin/env node
/**
 * ADEV-382: merge the auto-mode housekeeping rules (.claude/automode-housekeeping.json) into this
 * machine's .claude/settings.local.json. Claude Code reads `autoMode` only from user and local
 * settings, never from a repo's shared settings, so each machine needs its own copy.
 *
 * Idempotent: rules already present are kept once, every other key in the local file is left alone,
 * and a local file that is not valid JSON is refused rather than overwritten.
 * Called by scripts/bootstrap-agent-machine.sh and .ps1.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** The merged local settings. Exported for tests. */
export function mergeHousekeeping(local, rules) {
  const next = { ...local }
  const have = Array.isArray(local?.autoMode?.allow) ? local.autoMode.allow : []
  const merged = [...have]
  for (const rule of rules) if (!merged.includes(rule)) merged.push(rule)
  // "$defaults" first, so the built-in rules always apply.
  merged.sort((a, b) => (a === '$defaults' ? -1 : b === '$defaults' ? 1 : 0))
  next.autoMode = { ...(local?.autoMode ?? {}), allow: merged }
  return next
}

function main() {
  const root = process.argv[2] ?? process.cwd()
  const localPath = join(root, '.claude', 'settings.local.json')
  const rules = JSON.parse(readFileSync(join(root, '.claude', 'automode-housekeeping.json'), 'utf8')).autoMode.allow
  let local = {}
  if (existsSync(localPath)) {
    try {
      local = JSON.parse(readFileSync(localPath, 'utf8'))
    } catch {
      console.error(`${localPath} is not valid JSON; run npm run validate:settings:fix first. Nothing changed.`)
      process.exit(1)
    }
  }
  const next = mergeHousekeeping(local, rules)
  const before = JSON.stringify(local)
  const after = JSON.stringify(next)
  if (before === after) {
    console.log('auto-mode housekeeping rules: already in .claude/settings.local.json')
    return
  }
  writeFileSync(localPath, `${JSON.stringify(next, null, 2)}\n`)
  console.log('auto-mode housekeeping rules: merged into .claude/settings.local.json')
}

if (process.argv[1]?.endsWith('bootstrap-merge-local-settings.mjs')) main()
