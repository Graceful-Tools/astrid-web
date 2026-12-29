import { useAsyncData } from '@/hooks/useAsyncData'
import type { KeyStatus } from '@/components/Settings/ProviderKeyEditor'
import { apiGet } from '@/lib/api'

export interface ProviderStatusSource {
  /** The stored provider keys, by service. `null` until the first answer; empty if that failed. */
  keys: Record<string, KeyStatus> | null
  copilotConnected: boolean
  /** Read both again, after a key was saved or tested, or Copilot was disconnected. */
  reload: () => void
  /** A key was deleted: it is gone here at once, whatever a request already on its way says. */
  keyRemoved: (service: string) => void
}

/**
 * Which providers this account can use: the stored keys, and Copilot's sign-in (ADEV-1471).
 *
 * The settings page reads it once and passes it to every part that shows it, so the agent rows, the
 * list of keys and the Add flow cannot disagree. A component given a `shared` source asks for nothing
 * and returns that one; without it, it reads its own.
 */
export function useProviderStatus(shared?: ProviderStatusSource): ProviderStatusSource {
  const skip = shared !== undefined
  const keys = useAsyncData<Record<string, KeyStatus>>(
    async signal => {
      const response = await apiGet('/api/v1/users/me/ai-credentials', { signal })
      return (await response.json()).keys || {}
    },
    { queryKey: 'provider-keys', skip }
  )
  const copilot = useAsyncData<boolean>(
    async signal => {
      const response = await apiGet('/api/v1/integrations/copilot/status', { signal })
      return (await response.json()).connected === true
    },
    { queryKey: 'copilot-status', skip }
  )
  if (shared) return shared

  const reload = () => {
    void keys.refetch()
    void copilot.refetch()
  }
  return {
    keys: keys.data ?? (keys.error ? {} : null),
    copilotConnected: copilot.data === true,
    reload,
    keyRemoved: service => {
      keys.setData(known => known && Object.fromEntries(Object.entries(known).filter(([id]) => id !== service)))
      reload()
    },
  }
}
