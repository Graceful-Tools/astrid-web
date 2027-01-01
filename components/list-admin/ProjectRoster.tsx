"use client"

/**
 * The people on a list that is in a project (ADEV-1582, docs/specs/PROJECT_MEMBERSHIP.md): those here
 * through the project, then those only on this list, each person once. Who is in which group, their
 * roles and everything a row offers are astrid-core's `listRoster`; this draws them and sends what is
 * chosen. A list in no project keeps list-members-manager.tsx's own roster.
 *
 * Project settings draws it too, with no list (ADEV-1632): one group, and adding is to the project.
 */
import React from "react"
import { Plus, Shield, UserCheck, UserMinus, Users } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DropdownMenuCheckboxItem, DropdownMenuItem, DropdownMenuLabel } from "@/components/ui/dropdown-menu"
import { Label } from "@/components/ui/label"
import { InviteMemberForm, inviteEmailProblem, type InviteRole } from "@/components/list-admin/InviteMemberForm"
import { MemberRow } from "@/components/list-admin/MemberRow"
import { DepartureConfirm } from "@/components/projects/DepartureConfirm"
import { useAsyncData } from "@/hooks/useAsyncData"
import { useProjectPeopleWords } from "@/hooks/use-project-people-words"
import { useSSESubscription } from "@/hooks/use-sse-subscription"
import { useToast } from "@/hooks/use-toast"
import { apiCall } from "@/lib/api"
import { refreshLoadedProjects } from "@/lib/client-projects"
import { useTranslations } from "@/lib/i18n/client"
import type { DrawnRoster, ListMemberRow, ProjectInvitation, RosterEntry } from "@/lib/list-roster"
import { fetchProjectMembers } from "@/lib/list-roster"
import { getUserDisplay } from "@/lib/user-display"

interface ProjectRosterProps {
  /** The list whose people these are. Without one they are the project's own. */
  listId?: string
  userId: string
  roster: DrawnRoster
  /** Read the people again. */
  reload: () => Promise<void> | void
  /** Draw the Leave button under the roster. Somebody who runs the list has it in their row's menu. */
  leaveButton: boolean
  /** Leave this one list, for somebody who is on it alone. */
  onLeaveList?: () => void
  /** The reader left the project, and with it the lists it gave them. */
  onLeftProject?: () => void
}

type Where = "list" | "project"

/** Somebody joined, left or changed role, here or in the project. */
const PEOPLE_EVENTS = [
  "list_member_added", "list_member_removed", "list_member_role_changed",
  "project_member_added", "project_member_updated", "project_member_removed",
]

