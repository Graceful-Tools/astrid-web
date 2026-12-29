import { BRAND } from '@/lib/brand/config'
import { CLIENT_ID_QUERY_PARAM, parseClientId } from '@/lib/realtime/client-id'
import { getUnifiedSession } from "@/lib/session-utils"
import { NextRequest, NextResponse } from "next/server"
import { authenticateAPI, type AuthContext } from "@/lib/api-auth-middleware"
import { hasRequiredScopes } from "@/lib/oauth/oauth-scopes"
import { registerConnection, removeConnection, updateConnectionPing } from "@/lib/sse-utils"
import { countConnection } from "@/lib/realtime/connection-census"
import { createLogger } from "@/lib/logger"

const log = createLogger('SSE')

// Explicitly use Node.js runtime for SSE compatibility in production
export const runtime = 'nodejs'

/**
 * Route segment config, NOT vercel.json.
 *
 * vercel.json asked for 300s on this path, but production logs showed
 * "Task timed out after 30 seconds" on both /api/sse and /api/v1/sse — the
 * broad `app/api/**` 30s entry was what actually applied. Every client was
 * being cut off and reconnecting about twice a minute, each reconnect paying a
 * full authentication and a Redis read. Declaring it here is the form Next
 * passes to the platform, and it is the one that takes effect (task 0f544a13).
 *
 * SSE_REFRESH_MS below must stay under this ceiling.
 */
export const maxDuration = 300

/**
 * Refresh the stream 15s before maxDuration so the client gets a `reconnect`
 * event and can re-establish cleanly, rather than having the socket cut.
 */
const SSE_REFRESH_MS = (300 - 15) * 1000

type SSESession = { user: { id: string; email?: string | null; name?: string | null; image?: string | null }; expires?: string } | null

