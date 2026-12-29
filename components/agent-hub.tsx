"use client"

/**
 * The agents section's one list: every agent, with its mailbox, whether it is
 * Connected, and how (ADEV-413, ADEV-416).
 *
 * Each row carries the one question that decides everything else, who OWNS the
 * runtime (ADEV-1221), the same control iPhone draws:
 *
 *   I run it       → Connect shows that tool's steps from the connection catalog.
 *   Astrid runs it → the key for THAT provider, on the row.
 *   Off            → out of the assignee pickers; settings are kept.
 *
 * Opening a row (Manage) shows what is already set up: the key and the
 * connections that work as this agent.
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
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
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
  agentIdentity,
  agentRowStatus,
  agentRows,
  sectionForConnection,
  type AgentMode,
  type AgentRow,
} from '@/lib/connections/agent-row-connections'
import type { V1Connection } from '@/lib/api-contracts/v1-ios-shapes'
import { Bot, Check, ChevronDown, ChevronUp, Loader2 } from "lucide-react"
import { toast } from '@/hooks/use-toast'
import { apiPut } from '@/lib/api'

type Mode = AgentMode

/**
 * The agent rows (Claude, Codex, Muse, GitHub Copilot, Gemini), in order, with their mailboxes,
 * provider and key hints: astrid-core's `agentRows` (ADEV-441), so every app shows the same rows.
 */
type AgentRowConfig = AgentRow

/**
 * How many agent rows the hub renders.
 *
 * Exported so tests can count rows rather than hardcode a number: a literal
 * `toHaveLength(4)` went red the moment Muse was added, which is precisely the
 * "one agent, many places to remember" problem AWTD-937 set out to remove.
 */
export function agentHubRowCount(): number {
  return agentRows().length
}

/**
 * Every mailbox the hub writes a mode for. Exported so a test can hold this
 * table against the server's rules instead of trusting them to agree — they
 * did not (task 42349da6).
 */
export function agentHubModeMailboxes(): readonly string[] {
  return agentRows().map(row => row.modeMailbox)
}

/**
 * Which agent row a connection is filed on, or null when it is not an agent's
 * (ADEV-413: every connection is listed exactly once, so the page's other
 * sections show only what this returns null for).
 */
export function agentRowKeyForConnection(connection: V1Connection): string | null {
  const placement = sectionForConnection(connection)
  return placement.section === 'agent' ? placement.rowKey : null
}

/** The row whose agent runs on this provider's key, for "Used by" on a key. */
export function agentHubRowForService(service: string): { key: string; label: string; oauth: boolean } | null {
  const row = agentRows().find(candidate => candidate.service === service)
  return row ? { key: row.key, label: row.label, oauth: row.oauth === true } : null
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
export type Ownership = 'astrid' | 'self' | 'off'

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

/** iPhone's order. */
const OWNERSHIPS: readonly Ownership[] = ['self', 'astrid', 'off']

/** One short line for the selected choice; the control itself says the rest. */
const OWNERSHIP_LINE_KEY: Record<Ownership, string> = {
  astrid: 'settingsPages.aiAgents.hub.apiModeDescription',
  self: 'settingsPages.aiAgents.hub.pollingModeDescription',
  off: 'settingsPages.aiAgents.hub.offModeDescription',
}

interface ChoiceControlProps<T extends string> {
  label: string
  options: readonly T[]
  optionLabel: (option: T) => string
  value: T
  disabled?: boolean
  onSelect: (option: T) => void
  /** Clicked, selected already or not. Arrow keys only select, so moving through opens nothing. */
  onPick?: (option: T) => void
}

/** The choice on every row: I run it, Astrid runs it, Off. Astrid's own row offers the first two. */
export function OwnershipControl(props: Omit<ChoiceControlProps<Ownership>, 'optionLabel'>) {
  const { t } = useTranslations()
  return <ChoiceControl {...props} optionLabel={option => t(OWNERSHIP_LABEL_KEY[option])} />
}

/** One of a few, side by side. */
export function ChoiceControl<T extends string>({
  label,
  options,
  optionLabel,
  value,
  disabled,
  onSelect,
  onPick,
}: ChoiceControlProps<T>) {
  const buttons = useRef<Record<string, HTMLButtonElement | null>>({})
  // Roving tabindex: the group is one Tab stop, and the arrow keys move within it.
  const stop = options.includes(value) ? value : options[0]
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1
      : 0
    if (!step) return
    event.preventDefault()
    const next = options[(index + step + options.length) % options.length]
    buttons.current[next]?.focus()
    if (next !== value) onSelect(next)
  }
  return (
    <div role="radiogroup" aria-label={label} className="flex w-full gap-1 rounded-lg theme-bg-tertiary p-1 sm:w-fit">
      {options.map((option, index) => (
        <button
          key={option}
          ref={node => {
            buttons.current[option] = node
          }}
          type="button"
          role="radio"
          aria-checked={option === value}
          tabIndex={option === stop ? 0 : -1}
          disabled={disabled}
          onKeyDown={event => onKeyDown(event, index)}
          onClick={() => {
            // Re-selecting changes nothing: an agent on a webhook server stays on it.
            if (option !== value) onSelect(option)
            onPick?.(option)
          }}
          className={`min-h-9 flex-auto whitespace-nowrap rounded-md px-2 py-1 text-sm transition-colors sm:flex-none sm:px-3 ${
            option === value ? 'theme-bg-primary font-medium theme-text-primary shadow-sm' : 'theme-text-muted'
          }`}
        >
          {optionLabel(option)}
        </button>
      ))}
    </div>
  )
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
  /** A provider key was saved or removed on a row, for the page's own list of keys. */
  onKeysChanged?: () => void
}

