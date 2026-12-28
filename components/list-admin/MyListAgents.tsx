"use client"

/**
 * The viewer's own agents, in a list's settings (ADEV-1381): add one to the list, take it off, and
 * choose who may give it work there. For anyone who can edit the list's tasks, not only its admins;
 * the server asks core again (`mayAddAgent`). Draws nothing for a person with no agent of their own.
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

interface MyAgent {
  id: string
  email: string
  name: string | null
  image: string | null
  lists: Array<{ id: string; workFrom: WorkFrom }>
}

const WORK_FROM_KEY: Record<WorkFrom, string> = {
  onlyMe: 'personalAgents.work_from.only_me',
  everyoneOnList: 'personalAgents.work_from.everyone_on_list',
}

interface MyListAgentsProps {
  listId: string
  /** An agent joined or left the list. */
  onMembersChanged: () => void
}

export function MyListAgents({ listId, onMembersChanged }: MyListAgentsProps) {
  const { t } = useTranslations()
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
        const seat = agent.lists.find(list => list.id === listId)
        const label = agent.name || agent.email
        return (
          <div key={agent.id} className="space-y-3 rounded-lg border border-theme-surface p-3" data-my-agent={agent.id}>
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3">
                <Avatar className="w-8 h-8 shrink-0">
                  <AvatarImage src={agent.image || undefined} alt="" />
                  <AvatarFallback>{getInitials(label)}</AvatarFallback>
                </Avatar>
                <span className="truncate text-sm font-medium theme-text-primary">{label}</span>
              </div>
              {seat ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy === agent.id}
                  className="shrink-0 text-danger hover:text-danger hover:bg-danger-subtle border-danger"
                  onClick={() => change(agent, () => apiDelete(`/api/v1/lists/${listId}/members/${agent.id}`), true)}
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
                    change(agent, () => apiPost(`/api/v1/lists/${listId}/members`, { email: agent.email, role: 'member' }), true)
                  }
                >
                  {t('lists.membershipPanel.addAgent')}
                </Button>
              )}
            </div>
            {seat && (
              <WorkFromChoice
                value={seat.workFrom}
                disabled={busy === agent.id}
                onChange={workFrom =>
                  change(
                    agent,
                    () =>
                      apiCall(`/api/v1/custom-agents/agents/${agent.id}`, {
                        method: 'PATCH',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ workFrom: { [listId]: workFrom } }),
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

function WorkFromChoice({ value, disabled, onChange }: { value: WorkFrom; disabled: boolean; onChange: (value: WorkFrom) => void }) {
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
            <SelectItem key={choice} value={choice}>{t(WORK_FROM_KEY[choice])}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}
