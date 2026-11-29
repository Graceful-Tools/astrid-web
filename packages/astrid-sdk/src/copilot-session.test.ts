// @vitest-environment node
/**
 * ADEV-237: the Copilot SDK session behind `--harness copilot`: lifecycle against a fake
 * transport, the permission allow-list, and the fallback to `copilot -p`.
 */
import { describe, expect, it, vi } from 'vitest'
import type { PermissionRequest } from '@microsoft/copilot-sdk'
import {
  ASTRID_MCP_SERVER,
  insideWorktree,
  sessionOptions,
  startCopilotSession,
  worktreePermissions,
  type CopilotSessionLike,
} from './copilot-session.js'
import { runAgent, type HarnessProcess } from './run.js'
import type { AstridClient } from './client.js'

type Handler = (event: { type: string; data?: unknown }) => void

function fakeSdk(behaviour: { send?: () => Promise<unknown>; createSession?: () => Promise<void>; start?: () => Promise<void> } = {}) {
  const calls: string[] = []
  const handlers: Handler[] = []
  const session: CopilotSessionLike = {
    on: handler => { handlers.push(handler); return () => { calls.push('off') } },
    sendAndWait: async prompt => { calls.push(`send:${prompt}`); return behaviour.send ? behaviour.send() : undefined },
    abort: async () => { calls.push('abort') },
    disconnect: async () => { calls.push('disconnect') },
  }
  class FakeClient {
    start = async () => { calls.push('start'); await behaviour.start?.() }
    createSession = async () => { calls.push('create'); await behaviour.createSession?.(); return session }
    stop = async () => { calls.push('stop') }
  }
  return { calls, emit: (event: { type: string; data?: unknown }) => handlers.forEach(h => h(event)), load: async () => ({ CopilotClient: FakeClient }) }
}

const request = (value: Record<string, unknown>) => value as unknown as PermissionRequest
const invocation = {} as Parameters<ReturnType<typeof worktreePermissions>>[1]

describe('Copilot SDK session (ADEV-237)', () => {
  it('runs one session from the prompt, then closes it and stops the client', async () => {
    const sdk = fakeSdk()
    const proc = await startCopilotSession('do it', {}, { load: sdk.load, log: () => undefined })
    expect(await proc.exited).toBe(0)
    expect(sdk.calls).toEqual(['start', 'create', 'send:do it', 'off', 'disconnect', 'stop'])
    expect(proc.failure()).toBeUndefined()
  })

  it('reports the SDK error text, not an exit code', async () => {
    const sdk = fakeSdk({ send: async () => { throw new Error('model quota exceeded') } })
    const proc = await startCopilotSession('x', {}, { load: sdk.load, log: () => undefined })
    expect(await proc.exited).toBe(1)
    expect(proc.failure()).toBe('model quota exceeded')
  })

  it('treats a session.error event as the failure, and events as activity', async () => {
    let finish: () => void = () => undefined
    const sdk = fakeSdk({ send: () => new Promise(resolve => { finish = () => resolve(undefined) }) })
    const proc = await startCopilotSession('x', {}, { load: sdk.load, log: () => undefined })
    const before = proc.lastActivityAt()
    await new Promise(resolve => setTimeout(resolve, 5))
    sdk.emit({ type: 'session.error', data: { message: 'rate limited' } })
    expect(proc.lastActivityAt()).toBeGreaterThan(before)
    finish()
    expect(await proc.exited).toBe(1)
    expect(proc.failure()).toBe('rate limited')
  })

  it('kill aborts the session and exits on a signal', async () => {
    let fail: (error: Error) => void = () => undefined
    const sdk = fakeSdk({ send: () => new Promise((_, reject) => { fail = reject }) })
    const proc = await startCopilotSession('x', {}, { load: sdk.load, log: () => undefined })
    proc.kill()
    fail(new Error('aborted'))
    expect(await proc.exited).toBeNull()
    expect(sdk.calls).toContain('abort')
  })

  it('rejects, with nothing sent, when the SDK cannot start', async () => {
    const sdk = fakeSdk({ createSession: async () => { throw new Error('no runtime') } })
    await expect(startCopilotSession('x', {}, { load: sdk.load, log: () => undefined })).rejects.toThrow('no runtime')
    expect(sdk.calls.some(call => call.startsWith('send:'))).toBe(false)
    expect(sdk.calls).toContain('stop')
  })

  it('offers only the Astrid MCP server', () => {
    const options = sessionOptions('/work/tree', { ASTRID_TOKEN: 't', PATH: '/bin' })
    expect(Object.keys(options.mcp?.servers ?? {})).toEqual([ASTRID_MCP_SERVER])
    expect(options.workingDirectory).toBe('/work/tree')
    expect(JSON.stringify(options.mcp?.servers)).not.toContain('/bin')
  })
})

