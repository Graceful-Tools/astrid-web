"use client"

import { BRAND } from '@/lib/brand/config'
import { useEffect, useState, type ReactNode } from "react"
import Link from "next/link"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { useTranslations } from "@/lib/i18n/client"
import { RichMessage } from "@/components/shared/RichMessage"
import { agentServiceLabel } from "@/lib/ai/agent-config"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Bot, ChevronDown, ChevronUp, RefreshCw, Repeat } from "lucide-react"
import { Github } from "@/components/ui/brand-icons"
import { toast } from "@/hooks/use-toast"
import { apiPut } from "@/lib/api"
import { AgentLoopRecipes } from "@/components/agent-runtime-settings"
import { AGENTS_CONNECTIONS_PATH } from "@/lib/settings/agents-connections-redirect"
import type { TaskList } from "@/types/task"

interface ForList {
  list: TaskList
  lists?: undefined
  onUpdate: (list: TaskList) => void
}

/** A project stores none of this, so what is chosen for it is saved on each of its lists. */
interface ForProject {
  lists: TaskList[]
  list?: undefined
  onUpdate?: undefined
}

type ListAiAgentSectionProps = (ForList | ForProject) & {
  canEditSettings: boolean
  /** Which agents are alive: drawn here, where astrid-core puts them (`settingsParts`). */
  roster?: ReactNode
}

/** The value the lists agree on, or undefined when they do not. */
function agreed<T>(lists: TaskList[], read: (list: TaskList) => T): T | undefined {
  const values = new Set(lists.map(read))
  return values.size === 1 ? [...values][0] : undefined
}

type AgentConfig = NonNullable<TaskList['aiAgentConfig']>

/**
 * `aiAgentsEnabled` stays the plain array iOS/Mac decode; the rest travels in `aiAgentConfig`, which
 * PUT prefers. Whether members may hand out work is named only by its own switch: a write that
 * names it decides it, and one that does not keeps whatever was there (AWTD-1493).
 */
const agentConfig = (config: Partial<AgentConfig>) => (place: TaskList): Partial<TaskList> => {
  const enabledTypes = place.aiAgentConfig?.enabledTypes ?? place.aiAgentsEnabled ?? []
  return {
    aiAgentsEnabled: enabledTypes,
    aiAgentConfig: { enabledTypes, defaultAgentId: place.aiAgentConfig?.defaultAgentId ?? null, ...config },
  }
}

/** The list as it is after that write. */
const changed = (place: TaskList, changes: Partial<TaskList>): TaskList => ({
  ...place,
  ...changes,
  ...(changes.aiAgentConfig ? { aiAgentConfig: { ...place.aiAgentConfig, ...changes.aiAgentConfig } } : {}),
})

const ACCOUNT_DEFAULT = '_account_default'
const NO_REPOSITORY = 'none'

/**
 * Everything AI about a list, in one place: the model that powers the
 * assistant here, the repository a coding agent works against, and the loop
 * that works this board on a schedule. In project settings the same choices
 * are made for every list in the project at once (ADEV-1684); the loop is one
 * list's own, so it is not offered there.
 *
 * Merged from AstridAgentSection + GithubIntegrationSection, which sat in the
 * same tab as two unrelated-looking controls — and the repo picker hid itself
 * behind a provider filter that did not know Copilot existed, so a
 * Copilot-only account could never set a repository at all. The gate is now
 * the only thing it should have been: may this user edit the list, and is
 * GitHub connected. Providers gate which agent RUNS, not whether a repo can
 * be chosen — polling-mode agents need no provider here at all.
 */
