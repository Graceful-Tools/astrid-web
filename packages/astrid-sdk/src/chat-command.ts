/**
 * The `astrid-agent chat` command (ADEV-1285): find or ask for the Astrid key, then
 * answer Messages here (./chat.ts), or set that up to start at sign-in.
 */

import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { Writable } from 'node:stream'

import type { AstridClient } from './client.js'
import { isKeyRefused, runChat } from './chat.js'
import { claudeEnv, DEFAULT_MODEL, isModelName, startClaude as startInstalledClaude, type ChatPermissions, type StartClaude } from './chat-claude.js'
import { ChatService, type Exec } from './chat-service.js'
import { limitToThisUser, WindowsChatService } from './chat-service-windows.js'
import { ChatStore, defaultChatDir } from './chat-store.js'
import { deriveWorkerIdentity } from './worker-identity.js'

type Env = Record<string, string | undefined>
export type Ask = (question: string, options?: { secret?: boolean }) => Promise<string>

export interface ChatCommandIO {
  env: Env
  stdout: (line: string) => void
  stderr: (line: string) => void
  /** Asks the person at the terminal; absent when nobody is there. */
  ask?: Ask
  startClaude?: StartClaude
  exec?: Exec
  platform?: NodeJS.Platform
  signal?: AbortSignal
}

export interface ChatCommandArgs {
  folder?: string
  commands: boolean
  model?: string
  origin?: string
  action?: 'install' | 'status' | 'uninstall'
}

const KEY_REFUSED = 'Astrid did not accept this key. Create a new one in Astrid under Settings, Agents & Connections, on the Astrid row.'

/** The key and server in `env`, or null when there is no complete key. */
function keyIn(env: Env): Env | null {
  const token = env.ASTRID_TOKEN?.trim()
  const id = (env.ASTRID_CLIENT_ID || env.ASTRID_OAUTH_CLIENT_ID)?.trim()
  const secret = (env.ASTRID_CLIENT_SECRET || env.ASTRID_OAUTH_CLIENT_SECRET)?.trim()
  const key = token ? { ASTRID_TOKEN: token } : id && secret ? { ASTRID_CLIENT_ID: id, ASTRID_CLIENT_SECRET: secret } : null
  const server = env.ASTRID_API_URL || env.ASTRID_API_BASE_URL
  return key && { ...key, ...(server ? { ASTRID_API_URL: server } : {}) }
}

async function askForKey(ask: Ask): Promise<Env> {
  return {
    ASTRID_CLIENT_ID: (await ask('Client ID: ')).trim(),
    ASTRID_CLIENT_SECRET: (await ask('Client secret (hidden while you paste): ', { secret: true })).trim(),
  }
}

/** What the person allowed, or a sentence saying what is wrong with it. */
function permissionsFrom({ folder, commands }: ChatCommandArgs): ChatPermissions | string {
  if (!folder) return commands ? '--allow-commands needs --folder <path>' : {}
  const path = resolve(folder)
  if (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) return `${path} is not a folder`
  return { folder: path, commands }
}

function untilStopped(): AbortSignal {
  const stop = new AbortController()
  for (const name of ['SIGINT', 'SIGTERM'] as const) process.once(name, () => stop.abort())
  return stop.signal
}

