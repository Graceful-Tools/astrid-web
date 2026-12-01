/**
 * The connection catalog (ADEV-412, docs/specs/AGENTS_AND_CONNECTIONS.md §4).
 *
 * One entry per connectable tool or service. The entries are astrid-core's (ADEV-441,
 * `astrid_rules::agent_connections::catalog`), so every app shares them; this module renders
 * their snippets and gates them by brand capability. It replaced three partial catalogs:
 * `lib/integration-registry.ts` (discovery), the harness tabs in
 * `components/agent-runtime-settings.tsx`, and `lib/oauth/oauth-client-presets.ts`.
 * Those now read from here. Adding a tool means adding an entry in astrid-core; a test fails
 * when an entry has more than three steps or its last step is not the test.
 *
 * Brand capability switches gate entries (`enabledConnectionCatalog`).
 */

import { BRAND } from '@/lib/brand/config'
import { AGENTS_CONNECTIONS_PATH } from '@/lib/settings/agents-connections-redirect'
import { CAPABILITIES, type CapabilityKey } from '@/lib/brand/capabilities'
import {
  actionsQueueGateWorkflow,
  loopConnectCommand,
  mcpUrlFor,
  type LoopHarness,
} from '@/lib/agent-skill/loop-recipes'
import {
  agentConnectionsDoor,
  askConnectionCatalog,
  type CoreSnippet,
  type RunJson,
} from '@/lib/core-rules/agent-connections'

/** `inbound`: the tool can access Astrid. `outbound`: Astrid can access the tool. */
export type ConnectionDirection = 'inbound' | 'outbound'

/**
 * How it connects. `sign-in`: the tool opens a browser and the user approves.
 * `access-key`: one click mints a key shown once. `provider-key`: Astrid holds the
 * other system's key. `authorize`: Astrid is authorized on the other system.
 */
export type ConnectionMethod = 'sign-in' | 'access-key' | 'provider-key' | 'authorize'

/**
 * The client shapes an access key is minted with. GitHub Actions and a webhook server
 * are `client_credentials` pairs and nothing else (see oauth-client-presets.ts).
 */
export type OAuthClientPreset = 'githubActions' | 'webhookServer'

/** The one credential an `access-key` entry mints. */
export type ConnectionCredential = { kind: 'oauth-client'; preset: OAuthClientPreset }

export interface ConnectionStep {
  /** `test` is the last step of every entry. */
  kind: 'do' | 'test'
  text: string
}

export interface ConnectionContext {
  origin: string
  /** The mailbox the connection works as; defaults to the entry's first agent. */
  mailbox?: string
}

export interface ConnectionEntry {
  id: string
  name: string
  description: string
  direction: ConnectionDirection
  method: ConnectionMethod
  /** Which agent mailboxes it can work as, and whether it can work as the user. */
  worksAs: { agents: readonly string[]; user: boolean }
  /** At most three; the last is the test. */
  steps: readonly ConnectionStep[]
  /** The exact text to paste on the tool's side. */
  snippet: (context: ConnectionContext) => string
  /** The key an `access-key` entry mints. Absent for every other method. */
  credential?: ConnectionCredential
  /** Capability this entry depends on; omitted when the deployment has it off. */
  capability?: CapabilityKey
  /** The `ai-credentials` service id a `provider-key` entry stores its key under. */
  service?: string
  /** Placeholder and docs link for the key a `provider-key` entry asks for. */
  keyPlaceholder?: string
  keyDocsUrl?: string
  /** Listed under "Something else" in the picker: a script, a server, a custom agent or your own app. */
  somethingElse?: boolean
  /** Tab id in the loop recipes (`AgentLoopRecipes`). */
  loopTab?: string
  /** Redirect URIs the tool's own sign-in uses, prefilled on a hand-made OAuth app. */
  redirectUris?: readonly string[]
  /** How /llms.txt and /docs/integrate describe it, when it is listed there. */
  discovery?: {
    tagline: string
    description: string
    audience: string
    icon: string
    docsPath?: string
    externalUrl?: string
  }
}

