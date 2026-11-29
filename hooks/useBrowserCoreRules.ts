import { useEffect, useSyncExternalStore } from 'react'
import {
  browserListPermissionsState,
  loadBrowserCoreRules,
  subscribeBrowserListPermissions,
  type ListPermissionsState,
} from '@/lib/core-rules/browser'

const pendingOnServer = (): ListPermissionsState => 'pending'

/**
 * Start loading astrid-core's browser door NOW and report whether list permissions can be answered
 * (ADEV-304). There is no TypeScript permission rule, so until this says `ready` every permission
 * check is refused: a page that draws permission affordances shows its loading state while this
 * is `pending`, rather than a refusal that only means "not loaded yet". `pending` on the server
 * and on the first client render, so hydration matches.
 */
export function useListPermissionsState(): ListPermissionsState {
  useEffect(() => {
    void loadBrowserCoreRules()
  }, [])
  return useSyncExternalStore(subscribeBrowserListPermissions, browserListPermissionsState, pendingOnServer)
}

/**
 * Whether astrid-core's browser door has settled (loaded, or will never load), starting the load at
 * mount. False on the server and on the first client render, so hydration matches. For a page
 * outside the app shell that draws core data, such as the connection catalog (ADEV-441): the shell
 * holds its skeleton until the door has loaded, a page outside it waits for this instead.
 */
export function useBrowserCoreRulesSettled(): boolean {
  return useListPermissionsState() !== 'pending'
}
