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
 *   - settings for the whole computer, or from an organization, are read whatever the options say.
 *     They can add servers, hooks and a program to run on every answer (ADEV-1551). So Codex is
 *     asked what it follows before each message, and is not used if any of it is not ours.
 *
 * The person's sign-in is linked into that folder, never read or copied. Codex renews it through
 * the link, so there is one sign-in, not two that would put each other out. Only a symbolic link
 * will do: Codex cannot save a renewed sign-in to a file with a hard link, its own included.
 */

import { existsSync, lstatSync, mkdirSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { startProgram, type ProgramExit, type ProgramOptions, type StartProgram } from './chat-claude.js'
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

/** Where it runs and how it makes a link; injected by tests. */
interface Computer { symlink?: (target: string, path: string) => void; platform?: NodeJS.Platform }

const startCodex: StartProgram = (args, options) => startProgram('codex', args, options)

function jsonLines<T>(stdout: string): T[] {
  return stdout.split('\n').flatMap((line): T[] => {
    try {
      return line.startsWith('{') ? [JSON.parse(line) as T] : []
    } catch {
      // Cut off when it was stopped.
      return []
    }
  })
}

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

const codexHome = (store: ChatStore) => join(store.dir, 'codex')
const signInLink = (store: ChatStore) => join(codexHome(store), 'auth.json')

/**
 * Removes the helper's link to the person's sign-in; their own file stays. `hard` removes only what
 * 1.6.0 left on some Windows computers, so it is safe while another copy of the helper is answering.
 */
export function dropSignInLink(store: ChatStore, which: 'hard' | 'any'): void {
  const link = lstatSync(signInLink(store), { throwIfNoEntry: false })
  if (link && (which === 'any' || !link.isSymbolicLink())) rmSync(signInLink(store))
}

/**
 * The helper's home for Codex, with the person's sign-in linked into it when they have one.
 * Null when Windows does not let this person make the link; any other failure is thrown.
 */
export function prepareCodexHome(store: ChatStore, env: Env, { symlink = symlinkSync, platform = process.platform }: Computer = {}): string | null {
  const home = codexHome(store)
  mkdirSync(home, { recursive: true, mode: 0o700 })
  const theirs = join(env.CODEX_HOME || join(env.HOME || env.USERPROFILE || homedir(), '.codex'), 'auth.json')
  const linked = signInLink(store)
  const link = lstatSync(linked, { throwIfNoEntry: false })
  if (link?.isSymbolicLink() && readlinkSync(linked) === theirs) return home
  if (link) rmSync(linked)
  if (existsSync(theirs)) {
    try {
      symlink(theirs, linked)
    } catch (error) {
      // Windows allows it to administrators, and to everyone in Developer Mode.
      if (platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') return null
      throw error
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

/** Asks Codex which settings it follows, and what an administrator requires, in this folder. */
const settingsQuestion = (cwd: string) => [
  { id: 1, method: 'initialize', params: { clientInfo: { name: 'astrid', version: '1' } } },
  { method: 'initialized' },
  { id: 2, method: 'config/read', params: { includeLayers: true, cwd } },
  { id: 3, method: 'configRequirements/read' },
].map(message => `${JSON.stringify(message)}\n`).join('')

function settingsAnswers(stdout: string): { layers?: unknown; requirements?: unknown } | null {
  const results = new Map(jsonLines<{ id?: unknown; result?: object }>(stdout).map(({ id, result }) => [id, result]))
  return results.has(2) && results.has(3) ? { ...results.get(2), ...results.get(3) } : null
}

interface Layer { name: { type: string }; config: object; disabledReason?: string }

/** Its own home, which is told to be ignored anyway, and the options it is started with. */
const OWN_LAYERS = ['user', 'sessionFlags', 'packagedDefaults']

/** Where Codex takes settings from besides this helper, or null when it did not say. */
export function settingsFromElsewhere(stdout: string): string[] | null {
  const answers = settingsAnswers(stdout)
  if (!answers || !Array.isArray(answers.layers) || answers.requirements === undefined) return null
  const layers = answers.layers as Layer[]
  if (!layers.every(layer => typeof layer?.name?.type === 'string' && layer.config && typeof layer.config === 'object')) return null
  const others = layers.filter(({ name, config, disabledReason }) =>
    !OWN_LAYERS.includes(name.type) && !disabledReason && Object.keys(config).length > 0)
  return [...others.map(({ name }) => JSON.stringify(name)), ...(answers.requirements === null ? [] : ["an administrator's requirements"])]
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
  const events = jsonLines<CodexEvent>(exit.stdout)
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
    case 'managed':
      return "Codex on your computer also follows settings made for the whole computer or by your organization. I can't be sure they leave it with Astrid's tools only, so I didn't use it. Choose another agent for Messages in Astrid's settings."
    case 'unlinked':
      return "I couldn't use your Codex sign-in, because Windows doesn't let this helper link to it. Turn on Developer Mode in Windows settings, then send your message again."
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
export function codexChat({ store, env, start = startCodex, ...computer }: { store: ChatStore; env: Env; start?: StartProgram } & Computer): ChatHarness {
  return {
    name: 'codex',
    program: 'Codex',
    defaultModel: CODEX_DEFAULT_MODEL,
    allowsFolder: false,
    installed: async () => !(await start(['--version'], { cwd: store.workspace, env: withoutAstridKey(env), input: '' }).finished).notFound,
    start: ask => {
      const running = new Set<() => void>()
      let stopped = false

      const run = async (args: string[], options: { env: Env; input?: string; until?: ProgramOptions['until'] }): Promise<ProgramExit> => {
        if (stopped) return { code: null, stdout: '', stderr: 'stopped' }
        const codex = start(args, { cwd: ask.cwd, input: '', ...options })
        running.add(codex.kill)
        return codex.finished.finally(() => running.delete(codex.kill))
      }

      const answer = async (): Promise<ChatResult> => {
        const home = prepareCodexHome(store, env, computer)
        if (!home) return { ok: false, problem: 'unlinked', detail: 'the sign-in could not be linked' }
        const plain = { env: codexEnv(env, home) }
        // Asked each time: Codex may have been updated, set up or signed out since the last message.
        const [signIn, features, listing, settings] = await Promise.all([
          run(['login', 'status'], plain), run(['features', 'list'], plain), run(['debug', 'models'], plain),
          run(['app-server'], { ...plain, input: settingsQuestion(ask.cwd), until: stdout => settingsAnswers(stdout) !== null }),
        ])
        if (signIn.notFound) return readCodexExit(signIn)
        if (stopped) return { ok: false, problem: 'failed', detail: 'stopped' }
        if (signIn.code !== 0) return { ok: false, problem: 'signed-out', detail: '' }

        const elsewhere = settingsFromElsewhere(settings.stdout)
        if (!elsewhere) return { ok: false, problem: 'outdated', detail: 'it did not say which settings it follows' }
        if (elsewhere.length > 0) return { ok: false, problem: 'managed', detail: `it also follows ${elsewhere.join(', ')}` }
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
