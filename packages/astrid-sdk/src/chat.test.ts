// @vitest-environment node
/**
 * ADEV-1285: `astrid-agent chat` answers Messages through the Claude Code on this
 * computer: one reply per message, a conversation it remembers, and nothing
 * allowed that the person did not allow.
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { claudeArgs, problemReply, readClaudeExit, startClaude, type ClaudeExit, type StartClaude } from './chat-claude.js'
import { chatServicePlist } from './chat-service.js'
import { defaultChatDir } from './chat-store.js'
import { runCli } from './cli.js'

const KEY = { ASTRID_CLIENT_ID: 'client-1', ASTRID_CLIENT_SECRET: 'hush' }
const LINUX_STATE = ['.local', 'state', 'astrid', 'chat']

let home: string
beforeEach(() => {
  vi.useFakeTimers()
  home = mkdtempSync(join(tmpdir(), 'astrid-chat-'))
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(home, { recursive: true, force: true })
})

/** The server's side of ADEV-1284, as far as the helper can see it. */
function fakeAstrid() {
  const server = {
    pending: [] as Array<{ messageId: string; channelId: string; listId: string | null; content: string }>,
    calls: [] as string[],
    checkIns: [] as object[],
    replies: [] as Array<{ messageId: string; content: string }>,
    enabled: true,
    person: undefined as undefined | { name: string | null },
    claimAnswer: 200,
    heartbeatAnswer: 200,
    replyFailures: 0,
    keyRefused: false,
    push: null as null | ((event: object) => void),
    say(messageId: string, content: string, channelId = 'c1', listId: string | null = null) {
      server.pending.push({ messageId, channelId, listId, content })
    },
  }
  const json = (status: number, body: object = {}) => new Response(JSON.stringify(body), { status })
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    if (path === '/api/v1/oauth/token') return server.keyRefused ? json(401) : json(200, { access_token: 'token-1', expires_in: 3600 })
    if (path === '/api/sse') {
      return new Response(new ReadableStream({
        start(controller) {
          server.push = event => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`))
          init?.signal?.addEventListener('abort', () => controller.error(new Error('aborted')))
        },
      }))
    }
    if (path === '/api/v1/chat/computer') {
      server.calls.push('check-in')
      server.checkIns.push(body)
      return json(200, { enabled: server.enabled, checkInSeconds: 45, pending: server.pending, person: server.person })
    }
    const messageId = path.split('/').pop()!
    server.calls.push(`${body.action} ${messageId}`)
    if (body.action === 'claim') return json(server.claimAnswer, { claimToken: `claim-${messageId}`, renewSeconds: 20 })
    if (body.action === 'heartbeat') return json(server.heartbeatAnswer)
    if (body.action === 'reply') {
      if (server.replyFailures-- > 0) return json(503)
      server.pending = server.pending.filter(message => message.messageId !== messageId)
      server.replies.push({ messageId, content: body.content })
      return json(201)
    }
    return json(200)
  }
  return { server, fetch: fetchImpl as typeof fetch }
}

type Run = { args: string[]; cwd: string; env: Record<string, string | undefined>; input: string; mcp: string; killed: boolean }
const said = (result: string, session = 's1', extra: object = {}): ClaudeExit =>
  ({ code: 0, stdout: JSON.stringify({ type: 'result', result, session_id: session, ...extra }), stderr: '' })
/** What Claude Code has printed, a line for each message, once it used these tools. */
const used = (...tools: string[]) => tools
  .map(name => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Hm.' }, { type: 'tool_use', name, input: {} }] } }))
  .join('\n')
const broke = (stderr: string): ClaudeExit => ({ code: 1, stdout: '', stderr })

const UNMANAGED = JSON.stringify({ type: 'control_response', response: { subtype: 'success', response: { sources: [], served_settings_state: 'ok' } } })

/** Claude Code giving these answers in order; one that is null works until it is stopped. */
function fakeClaude(...answers: Array<ClaudeExit | null>) {
  const runs: Run[] = []
  const start: StartClaude = (args, options) => {
    if (args[0] === '--version') return { finished: Promise.resolve({ code: 0, stdout: '3.0.0', stderr: '' }), kill: () => undefined }
    // Asked before each message (ADEV-1552); chat-managed.test.ts has the other answers.
    if (options.input.includes('get_settings')) return { finished: Promise.resolve({ code: 0, stdout: UNMANAGED, stderr: '' }), kill: () => undefined }
    const run: Run = { args, ...options, mcp: readFileSync(args[args.indexOf('--mcp-config') + 1], 'utf8'), killed: false }
    runs.push(run)
    const next = answers.shift()
    if (next === undefined) throw new Error('unexpected Claude Code run')
    let stop = (_exit: ClaudeExit) => {}
    const finished = next ? Promise.resolve(next) : new Promise<ClaudeExit>(resolve => { stop = resolve })
    return { finished, kill: () => { run.killed = true; stop({ code: null, stdout: '', stderr: '' }) } }
  }
  return { runs, start }
}

function helper(astrid: ReturnType<typeof fakeAstrid>, claude: ReturnType<typeof fakeClaude>, argv: string[] = [], io: object = {}) {
  const stop = new AbortController()
  const lines: string[] = []
  const exit = runCli(['chat', ...argv], {
    env: { HOME: home, ASTRID_API_URL: 'https://astrid.test', ...KEY },
    fetch: astrid.fetch,
    startClaude: claude.start,
    platform: 'linux',
    signal: stop.signal,
    stdout: line => lines.push(line),
    stderr: line => lines.push(line),
    ...io,
  })
  return { lines, exit, stop: async () => { stop.abort(); await vi.advanceTimersByTimeAsync(0); return exit } }
}
const pass = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

describe('answering (ADEV-1285)', () => {
  it('answers what was sent while the computer was off, and remembers the conversation after a restart', async () => {
    const astrid = fakeAstrid()
    const claude = fakeClaude(said('Two things.'), said('The first one.'), said('Hello.', 's2'))
    astrid.server.say('m1', 'What is due today?')
    const first = helper(astrid, claude)
    await pass()
    expect(astrid.server.replies).toEqual([{ messageId: 'm1', content: 'Two things.' }])
    expect(await first.stop()).toBe(0)

    astrid.server.say('m2', 'Which matters more?')
    astrid.server.say('m3', 'Hi', 'another-conversation')
    const second = helper(astrid, claude)
    await pass()
    await second.stop()
    const resumed = claude.runs.map(({ args }) => (args.includes('--resume') ? args[args.indexOf('--resume') + 1] : null))
    expect(resumed).toEqual([null, 's1', null])
    expect(astrid.server.replies.map(reply => reply.messageId)).toEqual(['m1', 'm2', 'm3'])
  })

  it('says which agent answers here when it checks in, before any message (ADEV-1761)', async () => {
    const astrid = fakeAstrid()
    const running = helper(astrid, fakeClaude())
    await pass()
    await running.stop()
    // The first only tries the key, while setting up may still stop. The next is the helper, running.
    const [triesKey, onceRunning]= astrid.server.checkIns
    expect(triesKey).not.toHaveProperty('harness')
    expect(onceRunning).toMatchObject({ computerId: expect.any(String), harness: 'claude' })
  })

  it('starts at once on a live event, and on the timer without one', async () => {
    const astrid = fakeAstrid()
    const claude = fakeClaude(said('One.'), said('Two.'))
    const running = helper(astrid, claude)
    await pass(5_000)
    astrid.server.say('m1', 'First')
    astrid.server.push!({ type: 'chat_computer_updated', data: { state: 'waiting' } })
    await pass()
    expect(astrid.server.replies).toHaveLength(1)

    astrid.server.say('m2', 'Second')
    await pass(44_000)
    expect(astrid.server.replies).toHaveLength(1)
    await pass(1_500)
    expect(astrid.server.replies).toHaveLength(2)
    await running.stop()
  })

  it('renews its claim while Claude Code works, and gives the message back when stopped', async () => {
    const astrid = fakeAstrid()
    const claude = fakeClaude(null)
    astrid.server.say('m1', 'Take your time')
    const running = helper(astrid, claude)
    await pass(41_000)
    expect(astrid.server.calls.filter(call => call === 'heartbeat m1')).toHaveLength(2)
    expect(await running.stop()).toBe(0)
    expect(claude.runs[0].killed).toBe(true)
    expect(astrid.server.calls.at(-1)).toBe('release m1')
    expect(astrid.server.replies).toEqual([])
  })

  it('says nothing when another computer has the message, before or during the work', async () => {
    const astrid = fakeAstrid()
    const claude = fakeClaude(null)
    astrid.server.claimAnswer = 409
    astrid.server.say('m1', 'Hello')
    const running = helper(astrid, claude)
    await pass()
    expect(claude.runs).toHaveLength(0)

    astrid.server.claimAnswer = 200
    astrid.server.heartbeatAnswer = 409
    await pass(45_000)
    expect(claude.runs).toHaveLength(1)
    astrid.server.pending = []
    await pass(20_000)
    expect(claude.runs[0].killed).toBe(true)
    expect(astrid.server.replies).toEqual([])
    await running.stop()
  })

  it('sends the same answer again when the network drops it, without asking Claude Code twice', async () => {
    const astrid = fakeAstrid()
    const claude = fakeClaude(said('Here.'))
    astrid.server.replyFailures = 2
    astrid.server.say('m1', 'Hello')
    const running = helper(astrid, claude)
    await pass(10_000)
    expect(astrid.server.replies).toEqual([{ messageId: 'm1', content: 'Here.' }])
    await running.stop()
  })

  it('starts a new session when the old one cannot be resumed', async () => {
    const astrid = fakeAstrid()
    const claude = fakeClaude(said('One.'), broke('No conversation found with session ID: s1'), said('Two.', 's2'))
    astrid.server.say('m1', 'First')
    const running = helper(astrid, claude)
    await pass()
    astrid.server.say('m2', 'Second')
    await pass(46_000)
    expect(astrid.server.replies.at(-1)).toEqual({ messageId: 'm2', content: 'Two.' })
    expect(claude.runs[2].args).not.toContain('--resume')
    await running.stop()
  })

  it('tries an unexplained failure once more, then says so without the raw error', async () => {
    const astrid = fakeAstrid()
    const claude = fakeClaude(broke('secret path /Users/x'), broke('secret path /Users/x'))
    astrid.server.say('m1', 'Hello')
    const running = helper(astrid, claude)
    await pass(10_000)
    expect(astrid.server.replies).toEqual([])
    await pass(130_000)
    expect(astrid.server.replies).toEqual([{ messageId: 'm1', content: problemReply('failed') }])
    expect(astrid.server.replies[0].content).not.toContain('/Users/x')
    await running.stop()
  })

  it('does not start over in a new session once a task may have changed (ADEV-1485)', async () => {
    const astrid = fakeAstrid()
    const claude = fakeClaude(said('One.'), { ...broke('overloaded'), stdout: used('mcp__astrid__get_lists', 'mcp__astrid__create_task') })
    astrid.server.say('m1', 'First')
    const running = helper(astrid, claude)
    await pass()
    astrid.server.say('m2', 'Add milk')
    await pass(200_000)
    expect(claude.runs).toHaveLength(2)
    expect(astrid.server.replies.at(-1)!.content).toContain('may have changed some of your tasks')
    await running.stop()
  })

  it('stops a run that takes too long and says so', async () => {
    const astrid = fakeAstrid()
    const claude = fakeClaude(null)
    astrid.server.say('m1', 'Everything')
    const running = helper(astrid, claude)
    await pass(10 * 60_000 + 1_000)
    expect(astrid.server.replies[0].content).toContain('took too long')
    await running.stop()
  })
})

describe('what Claude Code may do (ADEV-1285)', () => {
  const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1]

  it("gets Astrid's tools only, in an empty folder, with the message on stdin and no Astrid key", async () => {
    const astrid = fakeAstrid()
    const claude = fakeClaude(said('Done.'))
    const text = '--dangerously-skip-permissions $(rm -rf ~)'
    astrid.server.say('m1', text, 'c1', 'list-9')
    const running = helper(astrid, claude)
    await pass()
    await running.stop()

    const [run] = claude.runs
    expect(run.input).toContain(text)
    expect(run.input).toContain('list-9')
    expect(run.args.join(' ')).not.toContain('rm -rf')
    expect(run.args).toEqual(expect.arrayContaining(['--restricted', '--strict-mcp-config']))
    expect(run.args).not.toContain('--bare')
    expect(after(run.args, '--tools')).toBe('')
    expect(after(run.args, '--allowedTools')).toBe('mcp__astrid')
    expect(after(run.args, '--permission-mode')).toBe('dontAsk')
    expect(after(run.args, '--permission-prompts')).toBe('none')
    expect(readdirSync(run.cwd)).toEqual([])
    expect(run.cwd.startsWith(home)).toBe(true)
    expect(Object.keys(run.env).filter(name => name.startsWith('ASTRID_'))).toEqual([])
    expect(JSON.parse(run.mcp).mcpServers.astrid.url).toBe('https://astrid.test/mcp')
    // The file held a token, so it does not outlive the run.
    expect(existsSync(after(run.args, '--mcp-config'))).toBe(false)
  })

  it('works on files, and runs commands, only where each was allowed', () => {
    const person = { timeZone: 'UTC', now: new Date(0) }
    const tools = (permissions: object) => after(claudeArgs({ mcpConfig: 'm', resume: null, model: 'opus', permissions, person }), '--tools').split(',')
    expect(tools({ folder: '/work' })).toEqual(['Read', 'Glob', 'Grep', 'Edit', 'Write'])
    expect(tools({ folder: '/work', commands: true })).toContain('Bash')
    expect(tools({ commands: true })).toEqual([''])
  })

  it("is told who is asking, their day and time zone, and never to ask for an ID (ADEV-1364)", async () => {
    const now = new Date('2026-12-29T03:00:00Z')
    const told = after(
      claudeArgs({ mcpConfig: 'm', resume: null, model: 'opus', permissions: {}, person: { name: 'Jon\n"Paris"', timeZone: 'America/Los_Angeles', now } }),
      '--append-system-prompt',
    )
    expect(told).toContain('name is "Jon \\"Paris\\""')
    expect(told).toContain('Today is Monday, December 28, 2026')
    expect(told).toContain('use get_my_tasks with timeZone America/Los_Angeles')
    expect(told).toContain('give a short reason for each one you name')
    expect(told).toContain('Never ask for an ID')

    // The name comes from Astrid; one that does not send it still gets an answer.
    for (const person of [{ name: 'Jon Paris' }, undefined]) {
      const astrid = fakeAstrid()
      astrid.server.person = person
      const claude = fakeClaude(said('Pay rent.'))
      astrid.server.say('m1', 'What are my three most important tasks today?')
      const running = helper(astrid, claude)
      await pass()
      await running.stop()
      expect(astrid.server.replies).toHaveLength(1)
      expect(after(claude.runs[0].args, '--append-system-prompt').includes('"Jon Paris"')).toBe(!!person)
    }
  })

  it('refuses commands without a folder, and a folder that is not there', async () => {
    for (const argv of [['--allow-commands'], ['--folder', join(home, 'missing')]]) {
      const run = helper(fakeAstrid(), fakeClaude(), argv)
      expect(await run.exit).toBe(1)
    }
  })

  it('says in the reply what was not allowed', () => {
    const result = readClaudeExit(said('I could not check.', 's1', { permission_denials: [{ tool_name: 'Bash' }, { tool_name: 'Bash' }] }))
    expect(result).toMatchObject({ ok: true, text: 'I could not check.\n\n_Not allowed here, so not done: Bash._' })
  })
})

describe('which model answers (ADEV-1365)', () => {
  /** One message answered by a helper started with these arguments. */
  async function askedWith(argv: string[], exit = said('Done.')) {
    const astrid = fakeAstrid()
    const claude = fakeClaude(exit)
    astrid.server.say('m1', 'Hello')
    const running = helper(astrid, claude, argv)
    await pass()
    await running.stop()
    const [{ args, env }] = claude.runs
    return { model: args[args.indexOf('--model') + 1], env, reply: astrid.server.replies[0].content }
  }

  it('is Opus, or the one asked for, and Claude Code may not swap it by itself', async () => {
    const usual = await askedWith([])
    expect(usual.model).toBe('opus')
    expect(usual.env).toMatchObject({ CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK: '1' })
    expect((await askedWith(['--model', 'claude-sonnet-5-6[1m]'])).model).toBe('claude-sonnet-5-6[1m]')
    // A choice for one window is not kept.
    expect((await askedWith([])).model).toBe('opus')
  })

  it('keeps the model it was set up with across restarts and another --install, until it is changed', async () => {
    expect((await askedWith(['--install', '--model', 'sonnet'])).model).toBe('sonnet')
    expect((await askedWith([])).model).toBe('sonnet')
    expect((await askedWith(['--install'])).model).toBe('sonnet')
    expect((await askedWith(['--install', '--model', 'opus'])).model).toBe('opus')
    expect((await askedWith([])).model).toBe('opus')
  })

  it('refuses a name that could be read as anything else', async () => {
    for (const name of ['-p', 'opus --bare', '$(id)', '']) {
      const run = helper(fakeAstrid(), fakeClaude(), ['--model', name])
      expect(await run.exit).toBe(1)
      expect(run.lines.join()).toContain('--model')
    }
  })

  it.each([
    'Claude Opus is not available with the Claude Pro plan. If you have updated your subscription plan recently, run /logout and /login for the plan to take effect.',
    "There's an issue with the selected model (opus). It may not exist or you may not have access to it. Run --model to pick a different model.",
  ])('says so, and how to change it, when it cannot be used: %s', async text => {
    const { reply } = await askedWith([], { ...said(text, 's1', { is_error: true }), code: 1 })
    expect(reply).toContain('`opus`')
    expect(reply).toContain('astrid-agent chat --install --model sonnet')
  })

  it('names the model that answered when an organization replaced the chosen one', () => {
    const read = (model: string, ...used: string[]) => {
      const result = readClaudeExit(said('Hi.', 's1', { modelUsage: Object.fromEntries(used.map(name => [name, {}])) }), model)
      return result.ok && result.text
    }
    expect(read('opus', 'claude-haiku-5-5')).toBe('Hi.\n\n_Answered by claude-haiku-5-5, because opus is not available to you here._')
    // Claude Code uses a small model beside the chosen one, and some names say nothing about the model.
    expect(read('opus', 'claude-haiku-5-5', 'claude-opus-5-6')).toBe('Hi.')
    expect(read('opus', 'arn:aws:bedrock:us-east-1:1:application-inference-profile/x')).toBe('Hi.')
    expect(read('opusplan', 'claude-sonnet-5-6')).toBe('Hi.')
    expect(read('opus')).toBe('Hi.')
  })
})

describe('what Claude Code changed before it failed (ADEV-1485)', () => {
  const changed = (stdout: string) => {
    const result = readClaudeExit({ code: null, stdout, stderr: '' })
    return !result.ok && result.changed
  }

  it('is read from every message it prints, which it is asked for', () => {
    const args = claudeArgs({ mcpConfig: 'm', resume: null, model: 'opus', permissions: {}, person: { timeZone: 'UTC', now: new Date(0) } })
    expect(args.slice(0, 4)).toEqual(['-p', '--output-format', 'stream-json', '--verbose'])
    expect(changed(used('mcp__astrid__get_my_tasks', 'mcp__astrid__get_lists', 'Read', 'Grep'))).toBe(false)
    for (const tool of ['mcp__astrid__create_task', 'mcp__astrid__add_comment', 'mcp__astrid__made_up_later', 'Edit', 'Bash']) {
      expect(changed(used('Read', tool)), tool).toBe(true)
    }
    // Stopped in the middle of a line.
    expect(changed(`${used('mcp__astrid__update_task')}\n{"type":"assis`)).toBe(true)
  })

  it('leaves the answer and the error as they were, and keeps the conversation out of the log', () => {
    const stream = used('mcp__astrid__create_task')
    expect(readClaudeExit({ ...said('Added.'), stdout: `${stream}\n${said('Added.').stdout}\n` })).toMatchObject({ ok: true, text: 'Added.', sessionId: 's1' })
    expect(readClaudeExit({ code: 1, stdout: `${stream}\n`, stderr: '' })).toMatchObject({ ok: false, problem: 'failed', detail: '' })
    expect(readClaudeExit({ code: 1, stdout: 'Not logged in', stderr: '' })).toMatchObject({ problem: 'signed-out' })
  })
})

describe('errors a person can act on (ADEV-1285)', () => {
  const failed = (result: string) => ({ ...said(result, 's1', { is_error: true }), code: 1 })
  it.each([
    [{ code: null, stdout: '', stderr: '', notFound: true }, 'not-installed'],
    [failed('Not logged in · Please run /login'), 'signed-out'],
    [failed("You've hit your limit · resets 3pm (Europe/Paris)"), 'limit'],
    [failed('Claude usage limit reached.'), 'limit'],
    [broke("error: unknown option '--restricted'"), 'outdated'],
    [failed('Claude Code 2.1.0 does not support this model; version 2.1.300 or newer is required'), 'outdated'],
    [broke('boom'), 'failed'],
    [said(''), 'failed'],
  ])('reads %o as %s', (exit, problem) => {
    expect(readClaudeExit(exit as ClaudeExit)).toMatchObject({ ok: false, problem })
  })

  it('says when the plan resets', () => {
    expect(problemReply('limit', "You've hit your limit · resets 3pm (Europe/Paris)")).toContain('(resets 3pm)')
  })

  it('reports a missing program instead of throwing', async () => {
    vi.useRealTimers()
    const exit = await startClaude([], { cwd: home, env: { PATH: home }, input: 'x' }).finished
    expect(exit.notFound).toBe(true)
  })
})

describe('setting it up (ADEV-1285)', () => {
  const noKey = { env: { HOME: home, ASTRID_API_URL: 'https://astrid.test' } }
  const mac = () => {
    const commands: string[][] = []
    const exec = (command: string, args: string[]) => {
      commands.push([command, ...args])
      return { code: 0, stdout: 'state = running' }
    }
    return { commands, io: { platform: 'darwin' as const, exec, env: { ...noKey.env, HOME: home, PATH: '/opt/bin:/usr/bin' } } }
  }

  it('asks for the key once, saves it for this user only, and starts at sign-in without writing it there', async () => {
    const { commands, io } = mac()
    const asked: Array<boolean | undefined> = []
    const ask = async (_question: string, options?: { secret?: boolean }) => {
      asked.push(options?.secret)
      return options?.secret ? 'hush' : 'client-1'
    }
    const run = helper(fakeAstrid(), fakeClaude(), ['--install'], { ...io, ask })
    expect(await run.exit).toBe(0)
    expect(asked).toEqual([undefined, true])
    expect(commands.at(-1)).toEqual(['launchctl', 'bootstrap', expect.stringMatching(/^gui\/\d+$/), expect.stringMatching(/cc\.astrid\.chat\.plist$/)])

    const key = join(defaultChatDir({ HOME: home }, 'darwin'), 'key.json')
    expect(JSON.parse(readFileSync(key, 'utf8'))).toMatchObject(KEY)
    expect(statSync(key).mode & 0o077).toBe(0)
    const plist = readFileSync(join(home, 'Library', 'LaunchAgents', 'cc.astrid.chat.plist'), 'utf8')
    expect(plist).toMatch(/^<\?xml .*\n<!DOCTYPE plist PUBLIC .*\n<plist version="1\.0">\n[^]*<\/plist>\n$/)
    expect(plist).toContain('/opt/bin:/usr/bin')
    // The published version must be one the command asks for, or npx finds nothing to run.
    const { version } = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8'))
    const wanted = /astrid-sdk@([\d.]+)</.exec(plist)![1]
    expect(`${version}.`.startsWith(`${wanted}.`)).toBe(true)
    expect(plist + run.lines.join()).not.toContain('hush')

    const status = helper(fakeAstrid(), fakeClaude(), ['--status'], io)
    expect(await status.exit).toBe(0)
    expect(status.lines.join()).toContain('Model: opus')
    // The saved key is enough to change the model: nobody is here to type one (ADEV-1365).
    expect(await helper(fakeAstrid(), fakeClaude(), ['--install', '--model', 'sonnet'], io).exit).toBe(0)
    const changed = helper(fakeAstrid(), fakeClaude(), ['--status'], io)
    expect(await changed.exit).toBe(0)
    expect(changed.lines.join()).toContain('Model: sonnet')
    const removed = helper(fakeAstrid(), fakeClaude(), ['--uninstall'], io)
    expect(await removed.exit).toBe(0)
    expect(existsSync(key)).toBe(false)
    expect(await helper(fakeAstrid(), fakeClaude(), ['--status'], io).exit).toBe(3)
  })

  it('saves nothing and starts nothing when Astrid refuses the key', async () => {
    const { commands, io } = mac()
    const astrid = fakeAstrid()
    astrid.server.keyRefused = true
    const run = helper(astrid, fakeClaude(), ['--install'], { ...io, env: { ...io.env, ...KEY } })
    expect(await run.exit).toBe(1)
    expect(run.lines.join()).toContain('did not accept this key')
    expect(commands).toEqual([])
    expect(existsSync(join(defaultChatDir({ HOME: home }, 'darwin'), 'key.json'))).toBe(false)
  })

  it('keeps running in this window where sign-in start is not available yet', async () => {
    const run = helper(fakeAstrid(), fakeClaude(), ['--install'])
    await pass()
    expect(run.lines.join()).toContain('leave this window open')
    expect(existsSync(join(home, ...LINUX_STATE, 'key.json'))).toBe(true)
    expect(await run.stop()).toBe(0)
  })

  it('says so when Claude Code is missing', async () => {
    const missing: StartClaude = () => ({ finished: Promise.resolve({ code: null, stdout: '', stderr: '', notFound: true }), kill: () => undefined })
    const run = helper(fakeAstrid(), { runs: [], start: missing })
    expect(await run.exit).toBe(1)
    expect(run.lines.join()).toContain('not installed')
  })

  it('escapes a folder name in the sign-in file', () => {
    expect(chatServicePlist({ args: ['--folder', '/a & <b>'], path: '/bin', log: '/l' })).toContain('<string>/a &amp; &lt;b&gt;</string>')
  })
})

describe('a Claude token that lasts a year (ADEV-1766)', () => {
  const TOKEN = 'sk-ant-oat01-a-year-long-secret'
  const file = () => join(home, ...LINUX_STATE, 'claude-token.json')
  const failed = (result: string) => ({ ...said(result, 's1', { is_error: true }), code: 1 })

  /** Runs the helper on one message, answering its hidden questions with `typed`. */
  async function run(argv: string[], { typed, exit = said('Done.') }: { typed?: string; exit?: ClaudeExit } = {}) {
    const astrid = fakeAstrid()
    const claude = fakeClaude(exit)
    const asked: Array<{ question: string; secret?: boolean }> = []
    const ask = async (question: string, options?: { secret?: boolean }) => {
      asked.push({ question, secret: options?.secret })
      return typed ?? ''
    }
    astrid.server.say('m1', 'Hello')
    const running = helper(astrid, claude, argv, typed === undefined ? {} : { ask })
    await pass()
    const code = await running.stop()
    return { code, asked, lines: running.lines.join('\n'), claude: claude.runs[0], reply: astrid.server.replies[0]?.content }
  }

  it('is asked for only with --claude-token, hidden, and kept for this user only', async () => {
    const usual = await run(['--install'], { typed: TOKEN })
    expect(usual.asked).toEqual([])
    expect(usual.claude.env).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN')
    expect(existsSync(file())).toBe(false)

    const given = await run(['--install', '--claude-token'], { typed: ` ${TOKEN}\n` })
    expect(given.asked).toEqual([{ question: expect.stringContaining('claude setup-token'), secret: true }])
    expect(given.claude.env.CLAUDE_CODE_OAUTH_TOKEN).toBe(TOKEN)
    expect(given.claude.args.join(' ') + given.claude.input + given.lines).not.toContain(TOKEN)
    expect(statSync(file()).mode & 0o077).toBe(0)
  })

  it('is kept across restarts and another --install, until --no-claude-token or --uninstall', async () => {
    await run(['--install', '--claude-token'], { typed: TOKEN })
    expect((await run([])).claude.env.CLAUDE_CODE_OAUTH_TOKEN).toBe(TOKEN)
    expect((await run(['--install'])).claude.env.CLAUDE_CODE_OAUTH_TOKEN).toBe(TOKEN)
    expect((await run(['--install', '--no-claude-token'])).claude.env).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN')
    expect(existsSync(file())).toBe(false)

    await run(['--install', '--claude-token'], { typed: TOKEN })
    expect(await helper(fakeAstrid(), fakeClaude(), ['--uninstall']).exit).toBe(0)
    expect(existsSync(file())).toBe(false)
  })

  it.each([
    ['an empty answer', ['--install', '--claude-token'], ''],
    ['two words', ['--install', '--claude-token'], `${TOKEN} extra`],
    ['an API key', ['--install', '--claude-token'], 'sk-ant-api03-not-for-this-at-all'],
    ['nobody to ask', ['--install', '--claude-token'], undefined],
    ['no --install', ['--claude-token'], TOKEN],
    ['another agent', ['--install', '--claude-token', '--harness', 'codex'], TOKEN],
    ['both options', ['--install', '--claude-token', '--no-claude-token'], TOKEN],
  ])('changes nothing with %s', async (_name, argv, typed) => {
    const refused = await run(argv, { typed })
    expect(refused.code).toBe(1)
    expect(existsSync(file())).toBe(false)
    expect(existsSync(join(home, ...LINUX_STATE, 'key.json'))).toBe(false)
  })

  it('says how to replace it when it has expired, and never logs or sends it', async () => {
    const exit = failed(`Failed to authenticate. API Error: 401 OAuth token has expired (${TOKEN})`)
    const { reply, lines } = await run(['--install', '--claude-token'], { typed: TOKEN, exit })
    expect(reply).toContain('claude setup-token')
    expect(reply).toContain('astrid-agent chat --install --claude-token')
    expect(lines).toContain('signed-out')
    expect(reply + lines).not.toContain(TOKEN)
    // Also when an answer repeats it, as a command it was allowed to run could make it do.
    expect((await run([], { exit: said(`It is ${TOKEN}`) })).reply).toBe('It is [Claude token]')
  })

  it.each([
    'Failed to authenticate. API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has expired."}}',
    'Login expired · Please run /login',
    'API Error: 401 Invalid bearer token',
  ])("asks for a new sign-in when Claude Code's own login has expired: %s", async text => {
    expect((await run([], { exit: failed(text) })).reply).toBe(problemReply('signed-out'))
  })

  it('is named by --status, and is not in the sign-in setup', async () => {
    const io = { platform: 'darwin' as const, exec: () => ({ code: 0, stdout: 'state = running' }) }
    const setUp = helper(fakeAstrid(), fakeClaude(), ['--install', '--claude-token'], { ...io, ask: async () => TOKEN })
    expect(await setUp.exit).toBe(0)
    const status = helper(fakeAstrid(), fakeClaude(), ['--status'], io)
    expect(await status.exit).toBe(0)
    expect(status.lines.join()).toContain('the token saved with --claude-token')
    expect(status.lines.join() + setUp.lines.join()).not.toContain(TOKEN)
    expect(readFileSync(join(home, 'Library', 'LaunchAgents', 'cc.astrid.chat.plist'), 'utf8')).not.toContain(TOKEN)
  })
})
