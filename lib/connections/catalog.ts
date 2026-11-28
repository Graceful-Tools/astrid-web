/**
 * The connection catalog (ADEV-412, docs/specs/AGENTS_AND_CONNECTIONS.md §4).
 *
 * One entry per connectable tool or service. It replaced three partial catalogs:
 * `lib/integration-registry.ts` (discovery), the harness tabs in
 * `components/agent-runtime-settings.tsx`, and `lib/oauth/oauth-client-presets.ts`.
 * Those now read from here. Adding a tool means adding an entry; a test fails when an
 * entry has more than three steps or its last step is not the test.
 *
 * Brand capability switches gate entries (`enabledConnectionCatalog`).
 */

import { BRAND } from '@/lib/brand/config'
import { CAPABILITIES, type CapabilityKey } from '@/lib/brand/capabilities'
import {
  actionsQueueGateWorkflow,
  loopConnectCommand,
  mcpUrlFor,
  type LoopHarness,
} from '@/lib/agent-skill/loop-recipes'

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

const APP = BRAND.appName

const testStep = (text: string): ConnectionStep => ({ kind: 'test', text })
const doStep = (text: string): ConnectionStep => ({ kind: 'do', text })

/** A coding harness that signs in to the MCP URL. */
function codingHarness(
  harness: LoopHarness,
  entry: Pick<ConnectionEntry, 'id' | 'name' | 'description' | 'loopTab'> &
    Partial<Pick<ConnectionEntry, 'redirectUris'>> & { mailbox: string }
): ConnectionEntry {
  const { mailbox, ...rest } = entry
  return {
    ...rest,
    direction: 'inbound',
    method: 'sign-in',
    capability: 'integrationMcp',
    worksAs: { agents: [mailbox], user: true },
    steps: [
      doStep(`Run the connect command and approve ${APP} in the browser.`),
      doStep('Install the queue skill and choose how it runs.'),
      testStep('Ask the tool to run the connection check; an empty queue is a success.'),
    ],
    snippet: ({ origin }) => loopConnectCommand(harness, origin),
  }
}

const MCP_URL_STEPS: readonly ConnectionStep[] = [
  doStep('Add the MCP URL as a server in the tool.'),
  doStep(`Sign in and approve ${APP}.`),
  testStep('Ask the tool to list your lists.'),
]

