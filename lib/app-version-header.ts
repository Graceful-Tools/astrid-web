/**
 * The header every Astrid client states its build in, on every Astrid-bound request (ADEV-936).
 * Analytics records it on each event (AnalyticsEvent.appVersion), so the admin dashboard can show
 * which builds are still in use and how fast people upgrade.
 *
 * - **iOS and Mac:** the build number (CFBundleVersion). That is the number their legacy
 *   URLSession agent carries, so builds that predate the header group with the ones that send it.
 * - **Web:** the deploy's short commit sha (`NEXT_PUBLIC_APP_VERSION`, set in next.config).
 * - **astrid-core clients (Android, Windows):** their app version.
 *
 * Its own module, with no imports, so the browser bundle can read it without lib/analytics-events'
 * Prisma import.
 */
export const APP_VERSION_HEADER = 'x-app-version'

/** This web build's version, or null off a deploy (local dev, tests). */
export function webAppVersion(): string | null {
  return process.env.NEXT_PUBLIC_APP_VERSION || null
}
