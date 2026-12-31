// @vitest-environment node
//
// Node, not the project default jsdom: these exercise SERVER route handlers, and under
// jsdom `typeof window !== 'undefined'` sends getBaseUrl() down its client branch, so
// it never reads NEXTAUTH_URL and the URL assertions below pass vacuously.
/**
 * Brand matrix — every profile in brands/ must produce a coherent deployment.
 *
 * Task 97208a72. Adding a partner means adding one `brands/*.brand.json`; this file
 * picks it up automatically and runs the same assertions against it. A failure here is a
 * real whitelabelling gap: something in the app is still assuming Astrid's values or
 * Astrid's enabled services.
 *
 * These exercise the REAL route handlers, invoked in-process — the same code Next runs,
 * with no HTTP server to boot. That keeps them fast enough to sit in predeploy while
 * still catching the thing unit tests on the config object alone would miss: a document
 * that renders the brand token literally, or a route that ignores its capability.
 *
 * `astrid.brand.json` is the regression guard. It sets no environment at all, so if the
 * refactor ever changes today's production behaviour, that profile fails.
 */
import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { profileEnv, brandNameTrademarkProblem } from '@/lib/brand/profile'

const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex')

/** Every square icon file Astrid ships in public/: what a rebranded profile must never serve. */
function astridIconHashes(): Set<string> {
  const pub = join(process.cwd(), 'public')
  const files = [
    ...readdirSync(join(pub, 'icons')).filter((f) => /^(maskable-)?icon-\d+x\d+\.png$/.test(f)).map((f) => join(pub, 'icons', f)),
    ...readdirSync(pub).filter((f) => /^(favicon|apple-touch-icon|apple-icon)/.test(f)).map((f) => join(pub, f)),
  ]
  return new Set(files.map((f) => sha256(readFileSync(f))))
}

// next-intl's middleware cannot load under vitest. The plumbing assertions
// below (apex redirect, CORS) run before it, so stub it out — the same
// approach tests/middleware/apex-redirect.test.ts takes.
vi.mock('next-intl/middleware', async () => {
  const { NextResponse } = await import('next/server')
  return { default: () => () => NextResponse.next() }
})

interface BrandProfile {
  name: string
  description: string
  env: Record<string, string>
  android?: { accentColor?: string }
  copy?: { reminders?: Record<string, string[]>; defaultLists?: Record<string, unknown> }
  expect: {
    appName: string
    productTitle: string
    domain: string
    agentEmailDomain: string
    supportEmail: string
    inboundTaskEmail: string
    accentColor: string
    wordmark: string
    slogan: string
    appStoreUrl: string
    githubAppSlug: string
    /** Apps named in apple-app-site-association. Omitted: Astrid's own (AWTD-1281). */
    appleAppIds?: string[]
    /** Packages named in assetlinks.json. Omitted: none, the route 404s (AWTD-1303). */
    androidPackages?: string[]
    logo: string
    icon: string
    enabledAgents: string[]
    capabilities: Record<string, boolean>
    requireLiterals: string[]
    forbidLiterals: string[]
    /** Identity variables this profile knowingly leaves on Astrid's value (AWTD-1285). */
    inheritsAstridIdentity: string[]
  }
}

const BRANDS_DIR = join(process.cwd(), 'brands')

const PROFILES: BrandProfile[] = readdirSync(BRANDS_DIR)
  .filter((f) => f.endsWith('.brand.json'))
  .map((f) => JSON.parse(readFileSync(join(BRANDS_DIR, f), 'utf8')))

/** Every brand/capability variable, cleared before each profile is applied. */
function clearBrandEnv() {
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('NEXT_PUBLIC_BRAND_') || key.startsWith('BRAND_')) delete process.env[key]
  }
}

it('finds the brand profiles', () => {
  // A glob that silently matches nothing would make every test below vacuously pass.
  expect(PROFILES.length).toBeGreaterThanOrEqual(2)
  expect(PROFILES.map((p) => p.name)).toEqual(expect.arrayContaining(['Astrid', 'Acme']))
})

describe('GitHub trademark rule (AWTD-1103, spec §11.1)', () => {
  // GitHub's brand guidelines allow "<Brand> for GitHub Projects", never a product name
  // that starts with GitHub.
  it.each(['GitHub Tasks', 'github', 'Git Hub Boards', 'GITHUB'])('rejects "%s"', (name) => {
    expect(brandNameTrademarkProblem(name)).toMatch(/for GitHub Projects/)
  })

  it.each(['Lanes', 'Astrid', 'Boards for GitHub Projects'])('accepts "%s"', (name) => {
    expect(brandNameTrademarkProblem(name)).toBeNull()
  })

  it('holds for every profile', () => {
    for (const profile of PROFILES) {
      const name = profile.env.NEXT_PUBLIC_BRAND_NAME ?? profile.expect.appName
      expect(brandNameTrademarkProblem(name), profile.name).toBeNull()
    }
  })

  it('has a GitHub Projects partner profile', () => {
    const partner = PROFILES.find((p) => p.env.NEXT_PUBLIC_BRAND_TITLE?.endsWith(' for GitHub Projects'))
    expect(partner, 'brands/github-projects.brand.json').toBeDefined()
  })
})

