"use client"

/**
 * The agents section's one list: every agent, with its mailbox, whether it is
 * Connected, and how (ADEV-413, ADEV-416).
 *
 * **Connect** on a row opens the Connect an agent flow
 * (components/Settings/ConnectionFlows.tsx), which asks the one question that
 * decides everything else — who OWNS the runtime:
 *
 *   Astrid runs it → the key for THAT provider, inline. Nothing else.
 *   I run it       → that tool's steps from the connection catalog.
 *
 * **Manage** (a connected row) shows what is already set up: the key, the
 * connections that work as this agent, and a way to change or turn it off. The
 * transport picker and the per-agent setup panels this replaces are gone.
 *
 * Ownership is presentation only: storage and dispatch keep the explicit
 * four-state mode (`api | polling | webhook | off`, lib/ai/agent-execution-mode.ts)
 * because pull and push fail differently. A webhook runtime is user-operated
 * but Astrid-initiated — Astrid pushes the work to it; it is no longer offered
 * as a choice here (it lives under "Something else"), but an agent already on it
 * keeps its manager.
 *
 * Codex and OpenAI are ONE row. They were always one agent with two identities
 * under it, split by runtime: server-run work executes as openai@ (it has the
 * executor and takes the OpenAI key), harness work queues as codex@ (it has
 * the harness identity). The row's mode picks which identity is live, and
 * lib/ai/assignable-agents.ts hides the other from every picker.
 *
 * Custom Agents are a peer row whose OAuth + SSE protocol is managed directly
 * instead of offering the provider execution modes.
 */

