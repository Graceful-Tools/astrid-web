import { hasCapability, type CapabilityKey } from '@/lib/brand/capabilities'
import { hasRequiredScopes } from '@/lib/oauth/oauth-scopes'
import { NextResponse, type NextRequest } from 'next/server'
import {
  authenticateAPI,
  requireScopes,
  ForbiddenError,
  UnauthorizedError,
  type AuthContext,
} from './api-auth-middleware'
import { createLogger } from './logger'
import { RolloverUnavailableError } from './repeating-rollover'
import { createHash } from 'node:crypto'

/**
 * Boilerplate-free auth wrapper for route handlers.
 *
 * Replaces the ~10-line try/catch + scope-check + 401/403 dance that's
 * copy-pasted across ~200 routes today. Routes get a typed `auth: AuthContext`
 * and only need to write the actual business logic.
 *
 * The underlying primitives (`authenticateAPI`, `requireScopes`,
 * `UnauthorizedError`, `ForbiddenError`) are unchanged — this is purely a
 * call-site simplification, not an auth flow change.
 *
 * @example
 *   export const GET = withAuth(
 *     { scopes: ['tasks:read'] },
 *     async (req, auth) => {
 *       const tasks = await prisma.task.findMany({ where: { userId: auth.userId } })
 *       return NextResponse.json({ tasks })
 *     }
 *   )
 *
 * For dynamic routes, the second argument is the Next.js route context:
 *
 * @example
 *   export const GET = withAuth(
 *     { scopes: ['tasks:read'] },
 *     async (req, auth, ctx: { params: Promise<{ id: string }> }) => {
 *       const { id } = await ctx.params
 *       ...
 *     }
 *   )
 */

interface WithAuthOptions {
  /** Require an API token without falling back to a browser session. */
  tokenOnly?: boolean
  /** Required OAuth scopes. Empty array (default) allows any authenticated caller. */
  scopes?: string[]
  /**
   * Alternative to `scopes`: the caller needs at least ONE of these. For a route
   * that a narrow scope may reach with less power than the broad one — the
   * handler then decides what the narrow scope is allowed to do.
   */
  anyOfScopes?: string[]
  /** Tag for the logger; defaults to "api". */
  tag?: string
  /**
   * Build-time capability this route belongs to. When the deployment has it disabled
   * the route answers 404 and never reaches the handler. See lib/brand/capabilities.ts.
   *
   * 404 rather than 403 on purpose: a disabled capability does not exist in this
   * deployment, and saying "forbidden" would confirm the endpoint is there and hint
   * that some other caller could reach it.
   */
  capability?: CapabilityKey
  /**
   * Called (instead of the default warning log) when an access-token caller
   * passes today's '*' check but would fail the scopes its permissions map to.
   * Tests inject it; production leaves it unset.
   */
  onShadowDenied?: (info: ShadowDenied) => void
}

export interface ShadowDenied {
  tag?: string
  path: string
  needed: string[]
  shadowScopes: string[]
  /** Short hash of the token row id, so one noisy token is countable. Never the token. */
  tokenIdHash?: string
}

/** One would-deny per token and route in this window; the rest are the same fact again. */
export const SHADOW_SAMPLE_WINDOW_MS = 60_000
const SHADOW_SAMPLE_MAX_KEYS = 5_000
const shadowSeen = new Map<string, number>()

export function resetShadowSampler(): void {
  shadowSeen.clear()
}

function shadowTokenHash(tokenId: string | undefined): string | undefined {
  return tokenId ? createHash('sha256').update(tokenId).digest('hex').slice(0, 12) : undefined
}

/** True when this (token, route) has not been reported inside the window. */
function shouldSampleShadow(tokenIdHash: string | undefined, route: string): boolean {
  const now = Date.now()
  const key = `${tokenIdHash ?? 'anon'}|${route}`
  const last = shadowSeen.get(key)
  if (last !== undefined && now - last < SHADOW_SAMPLE_WINDOW_MS) return false
  if (shadowSeen.size >= SHADOW_SAMPLE_MAX_KEYS) shadowSeen.clear()
  shadowSeen.set(key, now)
  return true
}

/**
 * Extra 403 fields for an access token held to its own scopes (AWTD-1567): which
 * scope it lacked and what it has, so the owner can tell a too-narrow token from
 * a list permission. Other callers' 403 bodies are unchanged.
 */
function scopedTokenDenial(
  auth: AuthContext,
  needed: string[] | null,
  anyOf: string[]
): { missingScopes: string[]; tokenScopes: string[]; hint: string } | Record<string, never> {
  if (!auth.scopeEnforced) return {}
  const missing = needed
    ? needed.filter(scope => !hasRequiredScopes(auth.scopes, [scope]))
    : anyOf
  return {
    missingScopes: missing,
    tokenScopes: [...auth.scopes],
    hint: 'This access token was minted with explicit scopes and is limited to them. Mint or rotate a token with the missing scope under Settings → Agents & Connections.',
  }
}