/** Render a snippet descriptor from core into the text to paste. Rendering stays per platform. */
function renderSnippet(snippet: CoreSnippet): ConnectionEntry['snippet'] {
  switch (snippet.kind) {
    case 'loopConnect':
      return ({ origin }) => loopConnectCommand(snippet.harness as LoopHarness, origin)
    case 'mcpUrl':
      return ({ origin }) => mcpUrlFor(origin)
    case 'actionsQueueGate':
      return ({ origin, mailbox }) => actionsQueueGateWorkflow({ origin, mailbox: mailbox ?? 'claude' }).content
    case 'template':
      // Core's templates carry `{origin}` and `{mailbox}` (the Actions gate, since core 7ae1f800).
      return ({ origin, mailbox }) =>
        snippet.text.split('{origin}').join(origin).split('{mailbox}').join(mailbox ?? 'claude')
    case 'literal':
      return () => snippet.text
  }
}

let catalogCache: { door: RunJson; entries: readonly ConnectionEntry[] } | null = null

/**
 * The connection catalog: astrid-core's `connectionCatalog` (ADEV-441) for this brand's app name
 * and agent domain, with each snippet descriptor rendered here. Every entry is data in core, so
 * every app lists the same tools with the same steps; the order is the pickers'.
 *
 * Empty while core cannot answer (in the browser, before the door has loaded; the app shell holds
 * its skeleton until then). Entries are the same objects on every call while the door is.
 */
export function connectionCatalog(): readonly ConnectionEntry[] {
  const door = agentConnectionsDoor('connectionCatalog')
  if (!door) return []
  if (catalogCache?.door === door) return catalogCache.entries
  const answer = askConnectionCatalog(door, { app: BRAND.appName, agentDomain: BRAND.agentEmailDomain })
  if (!answer) return []
  const entries = answer.map(({ snippet, ...entry }) => ({
    ...(entry as unknown as Omit<ConnectionEntry, 'snippet'>),
    snippet: renderSnippet(snippet),
  }))
  catalogCache = { door, entries }
  return entries
}

/** The entry with this id, or undefined. */
export function connectionEntry(id: string): ConnectionEntry | undefined {
  return connectionCatalog().find((entry) => entry.id === id)
}

/** The entry a loop-recipes tab renders. */
export function connectionForLoopTab(tab: string): ConnectionEntry | undefined {
  return connectionCatalog().find((entry) => entry.loopTab === tab)
}

/** The entry whose access key is minted with this preset (the first, for shared presets). */
export function connectionForPreset(preset: OAuthClientPreset): ConnectionEntry {
  const entry = connectionCatalog().find(
    (e) => e.credential?.kind === 'oauth-client' && e.credential.preset === preset
  )
  if (!entry) throw new Error(`No connection catalog entry mints the ${preset} preset`)
  return entry
}

/** Entries this deployment offers. */
export function enabledConnectionCatalog(): ConnectionEntry[] {
  return connectionCatalog().filter((entry) => !entry.capability || CAPABILITIES[entry.capability])
}

/** The page every connection flow runs on. */
export { AGENTS_CONNECTIONS_PATH }

/**
 * The stable direct link to one tool's flow, for the Start page, docs and error
 * messages. The page opens the Add flow on that tool.
 */
export function connectionDirectLink(id: string): string {
  return `${AGENTS_CONNECTIONS_PATH}?connect=${encodeURIComponent(id)}`
}

/**
 * The enabled entries of one direction whose name or description matches the
 * query: the flat picker list, or with `somethingElse` the entries behind that row.
 */
export function searchConnectionCatalog(
  direction: ConnectionDirection,
  query: string,
  { somethingElse = false }: { somethingElse?: boolean } = {}
): ConnectionEntry[] {
  const needle = query.trim().toLowerCase()
  return enabledConnectionCatalog().filter(
    (entry) =>
      entry.direction === direction &&
      Boolean(entry.somethingElse) === somethingElse &&
      (!needle || `${entry.name} ${entry.description}`.toLowerCase().includes(needle))
  )
}

/** The sign-in entry that gives an "I run it" agent its steps, or undefined when this deployment has none. */
export function connectionForAgent(mailbox: string): ConnectionEntry | undefined {
  return enabledConnectionCatalog().find(
    (entry) => entry.direction === 'inbound' && entry.method === 'sign-in' && entry.worksAs.agents.includes(mailbox)
  )
}
