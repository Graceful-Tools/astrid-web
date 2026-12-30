/**
 * Whitelabel Phase 6 (task 97208a72) — build-time capability configuration.
 *
 * An enterprise deployment may want the product's front end with its own back-end
 * services: no Google sign-in, no Google Tasks sync, GitHub Issues but not MCP. These
 * tests pin the properties that make that safe to rely on:
 *
 *   1. defaults enable everything, so an existing deployment is unaffected;
 *   2. a disabled capability is refused SERVER-SIDE, not merely hidden — an unenforced
 *      switch is worse than no switch, because it reads as a security boundary;
 *   3. the refusal is 404, not 403, so a deployment does not disclose which features it
 *      has turned off;
 *   4. a build with no sign-in method at all fails loudly instead of locking everyone out.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const CAP_PREFIX = 'NEXT_PUBLIC_BRAND_ENABLE_'

function clearCapabilityEnv() {
  for (const key of Object.keys(process.env)) {
    if (key.startsWith(CAP_PREFIX)) delete process.env[key]
  }
}

describe('capability defaults (task 97208a72)', () => {
  const ORIGINAL_ENV = { ...process.env }

  beforeEach(() => {
    vi.resetModules()
    clearCapabilityEnv()
  })

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV }
  })

  it('enables every capability when nothing is configured — except the opt-in sign-in providers and GitHub Projects', async () => {
    const { CAPABILITIES } = await import('@/lib/brand/capabilities')

    // GitHub and SSO sign-in need credentials, so they are on only when listed
    // in NEXT_PUBLIC_BRAND_AUTH_PROVIDERS (spec §6.2). Defaulting them on would
    // put a failing button on every existing deployment.
    // GitHub Projects is off unless a brand sets it: never on Astrid (D5, AWTD-1151).
    // Mirroring agent assignment as a GitHub label is the partner's call (C3, AWTD-1191).
    // Goal signals is off unless a deployment sets it (ADEV-272).
    const OPT_IN = new Set(['authGithub', 'authSso', 'githubProjects', 'githubAgentLabels', 'goalSignals'])
    for (const [key, value] of Object.entries(CAPABILITIES)) {
      expect(value, `${key} default`).toBe(!OPT_IN.has(key))
    }
  })

  it('treats the documented falsey spellings as disabled', async () => {
    for (const spelling of ['false', 'FALSE', '0', 'off', 'no', ' false ']) {
      vi.resetModules()
      process.env.NEXT_PUBLIC_BRAND_ENABLE_MCP = spelling
      const { CAPABILITIES } = await import('@/lib/brand/capabilities')
      expect(CAPABILITIES.integrationMcp, `"${spelling}" should disable`).toBe(false)
    }
  })

  it('treats an empty or unrecognised value as enabled rather than disabled', async () => {
    // Failing open is right here: a typo must not silently remove a feature.
    for (const spelling of ['', '   ', 'true', 'yes', 'enabled', 'banana']) {
      vi.resetModules()
      process.env.NEXT_PUBLIC_BRAND_ENABLE_MCP = spelling
      const { CAPABILITIES } = await import('@/lib/brand/capabilities')
      expect(CAPABILITIES.integrationMcp, `"${spelling}" should stay enabled`).toBe(true)
    }
  })

  it('keeps Custom Agents and the legacy OpenClaw capability on one switch', async () => {
    process.env.NEXT_PUBLIC_BRAND_ENABLE_OPENCLAW = 'false'
    const { CAPABILITIES } = await import('@/lib/brand/capabilities')

    expect(CAPABILITIES.integrationCustomAgents).toBe(false)
    expect(CAPABILITIES.integrationOpenClaw).toBe(false)
  })

  it('disables capabilities independently of one another', async () => {
    process.env.NEXT_PUBLIC_BRAND_ENABLE_SYNC_GOOGLE_TASKS = 'false'
    const { CAPABILITIES } = await import('@/lib/brand/capabilities')

    expect(CAPABILITIES.syncGoogleTasks).toBe(false)
    expect(CAPABILITIES.syncGithubIssues).toBe(true)
    expect(CAPABILITIES.integrationMcp).toBe(true)
  })
})

describe('capability enforcement is server-side (task 97208a72)', () => {
  const ORIGINAL_ENV = { ...process.env }

  beforeEach(() => {
    vi.resetModules()
    clearCapabilityEnv()
  })

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV }
  })

  it('capabilityGate returns nothing while the capability is enabled', async () => {
    const { capabilityGate } = await import('@/lib/brand/capabilities')
    expect(capabilityGate('syncGoogleTasks')).toBeNull()
  })

  it('capabilityGate answers 404 — not 403 — when disabled', async () => {
    process.env.NEXT_PUBLIC_BRAND_ENABLE_SYNC_GOOGLE_TASKS = 'false'
    const { capabilityGate } = await import('@/lib/brand/capabilities')

    const response = capabilityGate('syncGoogleTasks')
    expect(response).not.toBeNull()
    // 403 would confirm the endpoint exists and is merely withheld from this caller.
    expect(response!.status).toBe(404)
    await expect(response!.json()).resolves.toEqual({ error: 'Not found' })
  })

  it('withAuth refuses a disabled route WITHOUT authenticating', async () => {
    process.env.NEXT_PUBLIC_BRAND_ENABLE_SYNC_GOOGLE_TASKS = 'false'

    const authenticateAPI = vi.fn()
    vi.doMock('@/lib/api-auth-middleware', async () => {
      const actual = await vi.importActual<Record<string, unknown>>('@/lib/api-auth-middleware')
      return { ...actual, authenticateAPI }
    })

    const { withAuth } = await import('@/lib/api-auth-wrapper')
    const handler = vi.fn()
    const route = withAuth({ capability: 'syncGoogleTasks', tag: 'test' }, handler as never)

    const response = await route(
      new Request('https://example.test/api/v1/sync/google/tasks') as never,
      undefined as never
    )

    expect(response.status).toBe(404)
    expect(handler).not.toHaveBeenCalled()
    // Short-circuiting before auth is the point: no DB or token work for a route this
    // deployment does not serve.
    expect(authenticateAPI).not.toHaveBeenCalled()
  })

  it('withAuth leaves an enabled route on its normal path', async () => {
    const auth = { userId: 'user-1', scopes: ['tasks:read'], source: 'session' }
    vi.doMock('@/lib/api-auth-middleware', async () => {
      const actual = await vi.importActual<Record<string, unknown>>('@/lib/api-auth-middleware')
      return { ...actual, authenticateAPI: vi.fn().mockResolvedValue(auth) }
    })

    const { withAuth } = await import('@/lib/api-auth-wrapper')
    const { NextResponse } = await import('next/server')
    const handler = vi.fn().mockResolvedValue(NextResponse.json({ ok: true }))
    const route = withAuth({ capability: 'syncGoogleTasks', tag: 'test' }, handler as never)

    const response = await route(
      new Request('https://example.test/api/v1/sync/google/tasks') as never,
      undefined as never
    )

    expect(response.status).toBe(200)
    expect(handler).toHaveBeenCalledOnce()
  })
})

describe('authentication configuration must stay usable (task 97208a72)', () => {
  const ORIGINAL_ENV = { ...process.env }

  beforeEach(() => {
    vi.resetModules()
    clearCapabilityEnv()
  })

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV }
  })

  it('lists the enabled sign-in methods', async () => {
    process.env.NEXT_PUBLIC_BRAND_ENABLE_AUTH_APPLE = 'false'
    const { enabledAuthMethods } = await import('@/lib/brand/capabilities')

    expect(enabledAuthMethods()).toEqual(['authGoogle', 'authPasskey'])
  })

  it('accepts a configuration with only one sign-in method', async () => {
    process.env.NEXT_PUBLIC_BRAND_ENABLE_AUTH_GOOGLE = 'false'
    process.env.NEXT_PUBLIC_BRAND_ENABLE_AUTH_APPLE = 'false'
    const { assertUsableAuthConfiguration } = await import('@/lib/brand/capabilities')

    expect(() => assertUsableAuthConfiguration()).not.toThrow()
  })

  it('throws when every sign-in method is disabled', async () => {
    process.env.NEXT_PUBLIC_BRAND_ENABLE_AUTH_GOOGLE = 'false'
    process.env.NEXT_PUBLIC_BRAND_ENABLE_AUTH_APPLE = 'false'
    process.env.NEXT_PUBLIC_BRAND_ENABLE_AUTH_PASSKEY = 'false'
    const { assertUsableAuthConfiguration } = await import('@/lib/brand/capabilities')

    // A build nobody can sign in to is an outage, not a degraded feature — it must fail
    // at startup rather than at the first user's sign-in attempt.
    expect(() => assertUsableAuthConfiguration()).toThrow(/no one could sign in/i)
  })
})

describe('the login-provider list drives the auth capabilities (spec §6.2)', () => {
  const ORIGINAL_ENV = { ...process.env }

  beforeEach(() => {
    vi.resetModules()
    clearCapabilityEnv()
    delete process.env.NEXT_PUBLIC_BRAND_AUTH_PROVIDERS
  })

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV }
  })

  it('offers exactly the listed providers, in order', async () => {
    process.env.NEXT_PUBLIC_BRAND_AUTH_PROVIDERS = 'github,passkey'
    const { CAPABILITIES, AUTH_PROVIDERS } = await import('@/lib/brand/capabilities')

    expect(AUTH_PROVIDERS).toEqual(['github', 'passkey'])
    expect(CAPABILITIES.authGithub).toBe(true)
    expect(CAPABILITIES.authPasskey).toBe(true)
    expect(CAPABILITIES.authGoogle).toBe(false)
    expect(CAPABILITIES.authApple).toBe(false)
    expect(CAPABILITIES.authSso).toBe(false)
  })

  it('leaves GitHub and SSO off when nothing lists them', async () => {
    const { CAPABILITIES, AUTH_PROVIDERS } = await import('@/lib/brand/capabilities')

    expect(AUTH_PROVIDERS).toEqual(['google', 'apple', 'passkey'])
    expect(CAPABILITIES.authGithub).toBe(false)
    expect(CAPABILITIES.authSso).toBe(false)
  })

  it('counts a GitHub-only deployment as one you can sign in to', async () => {
    process.env.NEXT_PUBLIC_BRAND_AUTH_PROVIDERS = 'github'
    const { assertUsableAuthConfiguration, enabledAuthMethods } = await import('@/lib/brand/capabilities')

    expect(enabledAuthMethods()).toEqual(['authGithub'])
    expect(() => assertUsableAuthConfiguration()).not.toThrow()
  })

  it('still refuses a list that leaves nobody able to sign in', async () => {
    process.env.NEXT_PUBLIC_BRAND_AUTH_PROVIDERS = 'okta'
    const { assertUsableAuthConfiguration } = await import('@/lib/brand/capabilities')

    expect(() => assertUsableAuthConfiguration()).toThrow(/no one could sign in/i)
  })
})

describe('discovery documents follow the capabilities (task 97208a72)', () => {
  const ORIGINAL_ENV = { ...process.env }

  beforeEach(() => {
    vi.resetModules()
    clearCapabilityEnv()
  })

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV }
  })

  it('advertises every integration by default', async () => {
    const { enabledIntegrationMethods, WELL_KNOWN_ENDPOINTS } =
      await import('@/lib/integration-registry')

    expect(enabledIntegrationMethods().map((m) => m.id)).toContain('mcp')
    expect(enabledIntegrationMethods().map((m) => m.id)).toContain('custom-agents')
    expect(WELL_KNOWN_ENDPOINTS.map((e) => e.path)).toContain('/api/mcp/context')
  })

  it('omits a disabled integration rather than advertising a dead endpoint', async () => {
    process.env.NEXT_PUBLIC_BRAND_ENABLE_MCP = 'false'
    const { enabledIntegrationMethods, WELL_KNOWN_ENDPOINTS } =
      await import('@/lib/integration-registry')

    const ids = enabledIntegrationMethods().map((m) => m.id)
    expect(ids).not.toContain('mcp')
    // Unrelated integrations are untouched.
    expect(ids).toContain('rest-api')
    expect(WELL_KNOWN_ENDPOINTS.map((e) => e.path)).not.toContain('/api/mcp/context')
    expect(WELL_KNOWN_ENDPOINTS.map((e) => e.path)).toContain('/llms.txt')
  })
})

describe('GET /api/v1/capabilities (task 97208a72)', () => {
  const ORIGINAL_ENV = { ...process.env }

  beforeEach(() => {
    vi.resetModules()
    clearCapabilityEnv()
  })

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV }
  })

  it('reports everything available by default', async () => {
    delete process.env.GOOGLE_CLIENT_ID
    const { GET } = await import('@/app/api/v1/capabilities/route')
    const body = await (await GET()).json()

    expect(body.auth).toEqual({
      google: true, apple: true, passkey: true, github: false, sso: false,
      // Ordered — the order is the button order (spec §6.5). Clients that
      // predate this read the booleans, which keep their meaning.
      providers: [
        { id: 'google', kind: 'oauth' },
        { id: 'apple', kind: 'oauth' },
        { id: 'passkey', kind: 'webauthn' },
      ],
    })
    expect(body.sync).toEqual({ googleTasks: true, githubIssues: true })
    expect(body.integrations.customAgents).toBe(true)
    expect(body.integrations.openclaw).toBe(true)
    expect(body.brand.appName).toBe('Astrid')
  })

  // ADEV-124 / iOS ADEV-121: the stock apps can sign in to a partner's server, which updates on
  // its own schedule. The level says which client-facing behaviour it has, so an app can refuse
  // a server too old for it with a clear message instead of failing oddly.
  it('says which API level it serves', async () => {
    const { GET } = await import('@/app/api/v1/capabilities/route')
    const { SERVER_API_LEVEL } = await import('@/lib/api-level')
    const body = await (await GET()).json()

    expect(body.meta).toEqual({ apiVersion: 'v1', apiLevel: SERVER_API_LEVEL })
    expect(Number.isInteger(SERVER_API_LEVEL)).toBe(true)
    expect(SERVER_API_LEVEL).toBeGreaterThanOrEqual(1)
  })

  it('reflects what the deployment has turned off', async () => {
    process.env.NEXT_PUBLIC_BRAND_ENABLE_SYNC_GOOGLE_TASKS = 'false'
    process.env.NEXT_PUBLIC_BRAND_ENABLE_AUTH_GOOGLE = 'false'
    const { GET } = await import('@/app/api/v1/capabilities/route')
    const body = await (await GET()).json()

    expect(body.sync.googleTasks).toBe(false)
    expect(body.sync.githubIssues).toBe(true)
    expect(body.auth.google).toBe(false)
    expect(body.auth.passkey).toBe(true)
  })

  it('serves the configured provider list in order (spec §6.5)', async () => {
    process.env.NEXT_PUBLIC_BRAND_AUTH_PROVIDERS = 'github,sso,passkey'
    const { GET } = await import('@/app/api/v1/capabilities/route')
    const body = await (await GET()).json()

    expect(body.auth.providers).toEqual([
      { id: 'github', kind: 'oauth' },
      { id: 'sso', kind: 'oidc' },
      { id: 'passkey', kind: 'webauthn' },
    ])
    expect(body.auth).toMatchObject({ github: true, sso: true, passkey: true, google: false, apple: false })
  })

  // ADEV-1516: Android's Credential Manager asks Google for an ID token FOR the web client, so the
  // app needs that id, and a white-label brand has its own. It is public; the secret never is.
  describe('the web Google client id (ADEV-1516)', () => {
    const WEB_CLIENT_ID = 'brand-web.apps.googleusercontent.com'

    async function servedAuth() {
      const { GET } = await import('@/app/api/v1/capabilities/route')
      return (await (await GET()).json()).auth
    }

    beforeEach(() => {
      delete process.env.GOOGLE_ALLOWED_AUDIENCES
      process.env.GOOGLE_CLIENT_ID = WEB_CLIENT_ID
      process.env.GOOGLE_CLIENT_SECRET = 'never-served'
    })

    it('is served beside the flags, without the secret', async () => {
      const auth = await servedAuth()

      expect(auth.googleClientId).toBe(WEB_CLIENT_ID)
      expect(JSON.stringify(auth)).not.toContain('never-served')
    })

    it('is absent when no client is configured', async () => {
      for (const unset of [undefined, '', '  ']) {
        vi.resetModules()
        if (unset === undefined) delete process.env.GOOGLE_CLIENT_ID
        else process.env.GOOGLE_CLIENT_ID = unset

        expect('googleClientId' in (await servedAuth())).toBe(false)
      }
    })

    it('is absent when Google sign-in is off', async () => {
      process.env.NEXT_PUBLIC_BRAND_ENABLE_AUTH_GOOGLE = 'false'

      expect('googleClientId' in (await servedAuth())).toBe(false)
    })

    it('is served only when the sign-in route would accept a token made for it', async () => {
      process.env.GOOGLE_ALLOWED_AUDIENCES = 'someone-else.apps.googleusercontent.com'
      expect('googleClientId' in (await servedAuth())).toBe(false)

      vi.resetModules()
      process.env.GOOGLE_ALLOWED_AUDIENCES = `someone-else.apps.googleusercontent.com, ${WEB_CLIENT_ID}`
      expect((await servedAuth()).googleClientId).toBe(WEB_CLIENT_ID)
    })
  })

  it('never discloses the agent email domain', async () => {
    // Clients compare agent identities the server returned; they must not build one.
    const { GET } = await import('@/app/api/v1/capabilities/route')
    const body = await (await GET()).json()

    expect(JSON.stringify(body)).not.toContain('agentEmailDomain')
  })

  // The brand block is what makes the SERVER the authority on brand text. One mobile
  // binary can point at several deployments, so a build-time-only brand on the client
  // is wrong for the same reason a build-time-only capability set was.

  it('serves the full brand text so a client can present the right brand', async () => {
    const { GET } = await import('@/app/api/v1/capabilities/route')
    const body = await (await GET()).json()

    expect(body.brand).toEqual({
      appName: 'Astrid',
      wordmark: 'astrid',
      slogan: 'Get it done!',
      agentName: 'Astrid',
      feedbackListId: '6afe098f-e163-46f7-ac4b-4f879a9314eb',
    })
  })

  it('serves a rebranded deployment its own text', async () => {
    process.env.NEXT_PUBLIC_BRAND_NAME = 'Acme'
    process.env.NEXT_PUBLIC_BRAND_WORDMARK = 'ACME'
    process.env.NEXT_PUBLIC_BRAND_SLOGAN = 'Ship it.'
    process.env.NEXT_PUBLIC_BRAND_AGENT_NAME = 'Ada'
    process.env.NEXT_PUBLIC_BRAND_FEEDBACK_LIST_ID = ''

    const { GET } = await import('@/app/api/v1/capabilities/route')
    const body = await (await GET()).json()

    expect(body.brand).toEqual({
      appName: 'Acme',
      wordmark: 'ACME',
      slogan: 'Ship it.',
      agentName: 'Ada',
    })
    expect(JSON.stringify(body)).not.toContain('Astrid')
  })

  // The brand's VOICE. Native clients each shipped their own copy of Astrid's nags, so
  // a partner replaced them once per platform with nothing keeping the copies in step.

  it('omits the copy block entirely when the deployment overrides nothing', async () => {
    // The common case — Astrid itself. The endpoint carries what DIFFERS, so the
    // default deployment pays no bytes and clients keep their built-in set.
    const { GET } = await import('@/app/api/v1/capabilities/route')
    const body = await (await GET()).json()

    expect(body.copy).toBeUndefined()
  })

  it('serves the voice a brand actually overrides', async () => {
    process.env.NEXT_PUBLIC_BRAND_COPY = JSON.stringify({
      reminders: { general: ['A moment, please.'], due: ['It is time.'] },
    })

    const { GET } = await import('@/app/api/v1/capabilities/route')
    const body = await (await GET()).json()

    expect(body.copy.reminders.general).toEqual(['A moment, please.'])
    expect(body.copy.reminders.due).toEqual(['It is time.'])
    // An unsupplied set is absent, not empty — clients must be able to tell "no
    // override" from "an override that is empty", or they would fire blank reminders.
    expect(body.copy.reminders.responses).toBeUndefined()
  })

  it('does not serve a copy block for malformed brand copy', async () => {
    // Malformed copy degrades to the built-in voice rather than propagating garbage to
    // every client. Bad brand copy must never take down reminders.
    process.env.NEXT_PUBLIC_BRAND_COPY = '{not json'

    const { GET } = await import('@/app/api/v1/capabilities/route')
    const body = await (await GET()).json()

    expect(body.copy).toBeUndefined()
  })

  it('never discloses the brand domain or the accent colour', async () => {
    // Both are client-side decisions, not the server's to make:
    //   domain — a server naming "its" brand domain would be telling a client which
    //     cookies to clear and which Universal Links to claim.
    //   accentColor — clients resolve colours once at launch so no render parses a hex
    //     string; a server-driven accent would cost that on every colour read.
    const { GET } = await import('@/app/api/v1/capabilities/route')
    const body = await (await GET()).json()

    expect(Object.keys(body.brand).sort()).toEqual(
      ['agentName', 'appName', 'feedbackListId', 'slogan', 'wordmark']
    )
  })

  // AWTD-1443: the Report an Issue list is a row in THIS deployment's database, so the
  // deployment names it. Absent means "no in-app feedback list; open the web".

  it("serves the feedback list id, defaulting to Astrid's own list (AWTD-1443)", async () => {
    const { GET } = await import('@/app/api/v1/capabilities/route')
    const body = await (await GET()).json()

    expect(body.brand.feedbackListId).toBe('6afe098f-e163-46f7-ac4b-4f879a9314eb')
  })

  it('serves a deployment its own feedback list id (AWTD-1443)', async () => {
    process.env.NEXT_PUBLIC_BRAND_FEEDBACK_LIST_ID = '11111111-2222-4333-8444-555555555555'
    const { GET } = await import('@/app/api/v1/capabilities/route')
    const body = await (await GET()).json()

    expect(body.brand.feedbackListId).toBe('11111111-2222-4333-8444-555555555555')
  })

  it('omits feedbackListId when the deployment has no in-app list (AWTD-1443)', async () => {
    process.env.NEXT_PUBLIC_BRAND_FEEDBACK_LIST_ID = ''
    const { GET } = await import('@/app/api/v1/capabilities/route')
    const body = await (await GET()).json()

    expect('feedbackListId' in body.brand).toBe(false)
  })
})

describe('capabilities that depend on each other (AWTD-1121, spec §11.1)', () => {
  const ORIGINAL_ENV = { ...process.env }

  beforeEach(() => {
    vi.resetModules()
    clearCapabilityEnv()
  })

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV }
  })

  it('refuses GitHub Projects without Project Mode', async () => {
    // A bound GitHub project IS a board. With Project Mode compiled out the bind
    // wizard would import items into lists that can never show their columns.
    process.env.NEXT_PUBLIC_BRAND_ENABLE_GITHUB_PROJECTS = 'true'
    process.env.NEXT_PUBLIC_BRAND_ENABLE_PROJECT_MODE = 'false'
    const { assertCoherentCapabilities } = await import('@/lib/brand/capabilities')

    expect(() => assertCoherentCapabilities()).toThrow(/NEXT_PUBLIC_BRAND_ENABLE_PROJECT_MODE/)
  })

  it('accepts GitHub Projects with Project Mode', async () => {
    process.env.NEXT_PUBLIC_BRAND_ENABLE_GITHUB_PROJECTS = 'true'
    const { assertCoherentCapabilities } = await import('@/lib/brand/capabilities')

    expect(() => assertCoherentCapabilities()).not.toThrow()
  })

  it('accepts Project Mode off when GitHub Projects is off too', async () => {
    // The single-player build: no boards and no GitHub Projects is coherent.
    process.env.NEXT_PUBLIC_BRAND_ENABLE_PROJECT_MODE = 'false'
    const { assertCoherentCapabilities } = await import('@/lib/brand/capabilities')

    expect(() => assertCoherentCapabilities()).not.toThrow()
  })
})
