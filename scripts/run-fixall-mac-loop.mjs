#!/usr/bin/env node
//
// launchd shim for scripts/fixall-mac-loop.sh — the same shim, for the same reasons, as
// scripts/run-fixall-loop.mjs (self-locating repo path; node rather than a bare zsh so TCC
// does not block the read). Read the top of that file before "simplifying" this one.
//
// It also chains runs: after a run that did work it starts the next one at once instead of
// leaving the machine idle until the next tick. See scripts/lib/fixall-chain.mjs.
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { runChain } from './lib/fixall-chain.mjs'

const script = join(dirname(fileURLToPath(import.meta.url)), 'fixall-mac-loop.sh')
process.exitCode = await runChain({ command: '/bin/zsh', args: ['-l', script, ...process.argv.slice(2)] })
