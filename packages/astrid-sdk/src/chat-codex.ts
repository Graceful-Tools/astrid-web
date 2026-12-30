/**
 * One reply from the person's own Codex (ADEV-1393), through the `codex` command they installed.
 *
 * Astrid's tools and nothing else, tried with the real program (0.180.0) on a Mac:
 *   - every optional feature the program lists is switched off but the one that runs its tool
 *     calls, so a feature added later is off too. That leaves out its shell, images, web, apps,
 *     plugins, hooks, memories and other agents;
 *   - its editing tool cannot be switched off that way. The sandbox stops it writing, but it
 *     still reads a file to compare it, which tells the model whether a line is in any file here.
 *     So it is taken out of the list of models Codex is given;
 *   - the helper has a home folder of its own for Codex. The person's `~/.codex/AGENTS.md` is
 *     read even with `--ignore-user-config`, and a skill in `~/.agents` by its name alone;
 *   - Astrid's is the only server given.
 *
 * The person's sign-in is linked into that folder, never read or copied. Codex renews it through
 * the link, so there is one sign-in, not two that would put each other out.
 */

import { existsSync, linkSync, lstatSync, mkdirSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { startProgram, type ProgramExit, type StartProgram } from './chat-claude.js'
import {
  chatInstructions,
  onlyReads,
  withoutAstridKey,
  type ChatAsk,
  type ChatHarness,
  type ChatProblem,
  type ChatResult,
  type Env,
} from './chat-harness.js'
import { CHAT_PACKAGE } from './chat-service.js'
import type { ChatStore } from './chat-store.js'

/** The first model in Codex's own list, which is the one it offers first. */
export const CODEX_DEFAULT_MODEL = 'auto'
const ASTRID_SERVER = 'astrid'
const TOKEN_VARIABLE = 'ASTRID_CHAT_TOKEN'
/** Runs the script a tool call arrives in: no files, no network, only the tools it is given. */
const NEEDED_FEATURE = 'code_mode_host'
const EDITING_TOOL = 'apply_patch_tool_type'

const startCodex: StartProgram = (args, options) => startProgram('codex', args, options)

/** Codex and anything it looks up by the home folder see the helper's own, not the person's. */
export function codexEnv(env: Env, home: string, token?: string): Env {
  return {
    ...withoutAstridKey(env),
    CODEX_HOME: home,
    HOME: home,
    USERPROFILE: home,
    ...(token ? { [TOKEN_VARIABLE]: token } : {}),
  }
}

/** The helper's home for Codex, with the person's sign-in linked into it when they have one. */
export function prepareCodexHome(store: ChatStore, env: Env): string {
  const home = join(store.dir, 'codex')
  mkdirSync(home, { recursive: true, mode: 0o700 })
  const theirs = join(env.CODEX_HOME || join(env.HOME || env.USERPROFILE || homedir(), '.codex'), 'auth.json')
  const linked = join(home, 'auth.json')
  const link = lstatSync(linked, { throwIfNoEntry: false })
  if (link?.isSymbolicLink() && readlinkSync(linked) === theirs) return home
  if (link) rmSync(linked)
  if (existsSync(theirs)) {
    try {
      symlinkSync(theirs, linked)
    } catch {
      // Windows lets only some people make the first kind.
      linkSync(theirs, linked)
    }
  }
  return home
}

/** The features to switch off, or null when this version does not have the one that is needed. */
export function featuresToDisable(listing: string): string[] | null {
  const features = listing.split('\n').map(line => /^(\w[\w.]*)\s+(.+?)\s+(true|false)\s*$/.exec(line)).filter(match => match !== null)
  if (!features.some(([, name]) => name === NEEDED_FEATURE)) return null
  return features
    .filter(([, name, stage, on]) => on === 'true' && stage !== 'removed' && name !== NEEDED_FEATURE)
    .map(([, name]) => name)
}

type Model = Record<string, unknown> & { slug: string; visibility?: string; priority?: number }

/** Codex's list of models without its editing tool, or null when the list is not one this knows how to limit. */
export function limitedModels(listing: string): { models: Model[] } | null {
  try {
    const list = JSON.parse(listing) as { models: Model[] }
    // If the setting has another name in some version, removing it here would do nothing.
    if (list.models.length === 0 || !list.models.every(model => EDITING_TOOL in model)) return null
    return { ...list, models: list.models.map(model => ({ ...model, [EDITING_TOOL]: null, experimental_supported_tools: [] })) }
  } catch {
    return null
  }
}

export function chosenModel({ models }: { models: Model[] }, model: string): string | null {
  if (model !== CODEX_DEFAULT_MODEL) return models.find(({ slug }) => slug === model)?.slug ?? null
  const offered = models.filter(({ visibility }) => visibility === 'list')
  return offered.sort((a, b) => (a.priority ?? Infinity) - (b.priority ?? Infinity))[0]?.slug ?? null
}

export function codexArgs({ resume, permissions, person, astrid }: ChatAsk, options: { model: string; modelsFile: string; disable: string[] }): string[] {
  // Values are TOML, which reads a JSON string as it is.
  const settings: Record<string, string> = {
    sandbox_mode: '"read-only"',
    approval_policy: '"never"',
    project_doc_max_bytes: '0',
    'skills.include_instructions': 'false',
    'skills.bundled.enabled': 'false',
    cli_auth_credentials_store: '"file"',
    model_catalog_json: JSON.stringify(options.modelsFile),
    developer_instructions: JSON.stringify(chatInstructions(permissions, person)),
    [`mcp_servers.${ASTRID_SERVER}`]:
      `{url=${JSON.stringify(`${astrid.origin}/mcp`)},bearer_token_env_var="${TOKEN_VARIABLE}",default_tools_approval_mode="approve",required=true}`,
  }
  return [
    'exec',
    ...(resume ? ['resume'] : []),
    '--json',
    '--ignore-user-config',
    '--ignore-rules',
    '--skip-git-repo-check',
    '--web-search', 'disabled',
    '--model', options.model,
    ...options.disable.flatMap(feature => ['--disable', feature]),
    ...Object.entries(settings).flatMap(([name, value]) => ['-c', `${name}=${value}`]),
    ...(resume ? [resume] : []),
    // The message comes on stdin.
    '-',
  ]
}

export function codexProblem(detail: string): ChatProblem {
  if (/unexpected argument|unrecognized|unknown feature|requires a newer version/i.test(detail)) return 'outdated'
  if (/model.*(not supported|does not exist|not available|not found)/i.test(detail)) return 'model'
  if (/not logged in|log ?in again|sign(ed)? ?(in again|out)|refresh token|unauthorized|\b401\b/i.test(detail)) return 'signed-out'
  if (/usage limit|rate.?limit|quota|limit (reached|exceeded)|\b429\b/i.test(detail)) return 'limit'
  return 'failed'
}

interface CodexEvent {
  type?: string
  thread_id?: unknown
  message?: unknown
  error?: { message?: unknown } | null
  item?: { type?: string; text?: unknown; phase?: unknown; server?: unknown; tool?: unknown }
}

/** What Codex reports that changes nothing. `tool_call` is the script; what it uses has its own item. */
const HARMLESS_ITEMS = ['agent_message', 'reasoning', 'error', 'tool_call', 'todo_list']

function mayHaveChanged(events: CodexEvent[]): boolean {
  return events.some(({ item }) => {
    if (!item || HARMLESS_ITEMS.includes(item.type ?? '')) return false
    return !(item.type === 'mcp_tool_call' && item.server === ASTRID_SERVER && onlyReads(String(item.tool)))
  })
}

export function readCodexExit(exit: ProgramExit): ChatResult {
  if (exit.notFound) return { ok: false, problem: 'not-installed', detail: '' }
  const events = exit.stdout.split('\n').flatMap((line): CodexEvent[] => {
    try {
      return line.startsWith('{') ? [JSON.parse(line) as CodexEvent] : []
    } catch {
      // Cut off when it was stopped.
      return []
    }
  })
  const said = events.flatMap(({ type, item }) =>
    type === 'item.completed' && item?.type === 'agent_message' && typeof item.text === 'string' && item.phase !== 'commentary' ? [item.text.trim()] : [])
  const text = said.at(-1)
  if (exit.code === 0 && text && events.some(({ type }) => type === 'turn.completed')) {
    const thread = events.find(({ type }) => type === 'thread.started')?.thread_id
    return { ok: true, text, sessionId: typeof thread === 'string' ? thread : null }
  }
  const reported = events.flatMap(({ type, error, message }) =>
    type === 'turn.failed' ? [error?.message] : type === 'error' ? [message] : []).filter(value => typeof value === 'string')
  const detail = reported.at(-1) ?? exit.stderr.trim().slice(-500)
  return { ok: false, problem: codexProblem(detail), detail, changed: mayHaveChanged(events) }
}

/** What the person reads in the chat. Never the raw error: others in the list can see it. */
export function codexProblemReply(problem: ChatProblem, _detail = '', model = CODEX_DEFAULT_MODEL): string {
  switch (problem) {
    case 'not-installed':
      return "I couldn't find Codex on your computer. Install it, sign in, then send your message again."
    case 'outdated':
      return "This version of Codex on your computer can't be limited to Astrid's tools, so I didn't use it. Run `codex update`, then send your message again."
    case 'signed-out':
      return "Codex on your computer isn't signed in. Run `codex login` there, then send your message again."
    case 'model':
      return `Codex on your computer can't use the model \`${model}\`. Your plan may not include it, or the name may be wrong. To use the one Codex offers first, run this there, then send your message again:\n\n\`npx --yes --package=${CHAT_PACKAGE} astrid-agent chat --install --harness codex --model ${CODEX_DEFAULT_MODEL}\``
    case 'limit':
      return 'Your ChatGPT plan has reached its Codex usage limit. Send your message again once it resets.'
    case 'timeout':
      return 'This took too long, so I stopped. Try asking for something smaller.'
    case 'failed':
      return "Codex stopped with an error on your computer, so I couldn't answer. The log there says why."
  }
}

/** Codex as an agent that answers Messages. */
export function codexChat({ store, env, start = startCodex }: { store: ChatStore; env: Env; start?: StartProgram }): ChatHarness {
  return {
    name: 'codex',
    program: 'Codex',
    defaultModel: CODEX_DEFAULT_MODEL,
    allowsFolder: false,
    installed: async () => !(await start(['--version'], { cwd: store.workspace, env: withoutAstridKey(env), input: '' }).finished).notFound,
    start: ask => {
      const running = new Set<() => void>()
      let stopped = false

      const run = async (args: string[], options: { env: Env; input?: string }): Promise<ProgramExit> => {
        if (stopped) return { code: null, stdout: '', stderr: 'stopped' }
        const codex = start(args, { cwd: ask.cwd, env: options.env, input: options.input ?? '' })
        running.add(codex.kill)
        return codex.finished.finally(() => running.delete(codex.kill))
      }

      const answer = async (): Promise<ChatResult> => {
        const home = prepareCodexHome(store, env)
        const plain = { env: codexEnv(env, home) }
        // Asked each time: Codex may have been updated, or signed out, since the last message.
        const [signIn, features, listing] = await Promise.all([
          run(['login', 'status'], plain), run(['features', 'list'], plain), run(['debug', 'models'], plain),
        ])
        if (signIn.notFound) return readCodexExit(signIn)
        if (stopped) return { ok: false, problem: 'failed', detail: 'stopped' }
        if (signIn.code !== 0) return { ok: false, problem: 'signed-out', detail: '' }

        const disable = featuresToDisable(features.stdout)
        const models = limitedModels(listing.stdout)
        if (!disable || !models) return { ok: false, problem: 'outdated', detail: 'its tools cannot be limited' }
        const model = chosenModel(models, ask.model)
        if (!model) return { ok: false, problem: 'model', detail: `${ask.model} is not in its list of models` }

        const modelsFile = join(home, 'astrid-models.json')
        const draft = `${modelsFile}.${process.pid}.tmp`
        writeFileSync(draft, JSON.stringify(models), { mode: 0o600 })
        renameSync(draft, modelsFile)
        return readCodexExit(await run(codexArgs(ask, { model, modelsFile, disable }), {
          env: codexEnv(env, home, ask.astrid.token), input: ask.input,
        }))
      }

      return {
        finished: answer().catch((error: unknown): ChatResult =>
          ({ ok: false, problem: 'failed', detail: error instanceof Error ? error.message : String(error) })),
        kill: () => {
          stopped = true
          for (const kill of running) kill()
        },
      }
    },
    problemReply: codexProblemReply,
  }
}
