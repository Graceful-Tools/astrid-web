"use client"

import { useTranslations } from "@/lib/i18n/client"
import { useState, useEffect, useCallback, useRef, type Dispatch, type SetStateAction } from "react"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { Users, Plus, UserCheck, UserMinus, Crown, Shield, User as UserIcon } from "lucide-react"
import { InviteMemberForm, inviteEmailProblem } from "@/components/list-admin/InviteMemberForm"
import { MemberRow } from "@/components/list-admin/MemberRow"
import { ProjectRoster } from "@/components/list-admin/ProjectRoster"
import { useFeatureFlags } from "@/contexts/feature-flag-context"
import { ApiError } from "@/lib/api"
import { drawnRoster, fetchListMembers, fetchProjectMembers, projectRoster, type DrawnRoster } from "@/lib/list-roster"
import { PROJECT_MEMBERS_FEATURE_KEY } from "@/lib/project-members-shared"
import { useToast } from "@/hooks/use-toast"
import type { TaskList, User } from "@/types/task"
import { canUserManageList } from "@/lib/list-permissions"

// New unified member type (matching quote_vote approach)
interface Member {
  id: string
  user_id?: string
  list_id: string
  role: string
  email: string
  name?: string
  image?: string | null
  isAIAgent?: boolean
  created_at: Date
  updated_at?: Date
  type: 'member' | 'invite'
}

interface ListMembersManagerProps {
  /** Whose people these are: one list's, or a project's (ADEV-1684). */
  list?: TaskList
  project?: { id: string; name: string }
  currentUser: Pick<User, "id">
  /** A new number reads the people again, after an agent joined or left. */
  version?: number
  /**
   * Leave this list. Supplied by the caller so there is ONE implementation
   * (task 9377bc2c).
   *
   * This component used to leave by itself: POST the endpoint, update the
   * roster optimistically, then hand the parent a `userLeft` flag under a
   * comment reading "redirect user away from list". Nothing anywhere read that
   * flag, so leaving from a roster row told you it had worked and left you
   * sitting on a list you were no longer a member of — while the panel's own
   * Leave button, in the same modal, went through the controller and navigated
   * away properly.
   */
  onLeave?: (list: TaskList) => void
  /** The reader left the project, or the one this list is in, and the lists it gave them (ADEV-1582). */
  onLeftProject?: () => void
  /** The people by where they are from, once read; null for a list whose people are its own alone. */
  onRoster?: (roster: DrawnRoster | null) => void
  canEditSettings?: boolean
}

/**
 * The people of a list or of a project. Anyone who is here through a project is drawn by
 * ProjectRoster; a list in no project keeps the roster below.
 */
