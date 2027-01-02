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
import { claudeChat, type StartClaude, type StartProgram } from './chat-claude.js'
import { codexChat, dropSignInLink } from './chat-codex.js'
import { copilotChat, type LoadCopilot } from './chat-copilot.js'
import { CHAT_HARNESSES, isChatHarness, isModelName, type ChatHarness, type ChatHarnessName, type ChatPermissions } from './chat-harness.js'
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
  loadCopilot?: LoadCopilot
  fetch?: typeof fetch
  startCodex?: StartProgram
  exec?: Exec
  platform?: NodeJS.Platform
  signal?: AbortSignal
}

export interface ChatCommandArgs {
  folder?: string
  commands: boolean
  harness?: string
  model?: string
  origin?: string
  /** `ask` for a token from `claude setup-token` and keep it, or `forget` the one kept. */
  claudeToken?: 'ask' | 'forget'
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

/** One unbroken word. An API key is refused, because Claude Code does not accept one as this token. */
const isClaudeToken = (text: string) => /^[\x21-\x7e]{20,}$/.test(text) && !text.startsWith('sk-ant-api')

/** What the person allowed, or a sentence saying what is wrong with it. */
function permissionsFrom({ folder, commands }: ChatCommandArgs): ChatPermissions | string {
  if (!folder) return commands ? '--allow-commands needs --folder <path>' : {}
  const path = resolve(folder)
  if (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) return `${path} is not a folder`
  return { folder: path, commands }
}

/** Why an agent cannot be used here, in words for the person who asked for it. */
const notOffered = (name: string) =>
  `--harness must be one of: ${CHAT_HARNESSES.join(', ')}. ${JSON.stringify(name)} cannot answer Messages: an agent is added once it is proven to use only Astrid's tools here`

function harnessNamed(name: ChatHarnessName, store: ChatStore, io: ChatCommandIO): ChatHarness {
  const adapters: Record<ChatHarnessName, () => ChatHarness> = {
    claude: () => claudeChat({ store, env: io.env, start: io.startClaude }),
    copilot: () => copilotChat({ store, env: io.env, load: io.loadCopilot, fetch: io.fetch }),
    codex: () => codexChat({ store, env: io.env, start: io.startCodex }),
  }
  return adapters[name]()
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
    const model = `Agent: ${store.savedHarness()}. Model: ${store.savedModel() ?? "the agent's own default. Run --install again to choose one"}.`
    const signIn = store.savedHarness() === 'claude' && store.claudeToken() ? ' Claude sign-in: the token saved with --claude-token.' : ''
    io.stdout({
      running: `Running. It starts by itself when you sign in. ${model}${signIn} Log: ${service.log}`,
      stopped: `Set up, but not running. ${model}${signIn} Log: ${service.log}`,
      'not-installed': 'Not set up. Run astrid-agent chat --install.',
    }[status])
    return status === 'running' ? 0 : 3
  }
  if (args.action === 'uninstall') {
    const stopped = service?.uninstall() ?? true
    store.forgetKey()
    store.forgetClaudeToken()
    store.forgetChoice()
    dropSignInLink(store, 'any')
    if (!stopped) return fail('It no longer starts when you sign in, and the saved Astrid key is gone, but it may still be running. Sign out of this computer to stop it.')
    io.stdout('Stopped. It no longer starts when you sign in, and the saved Astrid key is gone from this computer.')
    return 0
  }

  dropSignInLink(store, 'hard')
  const permissions = permissionsFrom(args)
  if (typeof permissions === 'string') return fail(permissions)
  if (args.model !== undefined && !isModelName(args.model)) return fail('--model needs a model name, such as opus or sonnet')
  const savedHarness = store.savedHarness()
  const harnessName = args.harness ?? savedHarness
  if (!isChatHarness(harnessName)) return fail(notOffered(harnessName))
  if (args.claudeToken && args.action !== 'install') return fail('--claude-token and --no-claude-token need --install')
  if (args.claudeToken === 'ask' && harnessName !== 'claude') return fail('--claude-token works only with --harness claude')
  if (args.claudeToken === 'ask' && !io.ask) return fail('--claude-token asks for the token, so run it in a terminal')
  const harness = harnessNamed(harnessName, store, io)
  if (permissions.folder && !harness.allowsFolder) return fail(`--folder does not work with ${harness.program} yet: it answers with Astrid's tools only`)
  // A saved model belongs to the saved agent; another one starts from its own default.
  const model = args.model ?? (harnessName === savedHarness ? store.savedModel() : null) ?? harness.defaultModel
  // Before anything secret is written there. Other systems do this with the file's own mode.
  if (platform === 'win32' && !limitToThisUser(store.dir, io.env, io.exec)) {
    return fail(`Could not make ${store.dir} private to you, so nothing was saved there`)
  }
  if (!await harness.installed()) return fail(`${harness.program} is not installed on this computer. Install it, sign in, then run this again.`)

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
  let claudeToken: string | undefined
  if (args.claudeToken === 'ask' && io.ask) {
    claudeToken = (await io.ask('Token from `claude setup-token` (hidden while you paste): ', { secret: true })).trim()
    if (!isClaudeToken(claudeToken)) return fail('That is not a token from `claude setup-token`, so nothing was changed. Paste it as one line, without spaces')
  }
  if (typed || args.action === 'install') store.saveKey(withOrigin(key))
  if (claudeToken) store.saveClaudeToken(claudeToken)
  if (args.claudeToken === 'forget') store.forgetClaudeToken()

  if (args.action === 'install') {
    // The helper reads them at every start, so they do not need to be in the sign-in setup.
    store.saveChoice(harnessName, model)
    if (service) {
      const [system, computer] = platform === 'darwin' ? ['macOS', 'Mac'] : ['Windows', 'PC']
      const folderArgs = permissions.folder ? ['--folder', permissions.folder, ...(permissions.commands ? ['--allow-commands'] : [])] : []
      if (!service.install(folderArgs)) return fail(`${system} did not start it. The setup is in ${service.setup}`)
      io.stdout(`Done. This ${computer} now answers your Messages, and starts again when you sign in.\nAgent: ${harness.program}. Model: ${model}. To change the model, run this again with --model <name>.\nLog: ${service.log}\nTo stop: astrid-agent chat --uninstall`)
      return 0
    }
    io.stdout('Your key is saved. Starting by itself at sign-in works only on a Mac or Windows for now, so leave this window open.')
  }

  try {
    await runChat({ computerName: identity.name, model, permissions }, { client, store, harness, log: io.stderr, signal: io.signal ?? untilStopped() })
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
