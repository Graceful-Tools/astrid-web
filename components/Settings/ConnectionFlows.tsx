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
import { ProviderKeyEditor, type KeyStatus, type ProviderKeyTarget } from '@/components/Settings/ProviderKeyEditor'
import { BRAND } from '@/lib/brand/config'
import { apiGet } from '@/lib/api'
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

/** Provider key entry for the Add flow: reads what is stored, then the shared key editor. */
function ProviderKeyFlow({ entry, onChanged }: { entry: ConnectionEntry; onChanged: () => void }) {
  const [status, setStatus] = useState<KeyStatus | undefined>()
  const service = entry.service ?? entry.id
  const refresh = () =>
    apiGet('/api/v1/users/me/ai-credentials')
      .then(response => response.json())
      .then(data => setStatus(data.keys?.[service]))
      .catch(() => {})
  useEffect(() => {
    refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [service])
  const target: ProviderKeyTarget = {
    service,
    label: entry.name,
    keyPlaceholder: entry.keyPlaceholder,
    keyDocsUrl: entry.keyDocsUrl,
  }
  return (
    <ProviderKeyEditor
      row={target}
      status={status}
      copilotConnected={false}
      onChanged={() => {
        refresh()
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
  onChanged,
  onOpenGithub,
}: {
  entry: ConnectionEntry
  /** The agent the connection works as, or null when it works as the user. */
  mailbox: string | null
  onChanged: () => void
  onOpenGithub?: () => void
}) {
  const { t } = useTranslations()
  const origin = useOrigin()
  const snippet = entry.snippet({ origin, mailbox: mailbox ?? undefined })
  const [showCommands, setShowCommands] = useState(false)

  if (entry.method === 'provider-key') {
    return (
      <div className="space-y-3" data-connection-flow={entry.id}>
        <StepList entry={entry} />
        <ProviderKeyFlow entry={entry} onChanged={onChanged} />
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
          {t(`${T}.worksAs.agent`, { address: agentAddress(mailbox) })}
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
}: {
  icon: ReactNode
  title: string
  description?: string
  onClick: () => void
  testId?: string
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      className="flex w-full items-center gap-3 rounded-lg border theme-border p-3 text-left transition-colors hover:border-brand/50"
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

export interface ConnectAgentTarget extends ProviderKeyTarget {
  /** The mailbox the agent's queue answers to. */
  mailbox: string
}

type ConnectStage = 'choose' | 'self' | 'astrid'

/**
 * Connect an agent: "I run it" or "Astrid runs it". The choice is stored through
 * `onChoose` (the row's stored mode); the dialog then shows what that choice needs.
 */
export function ConnectAgentDialog({
  open,
  onOpenChange,
  agent,
  harnessOnly,
  initialStage = 'choose',
  keyStatus,
  copilotConnected,
  onChoose,
  onKeyChanged,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  agent: ConnectAgentTarget
  /** No server-side executor: "Astrid runs it" does not apply. */
  harnessOnly: boolean
  initialStage?: ConnectStage
  keyStatus: KeyStatus | undefined
  copilotConnected: boolean
  onChoose: (ownership: 'self' | 'astrid') => void
  onKeyChanged: () => void
}) {
  const { t } = useTranslations()
  const [stage, setStage] = useState<ConnectStage>(initialStage)
  useEffect(() => {
    if (open) setStage(initialStage)
  }, [open, initialStage])

  const entry = connectionForAgent(agent.mailbox)
  const appName = BRAND.appName
  const keyStored = agent.oauth ? copilotConnected : keyStatus?.hasKey === true

  const choose = (ownership: 'self' | 'astrid') => {
    onChoose(ownership)
    setStage(ownership)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl" data-testid="connect-agent-dialog">
        <DialogHeader>
          <DialogTitle>{t(`${T}.connectAgent.title`, { agent: agent.label })}</DialogTitle>
          <DialogDescription>
            {t(`${T}.connectAgent.description`, { agent: agent.label, address: agentAddress(agent.mailbox) })}
          </DialogDescription>
        </DialogHeader>

        {stage === 'choose' && (
          <div className="space-y-2">
            <FlowChoice
              testId="connect-agent-self"
              icon={<Terminal className="h-5 w-5" />}
              title={t('settingsPages.aiAgents.yourAgents.selfRuns')}
              description={t(`${T}.connectAgent.selfDescription`, { agent: agent.label, appName })}
              onClick={() => choose('self')}
            />
            {!harnessOnly && (
              <FlowChoice
                testId="connect-agent-astrid"
                icon={<Cloud className="h-5 w-5" />}
                title={t('settingsPages.aiAgents.yourAgents.astridRuns')}
                description={t(`${T}.connectAgent.astridDescription`, { appName })}
                onClick={() => choose('astrid')}
              />
            )}
          </div>
        )}

        {stage === 'self' && (
          <div className="space-y-3">
            <BackButton onClick={() => setStage('choose')} />
            {entry ? (
              <ConnectionSteps entry={entry} mailbox={agent.mailbox} onChanged={onKeyChanged} />
            ) : (
              <p className="text-sm theme-text-muted">{t(`${T}.connectAgent.noSteps`, { agent: agent.label })}</p>
            )}
            <div className="flex justify-end">
              <Button size="sm" onClick={() => onOpenChange(false)}>
                {t(`${T}.done`)}
              </Button>
            </div>
          </div>
        )}

        {stage === 'astrid' && (
          <div className="space-y-3">
            <BackButton onClick={() => setStage('choose')} />
            <p className="text-sm theme-text-muted" data-testid="connect-agent-key-note">
              {t(keyStored ? `${T}.connectAgent.keyInUse` : `${T}.connectAgent.keyNeeded`, {
                agent: agent.label,
                appName,
              })}
            </p>
            <ProviderKeyEditor
              row={agent}
              status={keyStatus}
              copilotConnected={copilotConnected}
              onChanged={onKeyChanged}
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
