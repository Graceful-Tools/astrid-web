/**
 * Agents & Connections, asked of astrid-core (ADEV-441).
 *
 * The rules behind the Agents & Connections page live in astrid-core
 * (`astrid_rules::agent_connections`, core#156) so every app shares them: which section a
 * connection is shown in (`agentSection`), whether an agent row is connected (`agentRowStatus`),
 * which agents cannot work for a user (`agentNotConnected`), the agent rows (`agentRows`), the
 * identity a row answers as in a mode (`agentIdentity`) and the connection catalog as data
 * (`connectionCatalog`). Web keeps no copy: lib/connections/agent-row-connections.ts,
 * lib/connections/catalog.ts, components/agent-hub.tsx and lib/ai/assignable-agents.ts ask here.
 * The fixture is packages/astrid-rules/fixtures/agents-connections.json, replayed by
 * tests/lib/core-rules-agents-connections-adev-441.test.ts.
 *
 * All six kinds are in every core build, the browser's included. Which door answers:
 *
 * - **Browser:** the browser door (./browser.ts) once the app shell has loaded it. The shell holds
 *   its skeleton until then (ADEV-304), so the settings page never draws before it can ask.
 * - **Node** (route handlers, server components, the build's static params, vitest): the vendored
 *   Node package, loaded through `process.getBuiltinModule` so this module has no static Node
 *   import and stays reachable from client components. Server-only code can pass
 *   `loadCoreRules().runJson` (./wasm.ts) instead; both resolve to the same module instance.
 * - **Neither** (a browser whose door failed, the edge runtime): `null`, and each caller says what
 *   it shows when core cannot answer.
 *
 * Pure apart from that lookup: no Node imports.
 */
import { browserCoreRules } from './browser'

export type RunJson = (request: string) => string

/** Who runs an agent, as the user chose it (core `agent_connections::Mode`). */
export type AgentMode = 'api' | 'polling' | 'webhook' | 'off'

/** Where a connection is shown (core `Section`). */
export type ConnectionSection =
  | { section: 'agent'; rowKey: string }
  | { section: 'access-astrid' }
  | { section: 'astrid-accesses' }

/** Connected or not for one agent row (core `RowStatus`). */
export interface CoreRowStatus {
  connected: boolean
  /** The catalog key for the row's word: `agents.status.connected` or `agents.status.not_connected`. */
  statusKey: string
  /** The latest use among the row's connections and its work evidence, ISO; null when never. */
  lastSeen: string | null
}

/** What `agentRowStatus` reads (core `StatusInput`). */
export interface CoreStatusInput {
  mode: AgentMode
  credentialConfigured: boolean
  attached: Array<{ status: string; lastUsedAt?: string | null }>
  webhookActive: boolean
  lastWorkedAt?: string | null
  /** ISO instant. Core reads no clock. */
  now: string
}

/** What `agentNotConnected` reads (core `NotConnectedInput`). Mailboxes are local parts. */
export interface CoreNotConnectedInput {
  modes: Record<string, AgentMode>
  keyed: string[]
  harness: string[]
  activeActsAs: string[]
  lastWorkedAt: Record<string, string>
  now: string
}

/** One agent row (core `AgentRow`). */
export interface CoreAgentRow {
  key: string
  label: string
  /** The mailbox whose stored mode this row controls (the Codex row controls `openai`). */
  modeMailbox: string
  /** The provider whose credential backs "Astrid runs it". */
  service: string
  /** The identity the polling queue answers to. */
  pollMailbox: string
  /** The identity shown when the agent is not polling. */
  otherMailbox: string
  /** Every mailbox the row can author as, across all its modes. */
  mailboxes: string[]
  /** Copilot signs in with GitHub rather than a pasted key. */
  oauth: boolean
  keyPlaceholder?: string
  keyDocsUrl?: string
}

