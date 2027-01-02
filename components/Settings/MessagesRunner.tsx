"use client"

/**
 * Who answers Messages, on Astrid's own row (ADEV-1284): the agent rows' choice
 * without Off. "Astrid runs it" keeps the model picker passed as children.
 * "I run it" replaces it with the setup steps for the person's own computer.
 *
 * The server offers the choice by sending `modes.astrid`. Without it this draws
 * the children alone, exactly as before.
 */

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import { AgentCredentialsCard } from '@/components/agent-credentials-card'
import { CopyBlock } from '@/components/agent-runtime-settings'
import { ChoiceControl, OwnershipControl, type Ownership } from '@/components/agent-hub'
import { Button } from '@/components/ui/button'
import { toast } from '@/hooks/use-toast'
import { apiGet, apiPut } from '@/lib/api'
import { AGENT_MAILBOXES } from '@/lib/brand/agent-emails'
import { BRAND } from '@/lib/brand/config'
import { useTranslations } from '@/lib/i18n/client'
import { CHAT_HARNESSES, DEFAULT_CHAT_HARNESS, isChatHarness, type ChatHarnessName } from '@/packages/astrid-sdk/src/chat-harness'
import type { ChatComputerStatus } from '@/types/chat'

// 1.7 can keep a Claude sign-in that lasts a year; a plain @1 could run an older copy already on the computer.
const CHAT_COMMAND = 'npx --yes --package=@gracefultools/astrid-sdk@1.7 astrid-agent chat --install'
const OPTIONS: readonly Ownership[] = ['self', 'astrid']

/** The program to install, and whose plan pays for it. An agent added to the SDK's list needs its names here. */
const AGENTS: Record<ChatHarnessName, { program: string; plan: string }> = {
  claude: { program: 'Claude Code', plan: 'Claude' },
  copilot: { program: 'GitHub Copilot', plan: 'GitHub Copilot' },
  codex: { program: 'Codex', plan: 'ChatGPT' },
}

export function MessagesRunner({ children }: { children: ReactNode }) {
  const { t } = useTranslations()
  const [mode, setMode] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [byService, setByService] = useState(false)
  // Not saved: the command carries it, and that computer says which one it answers with (ADEV-1761).
  const [picked, setPicked] = useState<ChatHarnessName | null>(null)
  /** Undefined until the first read settles, so the picker never starts on the wrong agent and then jumps. */
  const [computer, setComputer] = useState<ChatComputerStatus['computer'] | null>()
  const ownComputer = mode === 'polling'

  const readComputer = useCallback(async () => {
    const response = await apiGet('/api/v1/chat/computer')
    const status: ChatComputerStatus = await response.json()
    setComputer(status.computer ?? null)
  }, [])

  useEffect(() => {
    // The server names a computer only once "I run it" is saved.
    if (!ownComputer || saving) return
    readComputer().catch(() => setComputer(known => known ?? null))
  }, [ownComputer, saving, readComputer])

  useEffect(() => {
    apiGet('/api/v1/users/me/agent-modes')
      .then(response => response.json())
      .then(data => {
        setMode(data.modes?.[AGENT_MAILBOXES.astrid] ?? null)
        setByService(data.messagesAnsweredBy === 'service')
      })
      .catch(() => {})
  }, [])

  if (byService) {
    // The organization's own service answers for everyone (ADEV-1377): a model picked here would do nothing.
    return (
      <p className="text-xs theme-text-muted" data-testid="messages-service-note">
        {t('chat.messagesService.note', { agent: BRAND.agentIdentityName })}
      </p>
    )
  }

  if (mode === null) return <>{children}</>

  const choose = async (choice: Ownership) => {
    const previous = mode
    const next = choice === 'self' ? 'polling' : 'api'
    setMode(next)
    setSaving(true)
    try {
      await apiPut('/api/v1/users/me/agent-modes', { agent: AGENT_MAILBOXES.astrid, mode: next })
    } catch {
      setMode(previous)
      toast.error(t('settingsPages.aiAgents.hub.saveFailed'))
    } finally {
      setSaving(false)
    }
  }

  const answering = computer?.harness && isChatHarness(computer.harness) ? computer.harness : null
  const agent = picked ?? answering ?? DEFAULT_CHAT_HARNESS
  const reading = ownComputer && computer === undefined
  return (
    <div className="space-y-3" data-testid="messages-runner">
      <div className="space-y-2">
        <OwnershipControl
          label={t('chat.computer.choice')}
          options={OPTIONS}
          value={ownComputer ? 'self' : 'astrid'}
          disabled={saving}
          onSelect={choose}
        />
        {ownComputer && !reading && (
          <>
            <p className="text-sm theme-text-primary" aria-hidden="true">{t('chat.computer.whichAgent')}</p>
            <ChoiceControl
              label={t('chat.computer.whichAgent')}
              options={CHAT_HARNESSES}
              optionLabel={option => AGENTS[option].program}
              value={agent}
              onSelect={setPicked}
            />
            {/* Picking changes only the command, until it is run on that computer (ADEV-1767). */}
            {answering && answering !== agent && (
              <p role="status" className="text-xs theme-text-primary">
                {t('chat.computer.stillAnswers', { agent: AGENTS[answering].program })}
              </p>
            )}
          </>
        )}
        {reading ? (
          <Loader2 className="h-4 w-4 animate-spin theme-text-muted" aria-hidden="true" />
        ) : (
          <p className="text-xs theme-text-muted">
            {ownComputer ? t('chat.computer.agentNote', { agent: AGENTS[agent].plan }) : t('chat.computer.serverNote')}
          </p>
        )}
      </div>
      {!ownComputer && children}
      {ownComputer && !reading && <OwnComputerSetup agent={agent} computer={computer ?? null} onTest={readComputer} />}
    </div>
  )
}