import { useTranslations } from '@/lib/i18n/client'
import { useUnconnectedAgentTaskCounts } from '@/hooks/use-unconnected-agent-task-counts'
import { RichMessage } from '@/components/shared/RichMessage'
import { BRAND } from '@/lib/brand/config'
import { LOCAL_HARNESS_AGENT_MAILBOXES } from '@/lib/brand/agent-emails'
import { CAPABILITIES } from '@/lib/brand/capabilities'
import { useEffect, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { WebhookSettingsManager } from '@/components/webhook-settings-manager'
import { CustomAgentManager } from '@/components/custom-agent-manager'
import { AgentCredentialsCard } from '@/components/agent-credentials-card'
import { ConnectAgentDialog } from '@/components/Settings/ConnectionFlows'
import { ProviderKeyEditor, type KeyStatus } from '@/components/Settings/ProviderKeyEditor'
import { ConnectionsListView, useConnectionsSource, type ConnectionsSource } from '@/components/connections-list'
import {
  CUSTOM_AGENTS_ROW_KEY,
  agentRowStatus,
  sectionForConnection,
  type AgentRowMailboxes,
} from '@/lib/connections/agent-row-connections'
import type { V1Connection } from '@/lib/api-contracts/v1-ios-shapes'
import { Bot, Check, ChevronDown, ChevronUp, Loader2 } from "lucide-react"
import Link from 'next/link'
import { toast } from '@/hooks/use-toast'
import { apiPut } from '@/lib/api'

type Mode = 'api' | 'polling' | 'webhook' | 'off'

interface AgentRowConfig {
  key: string
  label: string
  /** Mailbox whose stored mode this row controls (codex row → openai). */
  modeMailbox: string
  /** Provider whose credential backs "Astrid runs it". */
  service: string
  /** Identity the polling queue answers to. */
  pollMailbox: string
  /** Identity shown per mode — the codex row's is mode-dependent. */
  identityFor: (mode: Mode) => string
  keyPlaceholder?: string
  keyDocsUrl?: string
  /** Copilot authenticates with GitHub OAuth, not a pasted key. */
  oauth?: boolean
}

const ROWS: AgentRowConfig[] = [
  {
    key: 'claude',
    label: 'Claude',
    modeMailbox: 'claude',
    service: 'claude',
    pollMailbox: 'claude',
    identityFor: () => 'claude',
    keyPlaceholder: 'sk-ant-...',
    keyDocsUrl: 'https://docs.anthropic.com/claude/reference/getting-started',
  },
  {
    key: 'codex',
    label: 'Codex',
    modeMailbox: 'openai',
    service: 'openai',
    pollMailbox: 'codex',
    identityFor: mode => (mode === 'polling' ? 'codex' : 'openai'),
    keyPlaceholder: 'sk-...',
    keyDocsUrl: 'https://platform.openai.com/docs/api-reference',
  },
  {
    // Like Claude: the Muse Code CLI polls muse@, or Astrid runs it on a Meta
    // Model API key (AWTD-1053). One identity either way.
    key: 'muse',
    label: 'Muse',
    modeMailbox: 'muse',
    service: 'muse',
    pollMailbox: 'muse',
    identityFor: () => 'muse',
    keyDocsUrl: 'https://developer.meta.com/ai/',
  },
  {
    key: 'copilot',
    label: 'GitHub Copilot',
    modeMailbox: 'copilot',
    service: 'copilot',
    pollMailbox: 'copilot',
    identityFor: () => 'copilot',
    oauth: true,
  },
  {
    key: 'gemini',
    label: 'Gemini',
    modeMailbox: 'gemini',
    service: 'gemini',
    pollMailbox: 'gemini',
    identityFor: () => 'gemini',
    keyPlaceholder: 'AIza...',
    keyDocsUrl: 'https://aistudio.google.com/apikey',
  },
]

/**
 * How many agent rows the hub renders.
 *
 * Exported so tests can count rows rather than hardcode a number: a literal
 * `toHaveLength(4)` went red the moment Muse was added, which is precisely the
 * "one agent, many places to remember" problem AWTD-937 set out to remove.
 */
export const AGENT_HUB_ROW_COUNT = ROWS.length

/**
 * Every mailbox the hub writes a mode for. Exported so a test can hold this
 * table against the server's rules instead of trusting them to agree — they
 * did not (task 42349da6).
 */
export const AGENT_HUB_MODE_MAILBOXES: readonly string[] = ROWS.map(row => row.modeMailbox)

const MODES: Mode[] = ['api', 'polling', 'webhook', 'off']

/** Every mailbox a row can author as, across all its modes. */
const ROW_MAILBOXES: AgentRowMailboxes[] = ROWS.map(row => ({
  key: row.key,
  mailboxes: [...new Set([row.modeMailbox, row.pollMailbox, ...MODES.map(mode => row.identityFor(mode))])],
}))

/**
 * Which agent row a connection is filed on, or null when it is not an agent's
 * (ADEV-413: every connection is listed exactly once, so the page's other
 * sections show only what this returns null for).
 */
export function agentRowKeyForConnection(connection: V1Connection): string | null {
  const placement = sectionForConnection(connection, ROW_MAILBOXES)
  return placement.section === 'agent' ? placement.rowKey : null
}

/** The row whose agent runs on this provider's key, for "Used by" on a key. */
export function agentHubRowForService(service: string): { key: string; label: string } | null {
  const row = ROWS.find(candidate => candidate.service === service)
  return row ? { key: row.key, label: row.label } : null
}

/**
 * A row whose agent has no server-side executor, so Astrid cannot run it and
 * there is no webhook to push it to. Only "I run it" and "Off" are real.
 *
 * Read from the shared harness registry rather than the endpoint's `locked`
 * flag: it is the same source the server rejects writes from (AWTD-937), and
 * it is known before the first fetch resolves, so the row never renders a
 * button for a moment and then withdraws it.
 *
 * The Codex row is NOT locked — its modeMailbox is `openai`, which does have a
 * server executor. Locking is per mailbox, not per row label.
 */
function isHarnessOnly(row: AgentRowConfig): boolean {
  return LOCAL_HARNESS_AGENT_MAILBOXES.includes(row.modeMailbox)
}

/** Who operates the runtime. Derived from the stored mode, never stored itself. */
type Ownership = 'astrid' | 'self' | 'off'

// The first two labels are the keys the page intro names the flow's choices with,
// so the sentence and the choice read the same in every locale.
const OWNERSHIP_LABEL_KEY: Record<Ownership, string> = {
  astrid: 'settingsPages.aiAgents.yourAgents.astridRuns',
  self: 'settingsPages.aiAgents.yourAgents.selfRuns',
  off: 'settingsPages.aiAgents.hub.off',
}

function ownershipOf(mode: Mode): Ownership {
  if (mode === 'api') return 'astrid'
  if (mode === 'off') return 'off'
  return 'self'
}

/** The hub with its own connections fetch, for a caller that has no shared one. */
export function AgentHub() {
  const source = useConnectionsSource()
  return <AgentHubView source={source} />
}

interface AgentHubViewProps {
  /** The page-wide connections, so each is filed once across the page's sections. */
  source: ConnectionsSource
  /** Ask the hub to open one row (a row key); a new "at" re-opens the same row. */
  openRequest?: { key: string; at: number } | null
}

export function AgentHubView({ source, openRequest }: AgentHubViewProps) {
  const { t } = useTranslations()
  const [modes, setModes] = useState<Record<string, string>>({})
  const [keys, setKeys] = useState<Record<string, KeyStatus>>({})
  const [lastWorkedAt, setLastWorkedAt] = useState<Record<string, string>>({})
  const [copilotConnected, setCopilotConnected] = useState(false)
  const [loading, setLoading] = useState(true)
  const [savingMode, setSavingMode] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<string | null>(null)
  const unconnectedTaskCounts = useUnconnectedAgentTaskCounts()
  const [connecting, setConnecting] = useState<{ rowKey: string; stage: 'choose' | 'self' } | null>(null)

  const refreshCredentials = () => {
    fetch('/api/v1/users/me/ai-credentials')
      .then(r => r.json())
      .then(data => setKeys(data.keys || {}))
      .catch(() => {})
    fetch('/api/v1/integrations/copilot/status')
      .then(r => r.json())
      .then(data => setCopilotConnected(data.connected === true))
      .catch(() => {})
  }

  useEffect(() => {
    fetch('/api/v1/users/me/agent-modes')
      .then(r => r.json())
      .then(data => {
        setModes(data.modes || {})
        setLastWorkedAt(data.lastWorkedAt || {})
      })
      .catch(() => toast.error(t('settingsPages.aiAgents.hub.loadFailed')))
      .finally(() => setLoading(false))

    refreshCredentials()
  }, [])

  useEffect(() => {
    if (openRequest) setExpanded(openRequest.key)
  }, [openRequest])

  const allConnections = source.connections ?? []
  const attachedTo = (rowKey: string) =>
    allConnections.filter(connection => agentRowKeyForConnection(connection) === rowKey)
  const webhookActive = allConnections.some(
    connection => connection.kind === 'webhook' && connection.status === 'active'
  )
  const customStatus = agentRowStatus({
    mode: 'polling',
    credentialConfigured: false,
    attached: attachedTo(CUSTOM_AGENTS_ROW_KEY),
    webhookActive: false,
  })
  const rowFilter = (rowKey: string) => (connection: V1Connection) =>
    agentRowKeyForConnection(connection) === rowKey
  const lastSeenLabel = (lastSeen: string | null) =>
    lastSeen
      ? t('settingsPages.agentsConnections.lastSeen', { date: new Date(lastSeen).toLocaleDateString() })
      : t('settingsPages.agentsConnections.neverSeen')

  const setMode = async (row: AgentRowConfig, mode: Mode) => {
    const previous = modes[row.modeMailbox]
    setSavingMode(row.key)
    setModes(prev => ({ ...prev, [row.modeMailbox]: mode }))

    try {
      const response = await apiPut('/api/v1/users/me/agent-modes', {
        agent: row.modeMailbox,
        mode,
      })
      const data = await response.json()
      setModes(data.modes || {})
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('settingsPages.aiAgents.hub.saveFailed'))
      setModes(prev => ({ ...prev, [row.modeMailbox]: previous }))
    } finally {
      setSavingMode(null)
    }
  }

  if (loading) {
    return <div className="h-40 theme-bg-tertiary rounded-lg animate-pulse" />
  }

  const connectingRow = connecting ? ROWS.find(row => row.key === connecting.rowKey) : undefined

  return (
    <div className="space-y-3">
      {CAPABILITIES.integrationMcp && (
        <div className="flex justify-end">
          <Link href="/docs/loops" className="text-xs text-brand hover:underline">
            {t('settingsPages.aiAgents.hub.guideLink')}
          </Link>
        </div>
      )}

      {ROWS.map(row => {
        const mode = (modes[row.modeMailbox] as Mode) || 'polling'
        const ownership = ownershipOf(mode)
        const isExpanded = expanded === row.key
        const identity = row.identityFor(mode)
        const keyStatus = keys[row.service]
        const status = agentRowStatus({
          mode,
          credentialConfigured: row.oauth ? copilotConnected : keyStatus?.hasKey === true,
          attached: attachedTo(row.key),
          webhookActive,
          lastWorkedAt: ROW_MAILBOXES.find(candidate => candidate.key === row.key)?.mailboxes
            .map(mailbox => lastWorkedAt[`${mailbox}@${BRAND.agentEmailDomain}`] ?? null)
            .reduce<string | null>((latest, at) => (at && (!latest || at > latest) ? at : latest), null),
        })
        const isOff = mode === 'off'

        return (
          <div
            key={row.key}
            data-agent-row={row.key}
            className={`border theme-border rounded-lg overflow-hidden ${isOff ? 'opacity-60' : ''}`}
          >
            <div
              className="flex flex-wrap items-center justify-between gap-3 p-3 cursor-pointer"
              onClick={() => setExpanded(isExpanded ? null : row.key)}
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium theme-text-primary">{row.label}</span>
                  <Badge
                    data-agent-status={status.connected ? 'connected' : 'not-connected'}
                    variant={status.connected ? 'default' : 'outline'}
                    className={`text-xs ${status.connected ? 'bg-success text-success-foreground' : 'text-warning'}`}
                  >
                    {t(
                      status.connected
                        ? 'settingsPages.agentsConnections.connected'
                        : 'settingsPages.agentsConnections.notConnected'
                    )}
                  </Badge>
                </div>
                <div className="text-xs theme-text-muted truncate">
                  {identity}@{BRAND.agentEmailDomain}
                </div>
                {!status.connected && (unconnectedTaskCounts[`${identity}@${BRAND.agentEmailDomain}`] ?? 0) > 0 && (
                  <div className="text-xs text-warning" data-testid="agent-unconnected-tasks">
                    {t(
                      unconnectedTaskCounts[`${identity}@${BRAND.agentEmailDomain}`] === 1
                        ? 'settingsPages.aiAgents.hub.tasksWhileNotConnectedOne'
                        : 'settingsPages.aiAgents.hub.tasksWhileNotConnectedMany',
                      { count: String(unconnectedTaskCounts[`${identity}@${BRAND.agentEmailDomain}`]) }
                    )}
                  </div>
                )}
                <div className="text-xs theme-text-muted">
                  {t(OWNERSHIP_LABEL_KEY[ownership])}
                  {' · '}
                  {lastSeenLabel(status.lastSeen)}
                </div>
              </div>

              <div className="flex items-center gap-2" onClick={e => e.stopPropagation()}>
                {savingMode === row.key && <Loader2 className="w-4 h-4 animate-spin theme-text-muted" />}
                {status.connected ? (
                  <Button variant="outline" size="sm" onClick={() => setExpanded(isExpanded ? null : row.key)}>
                    {t('settingsPages.agentsConnections.flows.manage')}
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    data-testid="connect-agent-open"
                    onClick={() => setConnecting({ rowKey: row.key, stage: 'choose' })}
                  >
                    {t('settingsPages.agentsConnections.flows.connect')}
                  </Button>
                )}
                <button
                  type="button"
                  className="theme-text-muted"
                  aria-label={t('settingsPages.agentsConnections.flows.manage')}
                  onClick={() => setExpanded(isExpanded ? null : row.key)}
                >
                  {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {isExpanded && (
              <div className="border-t theme-border p-3 theme-bg-secondary space-y-3">
                {mode === 'api' && (
                  <>
                    <p className="text-xs theme-text-muted">
                      {t('settingsPages.aiAgents.hub.apiModeDescription')}
                    </p>
                    <ProviderKeyEditor
                      row={{ ...row, service: row.service }}
                      status={keyStatus}
                      copilotConnected={copilotConnected}
                      onChanged={refreshCredentials}
                    />
                  </>
                )}

                {mode === 'polling' && (
                  <p className="text-xs theme-text-muted">
                    <RichMessage
                      message={t('settingsPages.aiAgents.hub.pollingModeDescription')}
                      values={{ agent: row.label, ready: <strong>{t('listSettings.admin.readyStatus')}</strong> }}
                    />
                  </p>
                )}

                {mode === 'off' && (
                  <p className="text-xs theme-text-muted">
                    {t('settingsPages.aiAgents.hub.offModeDescription')}
                  </p>
                )}

                {/* An agent already on a webhook runtime keeps its manager; new
                    webhook servers are made under "Something else". */}
                {mode === 'webhook' && (
                  <>
                    <p className="text-xs theme-text-muted">
                      {t('settingsPages.agentsConnections.flows.webhookManage')}
                    </p>
                    <AgentCredentialsCard preset="webhookServer" agent={row.pollMailbox} />
                    <WebhookSettingsManager />
                  </>
                )}

                {/* The connections that work as this agent: filed here, not in the
                    page's "can access" section, so each is listed once. */}
                <ConnectionsListView source={source} include={rowFilter(row.key)} hideWhenEmpty />

                <div className="flex flex-wrap gap-2">
                  {mode === 'polling' && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setConnecting({ rowKey: row.key, stage: 'self' })}
                    >
                      {t('settingsPages.agentsConnections.flows.showSteps')}
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setConnecting({ rowKey: row.key, stage: 'choose' })}
                  >
                    {t('settingsPages.agentsConnections.flows.change')}
                  </Button>
                  {!isOff && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={savingMode === row.key}
                      onClick={() => setMode(row, 'off')}
                    >
                      {t('settingsPages.agentsConnections.flows.turnOff')}
                    </Button>
                  )}
                </div>
              </div>
            )}
          </div>
        )
      })}

      {connectingRow && (
        <ConnectAgentDialog
          open
          onOpenChange={open => {
            if (!open) setConnecting(null)
          }}
          agent={{
            mailbox: connectingRow.pollMailbox,
            service: connectingRow.service,
            label: connectingRow.label,
            keyPlaceholder: connectingRow.keyPlaceholder,
            keyDocsUrl: connectingRow.keyDocsUrl,
            oauth: connectingRow.oauth,
          }}
          harnessOnly={isHarnessOnly(connectingRow)}
          initialStage={connecting?.stage}
          keyStatus={keys[connectingRow.service]}
          copilotConnected={copilotConnected}
          onChoose={ownership => {
            const current = ownershipOf((modes[connectingRow.modeMailbox] as Mode) || 'polling')
            if (ownership === 'astrid') setMode(connectingRow, 'api')
            // Entering "I run it" defaults to polling; an agent already on a
            // webhook runtime keeps it.
            else if (current !== 'self') setMode(connectingRow, 'polling')
          }}
          onKeyChanged={() => {
            refreshCredentials()
            source.reload()
          }}
        />
      )}

      {/* Custom Agents — a peer option whose runtime uses the external-agent protocol */}
      <div className="border theme-border rounded-lg overflow-hidden">
        <div
          className="flex flex-wrap items-center justify-between gap-3 p-3 cursor-pointer"
          onClick={() => setExpanded(expanded === 'custom-agents' ? null : 'custom-agents')}
        >
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Bot className="w-4 h-4 text-category-orange" />
              <span className="text-sm font-medium theme-text-primary">{t('settingsPages.aiAgents.hub.customAgents')}</span>
              <Badge
                data-agent-status={customStatus.connected ? 'connected' : 'not-connected'}
                variant={customStatus.connected ? 'default' : 'outline'}
                className={`text-xs ${customStatus.connected ? 'bg-success text-success-foreground' : 'text-warning'}`}
              >
                {t(
                  customStatus.connected
                    ? 'settingsPages.agentsConnections.connected'
                    : 'settingsPages.agentsConnections.notConnected'
                )}
              </Badge>
            </div>
            <div className="text-xs theme-text-muted">
              {t('settingsPages.aiAgents.hub.customAgentsDescription')}
              {' · '}
              {lastSeenLabel(customStatus.lastSeen)}
            </div>
          </div>
          <div className="flex items-center gap-2">
            {expanded === 'custom-agents' && <Check className="w-4 h-4 text-category-orange" />}
            <button type="button" className="theme-text-muted">
              {expanded === 'custom-agents' ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
          </div>
        </div>
        {expanded === 'custom-agents' && (
          <div className="border-t theme-border p-3 theme-bg-secondary">
            <CustomAgentManager />
          </div>
        )}
      </div>
    </div>
  )
}
