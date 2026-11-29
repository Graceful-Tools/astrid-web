"use client"

/**
 * The task-sync services (GitHub Issues, Google Tasks) under "Astrid can access".
 *
 * A service is connected here, once. List settings pick from what is connected and
 * link to this page when nothing is (ADEV-417), so this is the only place that starts
 * their authorization flow. Each row says how many of the user's lists use it. Sync
 * links stay per user per list, so the count is the caller's own links.
 */

import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { apiGet } from "@/lib/api"
import { CAPABILITIES } from "@/lib/brand/capabilities"
import { useFeatureFlags } from "@/contexts/feature-flag-context"
import { useTranslations } from "@/lib/i18n/client"

interface SyncService {
  /** Integration provider enum value. */
  provider: string
  /** Route segment under /api/v1/integrations and /api/v1/sync. */
  base: string
  name: string
}

const SERVICES: SyncService[] = [
  { provider: "GITHUB_ISSUES", base: "github", name: "GitHub Issues" },
  { provider: "GOOGLE_TASKS", base: "google", name: "Google Tasks" },
]

interface ServiceState {
  connected: boolean
  lists: number
}

async function loadStates(bases: string[]): Promise<Record<string, ServiceState>> {
  try {
    const integrations: Array<{ provider: string; revokedAt?: string | null }> =
      (await (await apiGet("/api/v1/integrations")).json()).integrations ?? []
    const entries = await Promise.all(
      SERVICES.filter(service => bases.includes(service.base)).map(async ({ base, provider }) => {
        const connected = integrations.some(i => i.provider === provider && !i.revokedAt)
        let lists = 0
        if (connected) {
          try {
            const links = (await (await apiGet(`/api/v1/sync/${base}/links`)).json()).links ?? []
            lists = new Set(links.map((link: { astridListId: string }) => link.astridListId)).size
          } catch {
            // Count unavailable: the row still shows its connection.
          }
        }
        return [base, { connected, lists }] as const
      })
    )
    return Object.fromEntries(entries)
  } catch {
    return {}
  }
}

export function SyncServicesCard() {
  const { t } = useTranslations()
  const { isEnabled } = useFeatureFlags()
  const services = SERVICES.filter(service =>
    service.base === "github" ? CAPABILITIES.syncGithubIssues : CAPABILITIES.syncGoogleTasks && isEnabled("google_tasks")
  )
  const serviceKey = services.map(service => service.base).join(",")
  const [states, setStates] = useState<Record<string, ServiceState> | null>(null)

  useEffect(() => {
    let active = true
    loadStates(serviceKey ? serviceKey.split(",") : []).then(next => {
      if (active) setStates(next)
    })
    return () => {
      active = false
    }
  }, [serviceKey])

  const connect = async (base: string) => {
    try {
      const { url } = await (await apiGet(`/api/v1/integrations/${base}/authorize`)).json()
      if (url) window.open(url, "_blank", "noopener")
    } catch {
      // Refused or offline: the row stays "Not connected" and can be tried again.
    }
  }

  if (services.length === 0 || states === null) return null

  return (
    <div className="space-y-2" data-testid="sync-services">
      <h3 className="text-xs font-medium uppercase theme-text-muted">
        {t("settingsPages.agentsConnections.syncServices.title")}
      </h3>
      {services.map(service => {
        const state = states[service.base] ?? { connected: false, lists: 0 }
        return (
          <div
            key={service.base}
            data-sync-service={service.base}
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border theme-border px-3 py-2"
          >
            <div className="min-w-0">
              <div className="text-sm font-medium theme-text-primary">{service.name}</div>
              <div className="text-xs theme-text-muted">
                {state.connected
                  ? state.lists > 0
                    ? state.lists === 1
                      ? t("settingsPages.agentsConnections.syncServices.usedByOne")
                      : t("settingsPages.agentsConnections.syncServices.usedByMany", { count: String(state.lists) })
                    : t("settingsPages.agentsConnections.syncServices.notUsed")
                  : t("settingsPages.agentsConnections.syncServices.notConnected")}
              </div>
            </div>
            {!state.connected && (
              <Button variant="outline" size="sm" onClick={() => connect(service.base)}>
                {t("settingsPages.agentsConnections.syncServices.connect")}
              </Button>
            )}
          </div>
        )
      })}
    </div>
  )
}
