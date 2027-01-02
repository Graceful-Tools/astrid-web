import { BRAND } from '@/lib/brand/config'
import { NextRequest } from 'next/server'
import { prisma } from './prisma'
import { toJsonColumn } from '@/lib/prisma-values'
import { createLogger } from '@/lib/logger'
import { hasApiTokenCredential } from '@/lib/api-token-headers'
import { APP_VERSION_HEADER } from '@/lib/app-version-header'

const log = createLogger('analytics-events')


// Event types
export const AnalyticsEventType = {
  TASK_CREATED: 'task_created',
  TASK_EDITED: 'task_edited',
  TASK_COMPLETED: 'task_completed',
  TASK_DELETED: 'task_deleted',
  COMMENT_ADDED: 'comment_added',
  COMMENT_DELETED: 'comment_deleted',
  LIST_ADDED: 'list_added',
  LIST_EDITED: 'list_edited',
  LIST_DELETED: 'list_deleted',
  SETTINGS_UPDATED: 'settings_updated',
  /** A person finished an import (ADEV-1733). One per file, whatever it held. */
  TASKS_IMPORTED: 'tasks_imported',
} as const

export type AnalyticsEventTypeValue =
  (typeof AnalyticsEventType)[keyof typeof AnalyticsEventType]

// Platform types
export const AnalyticsPlatform = {
  WEB_DESKTOP: 'web-desktop',
  WEB_IPHONE: 'web-iPhone',
  WEB_ANDROID: 'web-android',
  IOS_APP: 'iOS-app',
  /**
   * The Mac app. Value matches the `x-platform: mac-app` header the client has
   * sent since iOS/Mac build 232 — a mismatch here would look like the feature
   * working while every Mac request still fell to UNKNOWN. (Task b4591534.)
   */
  MAC_APP: 'mac-app',
  /**
   * The Windows app. Value matches the `x-platform: windows-app` header the client sends on every
   * Astrid-bound request. Added before that client ships, because the server has to be ready to
   * receive a platform the moment a build starts sending it.
   */
  WINDOWS_APP: 'windows-app',
  /**
   * The Android app (astrid-android). Value matches the `x-platform: android-app` header it sends on
   * every Astrid-bound request through astrid-core. Not WEB_ANDROID, which is a browser. (AATD-2.)
   */
  ANDROID_APP: 'android-app',
  API_OTHER: 'API-other',
  UNKNOWN: 'unknown',
} as const

export type AnalyticsPlatformValue =
  (typeof AnalyticsPlatform)[keyof typeof AnalyticsPlatform]

/**
 * Detect the platform from a request's headers
 */
export function detectPlatform(request: NextRequest): AnalyticsPlatformValue {
  // Defensive check for missing headers (can happen in test environments)
  if (!request?.headers?.get) {
    return AnalyticsPlatform.UNKNOWN
  }

  const userAgent = request.headers.get('user-agent') || ''
  const xPlatform = request.headers.get('x-platform')

  // Mac native app. Header only, and deliberately so: the Mac agent is not
  // distinguishable from Safari by substring, which is exactly the trap the
  // iOS user-agent branch below fell into. (Task b4591534.)
  if (xPlatform === 'mac-app') {
    return AnalyticsPlatform.MAC_APP
  }

  // Windows native app. Header only, and there is no user-agent alternative worth wanting: a WinUI
  // client's agent is a Windows HTTP stack string with nothing Astrid about it, and the Windows
  // browser agents it would have to be told apart from all say Mozilla.
  if (xPlatform === 'windows-app') {
    return AnalyticsPlatform.WINDOWS_APP
  }

  // Android native app. Header only, and it must come before the user-agent branches: the app's
  // agent is astrid-core's HTTP stack, and a guess from "Android" in an agent is the mobile web.
  if (xPlatform === 'android-app') {
    return AnalyticsPlatform.ANDROID_APP
  }

  // An Apple app that states no platform: builds before 232, which send no header. Their agent is
  // `<target>/<build> CFNetwork/…`, `Astrid App/263` on iOS and `Astrid Mac/263` on the Mac, with
  // a space the old `AstridApp/` substring never matched, so they landed in UNKNOWN (ADEV-936).
  const legacyApp = xPlatform ? null : legacyAppleApp(userAgent)
  if (legacyApp) {
    return legacyApp.platform
  }

  // iOS native app: the header, then the slash forms of the agent.
  if (
    xPlatform === 'ios-app' ||
    userAgent.includes('AstridApp/') ||
    userAgent.includes(`${BRAND.appName}/`)
  ) {
    return AnalyticsPlatform.IOS_APP
  }

  // API traffic: any API credential (lib/api-token-headers.ts), from something that is not a
  // browser. This tested `Authorization: Bearer astrid_` alone, and every `X-OAuth-Token` caller
  // (the scripts, the ship bot, the agent loops) and every MCP token fell to UNKNOWN: most of the
  // unknown edits and comments on the admin dashboard (ADEV-936).
  if (hasApiTokenCredential(request) && !isBrowserAgent(userAgent)) {
    return AnalyticsPlatform.API_OTHER
  }

  // Mobile web - iPhone/iPod
  if (/iPhone|iPod/.test(userAgent)) {
    return AnalyticsPlatform.WEB_IPHONE
  }

  // Mobile web - Android
  if (/Android/.test(userAgent)) {
    return AnalyticsPlatform.WEB_ANDROID
  }

  // Desktop browsers (anything with Mozilla/Safari/Chrome that's not mobile)
  if (isBrowserAgent(userAgent)) {
    return AnalyticsPlatform.WEB_DESKTOP
  }

  // Unknown - fallback for unusual user agents
  return AnalyticsPlatform.UNKNOWN
}