export async function GET(request: NextRequest) {
  log.debug('GET request received')

  // Inspect cookies from the request
  const cookieHeader = request.headers.get('cookie')
  log.debug({ cookiePrefix: cookieHeader ? `${cookieHeader.substring(0, 100)}...` : 'NONE' }, 'Cookie header')

  // Inspect headers
  log.debug({
    userAgent: request.headers.get('user-agent'),
    accept: request.headers.get('accept'),
    origin: request.headers.get('origin'),
  }, 'Request headers')

  let session: SSESession = null

  try {
    // Priority 1: OAuth Bearer token (for OpenClaw and API clients)
    const authHeader = request.headers.get('authorization')
    if (authHeader?.toLowerCase().startsWith('bearer ')) {
      try {
        const auth: AuthContext = await authenticateAPI(request)
        // Check for sse:connect or tasks:read scope
        if (!hasRequiredScopes(auth.scopes, ['sse:connect']) && !hasRequiredScopes(auth.scopes, ['tasks:read']) && !hasRequiredScopes(auth.scopes, ['*'])) {
          // JSON, and without the scope names. Every client reads body.error;
          // against a text body response.json() throws and the reconnect loop
          // cannot tell "signed out" from a network blip. The scopes stay in
          // the log line above, where they are useful and not handed to a
          // caller who just failed to authenticate. (Task 17fea642)
          log.warn({ scopes: auth.scopes }, 'OAuth token missing required scope (sse:connect or tasks:read)')
          return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
        }
        log.info({ email: auth.user.email, source: auth.source }, 'Authenticated via OAuth')
        session = {
          user: {
            id: auth.userId,
            email: auth.user.email,
            name: auth.user.name,
          }
        }
      } catch (oauthError) {
        log.warn({ err: oauthError }, 'OAuth authentication failed')
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
      }
    }

    // Priority 2: Session-based auth (existing web UI flow)
    if (!session) {
      session = await getUnifiedSession() as SSESession
      log.debug({ email: session?.user?.email ?? null }, 'Session result')

      // If JWT session validation failed, try database session (for mobile apps)
      if (!session?.user && cookieHeader) {
        log.debug('JWT validation failed, trying database session...')

        // Extract session token from cookie header
        const sessionTokenMatch = cookieHeader.match(/next-auth\.session-token=([^;]+)/)
        if (sessionTokenMatch) {
          const sessionToken = sessionTokenMatch[1]
          log.debug('Found session token, checking database...')

          // Check database for valid session
          const { prisma } = await import("@/lib/prisma")
          const dbSession = await prisma.session.findUnique({
            where: { sessionToken },
            include: { user: true }
          })

          if (dbSession && dbSession.expires > new Date()) {
            log.debug({ email: dbSession.user.email }, 'Valid database session found')
            session = {
              user: {
                id: dbSession.user.id,
                email: dbSession.user.email,
                name: dbSession.user.name,
                image: dbSession.user.image,
              },
              expires: dbSession.expires.toISOString()
            }
          } else {
            log.debug('Database session expired or not found')
          }
        }
      }
    }

    if (!session?.user) {
      log.warn('Unauthorized - no valid session found')
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
  } catch (authError) {
    log.error({ err: authError }, 'Authentication error')
    return NextResponse.json({ error: 'Authentication error' }, { status: 500 })
  }

  // Parse 'since' query parameter for reconnection recovery
  const sinceParam = request.nextUrl.searchParams.get('since')
  const sinceTimestamp = sinceParam ? parseInt(sinceParam, 10) : null
  // Which client this is, so its own edits are not echoed back (AWTD-1497).
  const clientId = parseClientId(request.nextUrl.searchParams.get(CLIENT_ID_QUERY_PARAM))

  // Who holds this open, and for how long (ADEV-1426). /api/v1/sse is this handler too.
  const connectionEnded = countConnection(request, request.nextUrl.pathname === '/api/v1/sse' ? '/api/v1/sse' : '/api/sse')

  // Create a ReadableStream for Server-Sent Events
  const encoder = new TextEncoder()

  const stream = new ReadableStream({
    start(controller) {
      const userId = session.user.id

      const hasSince = sinceTimestamp !== null && !isNaN(sinceTimestamp) && sinceTimestamp > 0
      if (hasSince) {
        log.debug({ since: new Date(sinceTimestamp).toISOString() }, 'Client reconnecting')
      }

      // Register this connection on the realtime bus (lib/realtime/bus.ts). It
      // delivers every event for this user — from this instance or any other —
      // and, with `since`, first replays what the client missed. Each event is
      // written once even when it arrives by more than one path (AWTD-1459).
      // The replay is asynchronous, so the `connected` frame below goes first.
      const connectionId = registerConnection(userId, controller, { clientId, ...(hasSince ? { since: sinceTimestamp } : {}) })

      // Send initial connection event
      const data = JSON.stringify({
        type: 'connected',
        timestamp: new Date().toISOString()
      })
      controller.enqueue(encoder.encode(`data: ${data}\n\n`))

      // Send keep-alive ping every 15 seconds. Cross-instance events arrive
      // through the bus on their own; this only keeps the stream open.
      // Single source of truth for whether this connection has been torn down.
      // Without this, the ping interval and the abort handler could each call
      // removeConnection() once, and an in-flight ping that started before
      // cleanup ran could still try to enqueue() against a closed controller.
      let cleanedUp = false
      const cleanup = () => {
        if (cleanedUp) return
        cleanedUp = true
        clearInterval(pingInterval)
        clearTimeout(connectionTimeout)
        removeConnection(userId, connectionId)
        connectionEnded()
      }

      const pingInterval = setInterval(async () => {
        if (cleanedUp) return
        try {
          const pingData = JSON.stringify({
            type: 'ping',
            timestamp: new Date().toISOString()
          })

          controller.enqueue(encoder.encode(`data: ${pingData}\n\n`))
          updateConnectionPing(userId)
        } catch (error) {
          // Controller is closed or errored — clean up and stop pinging.
          log.warn({ userId, err: error }, 'Ping failed, connection likely closed')
          cleanup()
        }
      }, 15000)

      // Graceful connection refresh, timed to happen JUST BEFORE the platform
      // kills the invocation. This used to be 25 minutes on the belief that
      // streaming responses outlive the function timeout. They do not: the
      // function was being killed at its ceiling, so this timer never once
      // fired and every client saw a hard stream close instead of the orderly
      // reconnect it was written to give them (task 0f544a13).
      const connectionTimeout = setTimeout(() => {
        if (cleanedUp) return
        log.debug({ userId }, 'Proactively closing connection for periodic refresh')

        try {
          const closeData = JSON.stringify({
            type: 'reconnect',
            timestamp: new Date().toISOString(),
            data: { reason: 'Periodic connection refresh' }
          })
          controller.enqueue(encoder.encode(`data: ${closeData}\n\n`))
        } catch {
          // Controller already closed.
        }

        cleanup()

        try {
          controller.close()
        } catch {
          // Controller might already be closed.
        }
      }, SSE_REFRESH_MS)

      request.signal.addEventListener('abort', cleanup)
    }
  })

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': process.env.NODE_ENV === 'production' ? `https://www.${BRAND.domain}` : '*',
      'Access-Control-Allow-Headers': 'Cache-Control, Cookie, Authorization',
      'Access-Control-Allow-Credentials': 'true',
      'X-Accel-Buffering': 'no', // Disable Nginx buffering
      'Transfer-Encoding': 'chunked'
    }
  })
}