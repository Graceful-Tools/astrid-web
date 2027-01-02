/**
 * One reply from the person's own, unmodified Claude Code (ADEV-1285).
 *
 * The message goes in on stdin, never as an argument or through a shell. By
 * default Claude Code gets Astrid's tools and nothing else: `--restricted` drops
 * the tools that run commands and ignores the user's and any project's settings
 * (so their hooks too), `--strict-mcp-config` ignores every other server, and
 * whatever would ask for permission is denied. `--bare` is not used: it ignores
 * the subscription sign-in.
 *
 * Settings for the whole computer, or from an organization, apply whatever the options say.
 * Tried with the real program (2.1.358) on a Mac: their hooks run on every message, and their
 * instructions are added to it (ADEV-1552). So Claude Code is asked what it follows before each
 * message, and is not used if there is any. Asking sends no message and uses no model, but it does
 * start the program, so a hook of theirs for that runs, as it does whenever Claude Code opens.
 */

import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'

import {
  chatInstructions,
  managedReply,
  onlyReads,
  withoutAstridKey,
  type ChatHarness,
  type ChatPermissions,
  type ChatPerson,
  type ChatProblem,
  type ChatResult,
  type Env,
} from './chat-harness.js'
import { claudeInstructionsFromElsewhere, type ManagedComputer } from './chat-managed.js'
import { CHAT_PACKAGE } from './chat-service.js'
import type { ChatStore } from './chat-store.js'

export interface ProgramExit {
  code: number | null
  stdout: string
  stderr: string
  /** There is no such command on this computer. */
  notFound?: boolean
}

export interface ProgramRun {
  finished: Promise<ProgramExit>
  kill: () => void
}

export interface ProgramOptions {
  cwd: string
  env: Env
  input: string
  /** For a program that stops when its input ends: keep that open until this says it has answered. */
  until?: (stdout: string) => boolean
}
export type StartProgram = (args: string[], options: ProgramOptions) => ProgramRun
export type ClaudeExit = ProgramExit
export type StartClaude = StartProgram

/** Claude Code's own name for the newest Opus, so a new version needs no change here (ADEV-1365). */
export const DEFAULT_MODEL = 'opus'

const FILE_TOOLS = ['Read', 'Glob', 'Grep', 'Edit', 'Write']
const KILL_AFTER_MS = 5_000
const ANSWER_WITHIN_MS = 20_000

export function claudeArgs(options: {
  mcpConfig: string
  resume: string | null
  model: string
  permissions: ChatPermissions
  person: ChatPerson
}): string[] {
  const { folder, commands } = options.permissions
  const tools = folder ? [...FILE_TOOLS, ...(commands ? ['Bash'] : [])] : []
  return [
    '-p',
    // Every message as it comes, so a run that fails still shows which tools it used (ADEV-1485).
    '--output-format', 'stream-json', '--verbose',
    '--model', options.model,
    '--restricted',
    '--strict-mcp-config',
    '--mcp-config', options.mcpConfig,
    '--tools', tools.join(','),
    '--allowedTools', ['mcp__astrid', ...tools].join(','),
    '--permission-mode', 'dontAsk',
    '--permission-prompts', 'none',
    '--append-system-prompt', chatInstructions(options.permissions, options.person),
    ...(options.resume ? ['--resume', options.resume] : []),
  ]
}

/**
 * Claude Code's environment, without this helper's own Astrid key. A model the person's plan does
 * not include is an error they can act on, not a quiet switch to another one (ADEV-1365).
 */
export function claudeEnv(env: Env): Env {
  return { ...withoutAstridKey(env), CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK: '1' }
}

/** Never in the log or a reply, whatever Claude Code or a command it ran printed. */
function withoutToken(exit: ProgramExit, token: string | null): ProgramExit {
  if (!token) return exit
  const hide = (text: string) => text.split(token).join('[Claude token]')
  return { ...exit, stdout: hide(exit.stdout), stderr: hide(exit.stderr) }
}

/** Asks Claude Code which settings it follows, limited as it is for a message. */
const SETTINGS_ARGS = [
  '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--restricted', '--strict-mcp-config', '--tools', '',
]
const SETTINGS_QUESTION = `${JSON.stringify({ type: 'control_request', request_id: 'settings', request: { subtype: 'get_settings' } })}\n`

