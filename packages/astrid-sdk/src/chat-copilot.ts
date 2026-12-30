/**
 * One reply from the person's own GitHub Copilot (ADEV-1391), through the Copilot SDK this
 * package installs. No `copilot` command is needed.
 *
 * Astrid's tools and nothing else, tried with the real runtime on a Mac:
 *   - `mode: 'empty'` leaves out Copilot's own tools, and the person's instructions, hooks,
 *     skills and plugins;
 *   - `baseDirectory` is a folder of the helper's own. Copilot starts every server listed in its
 *     home folder even in that mode, so it must never be the person's `~/.copilot`;
 *   - Astrid's is the only server given, and any other request for permission is refused;
 *   - each of Astrid's tools is named. `mcp:*` also let in GitHub's own server and a web search,
 *     which Copilot adds by itself and uses without asking for permission (ADEV-1552). There is no
 *     pattern for one server's tools, so Astrid is asked for their names;
 *   - settings for the whole computer, or from an organization, are followed whatever the options
 *     say. They can add plugins, with their own servers and hooks, and send the conversation
 *     elsewhere. So Copilot is asked for them before each message, and is not used if there are any.
 *
 * In that mode Copilot does not open the system's password store, where `copilot login` keeps its
 * sign-in. It finds the GitHub command line's sign-in, or a token in the environment. This helper
 * reads neither.
 *
 * copilot-session.ts is for tasks, not for this: it allows files and commands.
 */

import { join } from 'node:path'

import {
  chatInstructions,
  managedReply,
  onlyReads,
  withoutAstridKey,
  type ChatAsk,
  type ChatHarness,
  type ChatProblem,
  type ChatResult,
  type Env,
} from './chat-harness.js'
import { copilotHooksFromElsewhere, type ManagedComputer } from './chat-managed.js'
import { CHAT_PACKAGE } from './chat-service.js'
import type { ChatStore } from './chat-store.js'

/** Copilot's own choice of a model, which every plan includes. */
export const COPILOT_DEFAULT_MODEL = 'auto'
const ASTRID_SERVER = 'astrid'
/** The runner stops an answer sooner. The SDK's own limit is one minute. */
const LONGEST_ANSWER_MS = 15 * 60_000
const LIST_WITHIN_MS = 20_000

type Permission = { kind: 'approve-once' } | { kind: 'reject'; feedback: string }

/**
 * The parts of the SDK used here, declared rather than imported: the root typecheck reaches this
 * file, and only packages/astrid-sdk installs the SDK (as in copilot-session.ts).
 */
export interface CopilotChatOptions {
  model: string
  workingDirectory: string
  systemMessage: { mode: 'replace'; content: string }
  mcp: { servers: Record<string, { type: 'http'; url: string; headers: Record<string, string>; tools: string[] }> }
  tools: { availableTools: string[] }
  permissions: { onRequest: (request: { kind: string; serverName?: string; toolName?: string }) => Permission }
}

export interface CopilotChatSession {
  sessionId: string
  sendAndWait(options: { prompt: string }, timeout: number): Promise<{ data: { content: string } } | undefined>
}

export interface CopilotManagedSettings {
  /** `none` when nothing but this helper decides. */
  source: string
  managedKeys?: string[]
  /** It could not find out. */
  failClosed: boolean
}

export interface CopilotChatClient {
  rpc: { managedSettings: { resolve(options: object): Promise<{ resolved: CopilotManagedSettings }> } }
  start(): Promise<void>
  getAuthStatus(): Promise<{ isAuthenticated: boolean }>
  createSession(options: CopilotChatOptions): Promise<CopilotChatSession>
  resumeSession(sessionId: string, options: CopilotChatOptions): Promise<CopilotChatSession>
  stop(): Promise<unknown>
  forceStop(): Promise<void>
}