type Handler<TContext> = (
  req: NextRequest,
  auth: AuthContext,
  context: TContext
) => Promise<NextResponse> | NextResponse

/**
 * The context argument is required only for a route that declares one.
 *
 * Next.js always passes a second argument, so `(req, context)` was faithful to
 * the framework — but for a route with no dynamic segment `TContext` stays at
 * its `unknown` default, and the signature then demanded an argument that the
 * handler cannot read without a cast and that no caller has anything to put in.
 * Every direct caller — 136 call sites across the test tree (AWTD-916) — had to
 * invent one.
 *
 * So: optional when `TContext` is left unspecified, required the moment a route
 * names its params. `unknown extends TContext` is true only for the default,
 * which is what makes that distinction. A param route still cannot be called
 * without its params.
 */
type ContextArg<TContext> = unknown extends TContext
  ? [context?: TContext]
  : [context: TContext]

export function withAuth<TContext = unknown>(
  options: WithAuthOptions,
  handler: Handler<TContext>
): (req: NextRequest, ...args: ContextArg<TContext>) => Promise<NextResponse> {
  const log = createLogger(options.tag ?? 'api')

  // Resolved once at module load: capabilities are build-time constants, so this costs
  // nothing per request and a disabled route short-circuits before authentication —
  // strictly less work than the previous path, never more.
  const capabilityDisabled = options.capability ? !hasCapability(options.capability) : false

  return async (req: NextRequest, ...args: ContextArg<TContext>) => {
    // `args[0]` is the context Next.js passed, or undefined for a route that
    // declares none — in which case TContext is `unknown` and the handler
    // cannot read it anyway.
    const context = args[0] as TContext

    if (capabilityDisabled) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 })
    }

    let auth: AuthContext
    try {
      auth = options.tokenOnly
        ? await authenticateAPI(req, undefined, { tokenOnly: true })
        : await authenticateAPI(req)
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        return NextResponse.json({ error: 'Unauthorized', message: err.message }, { status: 401 })
      }
      // A Messages service token outside the routes it may use (ADEV-1377).
      if (err instanceof ForbiddenError) {
        return NextResponse.json({ error: 'Forbidden', message: err.message }, { status: 403 })
      }
      log.error({ err }, 'Authentication threw unexpected error')
      return NextResponse.json({ error: 'Authentication error' }, { status: 500 })
    }

    const anyOf = options.anyOfScopes ?? []
    const needed = options.scopes && options.scopes.length > 0 ? options.scopes : null
    if (needed || anyOf.length > 0) {
      try {
        if (needed) requireScopes(auth, needed)
        if (anyOf.length > 0 && !anyOf.some(scope => hasRequiredScopes(auth.scopes, [scope]))) {
          throw new ForbiddenError(`Missing required scopes: one of ${anyOf.join(', ')}`)
        }
      } catch (err) {
        if (err instanceof ForbiddenError) {
          return NextResponse.json(
            { error: 'Forbidden', message: err.message, ...scopedTokenDenial(auth, needed, anyOf) },
            { status: 403 }
          )
        }
        throw err
      }

      // Shadow enforcement for access tokens: they pass on '*' today. Log what
      // real scopes would have refused, so the switch is made on evidence.
      const shadow = auth.shadowScopes
      const shadowDenied =
        !!shadow &&
        ((needed ? !hasRequiredScopes(shadow, needed) : false) ||
          (anyOf.length > 0 && !anyOf.some(scope => hasRequiredScopes(shadow, [scope]))))
      if (auth.source === 'legacy_mcp' && shadow && shadowDenied) {
        const tokenIdHash = shadowTokenHash(auth.tokenId)
        if (shouldSampleShadow(tokenIdHash, `${options.tag ?? ''}|${req.nextUrl.pathname}`)) {
          const info: ShadowDenied = {
            tag: options.tag,
            path: req.nextUrl.pathname,
            needed: needed ?? anyOf,
            shadowScopes: shadow,
            tokenIdHash,
          }
          if (options.onShadowDenied) options.onShadowDenied(info)
          else log.warn(info, 'access token would be denied under scope mapping')
        }
      }
    }

    try {
      return await handler(req, auth, context)
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        return NextResponse.json({ error: 'Unauthorized', message: err.message }, { status: 401 })
      }
      if (err instanceof ForbiddenError) {
        return NextResponse.json({ error: 'Forbidden', message: err.message }, { status: 403 })
      }
      if (err instanceof RolloverUnavailableError) {
        // Nothing was written: the completion can simply be retried (ADEV-306).
        log.error({ err, path: req.nextUrl.pathname }, 'Repeating rollover unavailable')
        return NextResponse.json(
          { error: 'Service unavailable', message: err.message, retryable: true },
          { status: 503, headers: { 'Retry-After': '5' } },
        )
      }
      log.error({ err, path: req.nextUrl.pathname }, 'Handler threw')
      return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
    }
  }
}
