/**
 * ADEV-237: `--harness copilot` runs a Copilot SDK session instead of `copilot -p`.
 *
 * One session per claimed task, from the prompt `run.ts` already builds. Only Astrid's MCP
 * server is a tool; a permission handler refuses anything outside the worktree. SDK events
 * mark activity (which keeps the claim lease alive) and its error text is what the task is
 * released with. The SDK is loaded lazily, so a machine where it cannot start falls back to
 * the `copilot -p` spawn (run.ts). Never import this from app/ or lib/: the SDK brings the
 * Copilot runtime, which does not fit a Vercel function.
 */

import { isAbsolute, join, relative, resolve } from 'node:path'

import type { HarnessProcess } from './run.js'

/**
 * The parts of the SDK's types this file uses, declared here rather than imported: the root
 * typecheck reaches this file through cli.ts, and only packages/astrid-sdk installs the SDK.
 */
export type PermissionRequest =
  | { kind: 'read'; path: string }
  | { kind: 'write'; fileName: string }
  | { kind: 'shell'; possibleUrls: unknown[]; possiblePaths: string[] }
  | { kind: 'mcp'; serverName: string }
  | { kind: 'url' | 'memory' | 'custom-tool' }
export type PermissionDecision = { kind: 'approve-once' } | { kind: 'reject'; feedback: string }
export type PermissionHandler = (request: PermissionRequest) => PermissionDecision
export interface CreateSessionOptions {
  workingDirectory: string
  mcp: { servers: Record<string, { type: 'stdio'; command: string; args: string[]; env: Record<string, string>; tools: string[] }> }
  permissions: { onRequest: PermissionHandler }
}

/** The SDK's package name, held in a variable so the root typecheck does not resolve it. */
const COPILOT_SDK = '@microsoft/copilot-sdk'

/** The name Astrid's MCP server is registered under; the only server a session may call. */
export const ASTRID_MCP_SERVER = 'astrid'

/** What the runner uses of a session; the SDK's `CopilotSession` fits it. */
export interface CopilotSessionLike {
  on(handler: (event: { type: string; data?: unknown }) => void): () => void
  sendAndWait(prompt: string, timeout?: number): Promise<unknown>
  abort(): Promise<void>
  disconnect(): Promise<void>
}

/** What the runner uses of a client; the SDK's `CopilotClient` fits it. */
export interface CopilotClientLike {
  start(): Promise<void>
  createSession(options: CreateSessionOptions): Promise<CopilotSessionLike>
  stop(): Promise<unknown>
}

export interface CopilotSdkModule {
  CopilotClient: new (options?: Record<string, unknown>) => CopilotClientLike
}

export interface CopilotSessionDeps {
  /** Loads the SDK. Throws when it is not installed or cannot start. */
  load?: () => Promise<CopilotSdkModule>
  log: (line: string) => void
  /** A session that sends nothing for this long is hung: its claim lease is left to expire. */
  turnTimeoutMs?: number
}

/** A harness process that also says why it failed and when it last did anything. */
export interface CopilotHarnessProcess extends HarnessProcess {
  /** The SDK's error text once the session failed; undefined when it did not. */
  failure: () => string | undefined
  lastActivityAt: () => number
}

const loadSdk = async (): Promise<CopilotSdkModule> =>
  (await import(COPILOT_SDK)) as unknown as CopilotSdkModule

/** Whether `path` is the worktree or inside it. */
export function insideWorktree(root: string, path: string): boolean {
  const target = relative(resolve(root), resolve(root, path))
  return target === '' || (!target.startsWith('..') && !isAbsolute(target))
}

/**
 * The permission handler: file reads and writes and shell commands that stay in the worktree,
 * and Astrid's MCP server. Everything else (the network, memory, other servers) is refused.
 */
export function worktreePermissions(root: string): PermissionHandler {
  const reject = (feedback: string) => ({ kind: 'reject' as const, feedback })
  return request => {
    switch (request.kind) {
      case 'read':
        return insideWorktree(root, request.path) ? { kind: 'approve-once' } : reject('Reads are limited to the worktree.')
      case 'write':
        return insideWorktree(root, request.fileName) ? { kind: 'approve-once' } : reject('Writes are limited to the worktree.')
      case 'shell':
        if (request.possibleUrls.length > 0) return reject('Shell commands may not reach the network.')
        return request.possiblePaths.every(path => insideWorktree(root, path))
          ? { kind: 'approve-once' }
          : reject('Shell commands are limited to the worktree.')
      case 'mcp':
        return request.serverName === ASTRID_MCP_SERVER
          ? { kind: 'approve-once' }
          : reject(`Only the ${ASTRID_MCP_SERVER} MCP server is available.`)
      default:
        return reject('Only the worktree and the Astrid MCP server are available.')
    }
  }
}

/** The session's options: the worktree, Astrid's MCP server alone, and the permission handler. */
export function sessionOptions(cwd: string, env: Record<string, string | undefined>): CreateSessionOptions {
  const mcpEnv = Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => entry[0].startsWith('ASTRID_') && entry[1] !== undefined),
  )
  return {
    workingDirectory: cwd,
    mcp: {
      servers: {
        [ASTRID_MCP_SERVER]: {
          type: 'stdio',
          command: 'node',
          args: [join(cwd, 'mcp', 'astrid-mcp-launch.js')],
          env: mcpEnv,
          tools: ['*'],
        },
      },
    },
    permissions: { onRequest: worktreePermissions(cwd) },
  }
}

/**
 * Start a session on `prompt`. Rejects, with nothing sent, when the SDK cannot load, start or
 * create the session; the caller then falls back to spawning `copilot -p`. Once the prompt is
 * sent, a failure is the session's own, and is reported through `failure()`.
 */
export async function startCopilotSession(
  prompt: string,
  env: Record<string, string | undefined>,
  deps: CopilotSessionDeps,
): Promise<CopilotHarnessProcess> {
  const sdk = await (deps.load ?? loadSdk)()
  const client = new sdk.CopilotClient({ clientInfo: { applicationName: 'astrid-agent' } })
  await client.start()
  let session: CopilotSessionLike
  try {
    session = await client.createSession(sessionOptions(process.cwd(), env))
  } catch (error) {
    await client.stop().catch(() => undefined)
    throw error
  }

  let lastActivity = Date.now()
  let failure: string | undefined
  let killed = false
  const off = session.on(event => {
    lastActivity = Date.now()
    if (event.type === 'session.error') {
      const message = (event.data as { message?: string } | undefined)?.message
      failure = message ?? 'the Copilot session reported an error'
      deps.log(`COPILOT_ERROR: ${failure}`)
    }
  })

  const exited = (async (): Promise<number | null> => {
    try {
      await session.sendAndWait(prompt, deps.turnTimeoutMs ?? 60 * 60 * 1000)
      return failure ? 1 : 0
    } catch (error) {
      failure ??= error instanceof Error ? error.message : String(error)
      return killed ? null : 1
    } finally {
      off()
      await session.disconnect().catch(() => undefined)
      await client.stop().catch(() => undefined)
    }
  })()

  return {
    exited,
    kill: () => {
      killed = true
      void session.abort().catch(() => undefined)
    },
    failure: () => failure,
    lastActivityAt: () => lastActivity,
  }
}
