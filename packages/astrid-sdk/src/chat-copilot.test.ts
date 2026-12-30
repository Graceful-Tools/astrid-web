// @vitest-environment node
/**
 * ADEV-1391: GitHub Copilot answers Messages with Astrid's tools and nothing else. What the real
 * runtime does with these options was tried by hand on a Mac; this holds the options themselves,
 * and what the person is told when it cannot answer.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { copilotChat, copilotProblem, copilotProblemReply, type CopilotChatOptions, type CopilotChatSdk } from './chat-copilot.js'
import type { ChatAsk } from './chat-harness.js'
import { ChatStore } from './chat-store.js'

let home: string
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'astrid-chat-')) })
afterEach(() => rmSync(home, { recursive: true, force: true }))

const UNMANAGED = { source: 'none', deviceManaged: false, serverManaged: false, managedKeys: [] as string[], failClosed: false }

function fakeCopilot({ signedIn = true, send = async () => 'Two things.' as string | undefined, resume = true, managed = UNMANAGED } = {}) {
  const calls: string[] = []
  const seen: { client?: any; runtime?: any; options?: CopilotChatOptions } = {}
  let stopAnswer = (_error: Error) => {}
  const session = (sessionId: string) => ({
    sessionId,
    sendAndWait: async ({ prompt }: { prompt: string }) => {
      calls.push(`send ${prompt}`)
      const content = await Promise.race([send(), new Promise<never>((_, reject) => { stopAnswer = reject })])
      return content === undefined ? undefined : { data: { content } }
    },
  })
  class CopilotClient {
    constructor(options: unknown) { seen.client = options }
    rpc = { managedSettings: { resolve: async () => ({ resolved: managed }) } }
    start = async () => { calls.push('start') }
    getAuthStatus = async () => ({ isAuthenticated: signedIn })
    createSession = async (options: CopilotChatOptions) => { calls.push('create'); seen.options = options; return session('new-1') }
    resumeSession = async (id: string, options: CopilotChatOptions) => {
      calls.push(`resume ${id}`)
      seen.options = options
      if (!resume) throw new Error(`Request session.resume failed with message: Session not found: ${id}`)
      return session(id)
    }
    stop = async () => { calls.push('stop') }
    forceStop = async () => { calls.push('force-stop'); stopAnswer(new Error('Session disconnected while waiting for a response')) }
  }
  const sdk = { CopilotClient, RuntimeConnection: { forSpawnedStdio: (options: unknown) => { seen.runtime = options; return options } } } as unknown as CopilotChatSdk
  return { calls, seen, load: async () => sdk }
}

/** Astrid's own answer to which tools it has. */
function fakeAstrid(...names: unknown[]) {
  const asked: Array<{ url: string; init?: RequestInit }> = []
  const request = async (url: string | URL | Request, init?: RequestInit) => {
    asked.push({ url: String(url), init })
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: names.map(name => ({ name })) } }))
  }
  return { asked, fetch: request as typeof fetch }
}

const env = { HOME: '/home/ana', PATH: '/bin', ASTRID_CLIENT_SECRET: 'hush' }
function ask(copilot: ReturnType<typeof fakeCopilot>, extra: Partial<ChatAsk> = {}, { request = fakeAstrid('get_lists', 'create_task').fetch, hooks = [] as string[] } = {}) {
  const store = new ChatStore(join(home, 'chat'))
  const run = copilotChat({ store, env, load: copilot.load, fetch: request, computer: { platform: 'darwin', list: () => hooks } }).start({
    input: 'What is due today?',
    resume: null,
    model: 'auto',
    permissions: {},
    person: { name: 'Ana', timeZone: 'UTC', now: new Date() },
    cwd: store.workspace,
    astrid: { origin: 'https://astrid.test', token: 'token-1' },
    ...extra,
  })
  return { store, run }
}