/** What a person types stays in one piece: a line may otherwise break between an option's two hyphens. */
function TextWithCode({ text }: { text: string }) {
  return text.split(/(--model [\w.-]+|gh auth login)/).map((part, i) =>
    i % 2 ? <code key={i} className="whitespace-nowrap font-mono">{part}</code> : part)
}

interface OwnComputerSetupProps {
  agent: ChatHarnessName
  computer: ChatComputerStatus['computer'] | null
  /** Reads `computer` again. */
  onTest: () => Promise<void>
}

function OwnComputerSetup({ agent, computer, onTest }: OwnComputerSetupProps) {
  const { t } = useTranslations()
  const [testing, setTesting] = useState(false)
  const [tested, setTested] = useState(false)

  const test = async () => {
    setTesting(true)
    try {
      await onTest()
      setTested(true)
    } catch {
      toast.error(t('settingsPages.aiAgents.hub.loadFailed'))
    } finally {
      setTesting(false)
    }
  }

  return (
    <div className="space-y-3">
      <ol className="list-decimal space-y-3 pl-5 text-sm theme-text-primary" data-testid="messages-computer-steps">
        <li>
          {/* The helper signs in to Copilot through GitHub's command line (ADEV-1435). */}
          {agent === 'copilot'
            ? <TextWithCode text={t('chat.computer.installCopilot')} />
            : t('chat.computer.installAgent', { agent: AGENTS[agent].program })}
        </li>
        <li className="space-y-2">
          <span className="block">{t('chat.computer.stepRun')}</span>
          <AgentCredentialsCard preset="ownComputer" agent={AGENT_MAILBOXES.claude} />
          <CopyBlock label={t('settingsPages.agentsConnections.flows.snippet')} code={`${CHAT_COMMAND} --harness ${agent}`} />
          {/* The note names Claude's models; Copilot chooses its own. */}
          {agent === 'claude' && (
            <p className="text-xs theme-text-muted">
              <TextWithCode text={t('chat.computer.modelNote')} />
            </p>
          )}
        </li>
        <li className="space-y-2">
          <span className="block">{t('chat.computer.stepTest')}</span>
          <Button size="sm" variant="outline" onClick={test} disabled={testing}>
            {testing && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
            {t('settingsPages.agentsConnections.flows.test')}
          </Button>
        </li>
      </ol>
      <div role="status" className="text-xs theme-text-muted">
        {tested && computer && (
          <p className={computer.online ? 'text-success' : 'text-warning'}>
            {t(computer.online ? 'chat.computer.connected' : 'chat.computer.notSeen')}
          </p>
        )}
        {computer?.lastSeenAt && (
          <p>
            {t('settingsPages.agentsConnections.lastSeen', { date: new Date(computer.lastSeenAt).toLocaleString() })}
          </p>
        )}
      </div>
    </div>
  )
}
