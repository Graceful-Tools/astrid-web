/**
 * The Messages service proof (ADEV-1377, scripts/lib/messages-service-smoke.ts) without
 * Docker: against `next start` on this checkout's build and a local test database.
 *
 *   npm run build:next
 *   TEST_DATABASE_URL=… NEXTAUTH_SECRET=… npx tsx scripts/messages-service-smoke.ts
 *
 * It creates accounts, so it takes only a localhost database whose name contains "test".
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { createScriptPrisma } from './lib/script-prisma'
import { messagesServiceSmoke, waitUntilHealthy, type StackControl } from './lib/messages-service-smoke'

function requireEnvironment(name: 'TEST_DATABASE_URL' | 'NEXTAUTH_SECRET'): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required`)
  return value
}

const databaseUrl = requireEnvironment('TEST_DATABASE_URL')
const secret = requireEnvironment('NEXTAUTH_SECRET')
const { hostname, pathname } = new URL(databaseUrl)
if (!['localhost', '127.0.0.1', '::1'].includes(hostname) || !pathname.toLowerCase().includes('test')) {
  throw new Error('TEST_DATABASE_URL must point to a localhost database whose name contains "test"')
}
process.env.DATABASE_URL = databaseUrl
process.env.DATABASE_URL_DIRECT = databaseUrl

const port = '3111'
const base = `http://localhost:${port}`
const prisma = createScriptPrisma()
let server: ChildProcess | null = null

async function end(child: ChildProcess | null): Promise<void> {
  if (!child || child.exitCode !== null) return
  await new Promise(resolve => {
    child.once('exit', resolve)
    child.kill('SIGTERM')
  })
}

async function stop(): Promise<void> {
  const running = server
  server = null
  await end(running)
}

const stack: StackControl = {
  async sql(statements) {
    for (const statement of statements.split(';\n').filter(part => part.trim())) await prisma.$executeRawUnsafe(statement)
  },
  async restart(settings) {
    await stop()
    server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', port], {
      stdio: ['ignore', 'ignore', 'inherit'],
      env: {
        ...process.env,
        NODE_ENV: 'production',
        NEXTAUTH_URL: base,
        // A brand of its own, as the setting needs; read at runtime.
        ASTRID_RUNTIME_BRAND: 'true',
        NEXT_PUBLIC_BRAND_NAME: 'Acme Tasks',
        NEXT_PUBLIC_BRAND_DOMAIN: 'acme.example',
        ...settings,
      },
    })
    await waitUntilHealthy(base)
  },
  async startExample(settings) {
    const example = spawn(process.execPath, ['deploy/messages-agent/src/index.ts'], {
      stdio: 'inherit',
      env: { NODE_ENV: 'production', PATH: process.env.PATH, APP_URL: base, ...settings },
    })
    return { stop: () => end(example) }
  },
}

async function main() {
  await stack.restart({})
  await messagesServiceSmoke({
    base,
    secret,
    stack,
    check: async (name, run) => {
      const detail = await run()
      console.log(`✅ ${name}${detail ? ` — ${detail}` : ''}`)
    },
  })
}

main()
  .catch(error => {
    console.error(`❌ ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
  .finally(async () => {
    await stop()
    await prisma.$disconnect()
  })
