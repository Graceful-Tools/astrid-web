"use client"

/**
 * The Members tab, of a list's settings and of a project's (ADEV-1684): the people, the agents they
 * share, and the reader's own agents. Which of them somebody is shown is astrid-core's
 * (`settingsParts`); a list adds who may see it, and its own ways to leave.
 */
import React, { useMemo, useState } from "react"
import { useTranslations } from '@/lib/i18n/client'
import { unwrapList } from '@/lib/v1-response'
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { ListMembersManager } from "./list-members-manager"
import type { TaskList, User } from "../types/task"
import { Globe, Lock } from "lucide-react"
import { getAllListMembers } from "@/lib/list-member-utils"
import { apiGet } from "@/lib/api"
import { CAPABILITIES } from "@/lib/brand/capabilities"
import { refreshLoadedProjects } from "@/lib/client-projects"
import { canUserDeleteList, canUserEditTasks } from "@/lib/list-permissions"
import type { DrawnRoster } from "@/lib/list-roster"
import { settingsParts } from "@/lib/list-settings-layout"
import type { SettingsSubject } from "@/lib/settings-subject"
import { LeaveListConfirm } from "./list-admin/LeaveListConfirm"
import { MyListAgents } from "./list-admin/MyListAgents"
import { SharedAgents, type SharedAgent } from "./list-admin/SharedAgents"

interface ForList {
  list: TaskList
  project?: undefined
  canEditSettings: boolean
  onUpdate: (list: TaskList) => void
  onLeave?: (list: TaskList, isOwnerLeaving?: boolean) => void
}

/** What the reader may do in a project comes with its people. */
interface ForProject {
  project: { id: string; name: string }
  list?: undefined
  canEditSettings?: undefined
  onUpdate?: undefined
  onLeave?: undefined
}

type ListMembershipProps = (ForList | ForProject) & {
  currentUser: Pick<User, "id">
  /** The reader left the project, or the one this list is in (ADEV-1582). */
  onLeftProject?: () => void
}

export function ListMembership({
  list,
  project,
  currentUser,
  canEditSettings = false,
  onUpdate,
  onLeave,
  onLeftProject
}: ListMembershipProps) {
  const { t } = useTranslations()
  // Leaving cannot be undone by the member — only an owner or admin can add
  // them back — so it asks first, naming the list (AWTD-1594). Both the
  // panel's Leave List button and the roster row's Leave come through here.
  const [confirmingLeave, setConfirmingLeave] = useState(false)
  // A project's people, or those of the project this list is in, once they are read.
  const [roster, setRoster] = useState<DrawnRoster | null>(null)
  const [rosterVersion, setRosterVersion] = useState(0)

  const subject: SettingsSubject = project ? { for: 'project', id: project.id } : { for: 'list', id: list.id }
  const canEditTasks = project
    ? roster?.canAddOwnAgentToProject === true
    : canUserEditTasks(currentUser, list as never)
  const parts = settingsParts({
    settingsFor: subject.for,
    isSavedFilter: Boolean(list?.isVirtual),
    canEditSettings: project ? roster?.canAddToProject === true : canEditSettings,
    canEditTasks,
  }).filter(part => part.section === 'members').map(part => part.id)
  // Whoever can edit the tasks brings their own agents (ADEV-1381), where a person can have one.
  const offersOwnAgents = CAPABILITIES.integrationCustomAgents && parts.includes('ownAgents')

  const inProject = useMemo(
    () => new Set((roster?.fromProject ?? []).filter(({ person }) => person.isAIAgent).map(({ userId }) => userId)),
    [roster],
  )
  /** On this list because it is in the project, which is where it is taken out. */
  const throughProject = project ? NOBODY : inProject
  const isMember = (agent: SharedAgent) =>
    project ? inProject.has(agent.id) : getAllListMembers(list).some(member => member.email === agent.email)

  /** Read everybody again. Only someone who edits the list's settings hands the list back: that saves it. */
  const membersChanged = async (changed?: { agent: SharedAgent; joined: boolean }) => {
    setRosterVersion(version => version + 1)
    if (project) {
      void refreshLoadedProjects()
      return
    }
    if (!canEditSettings) return
    let fresh: TaskList | null = null
    try {
      fresh = unwrapList<TaskList>(await (await apiGet(`/api/v1/lists/${list.id}`)).json())
    } catch (error) {
      // The agent's place on the list is saved; only this copy of the list is behind.
      console.error('Failed to refresh the list:', error)
    }
    if (!changed) {
      if (fresh) onUpdate?.(fresh)
      return
    }
    const { agent, joined } = changed
    const enabled = (Array.isArray(list.aiAgentsEnabled) ? list.aiAgentsEnabled as string[] : [])
      .filter(id => id !== agent.aiAgentType && id !== agent.id)
    onUpdate?.({ ...(fresh ?? list), aiAgentsEnabled: joined ? [...enabled, agent.aiAgentType || agent.id] : enabled })
  }

  const people = project
    ? { project }
    : { list, canEditSettings, onLeave: onLeave ? () => setConfirmingLeave(true) : undefined }

  const drawn: Record<string, () => React.ReactNode> = {
    people: () => (
      <div>
        <h3 className="text-sm font-medium theme-text-primary mb-3">{t('lists.members')}</h3>
        <ListMembersManager
          {...people}
          version={rosterVersion}
          currentUser={currentUser}
          onLeftProject={onLeftProject}
          onRoster={setRoster}
        />
      </div>
    ),
    sharedAgents: () => (
      <SharedAgents
        subject={subject}
        hideOwn={offersOwnAgents}
        isMember={isMember}
        throughProject={throughProject}
        onChanged={(agent, joined) => membersChanged({ agent, joined })}
      />
    ),
    ownAgents: () => offersOwnAgents && (
      <MyListAgents subject={subject} throughProject={throughProject} onMembersChanged={() => void membersChanged()} />
    ),
    privacy: () => list && onUpdate && <ListPrivacy list={list} onUpdate={onUpdate} />,
  }

  return (
    <div className="space-y-4" data-testid="members-tab">
      {parts.map(part => <React.Fragment key={part}>{drawn[part]?.()}</React.Fragment>)}

      {/* Leave List Button - for non-owners. A roster that is a project's has its own Leave. */}
      {list && !canEditSettings && onLeave && !roster && (
        <div className="border-t theme-border pt-4">
          <Button
            variant="destructive"
            size="sm"
            onClick={() => setConfirmingLeave(true)}
            className="w-full hover:text-danger hover:bg-danger-subtle"
          >
            {t('lists.membershipPanel.leaveList')}
          </Button>
        </div>
      )}

      {list && confirmingLeave && onLeave && (
        <LeaveListConfirm
          listName={list.name}
          onCancel={() => setConfirmingLeave(false)}
          onConfirm={() => {
            setConfirmingLeave(false)
            onLeave(list)
          }}
        />
      )}

      {/* Owner Leave List Button - with succession planning */}
      {list && canEditSettings && canUserDeleteList(currentUser, list as never) && onLeave && (
        <div className="border-t theme-border pt-4">
          <Button
            variant="destructive"
            size="sm"
            onClick={() => {
              onLeave(list, true) // true indicates owner leaving
            }}
            className="w-full hover:text-warning hover:bg-warning-subtle"
          >
            {t('lists.membershipPanel.transferOwnershipAndLeave')}
          </Button>
        </div>
      )}
    </div>
  )
}