export interface CopilotChatSdk {
  CopilotClient: new (options: { mode: 'empty'; runtime: unknown; clientInfo: { applicationName: string } }) => CopilotChatClient
  RuntimeConnection: { forSpawnedStdio(options: { env: Env; workingDirectory: string; baseDirectory: string }): unknown }
}

export type LoadCopilot = () => Promise<CopilotChatSdk>

/** Held in a variable so the root typecheck does not resolve it. */
const COPILOT_SDK = '@microsoft/copilot-sdk'
const loadSdk: LoadCopilot = async () => (await import(COPILOT_SDK)) as unknown as CopilotChatSdk

/** The names of Astrid's tools, from Astrid itself, so one it adds later needs no new version of this. */
async function astridTools({ origin, token }: ChatAsk['astrid'], request: typeof fetch, stop: AbortSignal): Promise<string[]> {
  const response = await request(`${origin}/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    signal: AbortSignal.any([stop, AbortSignal.timeout(LIST_WITHIN_MS)]),
  })
  if (!response.ok) return []
  const { result } = (await response.json()) as { result?: { tools?: Array<{ name?: unknown }> } }
  // Nothing Copilot could read as a pattern.
  return (result?.tools ?? []).flatMap(({ name }) => (typeof name === 'string' && /^[\w-]+$/.test(name) ? [name] : []))
}

/** Why Copilot cannot be used with the settings it follows, or null when they are only this helper's. */
export function managedProblem({ source, managedKeys = [], failClosed }: CopilotManagedSettings): { problem: ChatProblem; detail: string } | null {
  if (failClosed === false && source === 'none') return null
  if (source && source !== 'none') return { problem: 'managed', detail: `it also follows settings from elsewhere (${source}): ${managedKeys.join(', ')}` }
  return { problem: 'failed', detail: 'it could not tell which settings it follows' }
}

/** `onChange` is called before each tool that may change something. */
export function copilotOptions({ model, permissions, person, cwd, astrid }: ChatAsk, toolNames: string[], onChange: () => void): CopilotChatOptions {
  return {
    model,
    workingDirectory: cwd,
    systemMessage: { mode: 'replace', content: chatInstructions(permissions, person) },
    mcp: {
      servers: {
        [ASTRID_SERVER]: { type: 'http', url: `${astrid.origin}/mcp`, headers: { Authorization: `Bearer ${astrid.token}` }, tools: ['*'] },
      },
    },
    tools: { availableTools: toolNames.map(name => `mcp:${ASTRID_SERVER}-${name}`) },
    permissions: {
      onRequest: ({ kind, serverName, toolName }) => {
        if (kind !== 'mcp' || serverName !== ASTRID_SERVER) return { kind: 'reject', feedback: "Only Astrid's tools are allowed here." }
        // Without a name it could be any tool (ADEV-1485).
        // Copilot puts the server's name in front (ADEV-1552).
        if (!toolName || !onlyReads(toolName.replace(`${ASTRID_SERVER}-`, ''))) onChange()
        return { kind: 'approve-once' }
      },
    },
  }
}

export function copilotProblem(detail: string): ChatProblem {
  if (/model .*(is not available|not supported|not found)/i.test(detail)) return 'model'
  if (/not authenticated|not created with authentication info|unauthorized|bad credentials|\b401\b/i.test(detail)) return 'signed-out'
  if (/quota|rate.?limit|usage limit|limit (reached|exceeded)|\b429\b/i.test(detail)) return 'limit'
  return 'failed'
}

/** What the person reads in the chat. Never the raw error: others in the list can see it. */
export function copilotProblemReply(problem: ChatProblem, _detail = '', model = COPILOT_DEFAULT_MODEL): string {
  switch (problem) {
    case 'not-installed':
    case 'outdated':
      return "GitHub Copilot couldn't start on your computer. Set this up again from Astrid's settings, then send your message again."
    case 'signed-out':
      return "GitHub Copilot on your computer isn't signed in. Install GitHub's command line (`gh`), run `gh auth login` there, then send your message again."
    case 'model':
      return `GitHub Copilot on your computer can't use the model \`${model}\`. Your plan may not include it, or the name may be wrong. To let Copilot choose, run this there, then send your message again:\n\n\`npx --yes --package=${CHAT_PACKAGE} astrid-agent chat --install --harness copilot --model ${COPILOT_DEFAULT_MODEL}\``
    case 'limit':
      return 'Your GitHub Copilot plan has reached its usage limit. Send your message again once it resets.'
    case 'timeout':
      return 'This took too long, so I stopped. Try asking for something smaller.'
    case 'managed':
      return managedReply('GitHub Copilot')
    case 'unlinked':
    case 'failed':
      return "GitHub Copilot stopped with an error on your computer, so I couldn't answer. The log there says why."
  }
}