describe('Astrid identity left on a partner build (AWTD-1285)', () => {
  it('checks variables lib/brand/config.ts actually reads', async () => {
    // A misspelt name here would be a variable the check demands and nothing uses.
    const { BRAND_IDENTITY_ENV } = await import('@/scripts/lib/brand-identity-check.mjs')
    const config = readFileSync(join(process.cwd(), 'lib/brand/config.ts'), 'utf8')

    expect(BRAND_IDENTITY_ENV.length).toBeGreaterThan(0)
    for (const name of BRAND_IDENTITY_ENV) {
      expect(config, name).toContain(`process.env.${name}`)
    }
  })

  it('names everything a partner who set only the name would ship from Astrid', async () => {
    const { BRAND_IDENTITY_ENV, inheritedAstridIdentity } =
      await import('@/scripts/lib/brand-identity-check.mjs')

    expect(inheritedAstridIdentity({ NEXT_PUBLIC_BRAND_NAME: 'Acme' })).toEqual(
      BRAND_IDENTITY_ENV.filter((name: string) => name !== 'NEXT_PUBLIC_BRAND_NAME')
    )
  })

  it('treats a blank value as unset, except where blank is itself a choice', async () => {
    // config.ts's env() ignores whitespace, so a blank domain still ships Astrid's. An empty
    // App Store URL is different: it hides the download button, which is the partner's call.
    const { inheritedAstridIdentity } = await import('@/scripts/lib/brand-identity-check.mjs')
    const inherited = inheritedAstridIdentity({
      NEXT_PUBLIC_BRAND_NAME: 'Acme',
      NEXT_PUBLIC_BRAND_DOMAIN: '  ',
      NEXT_PUBLIC_BRAND_APP_STORE_URL: '',
    })

    expect(inherited).toContain('NEXT_PUBLIC_BRAND_DOMAIN')
    expect(inherited).not.toContain('NEXT_PUBLIC_BRAND_APP_STORE_URL')
  })

  it('is called by the build', () => {
    const config = readFileSync(join(process.cwd(), 'next.config.mjs'), 'utf8')
    expect(config).toMatch(/checkBrandIdentity\(process\.env,/)
    expect(config).toContain('strict: process.env.BRAND_STRICT_IDENTITY')
    expect(config).toContain('acknowledged: process.env.BRAND_INHERIT_ASTRID_IDENTITY')
  })
})

/** The apps hosted Astrid's apple-app-site-association names for passkeys. */
const ASTRID_APPLE_APP_IDS = [
  '34K3P7PD2W.Graceful-Tools-Inc.Astrid-App',
  '34K3P7PD2W.Graceful-Tools-Inc.Astrid-Mac',
  '34K3P7PD2W.Graceful-Tools-Inc.Whitelabel',
]

describe('apple-app-site-association (AWTD-1281)', () => {
  const ORIGINAL_ENV = { ...process.env }

  beforeEach(() => {
    vi.resetModules()
    clearBrandEnv()
  })

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV }
    vi.resetModules()
  })

  it('serves hosted Astrid the exact bytes of the static file it replaced', async () => {
    // The fixture is public/.well-known/apple-app-site-association as production served
    // it before the file became a route. Apple's CDN caches it for every installed app;
    // a byte changing for Astrid is a change nobody asked for.
    const pinned = readFileSync(
      join(process.cwd(), 'tests/fixtures/brand/astrid-apple-app-site-association.json'),
      'utf8'
    )
    const { GET } = await import('@/app/.well-known/apple-app-site-association/route')

    expect(await GET().text()).toBe(pinned)
  })

  it('names every BRAND_APPLE_APP_IDS app for passkeys and links', async () => {
    process.env.BRAND_APPLE_APP_IDS = ' ABCDE12345.com.example.Tasks , ABCDE12345.com.example.TasksMac ,'
    const { GET } = await import('@/app/.well-known/apple-app-site-association/route')
    const body = JSON.parse(await GET().text())
    const ids = ['ABCDE12345.com.example.Tasks', 'ABCDE12345.com.example.TasksMac']

    expect(body.webcredentials.apps).toEqual(ids)
    expect(body.applinks).toEqual({
      apps: [],
      details: ids.map((appID) => ({ appID, paths: ['/s/*', '/tasks/*', '/lists/*'] })),
    })
    expect(JSON.stringify(body)).not.toContain('Graceful-Tools')
  })

  it('is no longer a static file in public/', () => {
    // A static file would shadow the route and serve Astrid's apps on every domain.
    expect(existsSync(join(process.cwd(), 'public/.well-known/apple-app-site-association'))).toBe(false)
  })
})

/** A Play app-signing fingerprint: 32 colon-separated hex bytes. */
const FINGERPRINT_A = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, '0').toUpperCase()).join(':')
const FINGERPRINT_B = Array.from({ length: 32 }, () => 'AB').join(':')

describe('assetlinks.json (AWTD-1303)', () => {
  const ORIGINAL_ENV = { ...process.env }

  beforeEach(() => {
    vi.resetModules()
    clearBrandEnv()
  })

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV }
    vi.resetModules()
  })

  it('404s when BRAND_ANDROID_APP_LINKS is unset, so no domain claims an app it has no fingerprint for', async () => {
    const { GET } = await import('@/app/.well-known/assetlinks.json/route')
    expect(GET().status).toBe(404)
  })

  it('lists each package once with all of its fingerprints', async () => {
    process.env.BRAND_ANDROID_APP_LINKS =
      ` com.example.tasks:${FINGERPRINT_A.toLowerCase()} , com.example.tasks:${FINGERPRINT_B},com.example.beta:${FINGERPRINT_B},`
    const { GET } = await import('@/app/.well-known/assetlinks.json/route')
    const res = GET()

    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/json')
    expect(await res.json()).toEqual([
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: {
          namespace: 'android_app',
          package_name: 'com.example.tasks',
          sha256_cert_fingerprints: [FINGERPRINT_A, FINGERPRINT_B],
        },
      },
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: { namespace: 'android_app', package_name: 'com.example.beta', sha256_cert_fingerprints: [FINGERPRINT_B] },
      },
    ])
  })

  it.each([
    ['no fingerprint', 'com.example.tasks'],
    ['a short fingerprint', 'com.example.tasks:AB:CD'],
    ['a SHA-1 fingerprint', `com.example.tasks:${FINGERPRINT_A.split(':').slice(0, 20).join(':')}`],
    ['a package with no dot', `tasks:${FINGERPRINT_A}`],
  ])('refuses %s at env validation', async (_label, value) => {
    const { ENV_VARS } = await import('@/lib/env')
    const entry = ENV_VARS.find((v) => v.name === 'BRAND_ANDROID_APP_LINKS')
    expect(entry?.validate?.(value)).toEqual(expect.any(String))
    expect(entry?.validate?.(`com.example.tasks:${FINGERPRINT_A}`)).toBeNull()
  })

  it('is not a static file in public/', () => {
    // A static file would shadow the route and claim one app on every domain.
    expect(existsSync(join(process.cwd(), 'public/.well-known/assetlinks.json'))).toBe(false)
  })
})