/** PATH, which Windows usually spells `Path`. */
export function envPath(env: Env): string {
  return env.PATH ?? Object.entries(env).find(([name]) => name.toUpperCase() === 'PATH')?.[1] ?? ''
}

/** The program an npm `.cmd` file starts, or null when there is no such file or program. */
function programBehind(shim: string): string | null {
  if (!existsSync(shim)) return null
  const target = /"%(?:dp0%|~dp0)\\?([^"%]+\.(?:exe|[cm]?js))"\s+%\*/i.exec(readFileSync(shim, 'utf8'))?.[1]
  const file = target && join(dirname(shim), ...target.split('\\'))
  return file && existsSync(file) ? file : null
}

/**
 * How to start an agent's program without a shell, or null when it is not on PATH. Windows needs help
 * (ADEV-1308): npm installs a `claude.cmd`, which only a shell can run, and a bare `claude` would
 * be looked for in the working folder first, which other people's files may be in.
 */
export function programCommand(name: 'claude' | 'codex', env: Env, platform: NodeJS.Platform = process.platform): string[] | null {
  if (platform !== 'win32') return [name]
  for (const entry of envPath(env).split(';')) {
    const dir = entry.trim().replace(/^"|"$/g, '')
    if (!isAbsolute(dir)) continue
    const program = join(dir, `${name}.exe`)
    if (existsSync(program)) return [program]
    const behind = programBehind(join(dir, `${name}.cmd`))
    if (behind) return /\.exe$/i.test(behind) ? [behind] : [process.execPath, behind]
  }
  return null
}

export const claudeCommand = (env: Env, platform?: NodeJS.Platform) => programCommand('claude', env, platform)

export function startProgram(name: 'claude' | 'codex', args: string[], { cwd, env, input, until }: ProgramOptions): ProgramRun {
  const command = programCommand(name, env)
  if (!command) return { finished: Promise.resolve({ code: null, stdout: '', stderr: '', notFound: true }), kill: () => undefined }
  const child = spawn(command[0], [...command.slice(1), ...args], { cwd, env: env as NodeJS.ProcessEnv, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8').on('data', chunk => {
    stdout += chunk
    if (until?.(stdout)) child.stdin.end()
  })
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  // A process that exits before reading its input closes the pipe; its exit says why.
  child.stdin.on('error', () => undefined)
  if (until) {
    child.stdin.write(input)
    // No answer by then means none is coming, and the caller sees that.
    const giveUp = setTimeout(() => child.stdin.end(), ANSWER_WITHIN_MS)
    child.once('close', () => clearTimeout(giveUp))
  } else {
    child.stdin.end(input)
  }
  const finished = new Promise<ClaudeExit>(resolve => {
    child.on('error', (error: NodeJS.ErrnoException) =>
      resolve({ code: null, stdout, stderr: error.message, notFound: error.code === 'ENOENT' }))
    child.on('close', code => resolve({ code, stdout, stderr }))
  })
  return {
    finished,
    kill: () => {
      child.kill('SIGTERM')
      const force = setTimeout(() => child.kill('SIGKILL'), KILL_AFTER_MS)
      child.once('close', () => clearTimeout(force))
    },
  }
}

export const startClaude: StartClaude = (args, options) => startProgram('claude', args, options)

interface ResultMessage {
  type?: string
  is_error?: boolean
  result?: unknown
  session_id?: unknown
  permission_denials?: Array<{ tool_name?: unknown }>
  /** What each model that worked on it used, by the model's name. */
  modelUsage?: Record<string, unknown>
}

interface StreamMessage extends ResultMessage {
  message?: { content?: unknown }
  response?: { subtype?: string; response?: { sources?: unknown; served_settings_state?: unknown } }
}

/** What Claude Code printed: a JSON message on each line, and `plain` for any line that is not one. */
function readStream(stdout: string): { messages: StreamMessage[]; plain: string } {
  const messages: StreamMessage[] = []
  const plain: string[] = []
  for (const line of stdout.split('\n')) {
    if (!line.trimStart().startsWith('{')) {
      plain.push(line)
      continue
    }
    try {
      messages.push(JSON.parse(line) as StreamMessage)
    } catch {
      // Cut off when it was stopped. It may hold part of the conversation, so it is not kept.
    }
  }
  return { messages, plain: plain.join('\n').trim() }
}

const ASTRID_TOOL = 'mcp__astrid__'
const READING_TOOLS = ['Read', 'Glob', 'Grep', 'ToolSearch']

