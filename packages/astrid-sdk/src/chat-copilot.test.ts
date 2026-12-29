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

import { copilotChat, copilotProblem, type CopilotChatOptions, type CopilotChatSdk } from './chat-copilot.js'
import type { ChatAsk } from './chat-harness.js'
import { ChatStore } from './chat-store.js'

let home: string
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'astrid-chat-')) })
afterEach(() => rmSync(home, { recursive: true, force: true }))

function fakeCopilot({ signedIn = true, send = async () => 'Two things.' as string | undefined, resume = true } = {}) {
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

const env = { HOME: '/home/ana', PATH: '/bin', ASTRID_CLIENT_SECRET: 'hush' }
function ask(copilot: ReturnType<typeof fakeCopilot>, extra: Partial<ChatAsk> = {}) {
  const store = new ChatStore(join(home, 'chat'))
  const run = copilotChat({ store, env, load: copilot.load }).start({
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

  it('offers only tools from a server, with Astrid the only server, and refuses the rest', async () => {
    const copilot = fakeCopilot()
    await ask(copilot).run.finished
    const { tools, mcp, permissions, systemMessage } = copilot.seen.options!
    expect(tools.availableTools).toEqual(['mcp:*'])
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

  it('stops at once when told to', async () => {
    const copilot = fakeCopilot({ send: () => new Promise(() => undefined) })
    const { run } = ask(copilot)
    await expect.poll(() => copilot.calls).toContain('send What is due today?')
    run.kill()
    expect((await run.finished).ok).toBe(false)
    expect(copilot.calls).toContain('force-stop')
  })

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
    expect(await afterUsing('get_my_tasks', 'get_lists')).toBe(false)
    expect(await afterUsing('get_lists', 'create_task')).toBe(true)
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
