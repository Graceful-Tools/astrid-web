import { isOfflineMode, waitForOnline } from "@/lib/online-status"

/** Tries again after these waits. The first request after reconnecting often fails too. */
const RETRY_AFTER_MS = [500, 2000]

/**
 * Load a component's code, waiting out a lost connection (ADEV-1601). Every next/dynamic and
 * React.lazy goes through this (ADEV-1603,
 * tests/rules/on-demand-code-waits-for-connection-adev-1603.test.ts).
 *
 * React.lazy keeps a failed import for good and throws it at the nearest error boundary, which here
 * is the whole page: opening a task offline before its code had loaded replaced the app with
 * "Something went wrong", even after reconnecting. While offline this stays pending instead, so the
 * component keeps its loading state and opens by itself on reconnect. Online, it gives up after the
 * retries, because the code may really be gone (a new deploy).
 */
export async function loadWhenOnline<T>(load: () => Promise<T>): Promise<T> {
  let retries = 0
  for (;;) {
    const wasOffline = isOfflineMode()
    try {
      return await load()
    } catch (error) {
      if (wasOffline || isOfflineMode()) {
        await waitForOnline()
        continue
      }
      if (retries >= RETRY_AFTER_MS.length) throw error
      await new Promise(resolve => setTimeout(resolve, RETRY_AFTER_MS[retries]))
      retries += 1
    }
  }
}
