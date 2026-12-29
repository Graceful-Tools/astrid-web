/**
 * Who holds live connections open, and for how long (ADEV-1426).
 *
 * Held-open streams are most of the server's memory cost, and the hosting report can only split
 * them by user agent, which astrid-core's HTTP client does not send. This counts connections and
 * seconds held per day, route and client. A client is one of a closed set of names: never a user
 * id, an IP address or a raw user agent.
 *
 * One Redis hash per UTC day, `<route>|<client>|<opened|heldSeconds>`, kept for 35 days. Read by
 * GET /api/admin/live-connections. Without Redis nothing is counted, and a failed count never
 * touches the stream.
 */
import type { NextRequest } from 'next/server'
import { AnalyticsPlatform, detectPlatform } from '@/lib/analytics-events'
import { runAfterResponse } from '@/lib/background'
import { getRedisClient, isRedisAvailable } from '@/lib/redis'

export const CENSUS_MAX_DAYS = 35
const DAY_MS = 24 * 60 * 60 * 1000

export type LiveRoute = '/api/v1/sse' | '/api/sse' | '/api/v1/agent/events'

/** The client's name for the census: the stated platform first, then the kind of user agent. */
export function connectionClient(request: NextRequest): string {
  const platform = detectPlatform(request)
  if (platform !== AnalyticsPlatform.API_OTHER && platform !== AnalyticsPlatform.UNKNOWN) return platform
  const userAgent = request.headers.get('user-agent')?.trim()
  if (!userAgent) return 'no-user-agent'
  return /^(node|undici)\b/i.test(userAgent) ? 'node' : 'other'
}

const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10)
const censusKey = (day: string) => `live-connections:${day}`

async function record(route: LiveRoute, client: string, heldSeconds: number): Promise<void> {
  if (!(await isRedisAvailable())) return
  const redis = await getRedisClient()
  const key = censusKey(utcDay(Date.now()))
  await redis.hIncrBy(key, `${route}|${client}|opened`, 1)
  await redis.hIncrBy(key, `${route}|${client}|heldSeconds`, heldSeconds)
  await redis.expire(key, (CENSUS_MAX_DAYS * DAY_MS) / 1000)
}

/**
 * Count a stream that is opening. Call the returned function when it ends; later calls do nothing.
 * The write runs after the response, so it never delays the stream or its events.
 */
export function countConnection(request: NextRequest, route: LiveRoute): () => void {
  const client = connectionClient(request)
  const openedAt = Date.now()
  let end: () => void = () => {}
  const held = new Promise<number>(resolve => {
    end = () => resolve(Math.round((Date.now() - openedAt) / 1000))
  })
  runAfterResponse('live-connection-census', async () => record(route, client, await held))
  return end
}

export interface ConnectionCensusRow {
  route: string
  client: string
  opened: number
  heldSeconds: number
  /** Of all seconds held in the window, 0 to 1. */
  share: number
}

export interface ConnectionCensus {
  /** False when there is no Redis to count in, so an empty table is not read as "nobody". */
  available: boolean
  from: string
  to: string
  rows: ConnectionCensusRow[]
}

/** The last `days` UTC days, today included, most seconds held first. */
export async function readConnectionCensus(days: number): Promise<ConnectionCensus> {
  const now = Date.now()
  const dates = Array.from({ length: days }, (_, back) => utcDay(now - back * DAY_MS))
  const span = { from: dates[dates.length - 1], to: dates[0] }
  if (!(await isRedisAvailable())) return { available: false, ...span, rows: [] }

  const redis = await getRedisClient()
  const hashes: Array<Record<string, unknown>> = await Promise.all(dates.map(day => redis.hGetAll(censusKey(day))))
  const totals = new Map<string, ConnectionCensusRow>()
  for (const [field, value] of hashes.flatMap(hash => Object.entries(hash))) {
    const [route, client, measure] = field.split('|')
    if (measure !== 'opened' && measure !== 'heldSeconds') continue
    const row = totals.get(`${route}|${client}`) ?? { route, client, opened: 0, heldSeconds: 0, share: 0 }
    row[measure] += Number(value) || 0
    totals.set(`${route}|${client}`, row)
  }
  const rows = [...totals.values()].sort((a, b) => b.heldSeconds - a.heldSeconds)
  const allHeld = rows.reduce((sum, row) => sum + row.heldSeconds, 0)
  for (const row of rows) row.share = allHeld ? row.heldSeconds / allHeld : 0
  return { available: true, ...span, rows }
}
