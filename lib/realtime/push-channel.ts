/**
 * Live push for the Upstash bus: SUBSCRIBE over TCP, beside its poll (ADEV-1293).
 *
 * Upstash REST has no SUBSCRIBE, so astrid.cc's bus polls every 15 s. The same
 * database also answers the Redis protocol at REDIS_URL; this holds the one
 * connection an instance needs to be told about events as they are published.
 *
 * It is an ACCELERATOR, never the only path. The bus keeps polling at its usual
 * rate, so an unreachable Redis, a refused connection, or an instance from
 * before this change (which stores events but does not PUBLISH) costs latency
 * and never an event.
 *
 * Connections are the scarce thing (Upstash caps them per plan), so: publishers
 * use REST and open none; an instance opens one only while it has a subscribed
 * user; and it is closed the moment the last one leaves, because a serverless
 * instance can be frozen right after and would hold the slot while frozen.
 */

import { createClient } from 'redis'
import { createLogger } from '@/lib/logger'
import { channelFor, decodeMember, userFromChannel, type RealtimeEnvelope } from './types'

const log = createLogger('realtime-push')

/** Below any plausible idle timeout; also what notices a dead socket. */
const PING_INTERVAL_MS = 30_000
const MAX_BACKOFF_MS = 60_000

export interface PushChannelOptions {
  url: string
  onEnvelope: (userId: string, envelope: RealtimeEnvelope) => void
  /**
   * `userId` is (again) being pushed to. Anything published before this moment
   * was not pushed, so the bus reads the store once.
   */
  onSubscribed: (userId: string) => void
  /** Tests: trust a self-signed certificate. */
  tlsCa?: string
  /** Tests: reconnect quickly. */
  backoffMs?: (retries: number) => number
}

export interface PushChannel {
  add(userId: string): void
  remove(userId: string): void
  /** Is this instance being pushed `userId`'s events right now? */
  isLive(userId: string): boolean
  close(): void
}

/** Exponential from 1 s to 60 s, jittered so a fleet does not return in step. */
export function pushBackoffMs(retries: number, random = Math.random): number {
  const ceiling = Math.min(MAX_BACKOFF_MS, 1_000 * 2 ** Math.min(retries, 6))
  return Math.round(ceiling / 2 + random() * (ceiling / 2))
}

/**
 * The URL to push over, or null to stay on the poll alone.
 *
 * Needs REDIS_URL and the REST credentials to name the SAME database: events
 * are published through one and heard through the other. An Upstash database has
 * one hostname for both, so a different hostname is a different database.
 */
export function pushRedisUrl(env: Record<string, string | undefined> = process.env): string | null {
  const tcp = env.REDIS_URL?.trim()
  const rest = env.UPSTASH_REDIS_REST_URL?.trim()
  if (!tcp || !rest || !env.UPSTASH_REDIS_REST_TOKEN) return null
  let tcpHost: string
  let restHost: string
  try {
    const parsed = new URL(tcp)
    if (!/^rediss?:$/.test(parsed.protocol)) throw new Error('protocol') // the REST address, pasted by mistake
    tcpHost = parsed.hostname.toLowerCase()
    restHost = new URL(rest).hostname.toLowerCase()
  } catch {
    // Not the error itself: a URL parse error quotes its input, password included.
    log.error('[realtime] REDIS_URL is not a redis:// or rediss:// address, or UPSTASH_REDIS_REST_URL is not a URL; instant delivery is off, polling only')
    return null
  }
  if (tcpHost !== restHost) {
    log.error({ tcpHost, restHost }, '[realtime] REDIS_URL is not the database the REST credentials name; instant delivery is off, polling only')
    return null
  }
  // Never send the password in clear to a hosted database.
  return tcpHost.endsWith('.upstash.io') ? tcp.replace(/^redis:/i, 'rediss:') : tcp
}

type Client = ReturnType<typeof createClient>

interface Session {
  client: Client
  pending: Set<string>
  live: Set<string>
}

export function createPushChannel(options: PushChannelOptions): PushChannel {
  const { url, onEnvelope, onSubscribed, tlsCa, backoffMs = pushBackoffMs } = options
  const wanted = new Set<string>()
  let session: Session | null = null
  let down = false

  const onMessage = (message: string, channel: string) => {
    const envelope = decodeMember(message)
    const userId = userFromChannel(channel)
    if (envelope && wanted.has(userId)) onEnvelope(userId, envelope)
  }

  function subscribe(s: Session, userId: string): void {
    if (s !== session || !s.client.isReady || s.pending.has(userId) || s.live.has(userId)) return
    s.pending.add(userId)
    s.client.subscribe(channelFor(userId), onMessage).then(
      () => {
        s.pending.delete(userId)
        if (s !== session) return
        if (!wanted.has(userId)) return unsubscribe(s, userId)
        s.live.add(userId)
        onSubscribed(userId)
      },
      error => {
        // The socket dropped (the next `ready` retries) or the server refused.
        s.pending.delete(userId)
        if (s === session) log.warn({ reason: (error as Error)?.message }, '[realtime] push subscribe failed; polling')
      },
    )
  }

  function unsubscribe(s: Session, userId: string): void {
    if (!s.client.isReady) return
    s.client.unsubscribe(channelFor(userId)).catch(() => {})
  }

  function open(): Session {
    const client: Client = createClient({
      url,
      RESP: 2, // redis 6 defaults to RESP3; keep the wire format the rest of the app uses
      pingInterval: PING_INTERVAL_MS,
      socket: {
        connectTimeout: 5_000,
        reconnectStrategy: retries => backoffMs(retries),
        ...(tlsCa ? { tls: true as const, ca: tlsCa } : {}),
      },
    })
    const s: Session = { client, pending: new Set(), live: new Set() }

    client.on('error', error => {
      if (s !== session || down) return
      // Once per outage: this fires on every retry.
      down = true
      log.error({ reason: (error as Error)?.message }, '[realtime] push connection lost; polling until it returns')
    })
    client.on('ready', () => {
      if (s !== session) return
      if (down) log.info('[realtime] push connection restored')
      down = false
      // node-redis has already resubscribed the live ones; what was published
      // while the socket was down still has to be read from the store.
      for (const userId of s.live) {
        if (wanted.has(userId)) onSubscribed(userId)
        else {
          s.live.delete(userId)
          unsubscribe(s, userId)
        }
      }
      for (const userId of wanted) subscribe(s, userId)
    })
    return s
  }

  function shut(): void {
    const s = session
    session = null
    down = false
    // destroy, not quit: nothing is queued, and a frozen instance may never
    // finish a graceful close.
    if (s?.client.isOpen) s.client.destroy()
  }

  return {
    add(userId) {
      wanted.add(userId)
      if (session) return subscribe(session, userId)
      session = open()
      // Retries by itself; rejects only when shut() destroys it mid-connect.
      session.client.connect().catch(() => {})
    },
    remove(userId) {
      if (!wanted.delete(userId)) return
      if (wanted.size === 0) return shut()
      // While disconnected it stays in `live`, and the next `ready` drops it.
      if (session?.client.isReady && session.live.delete(userId)) unsubscribe(session, userId)
    },
    isLive: userId => Boolean(session?.client.isReady && session.live.has(userId)),
    close() {
      wanted.clear()
      shut()
    },
  }
}
