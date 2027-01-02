// @vitest-environment node
/** ADEV-1748: ui:shots left its server on port 3000, so the next browser test could not start. */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer, connect, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { startNextServer, stopServer } from '@/scripts/lib/next-server'

/** Stands in for `next start -p <port>`; exits by itself so a failing run leaks nothing for long. */
const FAKE_NEXT = `#!/usr/bin/env node
if (process.env.STUBBORN) process.on('SIGTERM', () => {})
require('node:net').createServer(s => s.end()).listen(Number(process.argv[4]), '127.0.0.1')
setTimeout(() => process.exit(0), 15000)
`

function freePort(): Promise<number> {
  return new Promise(resolve => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo
      probe.close(() => resolve(port))
    })
  })
}

function listening(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const socket = connect(port, '127.0.0.1')
    socket.once('connect', () => { socket.destroy(); resolve(true) })
    socket.once('error', () => resolve(false))
  })
}

describe('a script stops the next server it started (ADEV-1748)', () => {
  let cwd: string
  let server: ChildProcess | null = null

  beforeEach(() => {
    cwd = mkdtempSync(path.join(tmpdir(), 'next-server-'))
    const bin = path.join(cwd, 'node_modules/next/dist/bin')
    mkdirSync(bin, { recursive: true })
    mkdirSync(path.join(cwd, 'node_modules/.bin'))
    writeFileSync(path.join(cwd, 'package.json'), '{}')
    writeFileSync(path.join(bin, 'next'), FAKE_NEXT)
    chmodSync(path.join(bin, 'next'), 0o755)
    symlinkSync('../next/dist/bin/next', path.join(cwd, 'node_modules/.bin/next'))
  })

  afterEach(() => {
    server?.kill('SIGKILL')
    rmSync(cwd, { recursive: true, force: true })
  })

  async function start(env: Record<string, string> = {}): Promise<number> {
    const port = await freePort()
    server = startNextServer(String(port), { cwd, env: { ...process.env, ...env } })
    await expect.poll(() => listening(port), { timeout: 10_000 }).toBe(true)
    return port
  }

  it('frees the port before it returns', async () => {
    const port = await start()
    await stopServer(server)
    expect(await listening(port)).toBe(false)
  }, 15_000)

  it('kills a server that ignores the request to stop', async () => {
    const port = await start({ STUBBORN: '1' })
    await stopServer(server, 200)
    expect(await listening(port)).toBe(false)
  }, 15_000)

  it('returns at once when there is no server, or it has already gone', async () => {
    await stopServer(null)
    await start()
    await stopServer(server)
    await stopServer(server)
  }, 15_000)
})