export function ListAiAgentSection({ list, lists, canEditSettings, onUpdate, roster }: ListAiAgentSectionProps) {
  const { t } = useTranslations()
  // Shown as chosen at once: what is saved, with this person's own changes on top.
  const [places, setPlaces] = useState<TaskList[]>(() => lists ?? [list])
  const [availableAgents, setAvailableAgents] = useState<Array<{ id: string; name: string | null; email: string; image: string | null; service: string }>>([])

  // --- assistant model (aiAgentConfig.defaultAgentId) ---
  const defaultAgentId = agreed(places, place => place.aiAgentConfig?.defaultAgentId ?? null)
  // --- may plain members hand ANY task to an agent (AWTD-1493) ---
  const allowMemberAssignment = agreed(places, place => place.aiAgentConfig?.allowMemberAssignment === true)
  // --- agents claim before working this board (AWTD-1688) ---
  const agentClaimRequired = agreed(places, place => place.agentClaimRequired === true)
  // --- coding-agent repository (githubRepositoryId) ---
  const githubRepositoryId = agreed(places, place => place.githubRepositoryId || null)

  const change = async (changeOf: (place: TaskList) => Partial<TaskList>) => {
    if (list) {
      setPlaces(places.map(place => changed(place, changeOf(place))))
      onUpdate({ ...list, ...changeOf(places[0]) })
      return
    }
    const before = places
    setPlaces(before.map(place => changed(place, changeOf(place))))
    const saved = await Promise.allSettled(before.map(place => apiPut(`/api/v1/lists/${place.id}`, changeOf(place))))
    if (saved.every(({ status }) => status === 'fulfilled')) return
    // The lists that took it keep it; the others show what they still have.
    setPlaces(before.map((place, index) => (saved[index].status === 'fulfilled' ? changed(place, changeOf(place)) : place)))
    toast.error(t('settingsPages.aiAgents.hub.saveFailed'))
  }

  const [availableRepositories, setAvailableRepositories] = useState<Array<{ id: string; name: string; fullName: string }>>([])
  const [loadingRepositories, setLoadingRepositories] = useState(false)
  const [githubConnected, setGithubConnected] = useState<boolean | null>(null)

  // --- per-list loop recipes ---
  const [showLoop, setShowLoop] = useState(false)
  const [origin, setOrigin] = useState(`https://${BRAND.domain}`)

  const loadRepositories = async (refresh = false) => {
    try {
      setLoadingRepositories(true)
      const url = refresh ? '/api/v1/github/repositories?refresh=true' : '/api/v1/github/repositories'
      const response = await fetch(url)
      if (response.ok) {
        const data = await response.json()
        setAvailableRepositories(data.repositories || [])
      }
    } catch (error) {
      console.error('Error loading repositories:', error)
    } finally {
      setLoadingRepositories(false)
    }
  }

  useEffect(() => {
    if (typeof window !== 'undefined') setOrigin(window.location.origin)

    fetch('/api/v1/users/me/available-agents').then(r => r.json()).then(data => {
      setAvailableAgents(data.agents || [])
    }).catch(() => {})

    fetch('/api/v1/github/status').then(r => r.json()).then(data => {
      setGithubConnected(!!data.isGitHubConnected)
    }).catch(() => setGithubConnected(false))

    loadRepositories()
  }, [])

  if (!canEditSettings) return null

  const differs = <p className="text-xs text-warning">{t('listSettings.projectAiAgent.differs')}</p>

  return (
    <div className="border-t theme-border pt-4 space-y-4">
      <div className="flex items-center space-x-2">
        <Bot className="w-4 h-4 text-brand" />
        <Label className="text-sm font-medium theme-text-primary">{t("listSettings.admin.aiAgent")}</Label>
      </div>
      {lists && <p className="text-xs theme-text-muted" data-testid="ai-agent-every-list">{t('listSettings.projectAiAgent.everyList')}</p>}

      {/* Members handing any task to an agent (AWTD-1493). Sent as an explicit
          boolean, which is the only write that changes it — a write that omits
          the key keeps whatever was there. */}
      <div className="flex items-start justify-between gap-3" data-testid="member-agent-assignment">
        <div className="space-y-1">
          <Label htmlFor="member-agent-assignment" className="text-sm theme-text-primary">
            {t('listSettings.memberAgentAssignment.label')}
          </Label>
          <p className="text-xs theme-text-muted">{t('listSettings.memberAgentAssignment.help')}</p>
          {allowMemberAssignment === undefined && differs}
        </div>
        <Switch
          id="member-agent-assignment"
          checked={allowMemberAssignment === true}
          onCheckedChange={(checked) => void change(agentConfig({ allowMemberAssignment: checked }))}
        />
      </div>

      {/* Claim enrollment (AWTD-1688): the queue skill this board serves tells
          agents to claim unassigned Ready tasks and heartbeat. Explicit boolean,
          like the switch above. */}
      <div className="flex items-start justify-between gap-3" data-testid="agent-claim-required">
        <div className="space-y-1">
          <Label htmlFor="agent-claim-required" className="text-sm theme-text-primary">
            {t('listSettings.agentClaimRequired.label')}
          </Label>
          <p className="text-xs theme-text-muted">{t('listSettings.agentClaimRequired.help')}</p>
          {agentClaimRequired === undefined && differs}
        </div>
        <Switch
          id="agent-claim-required"
          checked={agentClaimRequired === true}
          onCheckedChange={(checked) => void change(() => ({ agentClaimRequired: checked }))}
        />
      </div>

      {roster}

      {/* Assistant model for this list. Server-run, so it needs a keyed agent —
          hidden rather than disabled when the account has none. */}
      {availableAgents.length > 0 && (
        <div className="space-y-2">
          <Label className="text-sm theme-text-secondary">{t("listSettings.admin.modelForList")}</Label>
          <Select
            value={defaultAgentId === undefined ? '' : defaultAgentId ?? ACCOUNT_DEFAULT}
            onValueChange={(value) => void change(agentConfig({ defaultAgentId: value === ACCOUNT_DEFAULT ? null : value }))}
          >
            <SelectTrigger className="theme-bg-tertiary theme-border theme-text-primary">
              <SelectValue placeholder={t("listSettings.projectAiAgent.differs")} />
            </SelectTrigger>
            <SelectContent className="theme-bg-primary theme-border z-above-modal">
              <SelectItem value={ACCOUNT_DEFAULT} className="theme-text-primary">
                {t("listSettings.admin.useAccountDefault")}
              </SelectItem>
              {availableAgents.map(agent => (
                <SelectItem key={agent.id} value={agent.id} className="theme-text-primary">
                  <div className="flex items-center gap-2">
                    {agent.image ? (
                      <img src={agent.image} alt="" className="w-4 h-4 rounded-full" />
                    ) : (
                      <Bot className="w-4 h-4 text-agent" />
                    )}
                    <span>{agent.name || agent.email}</span>
                    <span className="text-xs theme-text-muted">
                      ({agentServiceLabel(agent.service)})
                    </span>
                  </div>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs theme-text-muted">
            {t("listSettings.admin.modelHint")}
          </p>
        </div>
      )}

      {/* Repository the coding agent works against */}
      {githubConnected ? (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <Label className="text-sm theme-text-secondary">{t("listSettings.admin.repositoryLabel")}</Label>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => loadRepositories(true)}
              disabled={loadingRepositories}
              className="text-xs px-2 py-1"
            >
              <RefreshCw className={`w-4 h-4 ${loadingRepositories ? 'animate-spin' : ''}`} />
            </Button>
          </div>
          <Select
            value={githubRepositoryId === undefined ? '' : githubRepositoryId ?? NO_REPOSITORY}
            onValueChange={(value) => void change(() => ({ githubRepositoryId: value === NO_REPOSITORY ? null : value }))}
            disabled={loadingRepositories}
          >
            <SelectTrigger className="w-full">
              <SelectValue placeholder={t("listSettings.projectAiAgent.differs")} />
            </SelectTrigger>
            <SelectContent className="z-above-modal max-w-72">
              <SelectItem value={NO_REPOSITORY}>{t("common.none")}</SelectItem>
              {availableRepositories.map((repo) => (
                <SelectItem key={repo.fullName} value={repo.fullName}>
                  <div className="truncate max-w-64" title={repo.name}>
                    {repo.name}
                  </div>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {availableRepositories.length === 0 && !loadingRepositories && (
            <div className="text-xs theme-text-muted">
              {t("listSettings.admin.noRepositories")}
            </div>
          )}
        </div>
      ) : githubConnected === false ? (
        <p className="text-xs theme-text-muted flex items-center gap-1.5">
          <Github className="w-3.5 h-3.5" />
          <span>
            <RichMessage
              message={t("listSettings.admin.connectGithub")}
              values={{
                link: (
                  <Link href={AGENTS_CONNECTIONS_PATH} className="text-brand hover:underline">
                    {t("listSettings.admin.connectGithubLink")}
                  </Link>
                ),
              }}
            />
          </span>
        </p>
      ) : null}

      {/* Loop this board — the queue endpoint scopes by listId, so the pasted
          command works exactly this list and nothing else. */}
      {list && <div className="space-y-2">
        <button
          type="button"
          className="flex items-center gap-1.5 text-sm theme-text-secondary hover:theme-text-primary"
          onClick={() => setShowLoop(!showLoop)}
        >
          <Repeat className="w-3.5 h-3.5" />
          <span>{t("listSettings.admin.runLoop")}</span>
          {showLoop ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </button>
        {showLoop && (
          <div className="pt-1">
            <p className="text-xs theme-text-muted mb-2">
              <RichMessage
                message={t("listSettings.admin.loopDescription")}
                values={{ ready: <strong>{t("listSettings.admin.readyStatus")}</strong> }}
              />
            </p>
            <AgentLoopRecipes origin={origin} listId={list.id} claimRequired={agentClaimRequired === true} />
          </div>
        )}
      </div>}

      {list && <p className="text-xs theme-text-muted">
        <RichMessage
          message={t("listSettings.admin.descriptionHint")}
          values={{ description: <strong>{t("listSettings.admin.descriptionWord")}</strong> }}
        />
      </p>}
    </div>
  )
}