const NOBODY: ReadonlySet<string> = new Set()

/** Who can see the list, and what the public may do with it. A project has no such choice. */
function ListPrivacy({ list, onUpdate }: { list: TaskList; onUpdate: (list: TaskList) => void }) {
  const { t } = useTranslations()
  const isPublic = list.privacy === "PUBLIC"
  const collaborative = list.publicListType === "collaborative"
  return (
    <>
      <PrivacyChoice
        label={t('lists.membershipPanel.privacyLabel')}
        hint={t(isPublic ? 'lists.membershipPanel.publicHint' : 'lists.membershipPanel.privateHint')}
        action={t(isPublic ? 'lists.membershipPanel.makePrivate' : 'lists.membershipPanel.makePublic')}
        opens={!isPublic}
        onChoose={() => onUpdate({ ...list, privacy: isPublic ? "SHARED" : "PUBLIC" })}
      />
      {isPublic && (
        <PrivacyChoice
          label={t('lists.membershipPanel.publicListType')}
          hint={t(collaborative ? 'lists.membershipPanel.collaborativeHint' : 'lists.membershipPanel.copyOnlyHint')}
          action={t(collaborative ? 'lists.membershipPanel.makeCopyOnly' : 'lists.membershipPanel.makeCollaborative')}
          opens={!collaborative}
          onChoose={() => onUpdate({ ...list, publicListType: collaborative ? "copy_only" : "collaborative" })}
        />
      )}
    </>
  )
}

function PrivacyChoice({ label, hint, action, opens, onChoose }: {
  label: string
  hint: string
  action: string
  /** The choice lets more people in. */
  opens: boolean
  onChoose: () => void
}) {
  const Icon = opens ? Globe : Lock
  return (
    <div className="pt-4 border-t theme-border">
      <div className="space-y-3">
        <Label className="text-sm theme-text-secondary">{label}</Label>
        <Button
          variant="outline"
          size="sm"
          onClick={onChoose}
          className={opens
            ? "w-full text-success hover:text-success hover:bg-success-subtle border-success"
            : "w-full text-warning hover:text-warning hover:bg-warning-subtle border-warning"}
        >
          <Icon className="w-4 h-4 mr-2" />
          {action}
        </Button>
        <div className="text-xs theme-text-muted">{hint}</div>
      </div>
    </div>
  )
}