/** A snippet descriptor; the client renders it (lib/connections/catalog.ts). */
export type CoreSnippet =
  | { kind: 'loopConnect'; harness: string }
  | { kind: 'mcpUrl' }
  | { kind: 'actionsQueueGate' }
  | { kind: 'template'; text: string }
  | { kind: 'literal'; text: string }

/** One catalog entry as core sends it: everything but the snippet is the entry as web uses it. */
export interface CoreConnectionEntry {
  id: string
  snippet: CoreSnippet
  [field: string]: unknown
}

/**
 * The door to ask: the browser door when it has loaded and answers `kind`, else the Node package
 * when this is Node, else null. Any rule asked from code that runs on both sides uses it
 * (lib/board-column-symbol.ts, ADEV-512).
 */
export function coreRulesDoor(kind: string): RunJson | null {
  const browser = browserCoreRules()
  if (browser?.answers(kind)) return browser.runJson
  return nodeDoor()
}

/** {@link coreRulesDoor}, under the name the Agents & Connections callers use. */
export const agentConnectionsDoor = coreRulesDoor

type BuiltinHost = { process?: { getBuiltinModule?: (id: string) => unknown; cwd?: () => string } }

let nodeCached: RunJson | null | undefined

function nodeDoor(): RunJson | null {
  if (nodeCached !== undefined) return nodeCached
  nodeCached = null
  // A browser has no process.getBuiltinModule, nor has the edge runtime: both answer null.
  const host = (globalThis as BuiltinHost).process
  if (typeof host?.getBuiltinModule !== 'function' || typeof host.cwd !== 'function') return nodeCached
  try {
    const { createRequire } = host.getBuiltinModule('node:module') as typeof import('node:module')
    const path = host.getBuiltinModule('node:path') as typeof import('node:path')
    const requireFromPackage = createRequire(path.join(host.cwd(), 'packages', 'astrid-rules', 'node', 'package.json'))
    const glue = requireFromPackage('./astrid_rules_wasm.js') as { runJson: RunJson }
    nodeCached = (request) => glue.runJson(request)
  } catch {
    nodeCached = null
  }
  return nodeCached
}

/** One request through `runJson`: the answer's value, or undefined when core refused or threw. */
function ask<T>(runJson: RunJson | null, request: object): T | undefined {
  if (!runJson) return undefined
  try {
    const reply = JSON.parse(runJson(JSON.stringify(request))) as { ok?: boolean; value?: T }
    return reply.ok === true && reply.value !== undefined ? reply.value : undefined
  } catch {
    return undefined
  }
}

export function askAgentSection(
  runJson: RunJson | null,
  question: { connectionKind: string; actsAs: string | null; agentDomain: string },
): ConnectionSection | undefined {
  return ask(runJson, { kind: 'agentSection', ...question })
}

export function askAgentRowStatus(runJson: RunJson | null, input: CoreStatusInput): CoreRowStatus | undefined {
  return ask(runJson, { kind: 'agentRowStatus', ...input })
}

export function askAgentNotConnected(runJson: RunJson | null, input: CoreNotConnectedInput): string[] | undefined {
  return ask(runJson, { kind: 'agentNotConnected', ...input })
}

export function askAgentRows(runJson: RunJson | null): CoreAgentRow[] | undefined {
  return ask(runJson, { kind: 'agentRows' })
}

/** The mailbox a row shows and answers as in `mode`; null for an unknown row. */
export function askAgentIdentity(runJson: RunJson | null, rowKey: string, mode: AgentMode): string | null | undefined {
  return ask(runJson, { kind: 'agentIdentity', rowKey, mode })
}

export function askConnectionCatalog(
  runJson: RunJson | null,
  brand: { app: string; agentDomain: string },
): CoreConnectionEntry[] | undefined {
  return ask(runJson, { kind: 'connectionCatalog', ...brand })
}

/** Tests only: forget the Node package, so the next ask loads it again. */
export function resetAgentConnectionsNodeDoorForTests(door?: RunJson | null): void {
  nodeCached = door
}