export const CONNECTION_CATALOG: readonly ConnectionEntry[] = [
  codingHarness('claude-code', {
    id: 'claude-code',
    name: 'Claude Code',
    description: 'Work your assigned Ready tasks from Claude Code.',
    loopTab: 'claude-code',
    mailbox: 'claude',
  }),
  codingHarness('copilot', {
    id: 'copilot',
    name: 'Copilot / VS Code',
    description: 'Work your assigned Ready tasks from the GitHub Copilot CLI or VS Code.',
    loopTab: 'copilot',
    mailbox: 'copilot',
    redirectUris: ['http://127.0.0.1:33418', 'https://vscode.dev/redirect'],
  }),
  codingHarness('codex', {
    id: 'codex',
    name: 'Codex',
    description: 'Work your assigned Ready tasks from Codex.',
    loopTab: 'codex',
    mailbox: 'codex',
  }),
  codingHarness('muse', {
    id: 'muse',
    name: 'Muse Code',
    description: 'Work your assigned Ready tasks from Muse Code.',
    loopTab: 'muse',
    mailbox: 'muse',
  }),
  {
    id: 'gemini-cli',
    name: 'Gemini CLI',
    description: 'Work your assigned Ready tasks from the Gemini CLI.',
    direction: 'inbound',
    method: 'sign-in',
    capability: 'integrationMcp',
    worksAs: { agents: ['gemini'], user: true },
    steps: MCP_URL_STEPS,
    snippet: ({ origin }) => mcpUrlFor(origin),
    loopTab: 'gemini',
  },
  {
    id: 'cursor',
    name: 'Cursor',
    description: `Use ${APP} from Cursor.`,
    direction: 'inbound',
    method: 'sign-in',
    capability: 'integrationMcp',
    worksAs: { agents: ['claude'], user: true },
    steps: MCP_URL_STEPS,
    snippet: ({ origin }) => mcpUrlFor(origin),
    loopTab: 'cursor',
  },
  {
    id: 'github-actions',
    name: 'GitHub Actions',
    description: 'Run an agent from a repository workflow when work arrives.',
    direction: 'inbound',
    method: 'access-key',
    // One kind of key wherever the user starts: the client_credentials pair the
    // queue-gate workflow reads, not an MCP access token (spec §4).
    credential: { kind: 'oauth-client', preset: 'githubActions' },
    // The first is the one the recipe addresses when no agent is pinned.
    worksAs: { agents: ['copilot', 'claude', 'codex'], user: false },
    steps: [
      doStep('Create an access key and save it as the ASTRID_CLIENT_ID and ASTRID_CLIENT_SECRET repository secrets.'),
      doStep('Commit the workflow file.'),
      testStep('Run the workflow by hand; an empty queue is a success.'),
    ],
    snippet: ({ origin, mailbox }) =>
      actionsQueueGateWorkflow({ origin, mailbox: mailbox ?? 'claude' }).content,
    loopTab: 'github',
  },
  {
    id: 'webhook-server',
    name: 'Webhook server',
    description: 'A server you host that receives work as soon as it is assigned.',
    direction: 'inbound',
    method: 'access-key',
    credential: { kind: 'oauth-client', preset: 'webhookServer' },
    worksAs: { agents: ['claude'], user: false },
    steps: [
      doStep('Create an access key for the server.'),
      doStep('Give the server its URL and key.'),
      testStep('Assign the agent a task and check the server receives it.'),
    ],
    snippet: ({ origin }) => `${origin}/api/v1/oauth/token`,
  },
  {
    id: 'chatgpt-actions',
    name: 'ChatGPT Actions',
    description: `Power custom GPTs with ${APP} data.`,
    direction: 'inbound',
    method: 'sign-in',
    capability: 'integrationChatGptActions',
    worksAs: { agents: [], user: true },
    steps: [
      doStep('Import the OpenAPI spec into a custom GPT.'),
      doStep(`Sign in and approve ${APP}.`),
      testStep('Ask the GPT to list your tasks.'),
    ],
    snippet: ({ origin }) => `${origin}/.well-known/astrid-openapi.yaml`,
    discovery: {
      tagline: `Power custom GPTs with ${APP} data`,
      description: `Use ${APP}'s OpenAPI spec and OAuth consent screen to create custom GPT actions. Users connect via OAuth to manage tasks from ChatGPT.`,
      audience: 'ChatGPT users, GPT builders',
      icon: 'MessageSquare',
      docsPath: '/docs/connections/chatgpt-actions',
    },
  },
  {
    id: 'custom-agent',
    name: 'Custom Agents',
    description: 'An agent you build, with its own address and a live event stream.',
    direction: 'inbound',
    method: 'access-key',
    capability: 'integrationCustomAgents',
    credential: { kind: 'oauth-client', preset: 'webhookServer' },
    worksAs: { agents: ['custom'], user: false },
    steps: [
      doStep('Register the agent and create its access key.'),
      doStep('Open the event stream from your agent.'),
      testStep('Assign the agent a task and check the event arrives.'),
    ],
    snippet: ({ origin }) => `${origin}/api/v1/agent-queue`,
    discovery: {
      tagline: 'Build custom AI agents with SSE events',
      description: `Open protocol for connecting autonomous AI agents. Your agent gets an @${BRAND.agentEmailDomain} identity, OAuth credentials, and real-time SSE event stream.`,
      audience: 'AI agent developers, custom integrations',
      icon: 'Bot',
      docsPath: '/docs/custom-agents',
    },
  },
  {
    id: 'rest-api',
    name: 'REST API',
    description: 'Scripts and your own apps: tasks, lists and comments over HTTP.',
    direction: 'inbound',
    method: 'access-key',
    credential: { kind: 'oauth-client', preset: 'webhookServer' },
    worksAs: { agents: [], user: true },
    steps: [
      doStep('Create an access key.'),
      doStep('Exchange it for a bearer token.'),
      testStep('Call GET /api/v1/lists with the token.'),
    ],
    snippet: ({ origin }) => `${origin}/api/v1/oauth/token`,
    discovery: {
      tagline: 'CRUD for tasks, lists, and comments',
      description:
        'Full REST API with OAuth2 authentication. Create, read, update, and delete tasks, lists, comments, and members programmatically.',
      audience: 'Backend developers, scripts, automation',
      icon: 'Code2',
      docsPath: '/docs/endpoints',
    },
  },
  {
    id: 'astrid-sdk',
    name: `${APP} SDK`,
    description: 'The agent runner and a typed client for services you operate.',
    direction: 'inbound',
    method: 'access-key',
    credential: { kind: 'oauth-client', preset: 'webhookServer' },
    worksAs: { agents: ['custom'], user: false },
    steps: [
      doStep('Install the package.'),
      doStep('Set the access key in the environment.'),
      testStep('Run astrid-agent queue; an empty queue is a success.'),
    ],
    snippet: () => 'npm install @gracefultools/astrid-sdk',
    discovery: {
      tagline: 'Agent runner and typed client for Custom Agents',
      description:
        `npm package for an agent service you operate: the astrid-agent command (check the queue, claim, release) for schedulers and CI, and a typed REST client for the queue, claims and comments. Real-time delivery for OpenClaw is the OpenClaw channel plugin. Coding harnesses connect through "Connect my coding agent" instead.`,
      audience: 'Developers operating a Custom Agent runtime',
      icon: 'Terminal',
      externalUrl: 'https://www.npmjs.com/package/@gracefultools/astrid-sdk',
    },
  },
]

/** The entry with this id, or undefined. */
export function connectionEntry(id: string): ConnectionEntry | undefined {
  return CONNECTION_CATALOG.find((entry) => entry.id === id)
}

/** The entry a loop-recipes tab renders. */
export function connectionForLoopTab(tab: string): ConnectionEntry | undefined {
  return CONNECTION_CATALOG.find((entry) => entry.loopTab === tab)
}

/** The entry whose access key is minted with this preset (the first, for shared presets). */
export function connectionForPreset(preset: OAuthClientPreset): ConnectionEntry {
  const entry = CONNECTION_CATALOG.find(
    (e) => e.credential?.kind === 'oauth-client' && e.credential.preset === preset
  )
  if (!entry) throw new Error(`No connection catalog entry mints the ${preset} preset`)
  return entry
}

/** Entries this deployment offers. */
export function enabledConnectionCatalog(): ConnectionEntry[] {
  return CONNECTION_CATALOG.filter((entry) => !entry.capability || CAPABILITIES[entry.capability])
}
