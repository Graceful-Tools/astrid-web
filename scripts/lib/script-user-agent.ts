/**
 * Which of our scripts sent a request (ADEV-1425).
 *
 * Node's fetch calls itself `node`, so in the function metrics every script, agent and runner looked
 * like one client. `loadScriptEnv()` installs this once, which covers the fifty-odd scripts that call
 * fetch directly. The name is the script's file name and nothing about the person or machine.
 */

import { basename } from 'path'
import { brandOrigin, mcpDefaultBaseUrl } from '../../lib/brand/config'

const MARK = Symbol.for('astrid.script-user-agent')

export function scriptUserAgent(entry: string | undefined = process.argv[1]): string {
  const name = basename(entry ?? '').replace(/\.[cm]?[jt]s$/, '').replace(/[^\w-]/g, '')
  return `astrid-script/${name || 'unknown'}`
}

/** The Astrid API as scripts address it. No other host is told anything. */
function apiOrigins(): Set<string> {
  const origins = new Set<string>()
  for (const value of [process.env.ASTRID_API_URL, mcpDefaultBaseUrl(), brandOrigin()]) {
    try {
      if (value) origins.add(new URL(value.trim()).origin)
    } catch {
      // Not a URL: nothing to name.
    }
  }
  return origins
}

/** `fetchImpl`, naming the script on requests to `origins` that do not name themselves. */
export function namedFetch(
  fetchImpl: typeof fetch,
  userAgent: string,
  origins: ReadonlySet<string>,
): typeof fetch {
  return (input, init) => {
    if (typeof input !== 'string' && !(input instanceof URL)) return fetchImpl(input, init)
    if (!URL.canParse(String(input)) || !origins.has(new URL(String(input)).origin)) return fetchImpl(input, init)
    const headers = new Headers(init?.headers)
    if (!headers.has('user-agent')) headers.set('user-agent', userAgent)
    return fetchImpl(input, { ...init, headers })
  }
}

/** Name this process's requests to the Astrid API. Safe to call twice. */
export function nameScriptRequests(): void {
  const current = globalThis.fetch as typeof fetch & { [MARK]?: true }
  if (current[MARK]) return
  globalThis.fetch = Object.assign(namedFetch(current, scriptUserAgent(), apiOrigins()), { [MARK]: true as const })
}