function mayHaveChanged(messages: StreamMessage[]): boolean {
  return messages.some(({ type, message }) =>
    type === 'assistant' && Array.isArray(message?.content) &&
    message.content.some((block: { type?: unknown; name?: unknown } | null) => {
      if (block?.type !== 'tool_use') return false
      const name = String(block.name)
      return !(name.startsWith(ASTRID_TOOL) ? onlyReads(name.slice(ASTRID_TOOL.length)) : READING_TOOLS.includes(name))
    }))
}

function problemIn(detail: string): ChatProblem {
  if (/unknown option|does not support this model/i.test(detail)) return 'outdated'
  // Before the sign-in check: this error suggests /login too, for a plan that just changed.
  if (/is not available with the .* plan|issue with the selected model/i.test(detail)) return 'model'
  if (/\/login|not logged in|invalid api key|authentication_error|oauth token|invalid bearer token|failed to authenticate/i.test(detail)) return 'signed-out'
  if (/usage limit|limit reached|(hit|reached) your .*limit|out of .*usage/i.test(detail)) return 'limit'
  return 'failed'
}

const settingsAnswer = (stdout: string) => readStream(stdout).messages.find(({ type }) => type === 'control_response')?.response

/** Its organization's settings, if it has an organization: read, or none to read. */
const SETTLED = ['ok', 'ineligible']

/** Why Claude Code cannot be used with the settings it says it follows, or null when they are only this helper's. */
export function settingsProblem(exit: ClaudeExit): { problem: ChatProblem; detail: string } | null {
  if (exit.notFound) return { problem: 'not-installed', detail: '' }
  const answer = settingsAnswer(exit.stdout)
  if (!answer) {
    const detail = exit.stderr.trim() || readStream(exit.stdout).plain.slice(0, 500) || 'it did not say which settings it follows'
    return { problem: /enterprise MCP config|managed settings document/i.test(detail) ? 'managed' : problemIn(detail), detail }
  }
  const { sources, served_settings_state: state } = answer.response ?? {}
  if (!Array.isArray(sources) || typeof state !== 'string') return { problem: 'outdated', detail: 'it cannot say which settings it follows' }
  if (sources.length > 0) {
    // Their names only: a setting can hold a key.
    const names = sources.flatMap(({ settings }: { settings?: object }) => Object.keys(settings ?? {}))
    return { problem: 'managed', detail: `it also follows settings from elsewhere: ${names.join(', ')}` }
  }
  return SETTLED.includes(state) ? null : { problem: 'failed', detail: `its organization's settings did not load (${state})` }
}

/** `opusplan` has none: it uses Sonnet as well, by design. */
const familyOf = (model: string) => /(fable|opus|sonnet|haiku)(?!plan)/i.exec(model)?.[1].toLowerCase()

/** The model that answered in place of the chosen one, which an organization's rules can still cause. */
function replacementFor(model: string, used: string[]): string | undefined {
  const wanted = familyOf(model)
  if (!wanted || used.some(name => familyOf(name) === wanted)) return undefined
  return used.find(name => familyOf(name))
}

export function readClaudeExit(exit: ClaudeExit, model = DEFAULT_MODEL): ChatResult {
  if (exit.notFound) return { ok: false, problem: 'not-installed', detail: '' }
  const { messages, plain } = readStream(exit.stdout)
  const message = messages.filter(({ type }) => type === 'result').at(-1)
  const text = typeof message?.result === 'string' ? message.result.trim() : ''
  if (message && !message.is_error && exit.code === 0 && text) {
    const denied = new Set((message.permission_denials ?? []).map(({ tool_name }) => tool_name).filter(name => typeof name === 'string'))
    const replacement = replacementFor(model, Object.keys(message.modelUsage ?? {}))
    return {
      ok: true,
      text: [
        text,
        ...(denied.size > 0 ? [`_Not allowed here, so not done: ${[...denied].join(', ')}._`] : []),
        ...(replacement ? [`_Answered by ${replacement}, because ${model} is not available to you here._`] : []),
      ].join('\n\n'),
      sessionId: typeof message.session_id === 'string' ? message.session_id : null,
    }
  }
  const detail = text || exit.stderr.trim() || plain.slice(0, 500)
  return { ok: false, problem: problemIn(detail), detail, changed: mayHaveChanged(messages) }
}

