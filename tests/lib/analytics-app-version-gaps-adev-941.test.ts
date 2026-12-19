/**
 * ADEV-941: the three gaps the ADEV-936 review found in the app-version analytics.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildEventCountsByVersion } from '@/lib/analytics-events'

vi.mock('@/lib/offline-sync', () => ({ OfflineSyncManager: {}, isOfflineMode: () => false }))
vi.mock('@/lib/offline-db', () => ({ OfflineCommentOperations: { saveComment: vi.fn(async () => {}) } }))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-18T00:00:00Z'))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('web builds order by first sighting, not by text (ADEV-941)', () => {
  const at = (day: number) => new Date(`2026-12-0${day}T00:00:00Z`)

  it('names the build first seen last as the newest, whatever its sha sorts to', () => {
    const { rows, platforms } = buildEventCountsByVersion([
      // 'ffff000' sorts after '1111aaa' as text, but was deployed first.
      { platform: 'web-desktop', appVersion: 'ffff000', userId: 'a', events: 1, firstSeen: at(1) },
      { platform: 'web-desktop', appVersion: '1111aaa', userId: 'a', events: 1, firstSeen: at(8) },
      { platform: 'web-desktop', appVersion: 'ffff000', userId: 'b', events: 1, firstSeen: at(1) },
    ])
    expect(platforms[0]).toMatchObject({ latestVersion: '1111aaa', latestShare: 0.5 })
    expect(rows.map((r) => r.appVersion)).toEqual(['1111aaa', 'ffff000'])
  })

  it('names no newest build for web shas whose first sighting is unknown', () => {
    const { platforms } = buildEventCountsByVersion([
      { platform: 'web-desktop', appVersion: 'ffff000', userId: 'a', events: 1 },
      { platform: 'web-desktop', appVersion: '1111aaa', userId: 'b', events: 1 },
    ])
    expect(platforms[0]).toMatchObject({ latestVersion: null, latestShare: null })
  })
})

describe('a web comment carries the build (ADEV-941)', () => {
  it('sends x-app-version when posting', async () => {
    vi.stubEnv('NEXT_PUBLIC_APP_VERSION', 'abc1234')
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => ({
      ok: true,
      json: async () => ({ comment: { id: 'c1' } }),
    }))
    vi.stubGlobal('fetch', fetchMock)
    const { postPendingComments } = await import('@/lib/comment-posting')

    const handlers = { replace: vi.fn(), remove: vi.fn(), restore: vi.fn() }
    await postPendingComments(
      't1',
      [{ tempId: 'tmp', commentData: { content: 'hi' }, optimistic: {} }] as never,
      [],
      'hi',
      handlers as never,
    )

    const init = fetchMock.mock.calls[0][1] as RequestInit
    expect((init.headers as Record<string, string>)['x-app-version']).toBe('abc1234')
  })
})
