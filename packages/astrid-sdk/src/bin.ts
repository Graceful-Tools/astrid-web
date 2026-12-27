#!/usr/bin/env node
import { appendFileSync } from 'node:fs'

import { askInTerminal } from './chat-command.js'
import { runCli } from './cli.js'

// Started at sign-in on Windows there is no terminal, so the launcher names a file (ADEV-1308).
const log = process.env.ASTRID_CHAT_LOG
const writeTo = (stream: NodeJS.WriteStream) => (line: string) => {
  stream.write(`${line}\n`)
  try {
    if (log) appendFileSync(log, `${line}\n`)
  } catch {
    // A log that cannot be written is no reason to stop answering.
  }
}
const stderr = writeTo(process.stderr)

runCli(process.argv.slice(2), {
  env: process.env,
  ...(process.stdin.isTTY ? { ask: askInTerminal } : {}),
  stdout: writeTo(process.stdout),
  stderr,
}).then(
  code => { process.exitCode = code },
  error => {
    stderr(`astrid-agent: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  },
)
