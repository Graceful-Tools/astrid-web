/**
 * "AI Agents" and "Connections" became one settings page (ADEV-413). Their old
 * routes redirect there, keeping the query string: the GitHub setup callback
 * lands with `?github=<outcome>` and the project picker with its own param, and
 * both are read on the merged page.
 */

export const AGENTS_CONNECTIONS_PATH = '/settings/agents-connections'

type SearchParams = Record<string, string | string[] | undefined>

export function agentsConnectionsRedirectTarget(searchParams: SearchParams = {}): string {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(searchParams)) {
    if (Array.isArray(value)) value.forEach(item => query.append(key, item))
    else if (value !== undefined) query.append(key, value)
  }
  const suffix = query.toString()
  return suffix ? `${AGENTS_CONNECTIONS_PATH}?${suffix}` : AGENTS_CONNECTIONS_PATH
}
