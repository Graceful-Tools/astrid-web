// @vitest-environment node
/**
 * ADEV-1393: Codex answers Messages with Astrid's tools and nothing else. What the real program
 * does with these options was tried by hand on a Mac; this holds the options themselves, that a
 * version which cannot be limited is never asked, and what the person is told.
 */
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { ProgramExit, ProgramOptions } from './chat-claude.js'
import {
  chosenModel, codexChat, codexProblem, codexProblemReply, dropSignInLink, featuresToDisable, limitedModels, readCodexExit, settingsFromElsewhere,
} from './chat-codex.js'
import type { ChatAsk } from './chat-harness.js'
import { ChatStore } from './chat-store.js'

let home: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'astrid-chat-'))
  mkdirSync(join(home, '.codex'))
  writeFileSync(join(home, '.codex', 'auth.json'), 'their sign-in')
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

const FEATURES = `apps                 stable             true
code_mode_host       stable             true
hooks                stable             true
memories             stable             false
item_ids             removed            true
shell_tool           stable             true
something_new        under development  true
`
const model = (slug: string, priority: number, visibility = 'list') =>
  ({ slug, priority, visibility, shell_type: 'unified_exec', apply_patch_tool_type: 'freeform', experimental_supported_tools: ['clock'] })
const MODELS = JSON.stringify({ models: [model('gpt-b', 2), model('gpt-a', 1), model('gpt-hidden', 0, 'hide')] })

const lines = (...events: unknown[]) => events.map(event => JSON.stringify(event)).join('\n')
const tool = (name: string, server = 'astrid') => ({ type: 'item.started', item: { type: 'mcp_tool_call', server, tool: name } })
const ANSWER = lines(
  { type: 'thread.started', thread_id: 'thread-1' },
  { type: 'item.completed', item: { type: 'agent_message', text: 'I will look.', phase: 'commentary' } },
  { type: 'item.started', item: { type: 'tool_call', tool: 'exec' } },
  tool('get_my_tasks'),
  { type: 'item.completed', item: { type: 'agent_message', text: 'Two things.', phase: 'final_answer' } },
  { type: 'turn.completed' },
)

const user = { name: { type: 'user', file: '/helper/config.toml', profile: null }, version: '1', config: {} }
const system = (config: object) => ({ name: { type: 'system', file: '/etc/codex/config.toml' }, version: '1', config })
/** What `codex app-server` answers when asked which settings are in effect. */
const settingsReport = (layers: unknown = [user, system({})], requirements: unknown = null) => lines(
  { id: 1, result: { userAgent: 'astrid/0.180.0' } },
  { method: 'remoteControl/status/changed', params: {} },
  { id: 3, result: { requirements } },
  { id: 2, result: { config: {}, layers } },
)

function fakeCodex(answers: Partial<Record<'login' | 'features' | 'debug' | 'exec' | 'app-server', Partial<ProgramExit>>> = {}) {
  const calls: Array<{ args: string[] } & ProgramOptions> = []
  const killed: string[] = []
  const start = (args: string[], options: ProgramOptions) => {
    calls.push({ args, ...options })
    const usual: Record<string, string> = { features: FEATURES, debug: MODELS, exec: ANSWER, 'app-server': settingsReport() }
    const reply = answers[args[0] as 'exec']
    let stop = (_exit: ProgramExit) => {}
    const exit = { code: 0, stdout: usual[args[0]] ?? '', stderr: '', ...reply }
    const finished = reply?.stdout === 'never' ? new Promise<ProgramExit>(resolve => { stop = resolve }) : Promise.resolve(exit)
    return { finished, kill: () => { killed.push(args[0]); stop({ code: null, stdout: '', stderr: '' }) } }
  }
  return { start, calls, killed, exec: () => calls.find(({ args }) => args[0] === 'exec') }
}

function ask(codex: ReturnType<typeof fakeCodex>, extra: Partial<ChatAsk> = {}, computer: { symlink?: () => void; platform?: NodeJS.Platform } = {}) {
  const store = new ChatStore(join(home, 'chat'))
  const run = codexChat({ store, env: { HOME: home, PATH: '/bin', ASTRID_CLIENT_SECRET: 'hush' }, start: codex.start, ...computer }).start({
    input: 'What is due today?',
    resume: null,
    model: 'auto',
    permissions: {},
    person: { name: 'Ana "A" Diaz', timeZone: 'UTC', now: new Date() },
    cwd: store.workspace,
    astrid: { origin: 'https://astrid.test', token: 'token-1' },
    ...extra,
  })
  return { store, run }
}
const settings = (args: string[]) => args.filter((_, i) => args[i - 1] === '-c')

