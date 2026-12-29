/**
 * Copilot on an organization's plan, for a service that answers many people.
 *
 * GitHub's way to do this is a GitHub App with the organization permission "Copilot Requests",
 * installed on the organization that pays. Its installation token belongs to no person and
 * lasts an hour. Do not use one person's token here: a GitHub login is for one person, and
 * every answer would be billed to their seat.
 * https://docs.github.com/en/copilot/how-tos/copilot-sdk/auth/server-to-server-tokens
 */

import { createSign } from 'node:crypto'

export interface GitHubApp {
  /** The App's client id (or numeric app id). */
  id: string
  installationId: string
  /** The private key, in PEM. */
  privateKey: string
  /** https://api.github.com, or your enterprise's own API address. */
  apiUrl: string
}

/** Longer than the longest answer, so a token never runs out during one. */
const SPARE_MS = 15 * 60_000

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')

function appJwt({ id, privateKey }: GitHubApp, now: number): string {
  const seconds = Math.floor(now / 1000)
  // A minute back, for clocks that differ.
  const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iat: seconds - 60, exp: seconds + 540, iss: id })}`
  return `${unsigned}.${createSign('RSA-SHA256').update(unsigned).sign(privateKey, 'base64url')}`
}

/** A function that returns a working token, and asks GitHub for a new one when it has to. */
export function installationTokens(app: GitHubApp, now: () => number = Date.now): () => Promise<string> {
  let current: Promise<{ token: string; expiresAt: number }> | null = null

  async function mint() {
    const response = await fetch(`${app.apiUrl}/app/installations/${encodeURIComponent(app.installationId)}/access_tokens`, {
      method: 'POST',
      headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${appJwt(app, now())}`, 'content-type': 'application/json' },
      // This one permission, whatever else the App was given.
      body: JSON.stringify({ permissions: { organization_copilot_requests: 'read' } }),
      signal: AbortSignal.timeout(30_000),
      redirect: 'error',
    })
    const body = (await response.json().catch(() => ({}))) as { token?: string; expires_at?: string; message?: string }
    if (!response.ok || !body.token || !body.expires_at) {
      throw new Error(`GitHub gave no installation token: HTTP ${response.status} ${body.message ?? ''}`)
    }
    return { token: body.token, expiresAt: Date.parse(body.expires_at) }
  }

  return async () => {
    const held = await current?.catch(() => null)
    if (held && held.expiresAt - now() > SPARE_MS) return held.token
    current = mint()
    return (await current).token
  }
}