export function ProjectRoster({ listId, userId, roster, reload, leaveButton, onLeaveList, onLeftProject }: ProjectRosterProps) {
  const { t } = useTranslations()
  const { toast } = useToast()
  const words = useProjectPeopleWords(true)
  const { project } = roster
  const [inviting, setInviting] = React.useState(false)
  const [email, setEmail] = React.useState("")
  const [role, setRole] = React.useState<InviteRole>("member")
  const [where, setWhere] = React.useState<Where>("list")
  const [busy, setBusy] = React.useState(false)
  const [departing, setDeparting] = React.useState<{ id: string; name: string } | null>(null)

  // Invitations to the project are for those who may manage it (R8); the server sends them to nobody else.
  const { data: readInvitations, refetch: reloadInvitations } = useAsyncData<ProjectInvitation[]>(
    async signal => (await fetchProjectMembers(project.id, signal)).invitations ?? [],
    { queryKey: project.id, skip: !roster.canAddToProject || roster.projectInvitations !== undefined },
  )
  const refresh = React.useCallback(
    async () => { await Promise.all([reload(), reloadInvitations()]) },
    [reload, reloadInvitations],
  )
  useSSESubscription(PEOPLE_EVENTS, () => void refresh(), { componentName: "ProjectRoster", onChangesMissed: () => void refresh() })

  /** Send one change, say what came of it, and read everybody again. */
  const send = async (request: () => Promise<Response>, done: string, failed: string): Promise<boolean> => {
    setBusy(true)
    try {
      await request()
      toast({ title: t("lists.membersManager.successTitle"), description: t(`lists.membersManager.${done}`) })
      return true
    } catch (error) {
      toast({
        title: t("messages.error"),
        description: words.refusal(error) ?? t(`lists.membersManager.${failed}`),
        variant: "destructive",
      })
      return false
    } finally {
      await refresh()
      setBusy(false)
    }
  }
  const put = (path: string, method: string, body?: object) => () =>
    apiCall(path, { method, ...(body ? { body: JSON.stringify(body) } : {}) })
  const roleSaved = (next: InviteRole) => (next === "admin" ? "roleUpdatedAdmin" : "roleUpdatedMember")
  const inviteSaved = (next: InviteRole) => (next === "admin" ? "inviteRoleUpdatedAdmin" : "inviteRoleUpdatedMember")

  const setListRole = (person: RosterEntry, next: InviteRole) =>
    send(put(`/api/v1/lists/${listId}/members/${person.userId}`, "PUT", { role: next }), roleSaved(next), "updateRoleFailed")
  const setProjectRole = async (person: RosterEntry, next: InviteRole) => {
    if (await send(put(`/api/v1/projects/${project.id}/members/${person.userId}`, "PATCH", { role: next }), roleSaved(next), "updateRoleFailed")) {
      void refreshLoadedProjects()
    }
  }

  const invite = async () => {
    const problem = inviteEmailProblem(email)
    if (problem) {
      toast({ title: t("messages.error"), description: t(problem), variant: "destructive" })
      return
    }
    const whole = !listId || where === "project"
    const path = whole ? `/api/v1/projects/${project.id}/members` : `/api/v1/lists/${listId}/members`
    if (!(await send(put(path, "POST", { email: email.trim(), role }), "invitationSent", "addFailed"))) return
    setInviting(false)
    setEmail("")
    setWhere("list")
    if (whole) void refreshLoadedProjects()
  }

  // A choice that opens a dialog waits for the menu to close and hand focus back (AWTD-1594).
  const chosen = React.useRef<(() => void) | null>(null)
  const afterMenu = () => {
    const action = chosen.current
    chosen.current = null
    if (action) setTimeout(action, 0)
  }
  const later = (action: () => void) => () => { chosen.current = action }

  const nameOf = (person: ListMemberRow) => getUserDisplay({ name: person.name ?? null, email: person.email })
  const leave = roster.leave === "project"
    ? () => setDeparting({ id: userId, name: "" })
    : roster.leave === "list" ? onLeaveList : undefined

  const roleItem = (next: InviteRole, choose: () => void) => (
    <DropdownMenuItem key={next} onSelect={choose}>
      {next === "admin" ? <Shield aria-hidden="true" /> : <UserCheck aria-hidden="true" />}
      {t(next === "admin" ? "lists.membersManager.makeAdmin" : "lists.membersManager.makeMember")}
    </DropdownMenuItem>
  )
  const removeItem = (label: string, choose: () => void) => (
    <DropdownMenuItem className="text-danger focus:text-danger" onSelect={choose}>
      <UserMinus aria-hidden="true" />
      {label}
    </DropdownMenuItem>
  )
  const leaveItem = leave && removeItem(
    roster.leave === "project" ? words.word("leave.action") : t("lists.membersManager.leave"),
    later(leave),
  )

  const menuFor = (person: RosterEntry) => {
    if (person.userId === userId && leaveItem) return leaveItem
    const fromProject = person.projectRole !== null
    const projectRoles = person.projectRoleChoices.filter(next => next !== person.projectRole)
    const listRoles = person.listRoleChoices.filter(({ role: next }) => next !== person.listRole)
    if (projectRoles.length + listRoles.length === 0 && !person.canRemove && !person.canRemoveFromProject) return null
    return (
      <>
        {projectRoles.length > 0 && (
          <>
            <DropdownMenuLabel className="text-xs theme-text-muted">{project.name}</DropdownMenuLabel>
            {projectRoles.map(next => roleItem(next, () => void setProjectRole(person, next)))}
          </>
        )}
        {/* A project member is a member of every list; on this one they can be an admin as well. */}
        {fromProject && person.listRoleChoices.length > 0 && (
          <DropdownMenuCheckboxItem
            checked={person.adminOnList}
            onCheckedChange={checked => void setListRole(person, checked ? "admin" : "member")}
          >
            {words.word("admin_on_list")}
          </DropdownMenuCheckboxItem>
        )}
        {!fromProject && listRoles.map(({ role: next }) => roleItem(next, () => void setListRole(person, next)))}
        {person.canRemoveFromProject && removeItem(
          words.word("remove.action", { project: project.name }),
          later(() => setDeparting({ id: person.userId, name: nameOf(person.person) })),
        )}
        {person.canRemove && removeItem(t("lists.membersManager.remove"), () =>
          void send(put(`/api/v1/lists/${listId}/members/${person.userId}`, "DELETE"), "memberRemoved", "removeFailed"))}
      </>
    )
  }

  const inviteMenu = (invitation: { role: string }, change: (next: InviteRole | null) => void) => (
    <>
      {(["admin", "member"] as const).filter(next => next !== invitation.role).map(next => roleItem(next, () => change(next)))}
      {removeItem(t("lists.membersManager.cancelInvite"), () => change(null))}
    </>
  )
  const changeListInvitation = (invitation: ListMemberRow) => (next: InviteRole | null) =>
    void send(
      put(`/api/v1/lists/${listId}/invitations`, next ? "PUT" : "DELETE", { email: invitation.email, ...(next ? { role: next } : {}) }),
      next ? inviteSaved(next) : "invitationCancelled",
      next ? "updateInviteRoleFailed" : "removeFailed",
    )
  const changeProjectInvitation = (invitation: ProjectInvitation) => (next: InviteRole | null) =>
    void send(
      put(`/api/v1/projects/${project.id}/invitations/${invitation.id}`, next ? "PATCH" : "DELETE", next ? { role: next } : undefined),
      next ? inviteSaved(next) : "invitationCancelled",
      next ? "updateInviteRoleFailed" : "removeFailed",
    )

  const row = (person: RosterEntry) => (
    <MemberRow
      key={person.userId}
      person={{ ...person.person, userId: person.userId }}
      // The project's role in the project's group, with what their own seat adds beside it. Somebody
      // who owns this list is its owner, whatever the project says.
      role={person.listRole === "owner" ? "owner" : person.projectRole ?? person.role}
      note={person.adminOnList ? words.word("admin_on_list") : null}
      menu={menuFor(person)}
      onMenuCloseAutoFocus={afterMenu}
    />
  )
  const invitations = roster.projectInvitations ?? readInvitations ?? []
  const count = roster.fromProject.length + roster.onlyOnList.length + invitations.length + roster.invitations.length

  // The groups are headed in core's words; without them they would be two unexplained lists.
  if (!words.ready) return null

  return (
    <div className="space-y-4">
      <div className="theme-bg-secondary rounded-lg p-2 theme-border border" data-testid="project-roster">
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center space-x-2">
            <Users className="w-4 h-4 theme-text-muted" />
            <Label className="text-sm theme-text-muted">{t("lists.membersManager.membersCount", { count: String(count) })}</Label>
          </div>
          {(roster.canAddToList || roster.canAddToProject) && (
            <Button
              onClick={() => setInviting(open => !open)}
              data-testid="list-members-invite"
              aria-label={t("lists.membersManager.invite")}
              size="sm"
              variant="ghost"
              className="theme-text-muted hover:theme-text-primary p-1"
            >
              <Plus className="w-4 h-4" />
            </Button>
          )}
        </div>

        {inviting && (
          <InviteMemberForm
            email={email}
            onEmail={setEmail}
            role={role}
            onRole={setRole}
            busy={busy}
            onSubmit={() => void invite()}
            onCancel={() => setInviting(false)}
          >
            {!listId && (
              <p className="text-xs theme-text-muted">{words.word("add.whole_project_note", { project: project.name })}</p>
            )}
            {listId && roster.canAddToProject && (
              <div className="space-y-2" role="radiogroup" aria-label={project.name}>
                {([["list", "add.only_this_list"], ["project", "add.whole_project"]] as const).map(([value, key]) => (
                  <label key={value} className="flex items-start gap-2 text-sm theme-text-primary">
                    <input
                      type="radio"
                      name="invite-where"
                      className="mt-1"
                      checked={where === value}
                      onChange={() => setWhere(value)}
                      data-testid={`invite-where-${value}`}
                    />
                    <span>
                      {words.word(key)}
                      {value === "project" && (
                        <span className="block text-xs theme-text-muted">
                          {words.word("add.whole_project_note", { project: project.name })}
                        </span>
                      )}
                    </span>
                  </label>
                ))}
              </div>
            )}
          </InviteMemberForm>
        )}

        <section className="space-y-2" data-testid="roster-from-project" aria-labelledby={listId && "roster-from-project-heading"}>
          {listId && (
            <h4 id="roster-from-project-heading" className="text-xs font-medium theme-text-secondary">
              {words.word("group.from_project", { project: project.name })}
            </h4>
          )}
          {roster.fromProject.map(row)}
          {invitations.map(invitation => (
            <MemberRow
              key={invitation.id}
              person={{ email: invitation.email, invited: true }}
              role={invitation.role}
              menu={inviteMenu(invitation, changeProjectInvitation(invitation))}
            />
          ))}
        </section>

        {roster.onlyOnList.length + roster.invitations.length > 0 && (
          <section className="mt-4 space-y-2" data-testid="roster-only-on-list" aria-labelledby="roster-only-on-list-heading">
            <h4 id="roster-only-on-list-heading" className="text-xs font-medium theme-text-secondary">
              {words.word("group.only_on_list")}
            </h4>
            {roster.onlyOnList.map(row)}
            {roster.invitations.map(invitation => (
              <MemberRow
                key={invitation.id}
                person={{ email: invitation.email, invited: true }}
                role={invitation.role}
                menu={roster.canAddToList ? inviteMenu(invitation, changeListInvitation(invitation)) : null}
              />
            ))}
          </section>
        )}
      </div>

      {leave && leaveButton && (
        <div className="border-t theme-border pt-4">
          <Button
            variant="destructive"
            size="sm"
            onClick={leave}
            className="w-full hover:text-danger hover:bg-danger-subtle"
            data-testid="roster-leave"
          >
            {roster.leave === "project" ? words.word("leave.action") : t("lists.membershipPanel.leaveList")}
          </Button>
        </div>
      )}

      {departing && (
        <DepartureConfirm
          project={project}
          person={departing}
          userId={userId}
          words={words}
          onCancel={() => setDeparting(null)}
          onDone={() => {
            setDeparting(null)
            void refreshLoadedProjects()
            if (departing.id === userId) onLeftProject?.()
            else void refresh()
          }}
        />
      )}
    </div>
  )
}