describe('worktree permissions (ADEV-237)', () => {
  const decide = (value: Record<string, unknown>) => worktreePermissions('/work/tree')(request(value), invocation)

  it('knows what is inside the worktree', () => {
    expect(insideWorktree('/work/tree', 'src/a.ts')).toBe(true)
    expect(insideWorktree('/work/tree', '/work/tree/src/a.ts')).toBe(true)
    expect(insideWorktree('/work/tree', '../etc/passwd')).toBe(false)
    expect(insideWorktree('/work/tree', '/work/tree-evil/a')).toBe(false)
  })

  it('allows reads and writes inside the worktree and refuses outside it', async () => {
    expect(await decide({ kind: 'read', path: '/work/tree/a.ts' })).toEqual({ kind: 'approve-once' })
    expect(await decide({ kind: 'write', fileName: 'a.ts' })).toEqual({ kind: 'approve-once' })
    expect(await decide({ kind: 'read', path: '/etc/passwd' })).toMatchObject({ kind: 'reject' })
    expect(await decide({ kind: 'write', fileName: '/home/x/.bashrc' })).toMatchObject({ kind: 'reject' })
  })

  it('allows shell inside the worktree and refuses outside paths and the network', async () => {
    expect(await decide({ kind: 'shell', possiblePaths: ['/work/tree/a'], possibleUrls: [] })).toEqual({ kind: 'approve-once' })
    expect(await decide({ kind: 'shell', possiblePaths: ['/tmp/x'], possibleUrls: [] })).toMatchObject({ kind: 'reject' })
    expect(await decide({ kind: 'shell', possiblePaths: [], possibleUrls: [{ url: 'https://x' }] })).toMatchObject({ kind: 'reject' })
  })

  it('allows the Astrid MCP server and nothing else', async () => {
    expect(await decide({ kind: 'mcp', serverName: 'astrid' })).toEqual({ kind: 'approve-once' })
    expect(await decide({ kind: 'mcp', serverName: 'other' })).toMatchObject({ kind: 'reject' })
    expect(await decide({ kind: 'url', url: 'https://x' })).toMatchObject({ kind: 'reject' })
    expect(await decide({ kind: 'memory' })).toMatchObject({ kind: 'reject' })
  })
})

describe('runAgent with --harness copilot (ADEV-237)', () => {
  function client(overrides: Partial<Record<keyof AstridClient, unknown>> = {}) {
    const comments: string[] = []
    const released: string[] = []
    const fake = {
      getQueue: async () => ({ queue: [{ id: 't1' }] }),
      claimTask: async () => ({ outcome: 'claimed' }),
      getTask: async () => ({ id: 't1', title: 'Fix it' }),
      heartbeatTask: vi.fn(async () => ({ outcome: 'renewed' })),
      addComment: async (_id: string, text: string) => { comments.push(text) },
      releaseTask: async (id: string) => { released.push(id) },
      ...overrides,
    } as unknown as AstridClient
    return { fake, comments, released }
  }
  const options = { agent: 'copilot', harness: 'copilot' as const }

  it('releases with the SDK error text', async () => {
    const c = client()
    const startCopilot = async (): Promise<HarnessProcess> => ({ exited: Promise.resolve(1), kill: () => undefined, failure: () => 'token expired' })
    const outcome = await runAgent(options, { client: c.fake, env: {}, log: () => undefined, startCopilot })
    expect(outcome).toEqual({ kind: 'failed', taskId: 't1', reason: 'token expired' })
    expect(c.comments[0]).toContain('token expired')
    expect(c.released).toEqual(['t1'])
  })

  it('falls back to copilot -p when the SDK cannot start', async () => {
    const c = client()
    const lines: string[] = []
    const spawned: string[][] = []
    const outcome = await runAgent(options, {
      client: c.fake,
      env: {},
      log: line => lines.push(line),
      startCopilot: async () => { throw new Error('no runtime') },
      start: argv => { spawned.push(argv); return { exited: Promise.resolve(0), kill: () => undefined } },
    })
    expect(outcome).toEqual({ kind: 'done', taskId: 't1' })
    expect(spawned[0].slice(0, 2)).toEqual(['copilot', '-p'])
    expect(lines.some(line => line.includes('falling back to copilot -p') && line.includes('no runtime'))).toBe(true)
  })

  it('skips the heartbeat when the session has been idle for a whole lease', async () => {
    const c = client()
    const startCopilot = async (): Promise<HarnessProcess> => ({
      exited: new Promise(resolve => setTimeout(() => resolve(0), 40)),
      kill: () => undefined,
      lastActivityAt: () => Date.now() - 10_000,
    })
    await runAgent({ ...options, leaseSeconds: 1, heartbeatMs: 10 }, { client: c.fake, env: {}, log: () => undefined, startCopilot })
    expect(c.fake.heartbeatTask).not.toHaveBeenCalled()
  })
})