/** What the person reads in the chat. Never the raw error: others in the list can see it. */
export function problemReply(problem: ChatProblem, detail = '', model = DEFAULT_MODEL): string {
  switch (problem) {
    case 'not-installed':
      return "I couldn't find Claude Code on your computer. Install it, sign in, then send your message again."
    case 'outdated':
      return 'Claude Code on your computer is too old to answer Messages. Run `claude update`, then send your message again.'
    case 'signed-out':
      return "Claude Code on your computer isn't signed in. Open `claude` there and sign in, then send your message again."
    case 'model': {
      const other = familyOf(model) === 'sonnet' ? 'opus' : 'sonnet'
      return `Claude Code on your computer can't use the model \`${model}\`. Your plan may not include it, or the name may be wrong. To use another one, run this there, then send your message again:\n\n\`npx --yes --package=${CHAT_PACKAGE} astrid-agent chat --install --model ${other}\``
    }
    case 'limit': {
      const resets = /resets?\s+(?:at\s+)?[\w:, ]{1,30}/i.exec(detail)?.[0].trim()
      return `Your Claude plan has reached its usage limit${resets ? ` (${resets})` : ''}. Send your message again once it resets.`
    }
    case 'timeout':
      return 'This took too long, so I stopped. Try asking for something smaller.'
    case 'managed':
      return managedReply('Claude Code')
    case 'unlinked':
    case 'failed':
      return "Claude Code stopped with an error on your computer, so I couldn't answer. The log there says why."
  }
}

/** The reply when the token saved with --claude-token is refused: signing in to Claude Code would not help. */
const TOKEN_REFUSED_REPLY = `The Claude token saved for Messages on your computer has expired or no longer works. Run \`claude setup-token\` there to get a new one, then run this and paste it:\n\n\`npx --yes --package=${CHAT_PACKAGE} astrid-agent chat --install --claude-token\`\n\nIf you set it up with \`--folder\`, add that again too. Then send your message again.`

/** Claude Code as an agent that answers Messages (ADEV-1366). */
export function claudeChat({ store, env, start = startClaude, computer }: { store: ChatStore; env: Env; start?: StartClaude; computer?: ManagedComputer }): ChatHarness {
  return {
    name: 'claude',
    program: 'Claude Code',
    defaultModel: DEFAULT_MODEL,
    allowsFolder: true,
    installed: async () => {
      const probe = await start(['--version'], { cwd: store.workspace, env: claudeEnv(env), input: '' }).finished
      return !probe.notFound
    },
    start: ({ input, resume, model, permissions, person, cwd, astrid }) => {
      let running: ProgramRun | undefined
      let stopped = false

      // Read for each message, so a new one applies without a restart.
      const token = store.claudeToken()
      const signedIn = { ...claudeEnv(env), ...(token ? { CLAUDE_CODE_OAUTH_TOKEN: token } : {}) }

      const run = async (args: string[], options: Pick<ProgramOptions, 'input' | 'until'>) => {
        running = start(args, { cwd, env: signedIn, ...options })
        return withoutToken(await running.finished, token)
      }

      const answer = async (): Promise<ChatResult> => {
        const instructions = claudeInstructionsFromElsewhere(computer)
        if (instructions.length > 0) return { ok: false, problem: 'managed', detail: `it also follows ${instructions.join(', ')}` }
        // Asked each time: Claude Code may have been updated or signed in elsewhere since the last message.
        const settings = await run(SETTINGS_ARGS, { input: SETTINGS_QUESTION, until: stdout => settingsAnswer(stdout) !== undefined })
        if (stopped) return { ok: false, problem: 'failed', detail: 'stopped' }
        const problem = settingsProblem(settings)
        if (problem) return { ok: false, ...problem }

        const mcpConfig = store.writeMcpConfig(astrid.origin, astrid.token)
        try {
          return readClaudeExit(await run(claudeArgs({ mcpConfig, resume, model, permissions, person }), { input }), model)
        } finally {
          store.removeMcpConfig(mcpConfig)
        }
      }

      return {
        finished: answer().catch((error: unknown): ChatResult =>
          ({ ok: false, problem: 'failed', detail: error instanceof Error ? error.message : String(error) })),
        kill: () => {
          stopped = true
          running?.kill()
        },
      }
    },
    problemReply: (problem, detail, model) =>
      problem === 'signed-out' && store.claudeToken() ? TOKEN_REFUSED_REPLY : problemReply(problem, detail, model),
  }
}
