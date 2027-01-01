"use client"

/**
 * The viewer's own agents, in a list's settings (ADEV-1381) and a project's (ADEV-1684): add one,
 * take it out, and choose who may give it work there. For anyone who can edit the tasks, not only
 * the admins; the server asks core again (`mayAddAgent`). One that is on a list through its project
 * says so, and is changed in the project. Draws nothing for a person with no agent of their own.
 */
import { useCallback, useEffect, useId, useState } from "react"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { toast } from "@/hooks/use-toast"
import { apiCall, apiDelete, apiGet, apiPost } from "@/lib/api"
import { WORK_FROM, isWorkFrom, type WorkFrom } from "@/lib/custom-agents/agent-kinds"
import { useTranslations } from "@/lib/i18n/client"
import { getInitials } from "@/lib/initials"
import { useCoreWords } from "@/hooks/use-core-words"
import { subjectPath, type SettingsSubject } from "@/lib/settings-subject"

interface Seat {
  id: string
  workFrom: WorkFrom
}

interface MyAgent {
  id: string
  email: string
  name: string | null
  image: string | null
  lists: Seat[]
  projects?: Seat[]
}

const WORK_FROM_KEY: Record<WorkFrom, string> = {
  onlyMe: 'personalAgents.work_from.only_me',
  everyoneOnList: 'personalAgents.work_from.everyone_on_list',
}

interface MyListAgentsProps {
  subject: SettingsSubject
  /** Agents on this list because they are in its project. */
  throughProject?: ReadonlySet<string>
  /** An agent joined or left. */
  onMembersChanged: () => void
}

export function MyListAgents({ subject, throughProject, onMembersChanged }: MyListAgentsProps) {
  const { t } = useTranslations()
  const inProject = subject.for === 'project'
  const members = `${subjectPath(subject)}/members`
  const coreWord = useCoreWords(inProject || (throughProject?.size ?? 0) > 0)
  const [agents, setAgents] = useState<MyAgent[]>([])
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(async () => {
    const data = await (await apiGet('/api/v1/custom-agents/agents')).json()
    setAgents(Array.isArray(data?.agents) ? data.agents : [])
  }, [])

  useEffect(() => {
    load().catch(error => console.error('Failed to load your agents:', error))
  }, [load])

  const change = async (agent: MyAgent, write: () => Promise<unknown>, membersChanged: boolean) => {
    setBusy(agent.id)
    try {
      await write()
      if (membersChanged) onMembersChanged()
    } catch {
      toast.error(t('settingsPages.aiAgents.hub.saveFailed'))
    }
    // What the server holds now, whether or not it took the change.
    await load().catch(() => {})
    setBusy(null)
  }

  if (agents.length === 0) return null

  return (
    <section className="border-t theme-border pt-4 space-y-3" data-testid="my-list-agents">
      <h3 className="text-sm font-medium theme-text-primary">{t('settingsPages.aiAgents.yourAgents.title')}</h3>
      {agents.map(agent => {
        const fromProject = throughProject?.has(agent.id) === true
        const seat = fromProject
          ? undefined
          : (inProject ? agent.projects ?? [] : agent.lists).find(({ id }) => id === subject.id)
        const label = agent.name || agent.email
        return (
          <div key={agent.id} className="space-y-3 rounded-lg border border-theme-surface p-3" data-my-agent={agent.id}>
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3">
                <Avatar className="w-8 h-8 shrink-0">
                  <AvatarImage src={agent.image || undefined} alt="" />
                  <AvatarFallback>{getInitials(label)}</AvatarFallback>
                </Avatar>
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium theme-text-primary">{label}</div>
                  {fromProject && (
                    <div className="text-xs theme-text-muted">{coreWord('project_people.agent_here_through_project')}</div>
                  )}
                </div>
              </div>
              {fromProject ? null : seat ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy === agent.id}
                  className="shrink-0 text-danger hover:text-danger hover:bg-danger-subtle border-danger"
                  onClick={() => change(agent, () => apiDelete(`${members}/${agent.id}`), true)}
                >
                  {t('lists.membershipPanel.removeAgent')}
                </Button>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy === agent.id}
                  className="shrink-0 text-brand hover:text-brand-hover hover:bg-brand-subtle border-brand"
                  onClick={() =>
                    change(agent, () => apiPost(members, { email: agent.email, role: 'member' }), true)
                  }
                >
                  {t('lists.membershipPanel.addAgent')}
                </Button>
              )}
            </div>
            {seat && (
              <WorkFromChoice
                value={seat.workFrom}
                everyone={(inProject && coreWord('agents.personal.work_from.everyone_in_project')) || t(WORK_FROM_KEY.everyoneOnList)}
                disabled={busy === agent.id}
                onChange={workFrom =>
                  change(
                    agent,
                    () =>
                      apiCall(`/api/v1/custom-agents/agents/${agent.id}`, {
                        method: 'PATCH',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ [inProject ? 'projectWorkFrom' : 'workFrom']: { [subject.id]: workFrom } }),
                      }),
                    false,
                  )
                }
              />
            )}
          </div>
        )
      })}
    </section>
  )
}

function WorkFromChoice({ value, everyone, disabled, onChange }: {
  value: WorkFrom
  /** "Everyone on this list", or on the project's lists. */
  everyone: string
  disabled: boolean
  onChange: (value: WorkFrom) => void
}) {
  const { t } = useTranslations()
  const id = useId()
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Label htmlFor={id} className="text-sm theme-text-secondary">{t('personalAgents.work_from.title')}</Label>
      <Select value={value} disabled={disabled} onValueChange={next => { if (isWorkFrom(next) && next !== value) onChange(next) }}>
        <SelectTrigger id={id} data-testid="agent-work-from" className="w-full sm:w-56 theme-input theme-border-input border theme-text-primary">
          <SelectValue />
        </SelectTrigger>
        <SelectContent className="z-above-modal">
          {WORK_FROM.map(choice => (
            <SelectItem key={choice} value={choice}>{choice === 'everyoneOnList' ? everyone : t(WORK_FROM_KEY[choice])}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}
