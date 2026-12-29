import { BRAND, brandOrigin } from '@/lib/brand/config'

/**
 * Host routing for Google sign-in.
 *
 * NextAuth (v4) builds the Google OAuth `redirect_uri` from the request
 * host. Only `astrid.cc` is whitelisted in the Google Cloud OAuth client,
 * so starting sign-in on a preview subdomain (`feature-x.astrid.cc`)
 * sends an un-whitelisted redirect_uri and Google returns
 * `Error 400: redirect_uri_mismatch`.
 *
 * The fix: on a non-canonical host, bounce the user to the canonical
 * `astrid.cc` sign-in page (which runs OAuth normally) and pass the
 * preview origin as `callbackUrl` so they're returned there afterwards.
 * The session cookie is `.astrid.cc`-scoped, so the preview is
 * authenticated once the user lands back on it.
 */

/** Hosts where the Google OAuth redirect_uri is whitelisted / OAuth can run locally. */
export function isCanonicalAuthHost(host: string): boolean {
  const hostname = host.toLowerCase().split(':')[0]
  return (
    hostname === BRAND.domain ||
    hostname === `www.${BRAND.domain}` ||
    hostname === 'localhost' ||
    hostname === '127.0.0.1'
  )
}

/**
 * Hosts the bounce is FOR — preview deployments only (AWTD-1469):
 *   - a raw Vercel deployment URL (`*.vercel.app`), never a registered redirect URI;
 *   - a subdomain of the brand domain (`feature-x.astrid.cc`, `whitelabel.astrid.cc`)
 *     on a PREVIEW build. The bounce works there because the session cookie is
 *     `.${BRAND.domain}`-scoped, so the user is signed in when they come back.
 *
 * In production (`NEXT_PUBLIC_VERCEL_ENV` unset, i.e. off Vercel, or `production`) a
 * host signs in on itself. That is what keeps a partner safe whatever its brand domain
 * says — its own domain, or an apex (`partner.example`) while it serves
 * `tasks.partner.example` — since it registers its own redirect URI with its own Google
 * client. astrid.cc and www.astrid.cc are canonical and sign in directly everywhere.
 *
 * `NEXT_PUBLIC_VERCEL_ENV` is inlined at build from VERCEL_ENV (next.config.mjs): this
 * runs in the browser. Unknown reads as production — a preview that fails to bounce
 * shows Google's redirect_uri_mismatch; a partner that bounces loses its users.
 */
export function isPreviewAuthHost(
  host: string,
  deployEnv: string | undefined = process.env.NEXT_PUBLIC_VERCEL_ENV,
): boolean {
  const hostname = host.toLowerCase().split(':')[0]
  if (isCanonicalAuthHost(hostname)) return false
  if (hostname.endsWith('.vercel.app')) return true
  return deployEnv === 'preview' && hostname.endsWith(`.${BRAND.domain}`)
}

export type GoogleSignInPlan =
  | { mode: 'direct' }
  | { mode: 'redirect'; url: string }

/**
 * Decide how to start Google sign-in given the origin the user is on.
 * - Preview host (isPreviewAuthHost) → `redirect`: send the browser to the
 *   canonical sign-in page, carrying this origin as `callbackUrl` so the
 *   user is returned here after authenticating.
 * - Anything else — the canonical host, localhost, a partner's own domain
 *   → `direct`: run `signIn('google')` here.
 */
export function planGoogleSignIn(currentOrigin: string): GoogleSignInPlan {
  let url: URL
  try {
    url = new URL(currentOrigin)
  } catch {
    return { mode: 'direct' }
  }

  if (!isPreviewAuthHost(url.host)) {
    return { mode: 'direct' }
  }

  const returnOrigin = `${url.protocol}//${url.host}/`
  return {
    mode: 'redirect',
    url: `${brandOrigin()}/auth/signin?callbackUrl=${encodeURIComponent(returnOrigin)}`,
  }
}

/**
 * True when `url` points at the brand domain or any of its subdomains over https.
 * Used by the NextAuth redirect callback to allow returning a signed-in user to a
 * preview deploy.
 *
 * This is an OPEN-REDIRECT boundary. The leading dot in the suffix is load-bearing:
 * `endsWith(BRAND.domain)` alone would also accept `evil-astrid.cc`, turning the
 * NextAuth redirect callback into an open redirect. Covered by tests.
 */
export function isAstridSubdomainUrl(url: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (parsed.protocol !== 'https:') return false
  return parsed.hostname === BRAND.domain || parsed.hostname.endsWith(`.${BRAND.domain}`)
}

/**
 * True when two URLs share an origin.
 *
 * The NextAuth redirect callback used `url.startsWith(baseUrl)`, which is a
 * string test, not an origin test: `https://www.astrid.cc.evil.test/phish`
 * starts with `https://www.astrid.cc` and was therefore accepted, turning the
 * post-sign-in redirect into an open redirect (task b54bfb37). Parsing both
 * sides is the only way to compare origins.
 */
export function sameOrigin(url: string, baseUrl: string): boolean {
  try {
    return new URL(url).origin === new URL(baseUrl).origin
  } catch {
    return false
  }
}

/**
 * Where to send someone who has just signed in: the sign-in page's `callbackUrl` when it
 * is on this site or the brand's domain, else home. For the browser-side sign-in that
 * NextAuth's redirect callback never sees, passkeys (ADEV-1463).
 *
 * An OPEN-REDIRECT boundary. The value is resolved as the browser would, and the resolved
 * URL is both what is checked and what is returned: `//evil.test` starts with a slash, and
 * the path of `/.//evil.test` alone is `//evil.test`.
 */
export function postSignInUrl(callbackUrl: string | null, origin: string): string {
  if (!callbackUrl) return '/'
  let target: URL
  try {
    target = new URL(callbackUrl, origin)
  } catch {
    return '/'
  }
  // A blob: URL reports the origin that made it, so the origin alone is not enough.
  if (target.protocol !== 'https:' && target.protocol !== 'http:') return '/'
  return sameOrigin(target.href, origin) || isAstridSubdomainUrl(target.href) ? target.href : '/'
}