export function AgentHubView({ source, openRequest, onKeysChanged }: AgentHubViewProps) {
  const { t } = useTranslations()
  const latestSave = useRef(0)
  const [modes, setModes] = useState<Record<string, string>>({})
  const [keys, setKeys] = useState<Record<string, KeyStatus>>({})
  const [lastWorkedAt, setLastWorkedAt] = useState<Record<string, string>>({})
  const [copilotConnected, setCopilotConnected] = useState(false)
  const [loading, setLoading] = useState(true)
  const [savingMode, setSavingMode] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<string | null>(null)
  const unconnectedTaskCounts = useUnconnectedAgentTaskCounts()
  const [connecting, setConnecting] = useState<string | null>(null)

  // Only the newest refresh counts: an older answer would bring a removed key back (ADEV-1226).
  const latestRefresh = useRef(0)
  const refreshCredentials = () => {
    const refresh = ++latestRefresh.current
    fetch('/api/v1/users/me/ai-credentials')
      .then(r => r.json())
      .then(data => {
        if (refresh === latestRefresh.current) setKeys(data.keys || {})
      })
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

  // The request comes from further down the page, so the row it opens is usually
  // off screen (ADEV-1220). Scroll once per request, after the row has opened:
  // another row closing above it moves it.
  const scrolledFor = useRef<number | null>(null)
  useEffect(() => {
    if (!openRequest || loading || expanded !== openRequest.key || scrolledFor.current === openRequest.at) return
    scrolledFor.current = openRequest.at
    document.querySelector(`[data-agent-row="${openRequest.key}"]`)?.scrollIntoView?.({ block: 'start' })
  }, [openRequest, expanded, loading])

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
  const lastSeenLabel = (lastSeen: string) =>
    t('settingsPages.agentsConnections.lastSeen', { date: new Date(lastSeen).toLocaleDateString() })

  const setMode = async (row: AgentRowConfig, mode: Mode) => {
    const previous = modes[row.modeMailbox]
    const request = ++latestSave.current
    setSavingMode(row.key)
    setModes(prev => ({ ...prev, [row.modeMailbox]: mode }))

    try {
      const response = await apiPut('/api/v1/users/me/agent-modes', {
        agent: row.modeMailbox,
        mode,
      })
      const data = await response.json()
      // A newer save has started since: this answer predates it, so it must not replace it.
      if (request === latestSave.current) setModes(data.modes || {})
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('settingsPages.aiAgents.hub.saveFailed'))
      setModes(prev => ({ ...prev, [row.modeMailbox]: previous }))
    } finally {
      if (request === latestSave.current) setSavingMode(null)
    }
  }

  if (loading) {
    return <div className="h-40 theme-bg-tertiary rounded-lg animate-pulse" />
  }

  const rows = agentRows()
  const connectingRow = connecting ? rows.find(row => row.key === connecting) : undefined

  return (
    <div className="space-y-3">
      {rows.map(row => {
        const mode = (modes[row.modeMailbox] as Mode) || 'polling'
        const ownership = ownershipOf(mode)
        const isExpanded = expanded === row.key
        const identity = agentIdentity(row, mode)
        const keyStatus = keys[row.service]
        const status = agentRowStatus({
          mode,
          credentialConfigured: row.oauth ? copilotConnected : keyStatus?.hasKey === true,
          attached: attachedTo(row.key),
          webhookActive,
          lastWorkedAt: row.mailboxes
            .map(mailbox => lastWorkedAt[`${mailbox}@${BRAND.agentEmailDomain}`] ?? null)
            .reduce<string | null>((latest, at) => (at && (!latest || at > latest) ? at : latest), null),
        })
        const isOff = mode === 'off'
        // A key Astrid still needs is asked for on the row, not behind Manage.
        const showDetails = isExpanded || (mode === 'api' && !status.connected)

        return (
          <div
            key={row.key}
            data-agent-row={row.key}
            className={`border theme-border rounded-lg overflow-hidden ${isOff ? 'opacity-60' : ''}`}
          >
            <div
              className="flex items-center justify-between gap-3 p-3 cursor-pointer"
              onClick={() => setExpanded(isExpanded ? null : row.key)}
            >
              <div className="min-w-0 flex-1">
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
                {status.lastSeen && (
                  <div className="text-xs theme-text-muted">{lastSeenLabel(status.lastSeen)}</div>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-2" onClick={e => e.stopPropagation()}>
                {savingMode === row.key && <Loader2 className="w-4 h-4 animate-spin theme-text-muted" />}
                {status.connected ? (
                  <Button variant="outline" size="sm" onClick={() => setExpanded(isExpanded ? null : row.key)}>
                    {t('settingsPages.agentsConnections.flows.manage')}
                  </Button>
                ) : ownership === 'self' ? (
                  <Button size="sm" data-testid="connect-agent-open" onClick={() => setConnecting(row.key)}>
                    {t('settingsPages.agentsConnections.flows.connect')}
                  </Button>
                ) : null}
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

            <div className="space-y-2 px-3 pb-3">
              <OwnershipControl
                label={row.label}
                options={isHarnessOnly(row) ? OWNERSHIPS.filter(option => option !== 'astrid') : OWNERSHIPS}
                value={ownership}
                disabled={savingMode === row.key}
                onSelect={choice => setMode(row, choice === 'astrid' ? 'api' : choice === 'off' ? 'off' : 'polling')}
                // Whose it is and how to connect it, straight away (ADEV-1381).
                onPick={choice => {
                  if (choice === 'self' && mode !== 'webhook') setConnecting(row.key)
                }}
              />
              <p className="text-xs theme-text-muted">
                {mode === 'webhook' ? (
                  t('settingsPages.agentsConnections.flows.webhookManage')
                ) : (
                  <RichMessage
                    message={t(OWNERSHIP_LINE_KEY[ownership])}
                    values={{ agent: row.label, ready: <strong>{t('listSettings.admin.readyStatus')}</strong> }}
                  />
                )}
              </p>
            </div>

            {showDetails && (
              <div className="border-t theme-border p-3 theme-bg-secondary space-y-3">
                {/* An agent already on a webhook runtime keeps its manager; new
                    webhook servers are made under "Something else". */}
                {mode === 'webhook' && (
                  <>
                    <AgentCredentialsCard preset="webhookServer" agent={row.pollMailbox} />
                    <WebhookSettingsManager />
                  </>
                )}

                {/* A saved key stays manageable whoever runs the agent (ADEV-1220). */}
                {(mode === 'api' || (!row.oauth && keyStatus?.hasKey)) && (
                  <div className="space-y-2">
                    {mode !== 'api' && (
                      <h4 className="text-xs font-medium theme-text-primary">
                        {t('settingsPages.agentsConnections.providerKeys.title')}
                      </h4>
                    )}
                    <ProviderKeyEditor
                      row={{ ...row, service: row.service }}
                      status={keyStatus}
                      copilotConnected={copilotConnected}
                      onChanged={() => {
                        refreshCredentials()
                        onKeysChanged?.()
                      }}
                    />
                  </div>
                )}

                {/* The connections that work as this agent: filed here, not in the
                    page's "can access" section, so each is listed once. */}
                <ConnectionsListView source={source} include={rowFilter(row.key)} hideWhenEmpty />

                {mode === 'polling' && (
                  <Button variant="outline" size="sm" onClick={() => setConnecting(row.key)}>
                    {t('settingsPages.agentsConnections.flows.showSteps')}
                  </Button>
                )}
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
          agent={{ mailbox: connectingRow.pollMailbox, label: connectingRow.label }}
          onChanged={() => source.reload()}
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
              {customStatus.lastSeen && <> · {lastSeenLabel(customStatus.lastSeen)}</>}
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