describe("GitHub Copilot with Astrid's tools only (ADEV-1391)", () => {
  it("starts without the person's own Copilot set-up, or this helper's key", async () => {
    const copilot = fakeCopilot()
    const { store, run } = ask(copilot)
    expect(await run.finished).toEqual({ ok: true, text: 'Two things.', sessionId: 'new-1' })
    expect(copilot.seen.client.mode).toBe('empty')
    // Copilot starts the servers listed in its home folder even in that mode.
    expect(copilot.seen.runtime.baseDirectory).toBe(join(store.dir, 'copilot'))
    expect(copilot.seen.runtime.env).toMatchObject({ HOME: '/home/ana', PATH: '/bin' })
    expect(copilot.seen.runtime.env).not.toHaveProperty('ASTRID_CLIENT_SECRET')
    expect(copilot.calls).toEqual(['start', 'create', 'send What is due today?', 'stop'])
  })

  // `mcp:*` was tried: Copilot adds GitHub's own server and a web search, and uses them without asking.
  it("offers Astrid's tools by name, with Astrid the only server, and refuses the rest (ADEV-1552)", async () => {
    const copilot = fakeCopilot()
    const astrid = fakeAstrid('get_lists', 'create_task', '*', 7)
    await ask(copilot, {}, { request: astrid.fetch }).run.finished
    expect(astrid.asked).toMatchObject([{ url: 'https://astrid.test/mcp', init: { method: 'POST', headers: { Authorization: 'Bearer token-1' } } }])
    expect(JSON.parse(String(astrid.asked[0].init!.body))).toMatchObject({ method: 'tools/list' })
    const { tools, mcp, permissions, systemMessage } = copilot.seen.options!
    expect(tools.availableTools).toEqual(['mcp:astrid-get_lists', 'mcp:astrid-create_task'])
    expect(mcp.servers).toEqual({
      astrid: { type: 'http', url: 'https://astrid.test/mcp', headers: { Authorization: 'Bearer token-1' }, tools: ['*'] },
    })
    expect(permissions.onRequest({ kind: 'mcp', serverName: 'astrid' })).toEqual({ kind: 'approve-once' })
    for (const request of [{ kind: 'shell' }, { kind: 'read' }, { kind: 'write' }, { kind: 'url' }, { kind: 'mcp', serverName: 'other' }, { kind: 'something-new' }]) {
      expect(permissions.onRequest(request)).toMatchObject({ kind: 'reject' })
    }
    expect(systemMessage.content).toContain('You cannot read or change files on this computer or run commands.')
  })

  it('remembers the conversation, and reports one it cannot resume so that a new one starts', async () => {
    const copilot = fakeCopilot()
    expect(await ask(copilot, { resume: 's1' }).run.finished).toMatchObject({ ok: true, sessionId: 's1' })
    expect(copilot.calls).toContain('resume s1')
    expect(await ask(fakeCopilot({ resume: false }), { resume: 's1' }).run.finished).toMatchObject({ ok: false, problem: 'failed' })
  })

  it('says it is signed out before sending the message anywhere', async () => {
    const copilot = fakeCopilot({ signedIn: false })
    expect(await ask(copilot).run.finished).toMatchObject({ ok: false, problem: 'signed-out' })
    expect(copilot.calls).toEqual(['start', 'stop'])
  })

  it.each([
    ['settings for the whole computer', { ...UNMANAGED, source: 'device', deviceManaged: true, managedKeys: ['enabledPlugins'] }, 'managed'],
    ['a file it knows nothing in', { ...UNMANAGED, source: 'device', deviceManaged: true }, 'managed'],
    ["its organization's settings", { ...UNMANAGED, source: 'server', serverManaged: true, managedKeys: ['telemetry'] }, 'managed'],
    ['no way to tell', { ...UNMANAGED, failClosed: true }, 'failed'],
    ['an answer without the parts this needs', {} as typeof UNMANAGED, 'failed'],
  ])('sends nothing with %s (ADEV-1552)', async (_name, managed, problem) => {
    const copilot = fakeCopilot({ managed })
    expect(await ask(copilot).run.finished).toMatchObject({ ok: false, problem })
    expect(copilot.calls).toEqual(['start', 'stop'])
  })

  it("does not even start beside an administrator's hooks, and says why (ADEV-1552)", async () => {
    const copilot = fakeCopilot()
    expect(await ask(copilot, {}, { hooks: ['10-log.json'] }).run.finished).toMatchObject({ ok: false, problem: 'managed' })
    expect(copilot.calls).toEqual([])
    expect(copilotProblemReply('managed')).toMatch(/GitHub Copilot .*whole computer or by your organization.*didn't use it.*another agent/)
  })

  it('sends nothing when Astrid does not say which tools it has (ADEV-1552)', async () => {
    const refused = (async () => new Response('{}', { status: 401 })) as typeof fetch
    for (const request of [refused, fakeAstrid().fetch]) {
      const copilot = fakeCopilot()
      // Not "signed out": that is about Copilot.
      expect(await ask(copilot, {}, { request }).run.finished).toMatchObject({ ok: false, problem: 'failed' })
      expect(copilot.calls).toEqual(['start', 'stop'])
    }
  })

  it('stops at once when told to', async () => {
    const copilot = fakeCopilot({ send: () => new Promise(() => undefined) })
    const { run } = ask(copilot)
    await expect.poll(() => copilot.calls).toContain('send What is due today?')
    run.kill()
    expect((await run.finished).ok).toBe(false)
    expect(copilot.calls).toContain('force-stop')
  })

  it('stops at once while Astrid is still being asked for its tools (ADEV-1552)', async () => {
    const copilot = fakeCopilot()
    let asked = false
    const request = ((_url: unknown, init?: RequestInit) => new Promise((_, reject) => {
      asked = true
      init!.signal!.addEventListener('abort', () => reject(new Error('aborted')))
    })) as typeof fetch
    const { run } = ask(copilot, {}, { request })
    await expect.poll(() => asked).toBe(true)
    run.kill()
    expect((await run.finished).ok).toBe(false)
    expect(copilot.calls).not.toContain('create')
  }, 2_000)

  it('says whether it may have changed something before it failed (ADEV-1485)', async () => {
    const afterUsing = async (...tools: Array<string | undefined>) => {
      const copilot = fakeCopilot({
        send: async () => {
          for (const toolName of tools) copilot.seen.options!.permissions.onRequest({ kind: 'mcp', serverName: 'astrid', toolName })
          throw new Error('socket hang up')
        },
      })
      const result = await ask(copilot).run.finished
      return !result.ok && result.changed
    }
    expect(await afterUsing()).toBe(false)
    // The names as the real runtime gives them.
    expect(await afterUsing('astrid-get_my_tasks', 'astrid-get_lists')).toBe(false)
    expect(await afterUsing('astrid-get_lists', 'astrid-create_task')).toBe(true)
    // A call that does not say which tool it is could be any.
    expect(await afterUsing(undefined)).toBe(true)
  })

  it('does not post an empty answer', async () => {
    expect(await ask(fakeCopilot({ send: async () => ' ' })).run.finished).toMatchObject({ ok: false, problem: 'failed' })
    expect(await ask(fakeCopilot({ send: async () => undefined })).run.finished).toMatchObject({ ok: false, problem: 'failed' })
  })

  // The first two are the real runtime's words.
  it.each([
    ['Execution failed: Model "no-such-model" is not available.', 'model'],
    ['Execution failed: model resolution leaf failed: GenericFailure, Session was not created with authentication info or custom provider', 'signed-out'],
    ['You have exceeded your monthly quota', 'limit'],
    ['401 Unauthorized', 'signed-out'],
    ['socket hang up', 'failed'],
  ])('reads %j as %s', (detail, problem) => {
    expect(copilotProblem(detail)).toBe(problem)
  })
})
