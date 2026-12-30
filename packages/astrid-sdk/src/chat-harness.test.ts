// @vitest-environment node
/**
 * ADEV-1366: Messages can be answered by more than one kind of agent. The runner knows none by
 * name, an agent that has not been proven safe for chat is refused, and a set-up made before
 * agents could be chosen stays Claude with its model and its conversations.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { runChat } from './chat.js'
import type { StartClaude } from './chat-claude.js'
import type { ChatAsk, ChatHarness, ChatHarnessName, ChatResult } from './chat-harness.js'
import { ChatStore, defaultChatDir } from './chat-store.js'
import { runCli } from './cli.js'
import type { AstridClient } from './client.js'

let home: string
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'astrid-chat-')) })
afterEach(() => rmSync(home, { recursive: true, force: true }))

/** One message, answered by an agent that is not Claude Code. Resolves to the reply posted. */
async function answeredBy(result: ChatResult, store: ChatStore) {
  const asked: ChatAsk[] = []
  const harness: ChatHarness = {
    name: 'other' as ChatHarnessName,
    program: 'Other Agent',
    defaultModel: 'other-1',
    allowsFolder: false,
    installed: async () => true,
    start: ask => {
      asked.push(ask)
      return { finished: Promise.resolve(result), kill: () => undefined }
    },
    problemReply: (problem, _detail, model) => `Other Agent: ${problem} (${model})`,
  }
  const stop = new AbortController()
  let reply = ''
  let claimedAs: string | undefined
  const client = {
    origin: 'https://astrid.test',
    accessToken: async () => 'token-1',
    chatCheckIn: async () => ({ enabled: true, checkInSeconds: 45, pending: [{ messageId: 'm1', channelId: 'c1', listId: null, content: 'Hello' }] }),
    chatRequest: async (_id: string, body: { action: string; content?: string; harness?: string }) => {
      if (body.action === 'claim') claimedAs = body.harness
      if (body.action === 'reply') { reply = body.content!; stop.abort() }
      return { ok: true, claimToken: 'claim-1', renewSeconds: 20 }
    },
    followEvents: (_on: unknown, signal: AbortSignal) => new Promise<void>(done => signal.addEventListener('abort', () => done())),
  } as unknown as AstridClient
  await runChat({ model: 'other-1', permissions: {} }, { client, store, harness, log: () => undefined, signal: stop.signal })
  return { reply, asked, claimedAs }
}

describe('any agent behind the same runner (ADEV-1366)', () => {
  it("posts the agent's answer and resumes its own conversation, never another agent's", async () => {
    const store = new ChatStore(join(home, 'chat'))
    store.saveSession('c1', { sessionId: 'claude-session', folder: store.workspace }, 'claude')

    const first = await answeredBy({ ok: true, text: 'Hi.', sessionId: 'other-session' }, store)
    expect(first.reply).toBe('Hi.')
    // The server names the reply's author from this (ADEV-1391).
    expect(first.claimedAs).toBe('other')
    expect(first.asked[0]).toMatchObject({
      input: 'Hello', resume: null, model: 'other-1', cwd: store.workspace,
      astrid: { origin: 'https://astrid.test', token: 'token-1' },
    })

    const second = await answeredBy({ ok: true, text: 'Again.', sessionId: 'other-session' }, store)
    expect(second.asked[0].resume).toBe('other-session')
    expect(store.session('c1', store.workspace, 'claude')).toBe('claude-session')
  })

  it("says what went wrong in that agent's words", async () => {
    const { reply } = await answeredBy({ ok: false, problem: 'signed-out', detail: 'raw' }, new ChatStore(join(home, 'chat')))
    expect(reply).toBe('Other Agent: signed-out (other-1)')
  })
})

describe('choosing the agent (ADEV-1366)', () => {
  const chatDir = () => defaultChatDir({ HOME: home }, 'darwin')

  async function chat(...argv: string[]) {
    const lines: string[] = []
    let started = 0
    const startClaude: StartClaude = () => {
      started++
      return { finished: Promise.resolve({ code: 0, stdout: '3.0.0', stderr: '' }), kill: () => undefined }
    }
    const code = await runCli(['chat', ...argv], {
      env: { HOME: home, PATH: '/bin', ASTRID_API_URL: 'https://astrid.test', ASTRID_CLIENT_ID: 'client-1', ASTRID_CLIENT_SECRET: 'hush' },
      fetch: (async (input: string | URL | Request) => new Response(JSON.stringify(
        String(input).endsWith('/token') ? { access_token: 't', expires_in: 3600 } : { enabled: true, checkInSeconds: 45, pending: [] },
      ))) as typeof fetch,
      startClaude,
      loadCopilot: async () => ({}) as never,
      startCodex: () => ({ finished: Promise.resolve({ code: 0, stdout: 'codex-cli 0.180.0', stderr: '' }), kill: () => undefined }),
      platform: 'darwin',
      exec: () => ({ code: 0, stdout: 'state = running' }),
      stdout: line => lines.push(line),
      stderr: line => lines.push(line),
    })
    return { code, started, text: lines.join('\n') }
  }

  it.each(['muse', 'custom', ''])('refuses %j, starting and saving nothing', async name => {
    const run = await chat('--install', '--harness', name)
    expect(run).toMatchObject({ code: 1, started: 0 })
    expect(run.text).toContain('must be one of: claude, copilot, codex')
    expect((await chat('--status')).code).toBe(3)
  })

  it.each([['copilot', 'GitHub Copilot'], ['codex', 'Codex']])('takes %s with its own default model, and never with a folder (ADEV-1391, ADEV-1393)', async (name, program) => {
    const folder = await chat('--install', '--harness', name, '--folder', home)
    expect(folder.code).toBe(1)
    expect(folder.text).toContain(`--folder does not work with ${program}`)
    expect((await chat('--status')).code).toBe(3)

    expect(await chat('--install', '--harness', name)).toMatchObject({ code: 0, started: 0 })
    expect((await chat('--status')).text).toContain(`Agent: ${name}. Model: auto.`)
  })

  it('keeps the agent and its model together until they are removed', async () => {
    expect((await chat('--install', '--harness', 'claude', '--model', 'sonnet')).code).toBe(0)
    expect(JSON.parse(readFileSync(join(chatDir(), 'model.json'), 'utf8'))).toEqual({ harness: 'claude', model: 'sonnet' })
    expect((await chat('--status')).text).toContain('Agent: claude. Model: sonnet.')
    await chat('--uninstall')
    await chat('--install')
    expect((await chat('--status')).text).toContain('Agent: claude. Model: opus.')
  })

  it('reads a set-up from before agents could be chosen as Claude, with its model and conversations', async () => {
    const store = new ChatStore(chatDir())
    writeFileSync(join(store.dir, 'model.json'), '{"model":"sonnet"}')
    writeFileSync(join(store.dir, 'sessions.json'), JSON.stringify({ c1: { sessionId: 's1', folder: store.workspace } }))
    expect(store.session('c1', store.workspace, 'claude')).toBe('s1')
    await chat('--install')
    expect((await chat('--status')).text).toContain('Agent: claude. Model: sonnet.')
  })

  it("does not hand one agent's saved model to another", async () => {
    new ChatStore(chatDir()).saveChoice('other', 'other-1')
    // A newer version saved an agent this one does not know: say so, do not answer as Claude.
    expect((await chat('--install')).text).toContain('"other" cannot answer Messages')
    await chat('--install', '--harness', 'claude')
    expect((await chat('--status')).text).toContain('Agent: claude. Model: opus.')
  })
})