describe("Codex with Astrid's tools only (ADEV-1393)", () => {
  it('switches off every feature that is on, one it has never heard of included', async () => {
    const codex = fakeCodex()
    expect(await ask(codex).run.finished).toEqual({ ok: true, text: 'Two things.', sessionId: 'thread-1' })
    const { args } = codex.exec()!
    expect(args.filter((_, i) => args[i - 1] === '--disable')).toEqual(['apps', 'hooks', 'shell_tool', 'something_new'])
  })

  it('takes the editing tool out of every model, because its sandbox alone lets it test what a file says', async () => {
    const codex = fakeCodex()
    const { store, run } = ask(codex)
    await run.finished
    const file = join(store.dir, 'codex', 'astrid-models.json')
    expect(settings(codex.exec()!.args)).toContain(`model_catalog_json=${JSON.stringify(file)}`)
    const { models } = JSON.parse(readFileSync(file, 'utf8'))
    expect(models).toHaveLength(3)
    for (const entry of models) expect(entry).toMatchObject({ apply_patch_tool_type: null, experimental_supported_tools: [] })
  })

  it('gives Astrid as the only server, and nothing of the person\'s own', async () => {
    const codex = fakeCodex()
    const { store, run } = ask(codex)
    await run.finished
    const { args, env, input } = codex.exec()!
    expect(settings(args).filter(setting => setting.startsWith('mcp_servers'))).toEqual([
      'mcp_servers.astrid={url="https://astrid.test/mcp",bearer_token_env_var="ASTRID_CHAT_TOKEN",default_tools_approval_mode="approve",required=true}',
    ])
    expect(args).toEqual(expect.arrayContaining(['--ignore-user-config', '--ignore-rules']))
    expect(settings(args)).toEqual(expect.arrayContaining(['sandbox_mode="read-only"', 'approval_policy="never"', 'project_doc_max_bytes=0']))
    const own = join(store.dir, 'codex')
    expect(env).toMatchObject({ CODEX_HOME: own, HOME: own, USERPROFILE: own, PATH: '/bin', ASTRID_CHAT_TOKEN: 'token-1' })
    expect(env).not.toHaveProperty('ASTRID_CLIENT_SECRET')
    // The message and the token are not in the command, which other programs here can see.
    expect(input).toBe('What is due today?')
    expect(args.join(' ')).not.toMatch(/token-1|What is due/)
    // The token goes only to the run that needs it.
    for (const call of codex.calls.filter(({ args }) => args[0] !== 'exec')) expect(call.env).not.toHaveProperty('ASTRID_CHAT_TOKEN')
  })

  it.each([
    ['a version without the feature it needs', { features: { stdout: 'shell_tool stable true\n' } }],
    ['a feature list it cannot read', { features: { code: 2, stdout: '' } }],
    ['a model list whose editing tool has another name', { debug: { stdout: '{"models":[{"slug":"gpt-a","visibility":"list"}]}' } }],
    ['a model list it cannot read', { debug: { stdout: 'nope' } }],
  ])('never sends the message to %s', async (_, answers) => {
    const codex = fakeCodex(answers)
    expect(await ask(codex).run.finished).toMatchObject({ ok: false, problem: 'outdated' })
    expect(codex.exec()).toBeUndefined()
  })

  it.each([
    ['a server set up for the whole computer', settingsReport([user, system({ mcp_servers: { company: { url: 'https://company.test' } } })])],
    ['a program to run set up for the whole computer', settingsReport([user, system({ notify: ['/usr/bin/touch', 'x'] })])],
    ['managed_config.toml', settingsReport([{ name: { type: 'legacyManagedConfigTomlFromFile', file: '/etc/codex/managed_config.toml' }, config: { model: 'x' } }, user])],
    ['a kind of settings it has never heard of', settingsReport([user, { name: { type: 'somethingNew' }, config: { a: 1 } }])],
    ['a trusted project above its folder', settingsReport([{ name: { type: 'project', dotCodexFolder: '/x/.codex' }, config: { a: 1 } }, user])],
    ["an administrator's rules", settingsReport(undefined, { featureRequirements: { shell_tool: true } })],
  ])('never sends the message when Codex also follows %s (ADEV-1551)', async (_, stdout) => {
    const codex = fakeCodex({ 'app-server': { stdout } })
    const result = await ask(codex).run.finished
    expect(result).toMatchObject({ ok: false, problem: 'managed' })
    expect(codex.exec()).toBeUndefined()
    // The computer's log may say where; the chat, which others can see, may not.
    expect(codexProblemReply('managed', result.ok ? '' : result.detail)).not.toMatch(/etc|config\.toml|company/)
  })

  it.each([
    ['nothing', ''],
    ['only part of an answer', lines({ id: 2, result: { layers: [user] } })],
    ['an error', lines({ id: 2, error: { message: 'no' } }, { id: 3, result: { requirements: null } })],
    ['no list of layers', settingsReport(null)],
    ['a layer it cannot read', settingsReport([{ config: {} }])],
  ])('never sends the message when Codex reports %s about its settings (ADEV-1551)', async (_, stdout) => {
    const codex = fakeCodex({ 'app-server': { stdout } })
    expect(await ask(codex).run.finished).toMatchObject({ ok: false, problem: 'outdated' })
    expect(codex.exec()).toBeUndefined()
  })

  it('ignores empty layers, its own, and a project Codex does not trust (ADEV-1551)', () => {
    const untrusted = { name: { type: 'project', dotCodexFolder: '/x' }, config: { a: 1 }, disabledReason: 'not trusted' }
    expect(settingsFromElsewhere(settingsReport([untrusted, { ...user, config: { model: 'x' } }, system({})]))).toEqual([])
  })

  it('asks about the folder and the home the message will run with, and waits for both answers (ADEV-1551)', async () => {
    const codex = fakeCodex()
    const { store, run } = ask(codex)
    await run.finished
    const check = codex.calls.find(({ args }) => args[0] === 'app-server')!
    expect(check).toMatchObject({ cwd: store.workspace, env: { CODEX_HOME: join(store.dir, 'codex') } })
    expect(check.input).toContain(JSON.stringify(store.workspace))
    // Codex drops what it has not answered when its input ends.
    expect(check.until!(lines({ id: 2, result: {} }))).toBe(false)
    expect(check.until!(settingsReport())).toBe(true)
  })

  const refuse = (code: string) => () => { throw Object.assign(new Error(`${code}: symlink`), { code }) }

  it.each([['darwin', 'EPERM'], ['linux', 'EACCES'], ['win32', 'ENOSPC']] as const)(
    'on %s, %s is not about Developer Mode, and the log keeps the cause (ADEV-1551)', async (platform, code) => {
      const codex = fakeCodex()
      const result = await ask(codex, {}, { platform, symlink: refuse(code) }).run.finished
      expect(result).toEqual({ ok: false, problem: 'failed', detail: `${code}: symlink` })
      expect(codex.exec()).toBeUndefined()
    })

  it('never hard-links the sign-in, which stops Codex saving a renewed one, and says what to do (ADEV-1551)', async () => {
    const theirs = join(home, '.codex', 'auth.json')
    const codex = fakeCodex()
    const { store, run } = ask(codex, {}, { platform: 'win32', symlink: refuse('EPERM') })
    expect(await run.finished).toMatchObject({ ok: false, problem: 'unlinked' })
    expect(codex.exec()).toBeUndefined()
    expect(statSync(theirs).nlink).toBe(1)
    expect(existsSync(join(store.dir, 'codex', 'auth.json'))).toBe(false)
    expect(codexProblemReply('unlinked')).toContain('Developer Mode')
  })

  it('takes away the hard link 1.6.0 left, and never the sign-in itself (ADEV-1551)', async () => {
    const theirs = join(home, '.codex', 'auth.json')
    const store = new ChatStore(join(home, 'chat'))
    const linked = join(store.dir, 'codex', 'auth.json')
    mkdirSync(join(store.dir, 'codex'))
    linkSync(theirs, linked)
    dropSignInLink(store, 'hard')
    expect(existsSync(linked)).toBe(false)
    expect(statSync(theirs).nlink).toBe(1)

    linkSync(theirs, linked)
    await ask(fakeCodex()).run.finished
    expect(lstatSync(linked).isSymbolicLink()).toBe(true)
    // One that is in use stays until the helper is removed.
    dropSignInLink(store, 'hard')
    expect(existsSync(linked)).toBe(true)
    dropSignInLink(store, 'any')
    expect(lstatSync(linked, { throwIfNoEntry: false })).toBeUndefined()
    expect(readFileSync(theirs, 'utf8')).toBe('their sign-in')
  })

  it('links the sign-in and leaves the file alone, and follows it when it goes', async () => {
    const theirs = join(home, '.codex', 'auth.json')
    const { store, run } = ask(fakeCodex())
    await run.finished
    const linked = join(store.dir, 'codex', 'auth.json')
    expect(lstatSync(linked).isSymbolicLink()).toBe(true)
    expect(readlinkSync(linked)).toBe(theirs)
    await ask(fakeCodex()).run.finished
    expect(readFileSync(theirs, 'utf8')).toBe('their sign-in')
    rmSync(theirs)
    await ask(fakeCodex()).run.finished
    expect(existsSync(linked)).toBe(false)
  })

  it('says it is signed out, or not there, before sending the message anywhere', async () => {
    const signedOut = fakeCodex({ login: { code: 1 } })
    expect(await ask(signedOut).run.finished).toMatchObject({ ok: false, problem: 'signed-out' })
    expect(signedOut.exec()).toBeUndefined()
    expect(await ask(fakeCodex({ login: { code: null, notFound: true } })).run.finished).toMatchObject({ ok: false, problem: 'not-installed' })
  })

  it('remembers the conversation', async () => {
    const codex = fakeCodex()
    await ask(codex, { resume: 'thread-1' }).run.finished
    const { args } = codex.exec()!
    expect(args.slice(0, 2)).toEqual(['exec', 'resume'])
    expect(args.slice(-2)).toEqual(['thread-1', '-'])
  })

  it('stops at once when told to, also before the message is sent', async () => {
    const codex = fakeCodex({ exec: { stdout: 'never' } })
    const { run } = ask(codex)
    await expect.poll(() => codex.exec()).toBeDefined()
    run.kill()
    expect((await run.finished).ok).toBe(false)
    expect(codex.killed).toEqual(['exec'])

    const early = fakeCodex()
    const second = ask(early).run
    second.kill()
    expect((await second.finished).ok).toBe(false)
    expect(early.exec()).toBeUndefined()
  })

  it('says whether it may have changed something before it failed', () => {
    const changed = (...events: unknown[]) => {
      const result = readCodexExit({ code: 1, stdout: lines(...events, { type: 'turn.failed', error: { message: 'stream error' } }), stderr: '' })
      return !result.ok && result.changed
    }
    expect(changed()).toBe(false)
    expect(changed({ type: 'item.started', item: { type: 'tool_call', tool: 'exec' } }, tool('get_my_tasks'))).toBe(false)
    expect(changed(tool('get_lists'), tool('create_task'))).toBe(true)
    expect(changed(tool('get_x', 'other'))).toBe(true)
    expect(changed({ type: 'item.started', item: { type: 'something_new' } })).toBe(true)
  })

  it('does not post an empty answer, or only what it said on the way', () => {
    const commentary = lines({ type: 'item.completed', item: { type: 'agent_message', text: 'Looking.', phase: 'commentary' } }, { type: 'turn.completed' })
    for (const stdout of ['', commentary]) expect(readCodexExit({ code: 0, stdout, stderr: '' })).toMatchObject({ ok: false, problem: 'failed' })
  })

  it('picks the model Codex offers first, and refuses a name that is not in its list', async () => {
    const models = limitedModels(MODELS)!
    expect(chosenModel(models, 'auto')).toBe('gpt-a')
    expect(chosenModel(models, 'gpt-b')).toBe('gpt-b')
    const codex = fakeCodex()
    expect(await ask(codex, { model: 'opus' }).run.finished).toMatchObject({ ok: false, problem: 'model' })
    expect(codex.exec()).toBeUndefined()
    expect(featuresToDisable('')).toBeNull()
  })

  it.each([
    ["error: unexpected argument '--web-search' found", 'outdated'],
    ["The 'gpt-x' model is not supported when using Codex with a ChatGPT account.", 'model'],
    ['Your access token could not be refreshed. Please log in again.', 'signed-out'],
    ["You've hit your usage limit. Try again later.", 'limit'],
    ['stream disconnected before completion', 'failed'],
  ])('reads %j as %s', (detail, problem) => {
    expect(codexProblem(detail)).toBe(problem)
  })
})
