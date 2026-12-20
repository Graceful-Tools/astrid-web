import { describe, it, expect } from 'vitest'
import { appStoreIdFromUrl, smartAppBannerContent, offersNativeApp } from '@/lib/brand/smart-app-banner'
import { brandOrigin } from '@/lib/brand/config'
import { appleAppSiteAssociation } from '@/lib/brand/apple-app-site-association'

const ASTRID = 'https://apps.apple.com/app/astrid-tasks/id6755752694'

describe('Smart App Banner (ADEV-1013)', () => {
  it('reads the App Store id from the brand listing', () => {
    expect(appStoreIdFromUrl(ASTRID)).toBe('6755752694')
    expect(appStoreIdFromUrl('https://apps.apple.com/us/app/x/id42?mt=8')).toBe('42')
  })

  it('has no banner for a brand without a listing', () => {
    expect(smartAppBannerContent('', 'https://x.test', '/lists/1')).toBeNull()
    expect(smartAppBannerContent(undefined, 'https://x.test', '/')).toBeNull()
  })

  it('points app-argument at the current path on the brand origin', () => {
    expect(smartAppBannerContent(ASTRID, brandOrigin(), '/lists/abc')).toBe(
      `app-id=6755752694, app-argument=${brandOrigin()}/lists/abc`,
    )
  })

  it('a partner listing gets its own id', () => {
    expect(smartAppBannerContent('https://apps.apple.com/app/p/id99', 'https://p.test', '/')).toContain('app-id=99')
  })

  it('offers the app on iPhone and iPad, not on Android or desktop', () => {
    expect(offersNativeApp(ASTRID, 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBe(true)
    expect(offersNativeApp(ASTRID, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5)).toBe(true)
    expect(offersNativeApp(ASTRID, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0)).toBe(false)
    expect(offersNativeApp(ASTRID, 'Mozilla/5.0 (Linux; Android 14)')).toBe(false)
    expect(offersNativeApp('', 'Mozilla/5.0 (iPhone)')).toBe(false)
  })
})

describe('app-links fixture (ADEV-1013)', () => {
  it('opens the share, task and list paths in the app', () => {
    const aasa = JSON.parse(appleAppSiteAssociation(undefined))
    for (const d of aasa.applinks.details) expect(d.paths).toEqual(['/s/*', '/tasks/*', '/lists/*'])
  })
})