/** GitHub Copilot as an agent that answers Messages. */
export function copilotChat({ store, env, load = loadSdk, fetch: request = fetch, computer }: {
  store: ChatStore
  env: Env
  load?: LoadCopilot
  fetch?: typeof fetch
  computer?: ManagedComputer
}): ChatHarness {
  return {
    name: 'copilot',
    program: 'GitHub Copilot',
    defaultModel: COPILOT_DEFAULT_MODEL,
    allowsFolder: false,
    installed: () => load().then(() => true, () => false),
    start: ask => {
      let client: CopilotChatClient | undefined
      const stop = new AbortController()
      let changed = false

      const answer = async (): Promise<ChatResult> => {
        const hooks = copilotHooksFromElsewhere({ env, ...computer })
        if (hooks.length > 0) return { ok: false, problem: 'managed', detail: `it also follows ${hooks.join(', ')}` }
        const { CopilotClient, RuntimeConnection } = await load()
        client = new CopilotClient({
          mode: 'empty',
          runtime: RuntimeConnection.forSpawnedStdio({
            env: { ...withoutAstridKey(env), COPILOT_TELEMETRY_DISABLED: 'true' },
            workingDirectory: ask.cwd,
            baseDirectory: join(store.dir, 'copilot'),
          }),
          clientInfo: { applicationName: 'astrid-agent' },
        })
        if (stop.signal.aborted) throw new Error('stopped')
        await client.start()
        // Asked first: without a sign-in a session still opens, and fails later with an internal error.
        if (!(await client.getAuthStatus()).isAuthenticated) return { ok: false, problem: 'signed-out', detail: '' }
        // Asked each time: Copilot may have been set up or signed in elsewhere since the last message.
        const [{ resolved }, toolNames] = await Promise.all([client.rpc.managedSettings.resolve({}), astridTools(ask.astrid, request, stop.signal)])
        const problem = managedProblem(resolved)
        if (problem) return { ok: false, ...problem }
        if (toolNames.length === 0) return { ok: false, problem: 'failed', detail: 'Astrid did not list its tools' }
        if (stop.signal.aborted) throw new Error('stopped')
        const options = copilotOptions(ask, toolNames, () => { changed = true })
        const session = ask.resume ? await client.resumeSession(ask.resume, options) : await client.createSession(options)
        const text = (await session.sendAndWait({ prompt: ask.input }, LONGEST_ANSWER_MS))?.data.content.trim()
        return text ? { ok: true, text, sessionId: session.sessionId } : { ok: false, problem: 'failed', detail: 'no answer' }
      }

      return {
        finished: answer()
          .catch((error: unknown): ChatResult => {
            const detail = error instanceof Error ? error.message : String(error)
            return { ok: false, problem: copilotProblem(detail), detail }
          })
          .then(result => (result.ok ? result : { ...result, changed }))
          .finally(() => client?.stop().catch(() => undefined)),
        kill: () => {
          stop.abort()
          void client?.forceStop().catch(() => undefined)
        },
      }
    },
    problemReply: copilotProblemReply,
  }
}
