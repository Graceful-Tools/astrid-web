/**
 * Mint a short-lived GitHub installation token from the Astrid Agent Coder app (ADEV-563).
 *
 * Unattended local loops (the second Mac, the PC) push with this instead of a person's `gh`
 * login, exactly as the cloud worker does. The app can push branches and open PRs; it has no
 * Workflows or admin permission. Pure over an injected `fetch`, so it is tested without a network
 * (tests/scripts/agent-gh-token.test.ts). Nothing here prints the key or the token.
 */
import { createSign } from 'node:crypto'

export const DEFAULT_OWNER = 'Graceful-Tools'
export const DEFAULT_REPOS = ['astrid-web', 'astrid-core']
/** Same grant as agent-run.yml's mint: no workflows, no admin. */
export const TOKEN_PERMISSIONS = { contents: 'write', pull_requests: 'write', actions: 'read' } as const

type FetchFn = (url: string, init: RequestInit) => Promise<Response>

export function base64Url(buf: Buffer): string {
  return buf.toString('base64url')
}

/** An RS256 app JWT, valid for 9 minutes (GitHub's maximum is 10). `nowMs` is injectable. */
export function buildAppJwt(appId: string, privateKeyPem: string, nowMs = Date.now()): string {
  const iat = Math.floor(nowMs / 1000) - 30
  const header = base64Url(Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })))
  const payload = base64Url(Buffer.from(JSON.stringify({ iat, exp: iat + 570, iss: appId })))
  const signature = createSign('RSA-SHA256').update(`${header}.${payload}`).sign(privateKeyPem)
  return `${header}.${payload}.${base64Url(signature)}`
}

/**
 * A key as read from the keystore (ADEV-598): macOS returns a multi-line Keychain value as hex, and
 * a one-line value may carry literal `\n`. Both come back as a real multi-line PEM.
 */
export function normalizeKeychainKey(raw: string): string {
  const value = raw.trim()
  if (/^([0-9a-fA-F]{2})+$/.test(value)) {
    // Keychain hex is UTF-8. Windows' agent-gh-token.ps1 hands over the raw Credential Manager blob
    // as hex too: UTF-8 when stored by -StoreKey (the only form that fits the 2,560-byte cap), or
    // UTF-16LE when stored by cmdkey (ADEV-651).
    for (const encoding of ['utf8', 'utf16le'] as const) {
      const decoded = Buffer.from(value, 'hex').toString(encoding)
      if (decoded.includes('-----BEGIN')) return normalizeKeychainKey(decoded)
    }
  }
  return value.includes('\n') ? raw : value.replace(/\\n/g, '\n')
}

export function parseRepoList(raw: string | undefined): string[] {
  if (!raw || !raw.trim()) return [...DEFAULT_REPOS]
  const repos = raw
    .split(',')
    .map((r) => r.trim())
    .filter(Boolean)
  for (const repo of repos) {
    if (!/^[A-Za-z0-9._-]+$/.test(repo)) throw new Error(`not a repo name: ${repo} (names only, no owner)`)
  }
  return repos
}

export interface MintOptions {
  appId: string
  privateKey: string
  owner?: string
  repos?: string[]
  fetchFn?: FetchFn
}

export async function mintInstallationToken(opts: MintOptions): Promise<string> {
  const fetchFn: FetchFn = opts.fetchFn ?? ((url, init) => fetch(url, init))
  const owner = opts.owner ?? DEFAULT_OWNER
  const repos = opts.repos ?? DEFAULT_REPOS
  const base = 'https://api.github.com'
  const common = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    Authorization: `Bearer ${buildAppJwt(opts.appId, opts.privateKey)}`,
  }

  const listed = await fetchFn(`${base}/app/installations`, { headers: common })
  if (!listed.ok) throw new Error(`could not list app installations (HTTP ${listed.status})`)
  const installations = (await listed.json()) as { id: number; account?: { login?: string } }[]
  const installation = installations.find((i) => i.account?.login?.toLowerCase() === owner.toLowerCase())
  if (!installation) throw new Error(`the Coder app is not installed on ${owner}`)

  const res = await fetchFn(`${base}/app/installations/${installation.id}/access_tokens`, {
    method: 'POST',
    headers: { ...common, 'Content-Type': 'application/json' },
    body: JSON.stringify({ repositories: repos, permissions: TOKEN_PERMISSIONS }),
  })
  if (!res.ok) {
    throw new Error(
      `could not mint an installation token for ${repos.join(', ')} (HTTP ${res.status}); ` +
        'is the Coder app installed on each repo?',
    )
  }
  const { token } = (await res.json()) as { token?: string }
  if (!token) throw new Error('GitHub returned no token')
  return token
}
