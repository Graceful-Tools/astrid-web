/**
 * Integration Registry — the discovery listing for /llms.txt (machine-readable) and
 * /docs/integrate (human-readable).
 *
 * Each tool's wording lives on its entry in the connection catalog
 * (lib/connections/catalog.ts, ADEV-412); this file only picks and orders them.
 * Brand-bearing strings come from lib/brand/config.ts so a fork rebrands via env.
 */

import { BRAND } from '@/lib/brand/config'
import { CAPABILITIES, type CapabilityKey } from '@/lib/brand/capabilities'
import { connectionEntry } from '@/lib/connections/catalog'

export const ASTRID_DESCRIPTION =
  `${BRAND.appName} is a task management app with native AI agent integration. ` +
  'Families and teams use it for shared lists, and AI agents can be assigned tasks just like people.'

export interface IntegrationMethod {
  id: string
  /**
   * Capability this method depends on. When the deployment has it disabled the method
   * is omitted from /llms.txt and /docs/integrate — advertising an endpoint that
   * answers 404 sends agents and integrators down a dead end. Task 97208a72.
   */
  capability?: CapabilityKey
  name: string
  tagline: string
  description: string
  audience: string
  icon: string // lucide-react icon name
  docsPath?: string
  externalUrl?: string
}

/**
 * The published id stays (/llms.txt and /docs/integrate use it); the wording is the
 * catalog entry's.
 */
function discoveryMethod(id: string, entryId: string): IntegrationMethod {
  const entry = connectionEntry(entryId)
  if (!entry?.discovery) throw new Error(`Connection catalog entry ${entryId} has no discovery wording`)
  return { id, capability: entry.capability, name: entry.name, ...entry.discovery }
}

/**
 * "Connect my coding agent" is the one row that is not a tool: it names the coding
 * harness entries (Claude Code, Copilot, Codex, Muse, Gemini CLI, Cursor) as a group.
 */
export const INTEGRATION_METHODS: IntegrationMethod[] = [
  {
    id: 'mcp',
    capability: 'integrationMcp',
    name: 'Connect my coding agent',
    tagline: 'Work your assigned Ready tasks from a coding-agent queue',
    description:
      `Connect Claude Code, Codex, GitHub Copilot, or Gemini to ${BRAND.appName}. Assign tasks, mark them Ready, and let your existing coding harness work its queue.`,
    audience: 'Developers using a local or hosted coding harness',
    icon: 'Terminal',
    docsPath: '/docs/connections/claude-code',
  },
  discoveryMethod('rest-api', 'rest-api'),
  discoveryMethod('custom-agents', 'custom-agent'),
  discoveryMethod('chatgpt', 'chatgpt-actions'),
  discoveryMethod('sdk', 'astrid-sdk'),
]

const ALL_WELL_KNOWN_ENDPOINTS = [
  { path: '/.well-known/ai-plugin.json', description: 'ChatGPT plugin manifest', capability: 'integrationChatGptActions' },
  { path: '/.well-known/astrid-openapi.yaml', description: 'OpenAPI 3.0 specification', capability: 'integrationChatGptActions' },
  { path: '/llms.txt', description: 'LLM-readable integration guide' },
  { path: '/api/mcp/context', description: 'MCP capabilities and operations', capability: 'integrationMcp' },
] as const satisfies ReadonlyArray<{ path: string; description: string; capability?: CapabilityKey }>

/** Only what this deployment actually serves. */
export const WELL_KNOWN_ENDPOINTS = ALL_WELL_KNOWN_ENDPOINTS.filter(
  (endpoint) => !('capability' in endpoint) || CAPABILITIES[endpoint.capability as CapabilityKey]
)

/** Integration methods this deployment actually offers. */
export function enabledIntegrationMethods(): IntegrationMethod[] {
  return INTEGRATION_METHODS.filter((m) => !m.capability || CAPABILITIES[m.capability])
}
