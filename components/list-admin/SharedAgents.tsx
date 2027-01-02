"use client"

/**
 * The agents everybody here shares, in the Members tab of a list and of a project (ADEV-1684): add
 * one, or take it out. An agent that is on a list through its project says so, and is taken out of
 * the project instead. Somebody with no agent at all is told where to set one up.
 */
import { useState } from "react"
import Link from "next/link"
import { Bot, ExternalLink, Sparkles } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { UserLink } from "@/components/user-link"
import { useCoreWords } from "@/hooks/use-core-words"
import { toast } from "@/hooks/use-toast"
import { useAsyncData } from "@/hooks/useAsyncData"
import { ApiError, apiDelete, apiGet, apiPost } from "@/lib/api"
import { assignableUsersUrl } from "@/lib/assignable-users"
import { useTranslations } from "@/lib/i18n/client"
import { subjectPath, type SettingsSubject } from "@/lib/settings-subject"

export interface SharedAgent {
  id: string
  name: string
  email: string
  image: string | null
  isAIAgent: boolean
  aiAgentType: string | null
  /** Present on a person's own agent (ADEV-1378). */
  agent?: object
}

interface SharedAgentsProps {
  subject: SettingsSubject
  /** The reader's own agents have a section of their own, so they are left out here. */
  hideOwn: boolean
  isMember: (agent: SharedAgent) => boolean
  /** Agents on this list because they are in its project. */
  throughProject: ReadonlySet<string>
  onChanged: (agent: SharedAgent, joined: boolean) => Promise<void> | void
}

export function SharedAgents({ subject, hideOwn, isMember, throughProject, onChanged }: SharedAgentsProps) {
  const { t } = useTranslations()
  const coreWord = useCoreWords(throughProject.size > 0)
  const [busy, setBusy] = useState<string | null>(null)
  // With a repository connected, the agents are described as writing code.
  const { data: codes } = useAsyncData(
    async signal => Boolean((await (await apiGet('/api/v1/github/status', { signal })).json()).isGitHubConnected),
    { queryKey: 'github-status' },
  )
  // The agents this person's own keys and connections give them.
  const { data: agents } = useAsyncData(
    async signal => {
      const { users = [] } = (await (await apiGet(assignableUsersUrl({ includeAIAgents: true }), { signal })).json()) as { users?: SharedAgent[] }
      return users.filter(user => user.isAIAgent)
    },
    { queryKey: 'shared-agents' },
  )

  const change = async (agent: SharedAgent, join: boolean) => {
    setBusy(agent.id)
    const members = `${subjectPath(subject)}/members`
    try {
      if (join) {
        await apiPost(members, { email: agent.email, role: 'member' }).catch(error => {
          // Somebody added it first, which is what was asked for.
          if (!(error instanceof ApiError && error.status === 409)) throw error
        })
      } else {
        await apiDelete(`${members}/${agent.id}`)
      }
      await onChanged(agent, join)
    } catch {
      toast.error(t('settingsPages.aiAgents.hub.saveFailed'))
    } finally {
      setBusy(null)
    }
  }

  if (!agents) return null

  if (agents.length === 0) {
    return (
      <div className="border-t theme-border pt-4">
        <div className="flex items-center justify-between p-3 bg-theme-secondary rounded-lg">
          <div className="flex items-center space-x-3">
            <div className="w-8 h-8 relative flex items-center justify-center bg-agent-bubble rounded-full">
              <Bot className="w-5 h-5 text-agent" />
              <Sparkles className="w-3 h-3 text-category-amber absolute -top-0.5 -right-0.5" />
            </div>
            <div className="space-y-0.5">
              <div className="text-sm font-medium theme-text-primary">{t('lists.membershipPanel.aiHelpTitle')}</div>
              <Link
                href="/settings/agents-connections"
                className="text-xs text-agent hover:text-agent/80 flex items-center gap-1"
              >
                {t('lists.membershipPanel.addApiKeys')}
                <ExternalLink className="w-3 h-3" />
              </Link>
            </div>
          </div>
        </div>
      </div>
    )
  }

  const shown = hideOwn ? agents.filter(agent => !agent.agent) : agents
  if (shown.length === 0) return null

  return (
    <section className="border-t theme-border pt-4 space-y-4" data-testid="shared-agents">
      <div className="flex items-center space-x-2">
        <Bot className="w-4 h-4 text-agent" />
        <Label className="text-sm font-medium theme-text-primary">
          {t(codes ? 'lists.membershipPanel.aiCodingAgents' : 'lists.membershipPanel.aiAgents')}
        </Label>
      </div>

      <div className="space-y-3">
        <Label className="text-sm theme-text-secondary">{t('lists.membershipPanel.availableAgents')}</Label>
        {shown.map(agent => {
          const fromProject = throughProject.has(agent.id)
          const member = isMember(agent)
          const removing = member && busy === agent.id
          return (
            <div
              key={agent.id}
              className="flex items-center justify-between gap-3 p-3 border border-theme-surface rounded-lg"
              data-shared-agent={agent.id}
            >
              {/* AI agents are users - use same UserLink as members */}
              <UserLink
                user={{ id: agent.id, name: agent.name, email: agent.email, image: agent.image, createdAt: new Date(0) }}
                showAvatar={true}
                avatarSize="md"
                className="min-w-0"
              >
                <div className="space-y-1">
                  <div className="text-sm font-medium">{agent.name}</div>
                  <div className="text-xs theme-text-muted">
                    {fromProject
                      ? coreWord('project_people.agent_here_through_project')
                      : t(codes ? 'lists.membershipPanel.agentForCoding' : 'lists.membershipPanel.agentForTasks', { name: agent.name })}
                  </div>
                </div>
              </UserLink>

              {!fromProject && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void change(agent, !member)}
                  disabled={busy === agent.id}
                  className={member
                    ? "shrink-0 text-danger hover:text-danger hover:bg-danger-subtle border-danger disabled:opacity-disabled"
                    : "shrink-0 text-brand hover:text-brand-hover hover:bg-brand-subtle border-brand disabled:opacity-disabled"}
                >
                  {removing && t('settingsPages.customAgents.remove.removing')}
                  {!removing && t(member ? 'lists.membershipPanel.removeAgent' : 'lists.membershipPanel.addAgent')}
                </Button>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}
