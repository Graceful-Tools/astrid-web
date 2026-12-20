'use client'

import { usePathname } from 'next/navigation'
import { BRAND, brandOrigin } from '@/lib/brand/config'
import { smartAppBannerContent } from '@/lib/brand/smart-app-banner'

/**
 * Safari's Smart App Banner for the current page (ADEV-1013). Rendered on the server too, so
 * the tag is in the HTML Safari reads at load; React hoists it into <head>.
 */
export function SmartAppBanner() {
  const pathname = usePathname()
  const content = smartAppBannerContent(BRAND.appStoreUrl, brandOrigin(), pathname || '/')
  if (!content) return null
  return <meta name="apple-itunes-app" content={content} />
}
