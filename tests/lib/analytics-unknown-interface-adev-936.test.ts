/**
 * "Unknown" was 3,462 of 9,056 events on the admin dashboard's Metrics by Interface (ADEV-936).
 *
 * Two kinds of real traffic fell to UNKNOWN in detectPlatform:
 *
 * 1. API clients that authenticate with `X-OAuth-Token`: every script in scripts/, the ship bot
 *    and the agent loops. Only `Authorization: Bearer astrid_` counted as API.
 * 2. iOS and Mac builds before 232, which send no `x-platform` header, and whose URLSession agent
 *    `Astrid App/<build> CFNetwork/… Darwin/…` has a space where the matcher expected `AstridApp/`.
 *
 * The same task records the build on every event (`appVersion`), so an old-client share can be
 * read off the dashboard, and keeps the agent of anything still UNKNOWN, so the rest can be named.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

const create = vi.fn()
vi.mock('@/lib/prisma', () => ({ prisma: { analyticsEvent: { create: (...a: unknown[]) => create(...a) } } }))

import {
  AnalyticsEventType,
  AnalyticsPlatform,
  buildEventCountsByVersion,
  tallyUnknownUserAgents,
  detectAppVersion,
  detectClient,
  detectPlatform,
  normalizeAppVersion,
  trackEventFromRequest,
} from '@/lib/analytics-events'

function req(headers: Record<string, string>) {
  return { headers: { get: (name: string) => headers[name.toLowerCase()] ?? null } } as never
}

const LEGACY_IOS_AGENT = 'Astrid App/231 CFNetwork/1568.100.1 Darwin/24.0.0'

describe('the interface of API and legacy-app traffic (ADEV-936)', () => {
  it('counts an X-OAuth-Token caller with a Node agent as API, not unknown', () => {
    expect(detectPlatform(req({ 'x-oauth-token': 'astrid_abc', 'user-agent': 'node' }))).toBe(
      AnalyticsPlatform.API_OTHER,
    )
  })

  it('counts an X-OAuth-Token caller with no agent at all as API', () => {
    expect(detectPlatform(req({ 'x-oauth-token': 'astrid_abc' }))).toBe(AnalyticsPlatform.API_OTHER)
  })

  it('counts a legacy MCP token as API', () => {
    expect(detectPlatform(req({ 'x-mcp-access-token': 'tok', 'user-agent': 'undici' }))).toBe(
      AnalyticsPlatform.API_OTHER,
    )
    expect(detectPlatform(req({ authorization: 'Bearer astrid_mcp_x', 'user-agent': 'curl/8.0' }))).toBe(
      AnalyticsPlatform.API_OTHER,
    )
  })

  it('still counts a token sent from a browser as the browser', () => {
    expect(
      detectPlatform(req({ 'x-oauth-token': 'astrid_abc', 'user-agent': 'Mozilla/5.0 (Macintosh) Safari/605' })),
    ).toBe(AnalyticsPlatform.WEB_DESKTOP)
  })

  it('counts a pre-232 Apple build, identified only by its URLSession agent, as the iOS app', () => {
    expect(detectPlatform(req({ 'user-agent': LEGACY_IOS_AGENT }))).toBe(AnalyticsPlatform.IOS_APP)
  })

  it('leaves a request with no credential and a non-browser agent unknown', () => {
    expect(detectPlatform(req({ 'user-agent': 'python-requests/2.31' }))).toBe(AnalyticsPlatform.UNKNOWN)
  })
})

describe('the app version (ADEV-936)', () => {
  it('reads the stated x-app-version', () => {
    expect(detectAppVersion(req({ 'x-app-version': '245', 'x-platform': 'ios-app' }))).toBe('245')
  })

  it('reads the build from a legacy Apple agent when no version is stated', () => {
    expect(detectAppVersion(req({ 'user-agent': LEGACY_IOS_AGENT }))).toBe('231')
  })

  it('prefers the stated version to the agent', () => {
    expect(detectAppVersion(req({ 'x-app-version': '250', 'user-agent': LEGACY_IOS_AGENT }))).toBe('250')
  })

  it('is null for traffic that states none', () => {
    expect(detectAppVersion(req({ 'user-agent': 'Mozilla/5.0' }))).toBeNull()
  })

  it('refuses anything that is not version-shaped, so the column stays a label', () => {
    expect(normalizeAppVersion('  1.4.2 (245) ')).toBe('1.4.2 (245)')
    expect(normalizeAppVersion('<script>')).toBeNull()
    expect(normalizeAppVersion('x'.repeat(41))).toBeNull()
    expect(normalizeAppVersion('')).toBeNull()
  })
})

describe('what an event records (ADEV-936)', () => {
  beforeEach(() => create.mockReset())

  it('records the build alongside the interface', async () => {
    await trackEventFromRequest(
      req({ 'x-platform': 'ios-app', 'x-app-version': '245' }),
      'u1',
      AnalyticsEventType.TASK_EDITED,
      { taskId: 't1' },
    )
    expect(create).toHaveBeenCalledWith({
      data: { userId: 'u1', eventType: 'task_edited', platform: 'iOS-app', appVersion: '245', metadata: { taskId: 't1' } },
    })
  })

  it('keeps the agent of an unknown event, and only of an unknown event', async () => {
    await trackEventFromRequest(req({ 'user-agent': 'python-requests/2.31' }), 'u1', AnalyticsEventType.COMMENT_ADDED, {
      taskId: 't1',
    })
    expect(create.mock.calls[0][0].data.metadata).toEqual({ taskId: 't1', userAgent: 'python-requests/2.31' })

    expect(detectClient(req({ 'x-platform': 'mac-app', 'user-agent': 'x' })).unknownUserAgent).toBeNull()
  })
})

describe('a headerless Mac build (ADEV-936)', () => {
  it('counts as the Mac app and records its build', () => {
    const mac = req({ 'user-agent': 'Astrid Mac/240 CFNetwork/1568 Darwin/24.0.0' })
    expect(detectClient(mac)).toEqual({ platform: AnalyticsPlatform.MAC_APP, appVersion: '240', unknownUserAgent: null })
  })
})

describe('the upgrade rate (ADEV-936)', () => {
  const groups = [
    { platform: 'iOS-app', appVersion: '263', userId: 'a', events: 5 },
    { platform: 'iOS-app', appVersion: '231', userId: 'a', events: 2 }, // upgraded mid-range
    { platform: 'iOS-app', appVersion: '231', userId: 'b', events: 4 },
    { platform: 'iOS-app', appVersion: null, userId: 'c', events: 1 },
    { platform: 'web-desktop', appVersion: 'abc1234', userId: 'a', events: 3 },
  ]

  it('counts users per build, newest build first and unrecorded last', () => {
    const { rows } = buildEventCountsByVersion(groups)
    expect(rows.map((r) => [r.platform, r.appVersion, r.users, r.events])).toEqual([
      ['web-desktop', 'abc1234', 1, 3],
      ['iOS-app', '263', 1, 5],
      ['iOS-app', '231', 2, 6],
      ['iOS-app', null, 1, 1],
    ])
  })

  it('reads each user by their newest build, so an upgrade counts as one', () => {
    const ios = buildEventCountsByVersion(groups).platforms.find((p) => p.platform === 'iOS-app')!
    // a is on 263, b on 231; c states no build. Numeric order, so 263 beats 231 and 1000 beats 999.
    expect(ios).toEqual({ platform: 'iOS-app', latestVersion: '263', users: 3, usersWithVersion: 2, latestShare: 0.5 })
    const numeric = buildEventCountsByVersion([
      { platform: 'iOS-app', appVersion: '999', userId: 'x', events: 1 },
      { platform: 'iOS-app', appVersion: '1000', userId: 'y', events: 1 },
    ])
    expect(numeric.platforms[0].latestVersion).toBe('1000')
  })

  it('has no share for an interface whose clients state no build', () => {
    const api = buildEventCountsByVersion([{ platform: 'API-other', appVersion: null, userId: 'z', events: 9 }])
    expect(api.platforms[0]).toMatchObject({ latestVersion: null, latestShare: null })
  })
})

describe('the unknown remainder (ADEV-936)', () => {
  it('tallies the agents of unknown events, most frequent first', () => {
    expect(
      tallyUnknownUserAgents(
        [{ userAgent: 'a' }, { userAgent: 'b' }, { userAgent: 'b' }, { taskId: 't' }, null],
        2,
      ),
    ).toEqual([
      { userAgent: '(not recorded)', events: 2 },
      { userAgent: 'b', events: 2 },
    ])
  })
})