/** Does this user agent belong to a browser? */
function isBrowserAgent(userAgent: string): boolean {
  return (
    userAgent.includes('Mozilla') ||
    userAgent.includes('Chrome') ||
    userAgent.includes('Safari') ||
    userAgent.includes('Firefox') ||
    userAgent.includes('Edge')
  )
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * An Apple build identified only by the agent URLSession composes for it: `<CFBundleName>/<build>
 * CFNetwork/… Darwin/…`. CFBundleName is the Xcode target name, so the iOS app reads `Astrid App/263
 * CFNetwork/…` and the Mac app `Astrid Mac/263 CFNetwork/…` (astrid-ios project.pbxproj). Null for any
 * other agent.
 */
const LEGACY_APPLE_APP_AGENT = new RegExp(
  `(?:^|\\s)(?:AstridApp|${escapeRegExp(BRAND.appName)})( App| Mac)?/(\\d[\\w.]*)\\s+CFNetwork/`,
)

export function legacyAppleApp(
  userAgent: string,
): { platform: AnalyticsPlatformValue; build: string } | null {
  const match = LEGACY_APPLE_APP_AGENT.exec(userAgent)
  if (!match) return null
  return {
    platform: match[1] === ' Mac' ? AnalyticsPlatform.MAC_APP : AnalyticsPlatform.IOS_APP,
    build: match[2],
  }
}

export { APP_VERSION_HEADER }

/** Longest version kept. A version is a label for a build, never free text. */
const APP_VERSION_MAX = 40

/** A stated version, trimmed and bounded, or null when it is missing or not version-shaped. */
export function normalizeAppVersion(raw: string | null | undefined): string | null {
  const value = raw?.trim()
  if (!value || value.length > APP_VERSION_MAX) return null
  return /^[\w.+()\- ]+$/.test(value) ? value : null
}

/** Which build sent this request: the stated version, else the build in a legacy Apple agent. */
export function detectAppVersion(request: NextRequest): string | null {
  if (!request?.headers?.get) return null
  return (
    normalizeAppVersion(request.headers.get(APP_VERSION_HEADER)) ??
    legacyAppleApp(request.headers.get('user-agent') || '')?.build ??
    null
  )
}

/** Longest user agent kept on an UNKNOWN event, for diagnosis. */
const UNKNOWN_AGENT_MAX = 200

/**
 * Who sent a request, as analytics records it: the interface, the build, and, only when the
 * interface is still UNKNOWN, the user agent, so the remainder can be found and named rather than
 * guessed at (ADEV-936). A known interface keeps no agent: it adds nothing the platform does not.
 */
export interface AnalyticsClient {
  platform: AnalyticsPlatformValue
  appVersion: string | null
  unknownUserAgent: string | null
}

export function detectClient(request: NextRequest): AnalyticsClient {
  const platform = detectPlatform(request)
  const userAgent = request?.headers?.get ? request.headers.get('user-agent') : null
  return {
    platform,
    appVersion: detectAppVersion(request),
    unknownUserAgent:
      platform === AnalyticsPlatform.UNKNOWN ? (userAgent || '(none)').slice(0, UNKNOWN_AGENT_MAX) : null,
  }
}

/**
 * The two task-service fields for a request: `platform` (which waiting enforcement reads too) and
 * the whole client for the analytics event.
 */
export function analyticsFromRequest(request: NextRequest): {
  platform: AnalyticsPlatformValue
  analyticsClient: AnalyticsClient
} {
  const analyticsClient = detectClient(request)
  return { platform: analyticsClient.platform, analyticsClient }
}

/**
 * Track an analytics event
 * This is fire-and-forget - errors are logged but not thrown
 */
export async function trackAnalyticsEvent(
  userId: string,
  eventType: AnalyticsEventTypeValue,
  /** The interface alone, or the whole client (detectClient) when the request is at hand. */
  platformOrClient: AnalyticsPlatformValue | AnalyticsClient,
  metadata?: Record<string, unknown>
): Promise<void> {
  const client: AnalyticsClient =
    typeof platformOrClient === 'string'
      ? { platform: platformOrClient, appVersion: null, unknownUserAgent: null }
      : platformOrClient
  const recorded =
    client.unknownUserAgent !== null ? { ...metadata, userAgent: client.unknownUserAgent } : metadata
  try {
    await prisma.analyticsEvent.create({
      data: {
        userId,
        eventType,
        platform: client.platform,
        appVersion: client.appVersion,
        ...(recorded ? { metadata: toJsonColumn(recorded) } : {}),
      },
    })
  } catch (error) {
    // Log but don't throw - analytics should never break the app
    log.error({ err: error }, 'Failed to track analytics event:')
  }
}

/**
 * Helper to track event from a request
 */
export async function trackEventFromRequest(
  request: NextRequest,
  userId: string,
  eventType: AnalyticsEventTypeValue,
  metadata?: Record<string, unknown>
): Promise<void> {
  await trackAnalyticsEvent(userId, eventType, detectClient(request), metadata)
}

/**
 * Aggregate daily stats for a specific date
 * This is called by the cron job
 */
export async function aggregateDailyStats(date: Date): Promise<void> {
  // Normalize to start of day UTC
  const startOfDay = new Date(date)
  startOfDay.setUTCHours(0, 0, 0, 0)

  const endOfDay = new Date(startOfDay)
  endOfDay.setUTCDate(endOfDay.getUTCDate() + 1)

  // Get all events for this day
  const events = await prisma.analyticsEvent.findMany({
    where: {
      createdAt: {
        gte: startOfDay,
        lt: endOfDay,
      },
    },
    select: {
      userId: true,
      eventType: true,
      platform: true,
    },
  })

  if (events.length === 0) {
    // No events for this day - still create a record with zeros
    await prisma.analyticsDailyStats.upsert({
      where: { date: startOfDay },
      create: {
        date: startOfDay,
        dau: 0,
        wau: 0,
        mau: 0,
      },
      update: {
        dau: 0,
        wau: 0,
        mau: 0,
      },
    })
    return
  }

  // Calculate DAU - distinct users active that day
  const uniqueUserIds = new Set(events.map((e) => e.userId))
  const dau = uniqueUserIds.size

  // Platform breakdown for DAU, with one bucket per declared platform.
  //
  // This used to be a hand-written subset that omitted 'mac-app', while the
  // write below reads usersByPlatform['mac-app'].size — so aggregateDailyStats
  // threw a TypeError on every call and no AnalyticsDailyStats row was ever
  // written after the Mac platform was added. Building the buckets from
  // AnalyticsPlatform means adding a platform cannot desynchronise them again
  // (task 8f719931).
  const usersByPlatform: Record<string, Set<string>> = Object.fromEntries(
    Object.values(AnalyticsPlatform).map(platform => [platform, new Set<string>()]),
  )

  for (const event of events) {
    // An event whose platform predates this list still counts towards DAU; it
    // just lands in `unknown` rather than being dropped on the floor.
    const bucket = usersByPlatform[event.platform] ?? usersByPlatform[AnalyticsPlatform.UNKNOWN]
    bucket.add(event.userId)
  }

  // Calculate event counts
  const eventCounts: Record<string, number> = {}
  for (const event of events) {
    eventCounts[event.eventType] = (eventCounts[event.eventType] || 0) + 1
  }

  // Calculate WAU - distinct users in trailing 7 days
  const sevenDaysAgo = new Date(startOfDay)
  sevenDaysAgo.setUTCDate(sevenDaysAgo.getUTCDate() - 6) // -6 because we include today

  const wauUsers = await prisma.analyticsEvent.findMany({
    where: {
      createdAt: {
        gte: sevenDaysAgo,
        lt: endOfDay,
      },
    },
    select: {
      userId: true,
    },
    distinct: ['userId'],
  })
  const wau = wauUsers.length

  // Calculate MAU - distinct users in trailing 30 days
  const thirtyDaysAgo = new Date(startOfDay)
  thirtyDaysAgo.setUTCDate(thirtyDaysAgo.getUTCDate() - 29) // -29 because we include today

  const mauUsers = await prisma.analyticsEvent.findMany({
    where: {
      createdAt: {
        gte: thirtyDaysAgo,
        lt: endOfDay,
      },
    },
    select: {
      userId: true,
    },
    distinct: ['userId'],
  })
  const mau = mauUsers.length

  // Upsert daily stats
  await prisma.analyticsDailyStats.upsert({
    where: { date: startOfDay },
    create: {
      date: startOfDay,
      dau,
      wau,
      mau,
      dauWebDesktop: usersByPlatform['web-desktop'].size,
      dauWebIPhone: usersByPlatform['web-iPhone'].size,
      dauWebAndroid: usersByPlatform['web-android'].size,
      dauIOSApp: usersByPlatform['iOS-app'].size,
      dauMacApp: usersByPlatform['mac-app'].size,
      dauAPIOther: usersByPlatform['API-other'].size,
      dauUnknown: usersByPlatform['unknown'].size,
      taskCreated: eventCounts[AnalyticsEventType.TASK_CREATED] || 0,
      taskEdited: eventCounts[AnalyticsEventType.TASK_EDITED] || 0,
      taskCompleted: eventCounts[AnalyticsEventType.TASK_COMPLETED] || 0,
      taskDeleted: eventCounts[AnalyticsEventType.TASK_DELETED] || 0,
      commentAdded: eventCounts[AnalyticsEventType.COMMENT_ADDED] || 0,
      commentDeleted: eventCounts[AnalyticsEventType.COMMENT_DELETED] || 0,
      listAdded: eventCounts[AnalyticsEventType.LIST_ADDED] || 0,
      listEdited: eventCounts[AnalyticsEventType.LIST_EDITED] || 0,
      listDeleted: eventCounts[AnalyticsEventType.LIST_DELETED] || 0,
      settingsUpdated: eventCounts[AnalyticsEventType.SETTINGS_UPDATED] || 0,
    },
    update: {
      dau,
      wau,
      mau,
      dauWebDesktop: usersByPlatform['web-desktop'].size,
      dauWebIPhone: usersByPlatform['web-iPhone'].size,
      dauWebAndroid: usersByPlatform['web-android'].size,
      dauIOSApp: usersByPlatform['iOS-app'].size,
      dauMacApp: usersByPlatform['mac-app'].size,
      dauAPIOther: usersByPlatform['API-other'].size,
      dauUnknown: usersByPlatform['unknown'].size,
      taskCreated: eventCounts[AnalyticsEventType.TASK_CREATED] || 0,
      taskEdited: eventCounts[AnalyticsEventType.TASK_EDITED] || 0,
      taskCompleted: eventCounts[AnalyticsEventType.TASK_COMPLETED] || 0,
      taskDeleted: eventCounts[AnalyticsEventType.TASK_DELETED] || 0,
      commentAdded: eventCounts[AnalyticsEventType.COMMENT_ADDED] || 0,
      commentDeleted: eventCounts[AnalyticsEventType.COMMENT_DELETED] || 0,
      listAdded: eventCounts[AnalyticsEventType.LIST_ADDED] || 0,
      listEdited: eventCounts[AnalyticsEventType.LIST_EDITED] || 0,
      listDeleted: eventCounts[AnalyticsEventType.LIST_DELETED] || 0,
      settingsUpdated: eventCounts[AnalyticsEventType.SETTINGS_UPDATED] || 0,
    },
  })
}

/**
 * Get aggregated stats for a date range
 */
export async function getAnalyticsStats(
  startDate: Date,
  endDate: Date
): Promise<
  Array<{
    date: Date
    dau: number
    wau: number
    mau: number
    dauWebDesktop: number
    dauWebIPhone: number
    dauWebAndroid: number
    dauIOSApp: number
    dauMacApp: number
    dauAPIOther: number
    dauUnknown: number
    taskCreated: number
    taskEdited: number
    taskCompleted: number
    taskDeleted: number
    commentAdded: number
    commentDeleted: number
    listAdded: number
    listEdited: number
    listDeleted: number
    settingsUpdated: number
  }>
> {
  return prisma.analyticsDailyStats.findMany({
    where: {
      date: {
        gte: startDate,
        lte: endDate,
      },
    },
    orderBy: {
      date: 'asc',
    },
  })
}

/** Stable display order for the interface (platform) breakdown. */
export const ANALYTICS_PLATFORM_ORDER: AnalyticsPlatformValue[] = [
  AnalyticsPlatform.WEB_DESKTOP,
  AnalyticsPlatform.WEB_IPHONE,
  AnalyticsPlatform.WEB_ANDROID,
  AnalyticsPlatform.IOS_APP,
  AnalyticsPlatform.MAC_APP,
  AnalyticsPlatform.WINDOWS_APP,
  AnalyticsPlatform.ANDROID_APP,
  AnalyticsPlatform.API_OTHER,
  AnalyticsPlatform.UNKNOWN,
]

/** Stable display order for event metrics in the per-interface breakdown. */
export const ANALYTICS_EVENT_ORDER: AnalyticsEventTypeValue[] = [
  AnalyticsEventType.TASK_CREATED,
  AnalyticsEventType.TASK_COMPLETED,
  AnalyticsEventType.TASK_EDITED,
  AnalyticsEventType.TASK_DELETED,
  AnalyticsEventType.COMMENT_ADDED,
  AnalyticsEventType.COMMENT_DELETED,
  AnalyticsEventType.LIST_ADDED,
  AnalyticsEventType.LIST_EDITED,
  AnalyticsEventType.LIST_DELETED,
  AnalyticsEventType.SETTINGS_UPDATED,
  AnalyticsEventType.TASKS_IMPORTED,
]

export interface EventCountsByPlatformRow {
  platform: string
  eventType: string
  count: number
}

export interface EventCountsByPlatform {
  /** platform → eventType → count, zero-filled for every known platform/event. */
  byPlatform: Record<string, Record<string, number>>
  /** eventType → total across all platforms. */
  totalsByEvent: Record<string, number>
  /** platform → total across all events. */
  totalsByPlatform: Record<string, number>
}

/**
 * Pure transform from grouped (platform, eventType) counts into a fully
 * zero-filled breakdown. Unknown platforms/events are folded in too so the
 * admin view never silently drops data. Kept pure so it's testable without a DB.
 */
export function buildEventCountsByPlatform(
  rows: EventCountsByPlatformRow[]
): EventCountsByPlatform {
  // Seed with the known platforms/events so the table is stable and zero-filled.
  const platforms = new Set<string>(ANALYTICS_PLATFORM_ORDER)
  const events = new Set<string>(ANALYTICS_EVENT_ORDER)
  for (const row of rows) {
    platforms.add(row.platform)
    events.add(row.eventType)
  }

  const byPlatform: Record<string, Record<string, number>> = {}
  const totalsByEvent: Record<string, number> = {}
  const totalsByPlatform: Record<string, number> = {}

  for (const platform of platforms) {
    byPlatform[platform] = {}
    totalsByPlatform[platform] = 0
    for (const eventType of events) {
      byPlatform[platform][eventType] = 0
    }
  }
  for (const eventType of events) {
    totalsByEvent[eventType] = 0
  }

  for (const row of rows) {
    byPlatform[row.platform][row.eventType] += row.count
    totalsByEvent[row.eventType] += row.count
    totalsByPlatform[row.platform] += row.count
  }

  return { byPlatform, totalsByEvent, totalsByPlatform }
}

/**
 * Get event counts broken down by interface (platform) for a date range.
 *
 * Uses the per-event AnalyticsEvent rows (which already record `platform`),
 * so no new instrumentation or migration is required — the daily rollup only
 * stores per-platform DAU, not per-platform event counts.
 */
export async function getEventCountsByPlatform(
  startDate: Date,
  endDate: Date
): Promise<EventCountsByPlatform> {
  const grouped = await prisma.analyticsEvent.groupBy({
    by: ['platform', 'eventType'],
    where: {
      createdAt: {
        gte: startDate,
        lte: endDate,
      },
    },
    _count: { _all: true },
  })

  const rows: EventCountsByPlatformRow[] = grouped.map((g) => ({
    platform: g.platform,
    eventType: g.eventType,
    count: g._count._all,
  }))

  return buildEventCountsByPlatform(rows)
}

export interface AppVersionRow {
  platform: string
  /** Null: the event predates ADEV-936, or its client states no build. */
  appVersion: string | null
  events: number
  users: number
}

export interface PlatformVersionSummary {
  platform: string
  /** The newest build seen in the range, or null when no event carried one. */
  latestVersion: string | null
  users: number
  /** Users whose events carried a build at all. */
  usersWithVersion: number
  /** Of those, the share whose newest build is `latestVersion`: the upgrade rate. Null with none. */
  latestShare: number | null
}

export interface EventCountsByVersion {
  rows: AppVersionRow[]
  platforms: PlatformVersionSummary[]
}

/** Web builds are commit shas: opaque, so their order is when each was first seen (ADEV-941). */
function isOpaqueVersionPlatform(platform: string): boolean {
  return platform.startsWith('web-')
}

/**
 * Pure: (platform, appVersion, userId, events) groups into per-build rows and a per-platform
 * upgrade summary. A user counts once per build they used, and towards a platform's latest share
 * only by the newest build they used, so someone who upgraded mid-range counts as upgraded.
 */
export function buildEventCountsByVersion(
  groups: Array<{
    platform: string
    appVersion: string | null
    userId: string
    events: number
    /** When the build's first event in the range was recorded; orders the opaque (web) builds. */
    firstSeen?: Date
  }>,
): EventCountsByVersion {
  const versionKey = (platform: string, version: string) => `${platform}\u0000${version}`
  const firstSeenByKey = new Map<string, number>()
  for (const g of groups) {
    if (g.appVersion === null || !g.firstSeen) continue
    const key = versionKey(g.platform, g.appVersion)
    const at = g.firstSeen.getTime()
    const seen = firstSeenByKey.get(key)
    if (seen === undefined || at < seen) firstSeenByKey.set(key, at)
  }
  /** Newest first. Numeric builds compare as numbers; opaque ones by first sighting, else tied. */
  const compareVersionsDesc = (platform: string, a: string, b: string): number => {
    if (!isOpaqueVersionPlatform(platform)) return b.localeCompare(a, 'en', { numeric: true })
    const at = firstSeenByKey.get(versionKey(platform, a))
    const bt = firstSeenByKey.get(versionKey(platform, b))
    if (at === undefined || bt === undefined) return 0
    return bt - at
  }

  const rowsByKey = new Map<string, AppVersionRow>()
  const usersByPlatform = new Map<string, Set<string>>()
  const newestByUser = new Map<string, Map<string, string>>()

  for (const g of groups) {
    const key = `${g.platform}\u0000${g.appVersion ?? ''}`
    const row = rowsByKey.get(key) ?? { platform: g.platform, appVersion: g.appVersion, events: 0, users: 0 }
    row.events += g.events
    row.users += 1
    rowsByKey.set(key, row)

    if (!usersByPlatform.has(g.platform)) usersByPlatform.set(g.platform, new Set())
    usersByPlatform.get(g.platform)!.add(g.userId)

    if (g.appVersion !== null) {
      if (!newestByUser.has(g.platform)) newestByUser.set(g.platform, new Map())
      const newest = newestByUser.get(g.platform)!
      const seen = newest.get(g.userId)
      if (seen === undefined || compareVersionsDesc(g.platform, g.appVersion, seen) < 0) newest.set(g.userId, g.appVersion)
    }
  }

  const order = (p: string) => {
    const i = ANALYTICS_PLATFORM_ORDER.indexOf(p as AnalyticsPlatformValue)
    return i === -1 ? ANALYTICS_PLATFORM_ORDER.length : i
  }
  const rows = [...rowsByKey.values()].sort(
    (a, b) =>
      order(a.platform) - order(b.platform) ||
      a.platform.localeCompare(b.platform) ||
      // A stated build before "not recorded", newest first.
      (a.appVersion === null ? 1 : 0) - (b.appVersion === null ? 1 : 0) ||
      (a.appVersion !== null && b.appVersion !== null ? compareVersionsDesc(a.platform, a.appVersion, b.appVersion) : 0) ||
      (a.appVersion ?? '').localeCompare(b.appVersion ?? ''),
  )

  const platforms = [...usersByPlatform.keys()]
    .sort((a, b) => order(a) - order(b) || a.localeCompare(b))
    .map((platform): PlatformVersionSummary => {
      const newest = newestByUser.get(platform) ?? new Map<string, string>()
      const versions = [...new Set(newest.values())].sort((a, b) => compareVersionsDesc(platform, a, b))
      // Opaque builds with no sighting to order them by have no newest.
      const unordered =
        isOpaqueVersionPlatform(platform) &&
        versions.length > 1 &&
        versions.some((v) => !firstSeenByKey.has(versionKey(platform, v)))
      const latestVersion = unordered ? null : (versions[0] ?? null)
      const onLatest = [...newest.values()].filter((v) => v === latestVersion).length
      return {
        platform,
        latestVersion,
        users: usersByPlatform.get(platform)!.size,
        usersWithVersion: newest.size,
        latestShare: latestVersion !== null && newest.size > 0 ? onLatest / newest.size : null,
      }
    })

  return { rows, platforms }
}

/** Events and users per (interface, build) over a range, with each interface's upgrade rate. */
export async function getEventCountsByVersion(startDate: Date, endDate: Date): Promise<EventCountsByVersion> {
  const grouped = await prisma.analyticsEvent.groupBy({
    by: ['platform', 'appVersion', 'userId'],
    where: { createdAt: { gte: startDate, lte: endDate } },
    _count: { _all: true },
    _min: { createdAt: true },
  })
  return buildEventCountsByVersion(
    grouped.map((g) => ({
      platform: g.platform,
      appVersion: g.appVersion,
      userId: g.userId,
      events: g._count._all,
      firstSeen: g._min.createdAt ?? undefined,
    })),
  )
}

/** How many of the latest UNKNOWN events are read for their agents: enough to name the rest. */
const UNKNOWN_AGENT_SAMPLE = 5000

/**
 * The agents behind the UNKNOWN events still being recorded, most frequent first (ADEV-936). Only
 * events since ADEV-936 carry one; older ones read as "not recorded".
 */
export async function getUnknownUserAgents(
  startDate: Date,
  endDate: Date,
  limit = 10,
): Promise<Array<{ userAgent: string; events: number }>> {
  const events = await prisma.analyticsEvent.findMany({
    where: { platform: AnalyticsPlatform.UNKNOWN, createdAt: { gte: startDate, lte: endDate } },
    select: { metadata: true },
    orderBy: { createdAt: 'desc' },
    take: UNKNOWN_AGENT_SAMPLE,
  })
  return tallyUnknownUserAgents(events.map((e) => e.metadata), limit)
}

/** Pure: tally the `userAgent` an UNKNOWN event's metadata carries. */
export function tallyUnknownUserAgents(
  metadata: unknown[],
  limit: number,
): Array<{ userAgent: string; events: number }> {
  const counts = new Map<string, number>()
  for (const m of metadata) {
    const agent =
      m && typeof m === 'object' && typeof (m as Record<string, unknown>).userAgent === 'string'
        ? ((m as Record<string, unknown>).userAgent as string)
        : null
    const key = agent ?? '(not recorded)'
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([userAgent, events]) => ({ userAgent, events }))
    .sort((a, b) => b.events - a.events || a.userAgent.localeCompare(b.userAgent))
    .slice(0, limit)
}