/** Resolves to the exit code: 0 done or running, 3 not running (`--status`), 1 error. */
export async function chatCommand(args: ChatCommandArgs, io: ChatCommandIO, connect: (env: Env) => AstridClient): Promise<number> {
  const platform = io.platform ?? process.platform
  const fail = (line: string) => { io.stderr(`CHAT: ${line}`); return 1 }
  // AbortSignal.any, which the runner stops on, is Node 20.3 and later.
  if (typeof AbortSignal.any !== 'function') return fail('needs Node 20.3 or later')

  const store = new ChatStore(defaultChatDir(io.env, platform))
  const service = platform === 'darwin' ? new ChatService(io.env, io.exec)
    : platform === 'win32' ? new WindowsChatService(store.dir, io.env, io.exec)
      : null

  if (args.action === 'status') {
    if (!service) return fail('--status is for starting at sign-in, on a Mac or Windows. Here, chat runs only while its command does.')
    const status = service.status()
    // One set up before models were saved is still an older version, which leaves it to Claude Code.
    const model = `Model: ${store.savedModel() ?? "Claude Code's own default. Run --install again to choose one"}.`
    io.stdout({
      running: `Running. It starts by itself when you sign in. ${model} Log: ${service.log}`,
      stopped: `Set up, but not running. ${model} Log: ${service.log}`,
      'not-installed': 'Not set up. Run astrid-agent chat --install.',
    }[status])
    return status === 'running' ? 0 : 3
  }
  if (args.action === 'uninstall') {
    const stopped = service?.uninstall() ?? true
    store.forgetKey()
    store.forgetModel()
    if (!stopped) return fail('It no longer starts when you sign in, and the saved Astrid key is gone, but it may still be running. Sign out of this computer to stop it.')
    io.stdout('Stopped. It no longer starts when you sign in, and the saved Astrid key is gone from this computer.')
    return 0
  }

  const permissions = permissionsFrom(args)
  if (typeof permissions === 'string') return fail(permissions)
  if (args.model !== undefined && !isModelName(args.model)) return fail('--model needs a model name, such as opus or sonnet')
  const model = args.model ?? store.savedModel() ?? DEFAULT_MODEL
  // Before anything secret is written there. Other systems do this with the file's own mode.
  if (platform === 'win32' && !limitToThisUser(store.dir, io.env, io.exec)) {
    return fail(`Could not make ${store.dir} private to you, so nothing was saved there`)
  }
  const startClaude = io.startClaude ?? startInstalledClaude
  const probe = await startClaude(['--version'], { cwd: store.workspace, env: claudeEnv(io.env), input: '' }).finished
  if (probe.notFound) return fail('Claude Code is not installed on this computer. Install it, sign in, then run this again.')

  const identity = { computerId: store.computerId(), name: deriveWorkerIdentity(io.env).device ?? undefined }
  const withOrigin = (key: Env): Env => (args.origin ? { ...key, ASTRID_API_URL: args.origin } : key)
  let key = keyIn(io.env) ?? keyIn(store.savedKey())
  let typed = false
  let client: AstridClient
  for (;;) {
    if (!key) {
      if (!io.ask) return fail('Set ASTRID_CLIENT_ID and ASTRID_CLIENT_SECRET, or ASTRID_TOKEN')
      key = keyIn({ ...(await askForKey(io.ask)), ASTRID_API_URL: io.env.ASTRID_API_URL })
      typed = true
      if (!key) return fail('Both the client ID and the client secret are needed')
    }
    client = connect(withOrigin(key))
    try {
      await client.chatCheckIn(identity)
      break
    } catch (error) {
      if (!isKeyRefused(error)) {
        // Offline at sign-in is ordinary: the runner keeps trying. Setting up needs an answer.
        if (args.action !== 'install' && !typed) break
        return fail(`Could not reach Astrid (${error instanceof Error ? error.message : String(error)})`)
      }
      if (typed || !io.ask) return fail(KEY_REFUSED)
      io.stderr(`CHAT: ${KEY_REFUSED}`)
      key = null
    }
  }
  if (typed || args.action === 'install') store.saveKey(withOrigin(key))

  if (args.action === 'install') {
    // The helper reads it at every start, so it does not need to be in the sign-in setup.
    store.saveModel(model)
    if (service) {
      const [system, computer] = platform === 'darwin' ? ['macOS', 'Mac'] : ['Windows', 'PC']
      const folderArgs = permissions.folder ? ['--folder', permissions.folder, ...(permissions.commands ? ['--allow-commands'] : [])] : []
      if (!service.install(folderArgs)) return fail(`${system} did not start it. The setup is in ${service.setup}`)
      io.stdout(`Done. This ${computer} now answers your Messages, and starts again when you sign in.\nModel: ${model}. To change it, run this again with --model <name>, such as --model sonnet.\nLog: ${service.log}\nTo stop: astrid-agent chat --uninstall`)
      return 0
    }
    io.stdout('Your key is saved. Starting by itself at sign-in works only on a Mac or Windows for now, so leave this window open.')
  }

  try {
    await runChat({ computerName: identity.name, model, permissions }, { client, store, startClaude, env: io.env, log: io.stderr, signal: io.signal ?? untilStopped() })
    return 0
  } catch (error) {
    if (isKeyRefused(error)) return fail(KEY_REFUSED)
    throw error
  }
}

/** Ask on this terminal. A secret is not shown while it is typed or pasted. */
export const askInTerminal: Ask = (question, { secret = false } = {}) => {
  process.stderr.write(question)
  const hidden = new Writable({ write: (_chunk, _encoding, done) => done() })
  const terminal = createInterface({ input: process.stdin, output: secret ? hidden : process.stderr, terminal: true })
  return new Promise(answered => {
    let reply = ''
    terminal.once('line', line => { reply = line; terminal.close() })
    terminal.once('close', () => {
      if (secret) process.stderr.write('\n')
      answered(reply)
    })
  })
}
