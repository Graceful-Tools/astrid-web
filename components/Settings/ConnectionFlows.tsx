"use client"

/**
 * The two flows the Agents & Connections page opens (ADEV-416, spec §2–§4),
 * both rendered from the connection catalog (lib/connections/catalog.ts):
 *
 *   Connect an agent  (from an agent row): one question, "I run it" or "Astrid
 *                     runs it", then that tool's steps or the provider key.
 *   Add               (from "Can access Astrid" and "Astrid can access"): a flat,
 *                     searchable list of names plus "Something else"; inbound
 *                     tools then ask "works as me or as an agent".
 *
 * A tool needs no code here: adding a catalog entry adds it to the picker, to
 * its steps, and to its direct link (`connectionDirectLink`).
 */

import Link from 'next/link'
import { CAPABILITIES } from '@/lib/brand/capabilities'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { ArrowLeft, Cloud, Search, Terminal, User, Bot, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { AgentLoopRecipes, CopyBlock } from '@/components/agent-runtime-settings'
import { AgentCredentialsCard } from '@/components/agent-credentials-card'
import { CustomAgentManager } from '@/components/custom-agent-manager'
import { WebhookSettingsManager } from '@/components/webhook-settings-manager'
import { ProviderKeyEditor, type ProviderKeyTarget } from '@/components/Settings/ProviderKeyEditor'
import { useAsyncData } from '@/hooks/useAsyncData'
import { useProviderStatus, type ProviderStatusSource } from '@/hooks/use-provider-status'
import { BRAND } from '@/lib/brand/config'
import { apiGet, apiPost } from '@/lib/api'
import { isAgentKind } from '@/lib/custom-agents/agent-kinds'
import { toast } from '@/hooks/use-toast'
import { useTranslations } from '@/lib/i18n/client'
import {
  connectionEntry,
  connectionForAgent,
  searchConnectionCatalog,
  type ConnectionDirection,
  type ConnectionEntry,
} from '@/lib/connections/catalog'

const T = 'settingsPages.agentsConnections.flows'

function useOrigin(): string {
  const [origin, setOrigin] = useState(`https://${BRAND.domain}`)
  useEffect(() => {
    if (typeof window !== 'undefined') setOrigin(window.location.origin)
  }, [])
  return origin
}

const agentAddress = (mailbox: string) => `${mailbox}@${BRAND.agentEmailDomain}`

/** The agents an entry can work as. `custom` is a placeholder for "an agent you build", not a mailbox. */
function entryAgents(entry: ConnectionEntry): string[] {
  return entry.worksAs.agents.filter(mailbox => mailbox !== 'custom')
}

/** The mailbox an access key is minted for: the one chosen, else the entry's first agent. */
function mintMailbox(entry: ConnectionEntry, chosen: string | null): string {
  return chosen ?? entryAgents(entry)[0] ?? 'claude'
}

/** One step per line, numbered; the last is marked as the test. */
function StepList({ entry }: { entry: ConnectionEntry }) {
  const { t } = useTranslations()
  return (
    <ol className="space-y-2" data-testid="connection-steps">
      {entry.steps.map((step, index) => (
        <li key={index} className="flex gap-2 text-sm theme-text-primary">
          <span className="shrink-0 font-semibold">{index + 1}.</span>
          <span>
            {step.kind === 'test' && (
              <span className="mr-1 rounded bg-theme-tertiary px-1.5 py-0.5 text-xs font-medium theme-text-muted">
                {t(`${T}.test`)}
              </span>
            )}
            {step.text}
          </span>
        </li>
      ))}
    </ol>
  )
}

/** Provider key entry for the Add flow: what is stored, in the shared key editor. */
function ProviderKeyFlow({
  entry,
  onChanged,
  providerStatus,
}: {
  entry: ConnectionEntry
  onChanged: () => void
  providerStatus?: ProviderStatusSource
}) {
  const providers = useProviderStatus(providerStatus)
  const service = entry.service ?? entry.id
  const target: ProviderKeyTarget = {
    service,
    label: entry.name,
    keyPlaceholder: entry.keyPlaceholder,
    keyDocsUrl: entry.keyDocsUrl,
  }
  return (
    <ProviderKeyEditor
      row={target}
      status={providers.keys?.[service]}
      copilotConnected={false}
      onChanged={() => {
        providers.reload()
        onChanged()
      }}
      onRemoved={() => {
        providers.keyRemoved(service)
        onChanged()
      }}
    />
  )
}

/**
 * Everything one entry asks of the user, by how it connects. Sign in: the snippet
 * to paste. Access key: one click makes the key, shown once, with the snippet.
 */
export function ConnectionSteps({
  entry,
  mailbox,
  worksAs,
  onChanged,
  onOpenGithub,
  providerStatus,
}: {
  entry: ConnectionEntry
  /** The agent the connection works as, or null when it works as the user. */
  mailbox: string | null
  /** The user's own agent, when that is who the connection works as (ADEV-1381). */
  worksAs?: string | null
  onChanged: () => void
  onOpenGithub?: () => void
  /** The page's provider status, so a key shows the same here as on the page. */
  providerStatus?: ProviderStatusSource
}) {
  const { t } = useTranslations()
  const origin = useOrigin()
  const snippet = entry.snippet({ origin, mailbox: mailbox ?? undefined })
  const [showCommands, setShowCommands] = useState(false)

  if (entry.method === 'provider-key') {
    return (
      <div className="space-y-3" data-connection-flow={entry.id}>
        <StepList entry={entry} />
        <ProviderKeyFlow entry={entry} onChanged={onChanged} providerStatus={providerStatus} />
      </div>
    )
  }

  if (entry.method === 'authorize') {
    return (
      <div className="space-y-3" data-connection-flow={entry.id}>
        <StepList entry={entry} />
        {onOpenGithub && (
          <Button size="sm" onClick={onOpenGithub}>
            {t(`${T}.openGithub`)}
          </Button>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-3" data-connection-flow={entry.id}>
      {mailbox && (
        <p className="text-xs font-medium theme-text-muted" data-testid="connection-works-as">
          {t(`${T}.worksAs.agent`, { address: worksAs || agentAddress(mailbox) })}
        </p>
      )}
      <StepList entry={entry} />
      {entry.method === 'access-key' && entry.credential && entry.id !== 'custom-agent' && (
        <AgentCredentialsCard
          preset={entry.credential.preset}
          agent={mintMailbox(entry, mailbox)}
          onCreated={onChanged}
        />
      )}
      {entry.id === 'custom-agent' && <CustomAgentManager />}
      {entry.id === 'webhook-server' && <WebhookSettingsManager />}
      {entry.id !== 'custom-agent' && (
        <CopyBlock label={t(`${T}.snippet`)} code={snippet} testId={`connection-snippet-${entry.id}`} />
      )}
      {entry.method === 'sign-in' && entry.loopTab && (
        <div className="space-y-2">
          <button
            type="button"
            className="text-xs text-brand hover:underline"
            aria-expanded={showCommands}
            onClick={() => setShowCommands(open => !open)}
          >
            {t(`${T}.showCommands`)}
          </button>
          {showCommands && <AgentLoopRecipes mailbox={mailbox ?? entryAgents(entry)[0]} origin={origin} />}
        </div>
      )}
    </div>
  )
}

function FlowChoice({
  icon,
  title,
  description,
  onClick,
  testId,
  disabled,
}: {
  icon: ReactNode
  title: string
  description?: string
  onClick: () => void
  testId?: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      disabled={disabled}
      className="flex w-full items-center gap-3 rounded-lg border theme-border p-3 text-left transition-colors hover:border-brand/50 disabled:opacity-disabled"
    >
      <span className="shrink-0 theme-text-muted">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium theme-text-primary">{title}</span>
        {description && <span className="block text-xs theme-text-muted">{description}</span>}
      </span>
      <ChevronRight className="h-4 w-4 shrink-0 theme-text-muted" />
    </button>
  )
}

function BackButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslations()
  return (
    <Button variant="ghost" size="sm" className="-ml-2 w-fit" onClick={onClick}>
      <ArrowLeft className="mr-1 h-4 w-4" />
      {t(`${T}.back`)}
    </Button>
  )
}

export interface ConnectAgentTarget {
  /** The mailbox the agent's queue answers to. */
  mailbox: string
  label: string
}

/** Whose agent the steps are for. `asking` until the user picks; `mine` holds their own agent's name. */
type Whose = { is: 'loading' } | { is: 'asking' } | { is: 'shared' } | { is: 'mine'; name: string; isNew: boolean }

/**
 * "Just mine", or the agent everyone shares (ADEV-1381). Asked once per tool: a tool that asks for
 * `claude` gets its owner's own Claude's work first, so one set of steps serves both, and a person
 * with their own agent goes straight to them. When the answer cannot be read, the steps show as before.
 */
function useWhose(mailbox: string) {
  const { t } = useTranslations()
  const kind = CAPABILITIES.integrationCustomAgents && isAgentKind(mailbox) ? mailbox : null
  const [creating, setCreating] = useState(false)
  // What the user picks replaces what was read, so both are this one answer.
  const { data, isError, setData: setWhose } = useAsyncData<Whose>(
    async signal => {
      const response = await apiGet('/api/v1/custom-agents/agents', { signal })
      const { agents } = (await response.json()) as { agents: Array<{ name: string; kind: string }> }
      const own = agents.find(agent => agent.kind === kind)
      return own ? { is: 'mine', name: own.name, isNew: false } : { is: 'asking' }
    },
    { queryKey: kind ?? '', skip: !kind }
  )
  const whose: Whose = data ?? { is: !kind || isError ? 'shared' : 'loading' }

  const chooseMine = async () => {
    setCreating(true)
    try {
      const response = await apiPost('/api/v1/custom-agents/register', { kind })
      const { agent } = (await response.json()) as { agent: { name: string } }
      setWhose({ is: 'mine', name: agent.name, isNew: true })
    } catch {
      toast.error(t('settingsPages.aiAgents.hub.saveFailed'))
    } finally {
      setCreating(false)
    }
  }

  return { whose, creating, chooseMine, chooseShared: () => setWhose({ is: 'shared' }) }
}

/** The setup steps for an agent the user runs. Who runs it is chosen on the row (ADEV-1221). */
export function ConnectAgentDialog({
  open,
  onOpenChange,
  agent,
  onChanged,
  providerStatus,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  agent: ConnectAgentTarget
  onChanged: () => void
  providerStatus?: ProviderStatusSource
}) {
  const { t } = useTranslations()
  const entry = connectionForAgent(agent.mailbox)
  const { whose, creating, chooseMine, chooseShared } = useWhose(agent.mailbox)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[85vh] overflow-y-auto sm:max-w-2xl"
        data-testid="connect-agent-dialog"
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle>{t(`${T}.connectAgent.title`, { agent: agent.label })}</DialogTitle>
        </DialogHeader>
        {whose.is === 'loading' ? (
          <div className="h-32 rounded-lg theme-bg-tertiary animate-pulse" />
        ) : whose.is === 'asking' ? (
          <div className="space-y-2">
            <FlowChoice
              testId="connect-just-mine"
              icon={<User className="h-5 w-5" />}
              title={t('personalAgents.setup.mine')}
              description={t('personalAgents.setup.mine_hint')}
              disabled={creating}
              onClick={chooseMine}
            />
            <FlowChoice
              testId="connect-shared"
              icon={<Bot className="h-5 w-5" />}
              title={t('personalAgents.setup.shared', { agent: agent.label })}
              description={t('personalAgents.setup.shared_hint', { agent: agent.label, address: agentAddress(agent.mailbox) })}
              disabled={creating}
              onClick={chooseShared}
            />
          </div>
        ) : entry ? (
          <>
            <ConnectionSteps
              entry={entry}
              mailbox={agent.mailbox}
              worksAs={whose.is === 'mine' ? whose.name : null}
              onChanged={onChanged}
              providerStatus={providerStatus}
            />
            {whose.is === 'mine' && whose.isNew && (
              <p className="text-xs theme-text-muted">{t('personalAgents.setup.add_to_list')}</p>
            )}
          </>
        ) : (
          <p className="text-sm theme-text-muted">{t(`${T}.connectAgent.noSteps`, { agent: agent.label })}</p>
        )}
        <div className="flex items-center justify-between gap-3">
          {CAPABILITIES.integrationMcp ? (
            <Link href="/docs/loops" className="text-xs text-brand hover:underline">
              {t('settingsPages.aiAgents.hub.guideLink')}
            </Link>
          ) : (
            <span />
          )}
          <Button size="sm" onClick={() => onOpenChange(false)}>
            {t(`${T}.done`)}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

type AddStage =
  | { name: 'pick' }
  | { name: 'something-else' }
  | { name: 'works-as'; entryId: string }
  | { name: 'steps'; entryId: string; mailbox: string | null }

/**
 * Add a connection. The list is the catalog for this direction; the next step
 * depends on the entry alone (never on a method the user must choose).
 */
export function AddConnectionDialog({
  open,
  onOpenChange,
  direction,
  initialEntryId,
  onChanged,
  onOpenGithub,
  onOpenOAuthApp,
  providerStatus,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  direction: ConnectionDirection
  /** Open on this tool's steps (a direct link). */
  initialEntryId?: string | null
  /** A connection was made or changed: refresh the page's lists. */
  onChanged: () => void
  onOpenGithub?: () => void
  /** "Something else" → the hand-made OAuth app form. */
  onOpenOAuthApp?: () => void
  providerStatus?: ProviderStatusSource
}) {
  const { t } = useTranslations()
  const [query, setQuery] = useState('')
  const [stage, setStage] = useState<AddStage>({ name: 'pick' })

  const stageFor = (entry: ConnectionEntry): AddStage => {
    const agents = entryAgents(entry)
    // Works as me or as an agent: asked only when the tool can be either, or
    // can be one of several agents. A single fixed identity needs no question.
    if (entry.direction === 'inbound' && (entry.worksAs.user ? agents.length > 0 : agents.length > 1)) {
      return { name: 'works-as', entryId: entry.id }
    }
    return { name: 'steps', entryId: entry.id, mailbox: entry.worksAs.user ? null : (agents[0] ?? null) }
  }

  useEffect(() => {
    if (!open) return
    setQuery('')
    const initial = initialEntryId ? connectionEntry(initialEntryId) : undefined
    setStage(initial ? stageFor(initial) : { name: 'pick' })
     
  }, [open, initialEntryId])

  const listed = useMemo(() => searchConnectionCatalog(direction, query), [direction, query])
  const elsewhere = useMemo(
    () => (direction === 'inbound' ? searchConnectionCatalog(direction, query, { somethingElse: true }) : []),
    [direction, query]
  )
  const appName = BRAND.appName
  const current = stage.name === 'pick' || stage.name === 'something-else' ? undefined : connectionEntry(stage.entryId)

  const toPick = () => setStage({ name: 'pick' })

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl" data-testid="add-connection-dialog">
        <DialogHeader>
          <DialogTitle>
            {current
              ? t(`${T}.add.connect`, { name: current.name })
              : t(direction === 'inbound' ? `${T}.add.titleInbound` : `${T}.add.titleOutbound`, { appName })}
          </DialogTitle>
          <DialogDescription>
            {current
              ? current.description
              : t(direction === 'inbound' ? `${T}.add.descriptionInbound` : `${T}.add.descriptionOutbound`, { appName })}
          </DialogDescription>
        </DialogHeader>

        {stage.name === 'pick' && (
          <div className="space-y-3">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 theme-text-muted" />
              <Input
                value={query}
                onChange={event => setQuery(event.target.value)}
                placeholder={t(`${T}.add.searchPlaceholder`)}
                aria-label={t(`${T}.add.searchPlaceholder`)}
                className="pl-9 theme-bg-tertiary theme-border theme-text-primary"
              />
            </div>
            <div className="space-y-2" data-testid="connection-picker">
              {listed.map(entry => (
                <FlowChoice
                  key={entry.id}
                  testId={`connection-picker-${entry.id}`}
                  icon={entry.worksAs.agents.length > 0 ? <Bot className="h-5 w-5" /> : <User className="h-5 w-5" />}
                  title={entry.name}
                  description={entry.description}
                  onClick={() => setStage(stageFor(entry))}
                />
              ))}
              {listed.length === 0 && elsewhere.length === 0 && (
                <p className="text-sm theme-text-muted">{t(`${T}.add.empty`)}</p>
              )}
              {direction === 'inbound' && (
                <FlowChoice
                  testId="connection-picker-something-else"
                  icon={<ChevronRight className="h-5 w-5 opacity-0" />}
                  title={t('settingsPages.agentsConnections.somethingElse.title')}
                  description={t('settingsPages.agentsConnections.somethingElse.description')}
                  onClick={() => setStage({ name: 'something-else' })}
                />
              )}
            </div>
          </div>
        )}

        {stage.name === 'something-else' && (
          <div className="space-y-2">
            <BackButton onClick={toPick} />
            {elsewhere.map(entry => (
              <FlowChoice
                key={entry.id}
                testId={`connection-picker-${entry.id}`}
                icon={<Terminal className="h-5 w-5" />}
                title={entry.name}
                description={entry.description}
                onClick={() => setStage(stageFor(entry))}
              />
            ))}
            {onOpenOAuthApp && (
              <FlowChoice
                testId="connection-picker-oauth-app"
                icon={<Terminal className="h-5 w-5" />}
                title={t(`${T}.add.oauthApp.title`)}
                description={t(`${T}.add.oauthApp.description`)}
                onClick={() => {
                  onOpenChange(false)
                  onOpenOAuthApp()
                }}
              />
            )}
          </div>
        )}

        {stage.name === 'works-as' && current && (
          <div className="space-y-2">
            <BackButton onClick={toPick} />
            <p className="text-sm font-medium theme-text-primary">{t(`${T}.worksAs.title`, { name: current.name })}</p>
            {current.worksAs.user && (
              <FlowChoice
                testId="works-as-me"
                icon={<User className="h-5 w-5" />}
                title={t(`${T}.worksAs.me`)}
                description={t(`${T}.worksAs.meDescription`)}
                onClick={() => setStage({ name: 'steps', entryId: current.id, mailbox: null })}
              />
            )}
            {entryAgents(current).map(mailbox => (
              <FlowChoice
                key={mailbox}
                testId={`works-as-agent-${mailbox}`}
                icon={<Bot className="h-5 w-5" />}
                title={t(`${T}.worksAs.agent`, { address: agentAddress(mailbox) })}
                description={t(`${T}.worksAs.agentDescription`)}
                onClick={() => setStage({ name: 'steps', entryId: current.id, mailbox })}
              />
            ))}
          </div>
        )}

        {stage.name === 'steps' && current && (
          <div className="space-y-3">
            <BackButton onClick={toPick} />
            <ConnectionSteps
              entry={current}
              mailbox={stage.mailbox}
              onChanged={onChanged}
              providerStatus={providerStatus}
              onOpenGithub={
                onOpenGithub
                  ? () => {
                      onOpenChange(false)
                      onOpenGithub()
                    }
                  : undefined
              }
            />
            <div className="flex justify-end">
              <Button size="sm" onClick={() => onOpenChange(false)}>
                {t(`${T}.done`)}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