export function ListMembersManager({ list, project, currentUser, version = 0, onLeave, onLeftProject, onRoster, canEditSettings = false }: ListMembersManagerProps) {
  const { t } = useTranslations()
  const { toast } = useToast()
  // New on every render, and loadMembers must not depend on them.
  const latest = useRef({ t, toast, list, onRoster })
  useEffect(() => { latest.current = { t, toast, list, onRoster } })
  const [members, setMembers] = useState<Member[]>([])
  const showsProjectPeople = useFeatureFlags().isEnabled(PROJECT_MEMBERS_FEATURE_KEY)
  const [roster, setRoster] = useState<DrawnRoster | null>(null)
  const [failed, setFailed] = useState(false)
  const listId = list?.id
  const projectId = project?.id
  const projectName = project?.name ?? ""

  const loadMembers = useCallback(async () => {
    const draw = (next: DrawnRoster | null) => {
      setRoster(next)
      latest.current.onRoster?.(next)
    }
    try {
      if (projectId) {
        draw(projectRoster({ id: projectId, name: projectName }, await fetchProjectMembers(projectId), currentUser.id))
        setFailed(false)
        return
      }
      if (!listId) return
      const data = await fetchListMembers(listId)
      // v1 names a member's user by `id`; this component was written against
      // the legacy row's `user_id`, so without this no member linked to their
      // profile and role changes went to /members/undefined (AWTD-1419). A
      // pending invite's id is `invite_<id>`, not a user — it gets none.
      const rows = (data.members ?? []) as unknown as Member[]
      const { id, privacy, publicListType, listType } = latest.current.list!
      draw(showsProjectPeople ? drawnRoster({ id, privacy, publicListType, listType }, data, currentUser.id) : null)
      setMembers(rows.map(m => ({ ...m, user_id: m.user_id ?? (m.type === 'member' ? m.id : undefined) })))
    } catch (error) {
      // Somebody who may not see a list's members is told nothing.
      if (!projectId && error instanceof ApiError && error.status === 403) return
      console.error("Error loading members:", error)
      setFailed(true)
      if (projectId) return
      latest.current.toast({
        title: latest.current.t('messages.error'),
        description: latest.current.t('lists.membersManager.loadFailed'),
        variant: "destructive",
      })
    }
  }, [listId, projectId, projectName, showsProjectPeople, currentUser.id])

  useEffect(() => {
    void loadMembers()
  }, [loadMembers, version])

  if (roster) {
    return (
      <ProjectRoster
        listId={listId}
        userId={currentUser.id}
        roster={roster}
        reload={loadMembers}
        // Somebody who runs the place has Leave in their own row's menu.
        leaveButton={project ? !roster.canAddToProject : !canEditSettings}
        onLeaveList={list && onLeave ? () => onLeave(list) : undefined}
        onLeftProject={onLeftProject}
      />
    )
  }
  if (!list) {
    return failed ? <p role="alert" className="text-sm text-danger">{t('lists.membersManager.loadFailed')}</p> : null
  }
  return (
    <ListPeople
      list={list}
      currentUser={currentUser}
      members={members}
      setMembers={setMembers}
      reload={loadMembers}
      onLeave={onLeave}
    />
  )
}

type ListPeopleProps = Pick<ListMembersManagerProps, "currentUser" | "onLeave"> & {
  list: TaskList
  members: Member[]
  setMembers: Dispatch<SetStateAction<Member[]>>
  reload: () => Promise<void>
}

