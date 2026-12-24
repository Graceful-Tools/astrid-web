"use client"

import { BRAND } from '@/lib/brand/config'
import { CAPABILITIES } from '@/lib/brand/capabilities'
import { useCallback, useEffect, useState, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { AgentHubView, agentHubRowForService, agentRowKeyForConnection } from "@/components/agent-hub"
import { ConnectionsListView, useConnectionsSource } from "@/components/connections-list"
import { GitHubConnectionCard } from "@/components/Settings/GitHubConnectionCard"
import { SyncServicesCard } from "@/components/Settings/SyncServicesCard"
import { SomethingElseConnections } from "@/components/Settings/SomethingElseConnections"
import { AddConnectionDialog } from "@/components/Settings/ConnectionFlows"
import { connectionEntry, type ConnectionDirection } from "@/lib/connections/catalog"
import { useSearchParams } from "next/navigation"
import { agentServiceLabel } from "@/lib/ai/agent-config"
import { apiCall, apiGet, apiPatch } from "@/lib/api"
import { toast } from "@/hooks/use-toast"
import { useTranslations } from "@/lib/i18n/client"
import { RichMessage } from "@/components/shared/RichMessage"
import { Brain, FileText, Bot, Check, Plus } from "lucide-react"
import Image from "next/image"
import type { V1Connection } from "@/lib/api-contracts/v1-ios-shapes"

interface AgentsSettingsProps {
  onNavigate: (page: string) => void
}

interface AgentOption {
  id: string
  name: string
  email: string
  image: string | null
  service: string
}

function AstridAgentSelector() {
  const { t } = useTranslations()
  const [agents, setAgents] = useState<AgentOption[]>([])
  const [currentAgentId, setCurrentAgentId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    Promise.all([
      // Astrid executes server-side, so only API-connected models (or Custom
      // Agents with their own runtime) can power it — not polling harnesses.
      apiGet('/api/v1/users/me/available-agents?serverRun=true').then(r => r.json()),
      apiGet('/api/v1/users/me/ai-preferences').then(r => r.json()),
    ]).then(([agentsData, settingsData]) => {
      setAgents(agentsData.agents || [])
      setCurrentAgentId(settingsData.defaultAgentId || null)
      setLoading(false)
    }).catch(() => setLoading(false))
  }, [])

  const handleSelect = async (agentId: string | null) => {
    setCurrentAgentId(agentId)
    await apiPatch('/api/v1/users/me/ai-preferences', { defaultAgentId: agentId })
  }

  if (loading) {
    return <div className="h-10 bg-theme-tertiary rounded animate-pulse" />
  }

  if (agents.length === 0) {
    return (
      <p className="text-sm theme-text-muted">
        {t('settingsPages.aiAgents.astrid.noModel')}
      </p>
    )
  }

  // Filter out Astrid itself — this selector picks the model that powers Astrid
  const modelOptions = agents.filter(a => a.email !== `astrid@${BRAND.agentEmailDomain}`)

  if (modelOptions.length === 0) {
    return (
      <p className="text-sm theme-text-muted">
        {t('settingsPages.aiAgents.astrid.noModel')}
      </p>
    )
  }

  return (
    <div className="space-y-2">
      {modelOptions.map(agent => (
        <button
          key={agent.id}
          onClick={() => handleSelect(currentAgentId === agent.id ? null : agent.id)}
          className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg border transition-colors ${
            currentAgentId === agent.id
              ? 'border-brand bg-theme-selected'
              : 'border-theme hover:border-brand/50'
          }`}
        >
          {agent.image ? (
            <img src={agent.image} alt="" className="w-8 h-8 rounded-full" />
          ) : (
            <div className="w-8 h-8 rounded-full bg-agent-bubble flex items-center justify-center">
              <Bot className="w-4 h-4 text-agent" />
            </div>
          )}
          <div className="flex-1 text-left">
            <div className="text-sm font-medium theme-text-primary">{agent.name}</div>
            <div className="text-xs theme-text-muted">
              {t('settingsPages.aiAgents.astrid.poweredBy', { service: agentServiceLabel(agent.service) })}
            </div>
          </div>
          {currentAgentId === agent.id && (
            <Check className="w-5 h-5 text-brand shrink-0" />
          )}
        </button>
      ))}
      <p className="text-xs theme-text-muted pt-1">
        {t('settingsPages.aiAgents.astrid.chooseModelHint')}
      </p>
    </div>
  )
}

interface KeyStatus {
  hasKey: boolean
  isValid?: boolean
}

/**
 * The provider keys Astrid holds, under "Astrid can access". Each names the
 * agent it runs, and opens that agent's row to change it: the key is edited
 * once, on the row, so it is not a second place to keep in step.
 *
 * A key left behind with no agent row (an old OpenClaw gateway) has nowhere to
 * be managed, so it is removed here (ADEV-1220).
 */
function ProviderKeys({
  onManage,
  version,
}: {
  onManage: (rowKey: string) => void
  /** Changes when a key was saved or removed on an agent's row. */
  version: number
}) {
  const { t } = useTranslations()
  const [keys, setKeys] = useState<Record<string, KeyStatus> | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)

  const remove = async (service: string) => {
    setRemoving(service)
    try {
      await apiCall('/api/v1/users/me/ai-credentials', {
        method: 'DELETE',
        body: JSON.stringify({ serviceId: service }),
      })
      setKeys(current => {
        const rest = { ...current }
        delete rest[service]
        return rest
      })
      toast.success(t('settingsPages.aiAgents.hub.keyRemoved', { agent: agentServiceLabel(service) }))
    } catch {
      toast.error(t('settingsPages.aiAgents.hub.keyRemoveFailed'))
    } finally {
      setRemoving(null)
    }
  }

  useEffect(() => {
    apiGet('/api/v1/users/me/ai-credentials')
      .then(r => r.json())
      .then(data => setKeys(data.keys || {}))
      .catch(() => setKeys({}))
  }, [version])

  if (keys === null) return <div className="h-10 theme-bg-tertiary rounded animate-pulse" />

  const stored = Object.entries(keys).filter(([, status]) => status?.hasKey)
  if (stored.length === 0) {
    return <p className="text-sm theme-text-muted">{t('settingsPages.agentsConnections.providerKeys.empty')}</p>
  }

  return (
    <div className="space-y-2">
      {stored.map(([service]) => {
        const row = agentHubRowForService(service)
        return (
          <div
            key={service}
            data-provider-key={service}
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border theme-border p-3"
          >
            <div className="min-w-0">
              <div className="text-sm font-medium theme-text-primary">{agentServiceLabel(service)}</div>
              {row && (
                <div className="text-xs theme-text-muted">
                  {t('settingsPages.agentsConnections.providerKeys.usedBy', { agent: row.label })}
                </div>
              )}
            </div>
            {row ? (
              <Button variant="outline" size="sm" onClick={() => onManage(row.key)}>
                {t('settingsPages.agentsConnections.providerKeys.manage')}
              </Button>
            ) : (
              <Button variant="outline" size="sm" disabled={removing !== null} onClick={() => remove(service)}>
                {t('lists.membersManager.remove')}
              </Button>
            )}
          </div>
        )
      })}
    </div>
  )
}

function SectionCard({
  section,
  title,
  description,
  action,
  children,
}: {
  section: string
  title: string
  description: string
  /** The section's one button (Add). */
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <Card data-agents-connections-section={section} className="theme-bg-secondary theme-border">
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
        <div className="space-y-1.5">
          <CardTitle className="theme-text-primary">{title}</CardTitle>
          <CardDescription className="theme-text-muted">{description}</CardDescription>
        </div>
        {action}
      </CardHeader>
      <CardContent className="space-y-4">{children}</CardContent>
    </Card>
  )
}

// onNavigate stays in the signature — the settings registry passes it to every page.
export default function AgentsAndConnectionsSettings(_props: AgentsSettingsProps) {
  const { t } = useTranslations()
  const source = useConnectionsSource()
  const [openRequest, setOpenRequest] = useState<{ key: string; at: number } | null>(null)
  const [keysVersion, setKeysVersion] = useState(0)
  const [adding, setAdding] = useState<{ direction: ConnectionDirection; entryId: string | null } | null>(null)
  const [somethingElseRequest, setSomethingElseRequest] = useState<number | null>(null)
  const appName = BRAND.appName

  // A tool's stable direct link (`connectionDirectLink`) opens the Add flow on that tool.
  const connectParam = useSearchParams()?.get('connect') ?? null
  useEffect(() => {
    if (!connectParam) return
    const entry = connectionEntry(connectParam)
    if (entry) setAdding({ direction: entry.direction, entryId: entry.id })
  }, [connectParam])

  const openGithub = () =>
    document.querySelector('[data-testid="github-connection-card"]')?.scrollIntoView?.()
  const addButton = (direction: ConnectionDirection) => (
    <Button size="sm" data-add-connection={direction} onClick={() => setAdding({ direction, entryId: null })}>
      <Plus className="w-4 h-4 mr-1" />
      {t("settingsPages.agentsConnections.flows.add.button")}
    </Button>
  )

  // Section 2 holds what works as the user; an agent's connections are on its
  // row and the webhook server is under "Astrid can access".
  const worksAsUser = useCallback((c: V1Connection) => c.kind !== 'webhook' && agentRowKeyForConnection(c) === null, [])
  const isWebhook = useCallback((c: V1Connection) => c.kind === 'webhook', [])

  return (
    <div className="p-2 sm:p-4">
      <div className="max-w-sm sm:max-w-3xl mx-auto space-y-4 sm:space-y-6">
        <div className="flex flex-wrap items-center gap-3">
          <Brain className="w-8 h-8 text-agent" />
          <div>
            <h1 className="text-2xl font-bold theme-text-primary">{t("settingsPages.agentsConnections.title")}</h1>
            <p className="theme-text-muted">{t("settingsPages.agentsConnections.description", { appName })}</p>
          </div>
        </div>

        <SectionCard
          section="agents"
          title={t("settingsPages.agentsConnections.sections.agents.title")}
          description={t("settingsPages.agentsConnections.sections.agents.description")}
        >
          <p className="text-sm theme-text-muted">
            <RichMessage
              message={t("settingsPages.aiAgents.yourAgents.description")}
              values={{
                astridRuns: <strong>{t("settingsPages.aiAgents.yourAgents.astridRuns")}</strong>,
                selfRuns: <strong>{t("settingsPages.aiAgents.yourAgents.selfRuns")}</strong>,
              }}
            />
          </p>
          <AgentHubView
            source={source}
            openRequest={openRequest}
            onKeysChanged={() => setKeysVersion(v => v + 1)}
          />

          {/* Astrid — default agent for private lists */}
          <div className="rounded-lg border theme-border p-3 space-y-3">
            <div className="flex flex-wrap items-center gap-2 text-sm font-medium theme-text-primary">
              <Image src={BRAND.iconSmall} alt={appName} width={24} height={24} className="rounded-full" />
              <span>{appName}</span>
            </div>
            <p className="text-sm theme-text-muted">
              <RichMessage
                message={t('settingsPages.aiAgents.astrid.description')}
                values={{ mention: <strong>@astrid</strong> }}
              />
            </p>
            <AstridAgentSelector />
          </div>
        </SectionCard>

        <SectionCard
          section="access-astrid"
          title={t("settingsPages.agentsConnections.sections.canAccessApp.title", { appName })}
          description={t("settingsPages.agentsConnections.sections.canAccessApp.description")}
          action={addButton('inbound')}
        >
          <ConnectionsListView source={source} include={worksAsUser} />
          <SomethingElseConnections openRequest={somethingElseRequest} />
        </SectionCard>

        <SectionCard
          section="astrid-accesses"
          title={t("settingsPages.agentsConnections.sections.appCanAccess.title", { appName })}
          description={t("settingsPages.agentsConnections.sections.appCanAccess.description", { appName })}
          action={addButton('outbound')}
        >
          {CAPABILITIES.githubConnection && <GitHubConnectionCard />}
          <div className="space-y-2">
            <h3 className="text-xs font-medium uppercase tracking-wide theme-text-muted">
              {t("settingsPages.agentsConnections.providerKeys.title")}
            </h3>
            <ProviderKeys
              version={keysVersion}
              onManage={key => setOpenRequest({ key, at: Date.now() })}
            />
          </div>
          <SyncServicesCard />
          <ConnectionsListView source={source} include={isWebhook} hideWhenEmpty />
        </SectionCard>

        <AddConnectionDialog
          open={adding !== null}
          onOpenChange={open => {
            if (!open) setAdding(null)
          }}
          direction={adding?.direction ?? 'inbound'}
          initialEntryId={adding?.entryId}
          onChanged={() => source.reload()}
          onOpenGithub={openGithub}
          onOpenOAuthApp={() => setSomethingElseRequest(Date.now())}
        />

        {/* List Instructions Tip */}
        <Card className="theme-bg-secondary theme-border border-dashed">
          <CardContent className="p-4">
            <div className="flex items-start gap-3">
              <FileText className="w-5 h-5 text-brand mt-0.5 shrink-0" />
              <div>
                <h4 className="font-medium theme-text-primary text-sm">{t('settingsPages.aiAgents.tip.title')}</h4>
                <p className="text-sm theme-text-muted mt-1">
                  <RichMessage
                    message={t('settingsPages.aiAgents.tip.body')}
                    values={{ description: <strong>{t('listSettings.admin.descriptionWord')}</strong> }}
                  />
                </p>
                <p className="text-xs theme-text-muted mt-2">
                  {t('settingsPages.aiAgents.tip.where')}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