describe.each(PROFILES)('brand profile: $name', (profile) => {
  const ORIGINAL_ENV = { ...process.env }

  beforeEach(() => {
    vi.resetModules()
    clearBrandEnv()
    // profileEnv, not profile.env — the same call the deploy script makes, so the
    // suite cannot verify a different configuration from the one that ships.
    Object.assign(process.env, profileEnv(profile as never))
  })

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV }
    vi.resetModules()
  })

  it('does not redirect a non-Astrid domain to a www host that has no DNS (ADEV-97)', async () => {
    // The redirect is on unless set to "false" (lib/brand/config.ts), so a profile copied
    // for tasks.client.com 308'd every page to www.tasks.client.com. An apex
    // domain is what the default exists for.
    const { BRAND } = await import('@/lib/brand/config')

    if (profile.expect.domain.split('.').length <= 2) return // an apex domain, where www is right
    expect(
      BRAND.wwwRedirect,
      `${profile.expect.domain} keeps the www redirect: set NEXT_PUBLIC_BRAND_WWW_REDIRECT=false unless www.${profile.expect.domain} exists`
    ).toBe(false)
  })

  it('has an accent a white label reads on, 4.5:1 (AWTD-1623, astrid-core DS26)', async () => {
    // accent-text is white in every theme, so an accent white cannot be read on
    // is not a brand accent. astrid-core's gen-brand refuses such a profile; Acme
    // shipped #a855f7 (3.96:1) because nothing here checked a partner's accent.
    const { contrast } = await import('@/lib/design/contrast')
    const { hexToRgbTriplet } = await import('@/lib/brand/colors')
    const accents = new Set([profile.expect.accentColor, profile.env.NEXT_PUBLIC_BRAND_ACCENT_COLOR, profile.android?.accentColor])
    for (const accent of accents) {
      if (!accent) continue
      const triplet = hexToRgbTriplet(accent)
      expect(triplet, `${accent} is not #rrggbb`).not.toBeNull()
      const rgb = triplet!.split(', ').map(Number) as [number, number, number]
      expect(contrast(rgb, [255, 255, 255]), `white on ${accent}`).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('names this profile’s operator on every legal and help page (AWTD-1584)', async () => {
    // The Terms, Privacy and Help pages said "Graceful Tools LLC" on every deployment —
    // a partner's terms of service naming someone else's company as the operator.
    // They existed twice (the public route and the in-app Settings page), so both copies
    // are rendered here.
    const React = await import('react')
    const { renderToStaticMarkup } = await import('react-dom/server')
    // Help reads this profile's branded messages through the app's hook (AWTD-1613). The shared
    // stub in tests/setup.ts answers from en.json branded once, as Astrid, so it is swapped for
    // the real hook here and put back afterwards.
    const stub = await import('@/lib/i18n/client')
    vi.doMock('@/lib/i18n/client', () => vi.importActual('@/lib/i18n/client'))
    onTestFinished(() => {
      vi.doMock('@/lib/i18n/client', () => stub)
    })
    const { BRAND } = await import('@/lib/brand/config')
    const { NextIntlClientProvider } = await import('next-intl')
    const { applyBrandToMessages } = await import('@/lib/brand/i18n-values')
    const { default: en } = await import('@/lib/i18n/locales/en.json')
    // The pages read their chrome and Help from the locale files (AWTD-1613), as in the app.
    const messages = applyBrandToMessages(en)
    // Typed with optional children so they can go as createElement's third argument.
    const Provider = NextIntlClientProvider as React.ComponentType<{ locale: string; messages: typeof messages; children?: React.ReactNode }>
    const withMessages = (element: React.ReactElement) => React.createElement(Provider, { locale: 'en', messages }, element)
    const onNavigate = () => {}
    // `external`: the operator's own policy URL, when the profile names one. Then the
    // public route redirects there and the Settings page links to it; neither renders
    // our text, so neither names the operator.
    const pages: Array<[string, string, Record<string, unknown>, string]> = [
      ['/terms', '@/app/[locale]/terms/page', {}, BRAND.termsUrl],
      ['/privacy', '@/app/[locale]/privacy/page', {}, BRAND.privacyUrl],
      ['/help', '@/app/[locale]/help/page', {}, ''],
      ['Settings → Terms', '@/components/Settings/TermsPage', { onNavigate }, BRAND.termsUrl],
      ['Settings → Privacy', '@/components/Settings/PrivacyPage', { onNavigate }, BRAND.privacyUrl],
      ['Settings → Help', '@/components/Settings/HelpPage', { onNavigate }, ''],
    ]

    if (profile.name !== 'Astrid') expect(BRAND.operatorName).not.toBe('Graceful Tools LLC')

    for (const [what, path, props, external] of pages) {
      const Page = (await import(path)).default
      if (external && what.startsWith('/')) {
        // next/navigation's redirect() throws; its digest carries the target.
        let digest = ''
        try {
          renderToStaticMarkup(withMessages(React.createElement(Page, props)))
        } catch (error) {
          digest = String((error as { digest?: string }).digest ?? error)
        }
        expect(digest, `${what} redirects to the operator's page`).toContain(external)
        continue
      }
      const html = renderToStaticMarkup(withMessages(React.createElement(Page, props)))
      if (external) {
        expect(html, `${what} links to the operator's page`).toContain(external)
      } else if (BRAND.operatorName) {
        expect(html, `${what} names the operator`).toContain(BRAND.operatorName)
      } else {
        // A partner that names no operator gets no operator clause and no copyright line (AWTD-1640).
        expect(html, `${what} names no operator`).not.toMatch(/operated by|&copy;|©/)
      }
      for (const literal of profile.expect.forbidLiterals) {
        expect(html, `${what} leaked "${literal}" for the ${profile.name} profile`).not.toContain(literal)
      }
    }
  })

  it('routes feature requests to this profile’s own support address (AWTD-1584)', async () => {
    // The fallback was jon@gracefultools.com, so a partner that forgot
    // FEATURE_REQUEST_EMAIL mailed its users' requests to Astrid's founder.
    const ORIGINAL = process.env.FEATURE_REQUEST_EMAIL
    try {
      delete process.env.FEATURE_REQUEST_EMAIL
      const { featureRequestRecipient } = await import('@/lib/feature-access-requests')
      expect(featureRequestRecipient()).toBe(profile.expect.supportEmail)
      for (const literal of profile.expect.forbidLiterals) {
        expect(featureRequestRecipient()).not.toContain(literal)
      }
    } finally {
      if (ORIGINAL === undefined) delete process.env.FEATURE_REQUEST_EMAIL
      else process.env.FEATURE_REQUEST_EMAIL = ORIGINAL
    }
  })

  it('serves every icon from this profile’s own source icon (AWTD-1588)', async () => {
    // A partner that set NEXT_PUBLIC_BRAND_ICON still served Astrid's favicons, touch
    // icon, manifest icons and notification icons: each was a fixed path to Astrid's file.
    const { hasCustomBrandIcon, brandIconUrl, brandMetadataIcons } = await import('@/lib/brand/icons')
    const { GET: manifestGET } = await import('@/app/manifest.json/route')
    const { GET: iconGET } = await import('@/app/brand-icon/[file]/route')

    const manifest = await (await manifestGET()).json()
    // What app/[locale]/layout.tsx puts in <link rel="icon"> (the layout itself cannot load here).
    const metadataIcons = brandMetadataIcons().map((i) => i.url)
    const srcs: string[] = [
      ...manifest.icons.map((i: { src: string }) => i.src),
      ...manifest.shortcuts.flatMap((s: { icons: Array<{ src: string }> }) => s.icons.map((i) => i.src)),
      ...metadataIcons,
      brandIconUrl({ kind: 'apple-touch' }),
    ]
    // Never a file that does not exist (the manifest listed /screenshots/*.png).
    expect(manifest.screenshots).toBeUndefined()

    /** The bytes a URL serves: public/ for a static path, the route for a generated one. */
    const bytes = async (src: string): Promise<Buffer> => {
      if (src.startsWith('/brand-icon/')) {
        const file = src.slice('/brand-icon/'.length)
        const res = await iconGET(new Request(`https://x${src}`), { params: Promise.resolve({ file }) })
        expect(res.status, src).toBe(200)
        return Buffer.from(await res.arrayBuffer())
      }
      return readFileSync(join(process.cwd(), 'public', src))
    }

    if (!profile.expect.forbidLiterals.includes('Astrid')) {
      // Hosted Astrid: the same URLs as before this change, each a hand-made file.
      expect(hasCustomBrandIcon()).toBe(false)
      expect(srcs.filter((src) => src.startsWith('/brand-icon/'))).toEqual([])
      expect(srcs).toEqual(expect.arrayContaining([
        '/icons/icon-72x72.png', '/icons/icon-512x512.png', '/icons/maskable-icon-512x512.png',
        '/favicon.ico', '/favicon-16x16.png', '/favicon-196x196.png', '/apple-touch-icon.png',
      ]))
      // The service worker's URLs serve Astrid's notification icon and badge byte for byte.
      expect(sha256(await bytes('/brand-icon/icon-192.png'))).toBe(sha256(await bytes('/icons/icon-192x192.png')))
      expect(sha256(await bytes('/brand-icon/icon-72.png'))).toBe(sha256(await bytes('/icons/icon-72x72.png')))
      return
    }

    // A rebranded profile names its own icon and serves none of Astrid's, by hash.
    expect(hasCustomBrandIcon(), 'a rebranded profile must set assets.icon').toBe(true)
    const astrid = astridIconHashes()
    for (const src of [...new Set(srcs), '/brand-icon/icon-192.png', '/brand-icon/icon-72.png']) {
      expect(astrid.has(sha256(await bytes(src))), `${src} serves an Astrid icon`).toBe(false)
    }
    // Plain generated icons are not padded, so only the maskable pair may claim maskable.
    for (const icon of manifest.icons as Array<{ src: string; purpose: string }>) {
      if (icon.purpose.includes('maskable')) expect(icon.src, icon.purpose).toMatch(/\/brand-icon\/maskable-/)
    }
    // And the maskable mark sits inside the 80% safe circle: its corners are background.
    const { default: sharp } = await import('sharp')
    const maskable = await sharp(await bytes('/brand-icon/maskable-512.png')).raw().toBuffer({ resolveWithObject: true })
    const at = (x: number, y: number) => [...maskable.data.subarray((y * 512 + x) * 4, (y * 512 + x) * 4 + 3)]
    const corner = Math.ceil(256 - (512 * 0.8) / Math.SQRT2 / 2) - 1
    expect(at(corner, corner), 'the safe zone corner is brand colour, not artwork').toEqual(at(0, 0))
    if (profile.expect.icon === '/icons/whitelabel-512.png') {
      // The task's acceptance: the whitelabel manifest's 512 icon IS whitelabel-512.
      const icon512 = manifest.icons.find((i: { sizes: string; purpose: string }) => i.sizes === '512x512' && i.purpose === 'any')
      expect(sha256(await bytes(icon512.src))).toBe(sha256(await bytes('/icons/whitelabel-512.png')))
    }
  })

  it('enables no capability without the one it depends on (AWTD-1121)', async () => {
    // The check instrumentation.ts makes at server start: a profile that fails it
    // here would be a deployment that refuses to boot.
    const { assertCoherentCapabilities } = await import('@/lib/brand/capabilities')
    expect(() => assertCoherentCapabilities()).not.toThrow()
  })

  it('boots GitHub Projects only with its GitHub App credentials (AWTD-1282)', async () => {
    // Spec §7.5's boot assertion. Without the webhook secret every event was refused and
    // sync silently fell back to the hourly reconcile; the rest failed at runtime.
    const { assertGithubProjectsCredentials, GITHUB_PROJECTS_REQUIRED_ENV } =
      await import('@/lib/brand/capabilities')
    const complete = Object.fromEntries(GITHUB_PROJECTS_REQUIRED_ENV.map((name) => [name, 'set']))

    expect(() => assertGithubProjectsCredentials(complete)).not.toThrow()

    if (!profile.expect.capabilities.githubProjects) {
      // The check never runs for a brand without GitHub Projects — Astrid included.
      expect(() => assertGithubProjectsCredentials({})).not.toThrow()
      return
    }

    const error = (() => {
      try {
        assertGithubProjectsCredentials({ GITHUB_APP_ID: '1' })
      } catch (e) {
        return (e as Error).message
      }
      return null
    })()
    expect(error).not.toBeNull()
    for (const name of GITHUB_PROJECTS_REQUIRED_ENV.filter((n) => n !== 'GITHUB_APP_ID')) {
      expect(error, name).toContain(name)
    }
    expect(error).not.toContain('GITHUB_APP_ID,')
  })

  it('leaves on Astrid’s identity only what it declares (AWTD-1285)', async () => {
    // Every identity variable falls back to Astrid's value, so a partner who forgets one
    // ships support@astrid.cc or astrid:// and nothing said so. The build now names each
    // one; this pins the list per profile, so a new profile cannot forget one quietly.
    const { inheritedAstridIdentity } = await import('@/scripts/lib/brand-identity-check.mjs')

    expect(inheritedAstridIdentity(process.env, process.env.BRAND_INHERIT_ASTRID_IDENTITY))
      .toEqual(profile.expect.inheritsAstridIdentity)
  })

  it('fails a strict build only on an undeclared Astrid identity (AWTD-1285)', async () => {
    const { checkBrandIdentity } = await import('@/scripts/lib/brand-identity-check.mjs')
    const warnings: string[] = []
    const warn = (message: string) => warnings.push(message)
    const inherited = profile.expect.inheritsAstridIdentity

    if (inherited.length === 0) {
      // Hosted Astrid sets nothing, so the check never runs for it, strict or not; a
      // fully rebranded partner has nothing to report.
      expect(() => checkBrandIdentity(process.env, { strict: 'true', warn })).not.toThrow()
      expect(warnings).toEqual([])
      return
    }

    // One warning, naming every variable.
    checkBrandIdentity(process.env, { warn })
    expect(warnings.length).toBe(1)
    for (const name of inherited) {
      expect(warnings[0], name).toContain(name)
    }

    // Acknowledged: nothing to say, and a strict build passes.
    warnings.length = 0
    expect(() => checkBrandIdentity(process.env, { strict: 'true', acknowledged: inherited.join(','), warn }))
      .not.toThrow()
    expect(warnings).toEqual([])

    // Unacknowledged under the strict flag: the build stops and says why.
    expect(() => checkBrandIdentity(process.env, { strict: 'true', warn: () => {} }))
      .toThrow(inherited[0])
  })

  it('derives the expected brand values', async () => {
    const { BRAND, brandOrigin } = await import('@/lib/brand/config')

    expect(BRAND.appName).toBe(profile.expect.appName)
    expect(BRAND.productTitle).toBe(profile.expect.productTitle)
    expect(BRAND.domain).toBe(profile.expect.domain)
    expect(BRAND.agentEmailDomain).toBe(profile.expect.agentEmailDomain)
    expect(BRAND.supportEmail).toBe(profile.expect.supportEmail)
    expect(BRAND.inboundTaskEmail).toBe(profile.expect.inboundTaskEmail)
    expect(BRAND.accentColor).toBe(profile.expect.accentColor)
    expect(brandOrigin()).toBe(`https://${profile.expect.domain}`)
  })

  it('renders this profile’s wordmark and slogan', async () => {
    // The lowercase "astrid" wordmark survived every earlier sweep: the brand-literal
    // rule is case-sensitive by design (so AstridEmptyState and astrid-signed are not
    // flagged), so `<h1>astrid</h1>` matched nothing and the Acme sign-in page still
    // said "astrid / Get it done!". Task 97208a72.
    const { BRAND } = await import('@/lib/brand/config')

    expect(BRAND.wordmark).toBe(profile.expect.wordmark)
    expect(BRAND.slogan).toBe(profile.expect.slogan)
    expect(BRAND.appStoreUrl).toBe(profile.expect.appStoreUrl)
    // A partner registers their own GitHub App; a hardcoded slug would send their users
    // to install someone else's.
    expect(BRAND.githubAppSlug).toBe(profile.expect.githubAppSlug)

    for (const literal of profile.expect.forbidLiterals) {
      expect(BRAND.wordmark.toLowerCase(), `wordmark leaks "${literal}"`)
        .not.toContain(literal.toLowerCase())
      expect(BRAND.slogan.toLowerCase(), `slogan leaks "${literal}"`)
        .not.toContain(literal.toLowerCase())
    }
  })

  it('uses this profile’s reminder voice', async () => {
    const { brandReminders } = await import('@/lib/brand/copy')

    for (const kind of ['general', 'due', 'responses'] as const) {
      const override = brandReminders(kind)
      if (profile.copy?.reminders?.[kind]) {
        expect(override, `${kind} should come from the profile`)
          .toEqual(profile.copy.reminders[kind])
      } else {
        // No override means the built-in set is used, not an empty one.
        expect(override, `${kind} should fall back`).toBeNull()
      }
    }
  })

  it('captions default lists in this profile’s voice', async () => {
    const { brandListCaption } = await import('@/lib/brand/copy')

    for (const [type, expected] of Object.entries(profile.copy?.defaultLists ?? {})) {
      expect(brandListCaption(type)).toEqual(expected)
    }
    // A type the profile says nothing about falls back rather than blanking out.
    expect(brandListCaption('a-type-no-brand-defines')).toBeNull()
  })

  it('points at this profile’s artwork', async () => {
    // The Acme preview shipped an Astrid logo on its sign-in page: the asset path was
    // hardcoded, and being lowercase-hyphenated it matched none of the brand-literal
    // patterns either. Task 97208a72.
    const { BRAND } = await import('@/lib/brand/config')

    expect(BRAND.logo).toBe(profile.expect.logo)
    expect(BRAND.icon).toBe(profile.expect.icon)
    for (const literal of profile.expect.forbidLiterals) {
      expect(BRAND.logo, `logo path leaks "${literal}"`).not.toContain(literal.toLowerCase())
    }
  })

  it('enables exactly the expected agents, at the expected domain', async () => {
    const { getAllAgentConfigs } = await import('@/lib/ai/agent-config')

    const emails = getAllAgentConfigs().map((a) => a.email).sort()
    const expected = profile.expect.enabledAgents
      .map((mailbox) => `${mailbox}@${profile.expect.agentEmailDomain}`)
      .sort()

    expect(emails).toEqual(expected)
  })

  it('offers Copilot exactly where the profile enables it (ADEV-97)', async () => {
    // "Create GitHub setup" mints a token for the copilot identity and 409s with "agent
    // identity is not configured" when it is not an enabled agent.
    const { getAllAgentConfigs } = await import('@/lib/ai/agent-config')

    const emails = getAllAgentConfigs().map((a) => a.email)
    const enabled = profile.expect.enabledAgents.includes('copilot')
    expect(emails.includes(`copilot@${profile.expect.agentEmailDomain}`)).toBe(enabled)
  })

  it('reports the expected capabilities', async () => {
    const { CAPABILITIES } = await import('@/lib/brand/capabilities')

    for (const [key, expected] of Object.entries(profile.expect.capabilities)) {
      expect(CAPABILITIES[key as keyof typeof CAPABILITIES], `${key}`).toBe(expected)
    }
  })

  it('always leaves at least one way to sign in', async () => {
    const { assertUsableAuthConfiguration, enabledAuthMethods } =
      await import('@/lib/brand/capabilities')

    expect(() => assertUsableAuthConfiguration()).not.toThrow()
    expect(enabledAuthMethods().length).toBeGreaterThan(0)
  })

  it('serves a capabilities document matching the profile', async () => {
    const { GET } = await import('@/app/api/v1/capabilities/route')
    const body = await (await GET()).json()

    const caps = profile.expect.capabilities
    expect(body.auth).toMatchObject({
      google: caps.authGoogle,
      apple: caps.authApple,
      passkey: caps.authPasskey,
    })
    // The ordered list carries the same set the booleans do (spec §6.5).
    const offered = (body.auth.providers as Array<{ id: string }>).map(p => p.id)
    for (const [id, on] of Object.entries(body.auth).filter(([k]) => k !== 'providers')) {
      expect(offered.includes(id), `auth.providers vs auth.${id}`).toBe(on)
    }
    expect(body.sync).toEqual({
      googleTasks: caps.syncGoogleTasks,
      githubIssues: caps.syncGithubIssues,
    })
    expect(body.integrations.codingAgent).toBe(caps.codingAgent)
    // Additive (spec §11.2); off unless the brand turns it on (D5).
    expect(body.product.githubProjects).toBe(caps.githubProjects)
    // Goal signals (ADEV-272): off unless the brand turns it on, and then it offers nothing
    // beyond what the environment defines. Profiles that do not state it expect it off.
    expect(body.goalSignals).toBeDefined()
    if (!(caps.goalSignals ?? false)) {
      expect(body.goalSignals).toEqual({
        metricSources: [],
        experimentSources: [],
        estimators: [],
        customEndpoints: false,
      })
    }
    expect(body.brand.appName).toBe(profile.expect.appName)
  })

  it('renders a PWA manifest with no unresolved tokens or foreign brands', async () => {
    const { GET } = await import('@/app/manifest.json/route')
    const body = await (await GET()).json()
    const rendered = JSON.stringify(body)

    expect(body.name).toBe(profile.expect.productTitle)
    expect(body.short_name).toBe(profile.expect.appName)
    expect(body.theme_color).toBe(profile.expect.accentColor)
    assertClean(rendered, profile, 'manifest')
  })

  it('serves apple-app-site-association for this profile’s own apps (AWTD-1281)', async () => {
    // Not assertClean: an app id is a provisioning identity registered with Apple, and a
    // partner running Astrid-signed test binaries (whitelabel-partner) must name them.
    // What matters is that a partner who sets BRAND_APPLE_APP_IDS gets exactly those.
    const { GET } = await import('@/app/.well-known/apple-app-site-association/route')
    const res = GET()
    const body = JSON.parse(await res.text())
    const appIds = profile.expect.appleAppIds ?? ASTRID_APPLE_APP_IDS

    expect(res.headers.get('content-type')).toBe('application/json')
    expect(body.webcredentials.apps).toEqual(appIds)
    if (profile.expect.appleAppIds) {
      expect(body.applinks.details.map((d: { appID: string }) => d.appID)).toEqual(appIds)
    }
  })

  it('serves assetlinks.json only for this profile’s own Android apps (AWTD-1303)', async () => {
    const { GET } = await import('@/app/.well-known/assetlinks.json/route')
    const res = GET()
    const packages = profile.expect.androidPackages ?? []

    if (packages.length === 0) {
      expect(res.status).toBe(404)
      return
    }
    const body = await res.json()
    expect(body.map((s: { target: { package_name: string } }) => s.target.package_name)).toEqual(packages)
  })

  it('renders llms.txt with no unresolved tokens or foreign brands', async () => {
    const { GET } = await import('@/app/llms.txt/route')
    const rendered = await (await GET()).text()

    expect(rendered).toContain(`# ${profile.expect.appName}`)
    // Agent identities must be advertised at this profile's agent domain.
    expect(rendered).toContain(`name@${profile.expect.agentEmailDomain}`)
    assertClean(rendered, profile, 'llms.txt')
  })

  it('emits no malformed URLs in llms.txt', async () => {
    // Regression: NEXTAUTH_URL is written with a trailing slash in production, and every
    // consumer concatenates a leading-slash path onto it, so /llms.txt shipped
    // `https://www.astrid.cc//docs/endpoints`. Local dev sets no trailing slash, which
    // is why only the preview deploy showed it. Task 97208a72.
    const ORIGINAL = process.env.NEXTAUTH_URL
    try {
      process.env.NEXTAUTH_URL = 'https://example.test/'
      vi.resetModules()
      const { GET } = await import('@/app/llms.txt/route')
      const rendered = await (await GET()).text()

      const doubleSlashed = rendered.match(/https?:\/\/[^\s)]*[^:]\/\//g) ?? []
      expect(doubleSlashed, `malformed URLs: ${doubleSlashed.join(', ')}`).toEqual([])
    } finally {
      if (ORIGINAL === undefined) delete process.env.NEXTAUTH_URL
      else process.env.NEXTAUTH_URL = ORIGINAL
    }
  })

  it('never points agents at an endpoint this profile disables', async () => {
    // A deployment with MCP off told agents to "POST to /api/mcp/operations" in the
    // Key Concepts prose, which 404s there. Caught on the Acme preview deploy.
    const { GET } = await import('@/app/llms.txt/route')
    const rendered = await (await GET()).text()

    if (!profile.expect.capabilities.integrationMcp) {
      expect(rendered).not.toContain('/api/mcp/')
      expect(rendered).not.toMatch(/\bMCP\b/)
      expect(rendered).not.toContain('/docs/connections/claude-code')
      expect(rendered).not.toContain('get_agent_queue')
    } else {
      expect(rendered).toContain('/api/mcp/operations')
      expect(rendered).toContain('/docs/connections/claude-code')
      expect(rendered).toContain('get_agent_queue')
    }
  })

  it('advertises only the integrations this profile enables', async () => {
    const { enabledIntegrationMethods, WELL_KNOWN_ENDPOINTS } =
      await import('@/lib/integration-registry')

    const ids = enabledIntegrationMethods().map((m) => m.id)
    const paths = WELL_KNOWN_ENDPOINTS.map((e) => e.path)

    expect(ids.includes('mcp')).toBe(profile.expect.capabilities.integrationMcp)
    expect(ids.includes('custom-agents')).toBe(profile.expect.capabilities.integrationOpenClaw)
    expect(ids).not.toContain('openclaw')
    expect(ids.includes('chatgpt')).toBe(profile.expect.capabilities.integrationChatGptActions)
    expect(paths.includes('/api/mcp/context')).toBe(profile.expect.capabilities.integrationMcp)
    // The REST API and llms.txt are unconditional.
    expect(ids).toContain('rest-api')
    expect(paths).toContain('/llms.txt')
  })

  it('renders localized copy with the profile brand and no leftover tokens', async () => {
    const { applyBrandToMessages } = await import('@/lib/brand/i18n-values')
    const en = (await import('@/lib/i18n/locales/en.json')).default
    const rendered = JSON.stringify(applyBrandToMessages(en))

    expect(rendered).not.toMatch(/\{appName\}|\{brandDomain\}|\{supportEmail\}|\{inboundTaskEmail\}/)
    assertClean(rendered, profile, 'en locale')
  })

  it('refuses a disabled capability’s route server-side', async () => {
    const { capabilityGate } = await import('@/lib/brand/capabilities')

    for (const [key, enabled] of Object.entries(profile.expect.capabilities)) {
      const gate = capabilityGate(key as never)
      if (enabled) {
        expect(gate, `${key} should be reachable`).toBeNull()
      } else {
        // Disabled means the route answers, and answers 404 — not merely hidden in UI.
        expect(gate, `${key} should be refused`).not.toBeNull()
        expect(gate!.status, `${key} should 404`).toBe(404)
      }
    }
  })

  // ── Server plumbing (task 229c175c) ──────────────────────────────────────
  //
  // Everything above this line is content a partner sees. These four are the
  // plumbing underneath it, which a partner following docs/WHITELABELING.md
  // could not override at all: the redirect target, the CORS origin, the
  // outbound From address and the server-side half of a disabled integration.

  it('canonicalises the apex to this profile’s own domain', async () => {
    const { middleware } = await import('@/middleware')
    const { NextRequest } = await import('next/server')

    const domain = profile.expect.domain
    const res = middleware(
      new NextRequest(`https://${domain}/dashboard`, { headers: { host: domain } })
    )

    // A brand served on its own subdomain has no www host: it must not redirect at all, or
    // the site never opens (tasks.gracefultools.com, 2026-10-04).
    if (profile.env.NEXT_PUBLIC_BRAND_WWW_REDIRECT === 'false') {
      expect(res.headers.get('location') ?? '').not.toContain(`www.${domain}`)
      return
    }
    // A partner deployment redirecting to www.astrid.cc would hand its traffic
    // to someone else's domain.
    expect(res.status).toBe(308)
    expect(res.headers.get('location')).toContain(`www.${domain}`)
    for (const literal of profile.expect.forbidLiterals) {
      expect(res.headers.get('location'), `redirect leaks "${literal}"`)
        .not.toContain(literal)
    }
  })

  it('never redirects the API, .well-known or /mcp across hosts', async () => {
    // Following the redirect drops the Authorization header (task a0e0808c).
    const { middleware } = await import('@/middleware')
    const { NextRequest } = await import('next/server')

    const domain = profile.expect.domain
    for (const path of ['/api/v1/tasks', '/.well-known/assetlinks.json', '/mcp']) {
      const res = middleware(
        new NextRequest(`https://${domain}${path}`, { headers: { host: domain } })
      )
      expect(res.status, `${path} must not redirect`).not.toBe(308)
    }
  })

  it('grants credentialed CORS only to this profile’s own origin', async () => {
    const { middleware } = await import('@/middleware')
    const { NextRequest } = await import('next/server')

    const origin = `https://${profile.expect.domain}`
    const res = middleware(
      new NextRequest(`https://${profile.expect.domain}/api/v1/tasks`, {
        headers: { host: profile.expect.domain, origin },
      })
    )

    expect(res.headers.get('access-control-allow-origin')).toBe(origin)
    expect(res.headers.get('access-control-allow-credentials')).toBe('true')
    // Without Vary, a shared cache can serve one origin's ACAO to another.
    expect(res.headers.get('vary') ?? '').toContain('Origin')
  })

  it('refuses credentialed CORS to a foreign origin', async () => {
    // The static next.config header sent `https://astrid.cc` with
    // Allow-Credentials on EVERY deployment, so a partner's API granted
    // credentialed cross-origin access to Astrid's domain.
    const { middleware } = await import('@/middleware')
    const { NextRequest } = await import('next/server')

    const res = middleware(
      new NextRequest(`https://${profile.expect.domain}/api/v1/tasks`, {
        headers: { host: profile.expect.domain, origin: 'https://evil.example' },
      })
    )

    expect(res.headers.get('access-control-allow-origin')).toBeNull()
    expect(res.headers.get('access-control-allow-credentials')).toBeNull()
  })

  it('sends outbound mail from this profile’s domain, never a placeholder', async () => {
    const ORIGINAL = process.env.FROM_EMAIL
    try {
      delete process.env.FROM_EMAIL
      vi.resetModules()
      const { getFromEmail } = await import('@/lib/email')

      const from = getFromEmail()

      // The old fallbacks were noreply@yourdomain.com then onboarding@resend.dev.
      expect(from).not.toContain('yourdomain.com')
      expect(from).not.toContain('resend.dev')
      expect(from).toContain(profile.expect.domain)
      for (const literal of profile.expect.forbidLiterals) {
        expect(from, `From address leaks "${literal}"`).not.toContain(literal)
      }
    } finally {
      if (ORIGINAL === undefined) delete process.env.FROM_EMAIL
      else process.env.FROM_EMAIL = ORIGINAL
    }
  })

  it('paints transactional email in this profile’s accent colour', async () => {
    vi.resetModules()
    const { renderListInvitationEmailHtml, renderProjectInvitationEmailHtml } = await import('@/lib/email')
    const invitation = {
      to: 'someone@example.test',
      inviterName: 'Someone',
      role: 'member' as const,
      invitationUrl: 'https://example.test/accept',
    }

    for (const html of [
      renderListInvitationEmailHtml({ ...invitation, listName: 'A list' }),
      renderProjectInvitationEmailHtml({ ...invitation, projectName: 'A project' }),
    ]) {
      expect(html).toContain(profile.expect.accentColor)
      if (profile.expect.accentColor !== '#2563eb') {
        expect(html, 'invitation email still hardcodes the Astrid accent')
          .not.toContain('#2563eb')
      }
    }
  })

  it('announces the MCP server under this profile’s own name', async () => {
    // The MCP server a partner's users install into Claude Desktop introduced
    // itself as "astrid-task-manager-oauth" (task 979e1325). It is the most
    // visible identity the product has outside the app itself.
    const { mcpServerName } = await import('@/lib/brand/config')

    const name = mcpServerName('oauth')
    expect(name).toContain(profile.expect.wordmark.toLowerCase())
    for (const literal of profile.expect.forbidLiterals) {
      expect(name, `MCP server name leaks "${literal}"`)
        .not.toContain(literal.toLowerCase())
    }
  })

  it('defaults the MCP client’s API base to this profile’s origin', async () => {
    const { mcpDefaultBaseUrl } = await import('@/lib/brand/config')

    expect(mcpDefaultBaseUrl()).toBe(`https://${profile.expect.domain}`)
  })

  it('gates the SERVER half of a disabled integration, not just its UI', async () => {
    // With syncGithubIssues off the UI 404s, but the webhook and the cron kept
    // running: a partner who turned the integration off still had it syncing.
    const enabled = profile.expect.capabilities.syncGithubIssues
    const { capabilityGate } = await import('@/lib/brand/capabilities')

    for (const route of [
      '@/app/api/webhooks/github-issues/route',
      '@/app/api/cron/github-sync/route',
    ]) {
      const mod = await import(route)
      const source = readFileSync(
        join(process.cwd(), route.replace('@/', '') + '.ts'),
        'utf8'
      )
      expect(source, `${route} must consult capabilityGate`).toMatch(/capabilityGate/)
      expect(typeof (mod.POST ?? mod.GET)).toBe('function')
    }

    expect(capabilityGate('syncGithubIssues') === null).toBe(enabled)
  })
})

/**
 * Assert rendered output carries this profile's brand and none of the ones it forbids.
 *
 * `forbidLiterals` is what makes the Acme profile meaningful: a rebranded deployment
 * leaking "Astrid" or "astrid.cc" into a document is exactly the bug these tests exist
 * to catch, and it is invisible to a type checker.
 */
function assertClean(rendered: string, profile: BrandProfile, what: string) {
  for (const literal of profile.expect.requireLiterals) {
    expect(rendered, `${what} should mention ${literal}`).toContain(literal)
  }
  for (const literal of profile.expect.forbidLiterals) {
    expect(rendered, `${what} leaked "${literal}" for the ${profile.name} profile`)
      .not.toContain(literal)
  }
}
