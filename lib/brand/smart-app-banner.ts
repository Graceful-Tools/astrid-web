/**
 * Safari's Smart App Banner (`apple-itunes-app`), ADEV-1013. iPhone and iPad visitors are
 * offered the native app; `app-argument` is the page they are on, so the app opens to the
 * same list or task. The App Store id comes from the brand's listing URL, so a white-label
 * build with its own listing gets its own banner and one with none (empty URL) gets no banner.
 */

/** `6755752694` out of `https://apps.apple.com/app/astrid-tasks/id6755752694`. */
export function appStoreIdFromUrl(appStoreUrl: string | undefined): string | null {
  const match = /\/id(\d+)(?:[/?#]|$)/.exec(appStoreUrl ?? '')
  return match ? match[1] : null
}

/** The meta tag's `content`, or null when the brand has no App Store listing. */
export function smartAppBannerContent(
  appStoreUrl: string | undefined,
  origin: string,
  path: string,
): string | null {
  const id = appStoreIdFromUrl(appStoreUrl)
  if (!id) return null
  const safePath = path.startsWith('/') ? path : `/${path}`
  return `app-id=${id}, app-argument=${origin}${safePath}`
}

/**
 * True on an iPhone or iPad (iPadOS 13+ reports as a Mac with a touch screen) when the brand
 * has an App Store listing: the web install-as-app prompt gives way to the native app.
 */
export function offersNativeApp(
  appStoreUrl: string | undefined,
  userAgent: string,
  maxTouchPoints = 0,
): boolean {
  if (!appStoreIdFromUrl(appStoreUrl)) return false
  return /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)
}