/** The people of a list whose people are its own alone. */
function ListPeople({ list, currentUser, members, setMembers, reload: loadMembers, onLeave }: ListPeopleProps) {
  const { t } = useTranslations()
  const [loading, setLoading] = useState(false)
  const [showInviteForm, setShowInviteForm] = useState(false)
  const [inviteEmail, setInviteEmail] = useState("")
  const [inviteRole, setInviteRole] = useState<"admin" | "member">("member")
  const { toast } = useToast()

  // Owner or admin — canonical helper, not an inline ownerId compare (task e2803305).
  const isAdmin = canUserManageList(currentUser, list as never)

  // Check if current user can leave the list
  const canCurrentUserLeave = () => {
    const currentUserMember = members.find(m => m.user_id === currentUser.id)
    if (!currentUserMember) return false

    // Admin role on the loaded member row, or owner/admin per the canonical helper.
    const isCurrentUserAdmin =
      currentUserMember.role === 'admin' || canUserManageList(currentUser, list as never)

    // If user is not an admin, they can always leave
    if (!isCurrentUserAdmin) return true

    // If user is an admin, check if they're the last admin
    const adminMembers = members.filter(m => m.role === 'admin' && m.type === 'member')

    // Count owner as admin if they're not already counted in the members table.
    // This asks whether the OWNER has an admin row — a question about the member
    // list's shape, not a permission check on the current user, so it stays an
    // id comparison. Extracted to a local so it reads as such (task e2803305).
    const ownerId = list.ownerId
    const ownerIsAdminMember = members.some(m => m.user_id === ownerId && m.role === 'admin')
    const totalAdmins = adminMembers.length + (ownerId && !ownerIsAdminMember ? 1 : 0)

    // Can leave if there are other admins
    return totalAdmins > 1
  }

  const handleInviteUser = async () => {
    const problem = inviteEmailProblem(inviteEmail)
    if (problem) {
      toast({
        title: t('messages.error'),
        description: t(problem),
        variant: "destructive",
      })
      return
    }

    const tempMemberId = `temp-${Date.now()}`
    const newMember: Member = {
      id: tempMemberId,
      list_id: list.id,
      email: inviteEmail.trim(),
      role: inviteRole,
      created_at: new Date(),
      type: 'invite',
      // No user_id or name since this is an invite
    }

    try {
      setLoading(true)
      
      // 1. OPTIMISTIC UPDATE: Add member immediately to UI
      setMembers(prevMembers => [...prevMembers, newMember])
      setInviteEmail("")
      setShowInviteForm(false)
      
      // Show optimistic success immediately
      toast({
        title: t('lists.membersManager.successTitle'),
        description: t('lists.membersManager.invitationSent'),
      })
      
      // 2. API CALL: Send the actual request
      const response = await fetch(`/api/v1/lists/${list.id}/members`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: inviteEmail.trim(),
          role: inviteRole,
        }),
      })

      if (!response.ok) {
        const error = await response.json()
        throw new Error(error.error || t('lists.membersManager.addFailed'))
      }

      // 3. SYNC: Replace temp member with real data
      await loadMembers()
    } catch (error) {
      console.error("Error adding member:", error)
      
      // 4. ROLLBACK: Remove the optimistic member on error
      setMembers(prevMembers => 
        prevMembers.filter(member => member.id !== tempMemberId)
      )
      
      // Restore form state
      setInviteEmail(inviteEmail.trim())
      
      toast({
        title: t('messages.error'),
        description: error instanceof Error ? error.message : t('lists.membersManager.addFailed'),
        variant: "destructive",
      })
    } finally {
      setLoading(false)
    }
  }

  const handleRemoveMember = async (memberIdOrEmail: string, isInvitation: boolean = false) => {
    const member = members.find(m => 
      (m.user_id && m.user_id === memberIdOrEmail) || 
      m.email === memberIdOrEmail
    )
    
    if (!member) {
      toast({
        title: t('messages.error'),
        description: t('listSettings.admin.memberNotFound'),
        variant: "destructive",
      })
      return
    }

    try {
      setLoading(true)
      
      // 1. OPTIMISTIC UPDATE: Remove member immediately from UI
      setMembers(prevMembers => prevMembers.filter(m => {
        if (m.user_id && memberIdOrEmail && !isNaN(Number(memberIdOrEmail))) {
          return m.user_id !== memberIdOrEmail
        }
        return m.email !== memberIdOrEmail
      }))

      // Show optimistic success immediately
      toast({
        title: t('lists.membersManager.successTitle'),
        description: t(member.type === 'invite' ? 'lists.membersManager.invitationCancelled' : 'lists.membersManager.memberRemoved'),
      })

      // 2. API CALL: Send the actual request
      // v1 splits these across two resources rather than one endpoint with an
      // isInvitation flag: a member is addressed by userId in the path, a
      // pending invitation has no userId and is addressed by email in the
      // body. Branch on which one this is. (Task dc143ab2)
      const response = member.type === 'invite'
        ? await fetch(`/api/v1/lists/${list.id}/invitations`, {
            method: "DELETE",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: member.email }),
          })
        : await fetch(`/api/v1/lists/${list.id}/members/${memberIdOrEmail}`, {
            method: "DELETE",
          })

      if (!response.ok) {
        const error = await response.json()
        throw new Error(error.error || t('lists.membersManager.removeFailed'))
      }
    } catch (error) {
      console.error("Error removing member:", error)
      
      // 3. ROLLBACK: Restore the member on error
      setMembers(prevMembers => [...prevMembers, member])
      
      toast({
        title: t('messages.error'),
        description: error instanceof Error ? error.message : t('lists.membersManager.removeFailed'),
        variant: "destructive",
      })
    } finally {
      setLoading(false)
    }
  }

  const handleUpdateMemberRole = async (userId: string, newRole: "admin" | "member") => {
    const targetMember = members.find(member => member.user_id === userId)
    if (!targetMember) {
      toast({
        title: t('messages.error'),
        description: t('listSettings.admin.memberNotFound'),
        variant: "destructive",
      })
      return
    }

    const oldRole = targetMember.role

    try {
      setLoading(true)
      
      // 1. OPTIMISTIC UPDATE: Update role immediately in UI
      setMembers(prevMembers => prevMembers.map(member => 
        member.user_id === userId 
          ? { ...member, role: newRole }
          : member
      ))

      // Show optimistic success immediately
      toast({
        title: t('lists.membersManager.successTitle'),
        description: t(newRole === 'admin' ? 'lists.membersManager.roleUpdatedAdmin' : 'lists.membersManager.roleUpdatedMember'),
      })
      
      // 2. API CALL: Send the actual request
      // A real member: addressed by userId in the path. (Task dc143ab2)
      const response = await fetch(`/api/v1/lists/${list.id}/members/${userId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: newRole }),
      })

      if (!response.ok) {
        const error = await response.json()
        throw new Error(error.error || t('lists.membersManager.updateRoleFailed'))
      }
    } catch (error) {
      console.error("Error updating member role:", error)
      
      // 3. ROLLBACK: Restore the original role on error
      setMembers(prevMembers => prevMembers.map(member => 
        member.user_id === userId 
          ? { ...member, role: oldRole }
          : member
      ))
      
      toast({
        title: t('messages.error'),
        description: error instanceof Error ? error.message : t('lists.membersManager.updateRoleFailed'),
        variant: "destructive",
      })
    } finally {
      setLoading(false)
    }
  }

  /**
   * Hand the leave off to the caller, which owns the whole consequence —
   * removing the list from state, navigating away, and the toast.
   *
   * `canCurrentUserLeave()` above stays here on purpose: it decides whether to
   * OFFER the control, and it is the last-admin guard the panel's own Leave
   * button never had.
   */
  const handleLeaveList = () => {
    onLeave?.(list)
  }

  // Leave is chosen from a modal row menu, and the caller answers with a
  // confirm (AWTD-1594). Opening it while the menu is still mounted puts two
  // focus traps on the page that hand focus back and forth, so the choice is
  // held until the menu has closed and returned focus to its trigger — which
  // is also where the confirm then sends focus back on dismissal.
  const leaveChosenRef = useRef(false)
  const handleMenuCloseAutoFocus = () => {
    if (!leaveChosenRef.current) return
    leaveChosenRef.current = false
    setTimeout(handleLeaveList, 0)
  }

  const handleUpdateInviteRole = async (email: string, newRole: "admin" | "member") => {
    const targetInvite = members.find(member => member.email === email && member.type === 'invite')
    if (!targetInvite) {
      toast({
        title: t('messages.error'),
        description: t('invitePage.notFound'),
        variant: "destructive",
      })
      return
    }

    const oldRole = targetInvite.role

    try {
      setLoading(true)
      
      // 1. OPTIMISTIC UPDATE: Update role immediately in UI
      setMembers(prevMembers => prevMembers.map(member => 
        member.email === email && member.type === 'invite'
          ? { ...member, role: newRole }
          : member
      ))

      // Show optimistic success immediately
      toast({
        title: t('lists.membersManager.successTitle'),
        description: t(newRole === 'admin' ? 'lists.membersManager.inviteRoleUpdatedAdmin' : 'lists.membersManager.inviteRoleUpdatedMember'),
      })

      // 2. API CALL: Send the actual request
      // A pending invitation: no userId, addressed by email on its own
      // resource. (Task dc143ab2)
      const response = await fetch(`/api/v1/lists/${list.id}/invitations`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, role: newRole }),
      })

      if (!response.ok) {
        const error = await response.json()
        throw new Error(error.error || t('lists.membersManager.updateInviteRoleFailed'))
      }
    } catch (error) {
      console.error("Error updating invitation role:", error)
      
      // 3. ROLLBACK: Restore the original role on error
      setMembers(prevMembers => prevMembers.map(member => 
        member.email === email && member.type === 'invite'
          ? { ...member, role: oldRole }
          : member
      ))
      
      toast({
        title: t('messages.error'),
        description: error instanceof Error ? error.message : t('lists.membersManager.updateInviteRoleFailed'),
        variant: "destructive",
      })
    } finally {
      setLoading(false)
    }
  }


  const roleItem = (role: "admin" | "member", choose: () => void) => (
    <DropdownMenuItem onClick={(e) => {
      e.preventDefault()
      e.stopPropagation()
      choose()
    }}>
      {role === "admin" ? <Shield className="w-4 h-4 mr-2" /> : <UserCheck className="w-4 h-4 mr-2" />}
      {t(role === "admin" ? 'lists.membersManager.makeAdmin' : 'lists.membersManager.makeMember')}
    </DropdownMenuItem>
  )

  const menuFor = (member: Member) => {
    if (member.user_id === currentUser.id) {
      return canCurrentUserLeave() ? (
        <DropdownMenuItem
          // onSelect without preventDefault, so the menu CLOSES:
          // leaving now opens a confirm (AWTD-1594), and a modal
          // menu left open sits above it holding focus and
          // pointer events.
          onSelect={() => { leaveChosenRef.current = true }}
          className="text-danger hover:text-danger/80"
        >
          <UserMinus className="w-4 h-4 mr-2" />
          {t('lists.membersManager.leave')}
        </DropdownMenuItem>
      ) : null
    }
    if (!isAdmin) return null
    const setRole = (role: "admin" | "member") =>
      member.type === 'invite' ? handleUpdateInviteRole(member.email, role) : handleUpdateMemberRole(member.user_id!, role)
    return (
      <>
        {member.role !== "admin" && roleItem("admin", () => void setRole("admin"))}
        {member.role !== "member" && roleItem("member", () => void setRole("member"))}
        <DropdownMenuItem
          onClick={(e) => {
            e.preventDefault()
            e.stopPropagation()
            handleRemoveMember(member.user_id || member.email)
          }}
          className="text-danger hover:text-danger/80"
        >
          <UserMinus className="w-4 h-4 mr-2" />
          {t(member.type === 'invite' ? 'lists.membersManager.cancelInvite' : 'lists.membersManager.remove')}
        </DropdownMenuItem>
      </>
    )
  }

  return (
    <div className="theme-bg-secondary rounded-lg p-2 theme-border border">
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center space-x-2">
          <Users className="w-4 h-4 theme-text-muted" />
          <Label className="text-sm theme-text-muted">
            {t('lists.membersManager.membersCount', { count: String(members.length) })}
          </Label>
        </div>
        {isAdmin && (
          <Button
            onClick={() => setShowInviteForm(!showInviteForm)}
            data-testid="list-members-invite"
            aria-label={t('lists.membersManager.invite')}
            size="sm"
            variant="ghost"
            className="theme-text-muted hover:theme-text-primary p-1"
          >
            <Plus className="w-4 h-4" />
          </Button>
        )}
      </div>

      {showInviteForm && (
        <InviteMemberForm
          email={inviteEmail}
          onEmail={setInviteEmail}
          role={inviteRole}
          onRole={setInviteRole}
          busy={loading}
          onSubmit={handleInviteUser}
          onCancel={() => setShowInviteForm(false)}
        />
      )}

      <div className="space-y-2">
        {members.length === 0 ? (
          <div className="text-center py-6 theme-text-muted">
            <Users className="w-8 h-8 mx-auto mb-2 opacity-50" />
            <p className="text-sm">{t('lists.membersManager.empty')}</p>
            {isAdmin && (
              <p className="text-xs">{t('lists.membersManager.emptyHint')}</p>
            )}
          </div>
        ) : (
          members.map((member) => (
            <MemberRow
              key={member.user_id || member.email}
              person={{ ...member, userId: member.type === 'member' ? member.user_id : undefined, invited: member.type === 'invite' }}
              role={member.role}
              menu={menuFor(member)}
              onMenuCloseAutoFocus={handleMenuCloseAutoFocus}
            />
          ))
        )}
      </div>

      {list.privacy === "SHARED" && (
        <div className="mt-4 p-3 bg-brand-subtle rounded-lg">
          <h4 className="font-medium text-brand mb-2 text-sm">
            {t('lists.membersManager.permissionLevels')}
          </h4>
          <div className="space-y-1 text-xs text-theme-primary">
            <div className="flex items-center space-x-2">
              <Crown className="w-3 h-3" />
              <span><strong>{t('lists.owner')}:</strong> {t('lists.membersManager.ownerCan')}</span>
            </div>
            <div className="flex items-center space-x-2">
              <Shield className="w-3 h-3" />
              <span><strong>{t('lists.admin')}:</strong> {t('lists.membersManager.adminCan')}</span>
            </div>
            <div className="flex items-center space-x-2">
              <UserIcon className="w-3 h-3" />
              <span><strong>{t('lists.member')}:</strong> {t('lists.membersManager.memberCan')}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}