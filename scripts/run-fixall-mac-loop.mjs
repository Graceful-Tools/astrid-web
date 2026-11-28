#!/usr/bin/env node
//
// launchd shim for scripts/fixall-mac-loop.sh — the same shim, for the same reasons, as
// scripts/run-fixall-loop.mjs (self-locating repo path; node rather than a bare zsh so TCC
// does not block the read). Read the top of that file before "simplifying" this one.
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const script = join(dirname(fileURLToPath(import.meta.url)), 'fixall-mac-loop.sh')
const { status } = spawnSync('/bin/zsh', ['-l', script, ...process.argv.slice(2)], { stdio: 'inherit' })
process.exit(status ?? 1)
