"use client"

import { useTranslations } from "@/lib/i18n/client"
import { useState, useEffect, useCallback, useRef } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Card } from "@/components/ui/card"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Badge } from "@/components/ui/badge"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Users, Plus, MoreHorizontal, Mail, UserCheck, UserMinus, Crown, Shield, User as UserIcon, Eye, X } from "lucide-react"
import { useToast } from "@/hooks/use-toast"
import { UserLink } from "@/components/user-link"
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

/** The stored roles that have a label. Any other role is shown as stored. */
const LABELLED_ROLES = ['owner', 'admin', 'member', 'viewer']

interface ListMembersManagerProps {
  list: TaskList
  currentUser: User
  onUpdate?: (updatedList: TaskList) => void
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
}

export function ListMembersManager({ list, currentUser, onUpdate, onLeave }: ListMembersManagerProps) {
  const { t } = useTranslations()
  // `t` is a new function every render; loadMembers must not depend on it.
  const tRef = useRef(t)
  useEffect(() => { tRef.current = t })
  const [members, setMembers] = useState<Member[]>([])
  const [loading, setLoading] = useState(false)
  const [showInviteForm, setShowInviteForm] = useState(false)
  const [inviteEmail, setInviteEmail] = useState("")
  const [inviteRole, setInviteRole] = useState<"admin" | "member">("member")
  const { toast } = useToast()

  // Owner or admin — canonical helper, not an inline ownerId compare (task e2803305).
  const isAdmin = canUserManageList(currentUser, list as never)

  const loadMembers = useCallback(async () => {
    try {
      setLoading(true)
      
      const response = await fetch(`/api/v1/lists/${list.id}/members`, {
        credentials: 'include'
      })
      
      if (!response.ok) {
        if (response.status === 403) {
          // No permission to view members - silently return
          return
        }
        throw new Error('Failed to fetch members')
      }
      
      const data = await response.json()
      // v1 names a member's user by `id`; this component was written against
      // the legacy row's `user_id`, so without this no member linked to their
      // profile and role changes went to /members/undefined (AWTD-1419). A
      // pending invite's id is `invite_<id>`, not a user — it gets none.
      const rows: Array<Member & { id: string }> = data.members || []
      setMembers(rows.map(m => ({ ...m, user_id: m.user_id ?? (m.type === 'member' ? m.id : undefined) })))
    } catch (error) {
      console.error("Error loading members:", error)
      toast({
        title: tRef.current('messages.error'),
        description: tRef.current('lists.membersManager.loadFailed'),
        variant: "destructive",
      })
    } finally {
      setLoading(false)
    }
  }, [list.id, toast])

  useEffect(() => {
    loadMembers()
  }, [list.id, loadMembers])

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
    if (!inviteEmail.trim()) {
      toast({
        title: t('messages.error'),
        description: t('lists.membersManager.emailRequired'),
        variant: "destructive",
      })
      return
    }

    // Validate email format
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
    if (!emailRegex.test(inviteEmail)) {
      toast({
        title: t('messages.error'),
        description: t('lists.membersManager.emailInvalid'),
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


  const getRoleIcon = (role: string) => {
    switch (role) {
      case "owner":
        return <Crown className="w-4 h-4 text-category-amber" />
      case "admin":
        return <Shield className="w-4 h-4 text-brand" />
      case "member":
        return <UserIcon className="w-4 h-4 text-category-green" />
      case "viewer":
        return <Eye className="w-4 h-4 theme-text-muted" />
      default:
        return null
    }
  }

  const getRoleBadgeVariant = (role: string): "default" | "secondary" | "outline" => {
    switch (role) {
      case "owner":
        return "default"
      case "admin":
        return "secondary"
      case "member":
        return "outline"
      case "viewer":
        return "outline"
      default:
        return "outline"
    }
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
        <div className="mb-4 p-3 theme-bg-tertiary rounded-lg theme-border border">
          <h4 className="font-medium mb-3 theme-text-primary">{t('lists.membersManager.inviteTitle')}</h4>
          <div className="space-y-3">
            <div>
              <Label htmlFor="invite-email" className="text-sm theme-text-muted">{t('settingsPages.profileInfo.emailAddress')}</Label>
              <Input
                id="invite-email"
                type="email"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder={t('lists.membersManager.emailPlaceholder')}
                className="theme-input theme-border-input border theme-text-primary"
                autoFocus
              />
            </div>
            <div>
              <Label htmlFor="invite-role" className="text-sm theme-text-muted">{t('lists.membersManager.role')}</Label>
              <Select value={inviteRole} onValueChange={(value: "admin" | "member") => setInviteRole(value)}>
                <SelectTrigger className="theme-input theme-border-input border theme-text-primary">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="z-above-modal">
                  <SelectItem value="admin">{t('lists.membersManager.adminOption')}</SelectItem>
                  <SelectItem value="member">{t('lists.membersManager.memberOption')}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex space-x-2">
              <Button onClick={handleInviteUser} disabled={loading} size="sm">
                <Mail className="w-4 h-4 mr-2" />
                {t('lists.membersManager.sendInvitation')}
              </Button>
              <Button variant="outline" onClick={() => setShowInviteForm(false)} size="sm">
                {t('common.cancel')}
              </Button>
            </div>
          </div>
        </div>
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
          <>
            {members.map((member) => (
            <div key={member.user_id || member.email} className="flex flex-wrap items-center justify-between gap-2 p-2 theme-bg-tertiary rounded theme-border border">
              <div className="flex items-center space-x-2 min-w-0 flex-1">
                {/* For active members, use UserLink. For pending invites, show non-clickable */}
                {member.type === 'member' && member.user_id ? (
                  <UserLink
                    user={{
                      id: member.user_id,
                      name: member.name || null,
                      email: member.email,
                      image: member.image || null,
                      createdAt: member.created_at,
                    }}
                    showAvatar={true}
                    avatarSize="sm"
                    className="min-w-0"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        {/* Wraps, never cut: the end of an agent's name can be what tells it apart (ADEV-1414). */}
                        <span className="text-sm min-w-0 break-words">
                          {member.name || member.email}
                        </span>
                        {member.isAIAgent && (
                          <Badge variant="outline" className="text-xs px-1 py-0 text-agent border-agent shrink-0">
                            {t('lists.membersManager.aiBadge')}
                          </Badge>
                        )}
                      </div>
                      {member.name && !member.isAIAgent && (
                        <div className="text-xs theme-text-muted truncate">{member.email}</div>
                      )}
                    </div>
                  </UserLink>
                ) : (
                  <>
                    <Avatar className={`w-6 h-6 shrink-0 ${member.type === 'invite' ? 'opacity-60' : ''}`}>
                      <AvatarImage src="/placeholder.svg" />
                      <AvatarFallback className="text-xs">
                        {member.name?.charAt(0) || member.email?.charAt(0)}
                      </AvatarFallback>
                    </Avatar>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm theme-text-primary truncate">
                          {member.name || member.email}
                        </span>
                        {member.type === 'invite' && (
                          <Badge variant="outline" className="text-xs px-1 py-0 text-warning border-warning shrink-0">
                            {t('lists.membersManager.pending')}
                          </Badge>
                        )}
                      </div>
                      {member.name && (
                        <div className="text-xs theme-text-muted truncate">{member.email}</div>
                      )}
                    </div>
                  </>
                )}
              </div>
              
              <div className="flex items-center space-x-2 shrink-0">
                <div className="flex items-center space-x-1 text-xs theme-text-muted">
                  {getRoleIcon(member.role)}
                  <span className="capitalize">{LABELLED_ROLES.includes(member.role) ? t(`lists.membersManager.roles.${member.role}`) : member.role}</span>
                </div>
                
                {(isAdmin || member.user_id === currentUser.id) && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="sm" className="theme-text-muted hover:theme-text-primary p-1">
                        <MoreHorizontal className="w-5 h-5" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="z-above-modal" onCloseAutoFocus={handleMenuCloseAutoFocus}>
                      {isAdmin && member.user_id !== currentUser.id && (
                        <>
                          {member.type === 'member' && (
                            <>
                              {member.role !== "admin" && (
                                <DropdownMenuItem onClick={(e) => {
                                  e.preventDefault()
                                  e.stopPropagation()
                                  handleUpdateMemberRole(member.user_id!, "admin")
                                }}>
                                  <Shield className="w-4 h-4 mr-2" />
                                  {t('lists.membersManager.makeAdmin')}
                                </DropdownMenuItem>
                              )}
                              {member.role !== "member" && (
                                <DropdownMenuItem onClick={(e) => {
                                  e.preventDefault()
                                  e.stopPropagation()
                                  handleUpdateMemberRole(member.user_id!, "member")
                                }}>
                                  <UserCheck className="w-4 h-4 mr-2" />
                                  {t('lists.membersManager.makeMember')}
                                </DropdownMenuItem>
                              )}
                            </>
                          )}
                          {member.type === 'invite' && (
                            <>
                              {member.role !== "admin" && (
                                <DropdownMenuItem onClick={(e) => {
                                  e.preventDefault()
                                  e.stopPropagation()
                                  handleUpdateInviteRole(member.email, "admin")
                                }}>
                                  <Shield className="w-4 h-4 mr-2" />
                                  {t('lists.membersManager.makeAdmin')}
                                </DropdownMenuItem>
                              )}
                              {member.role !== "member" && (
                                <DropdownMenuItem onClick={(e) => {
                                  e.preventDefault()
                                  e.stopPropagation()
                                  handleUpdateInviteRole(member.email, "member")
                                }}>
                                  <UserCheck className="w-4 h-4 mr-2" />
                                  {t('lists.membersManager.makeMember')}
                                </DropdownMenuItem>
                              )}
                            </>
                          )}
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
                      )}
                      
                      {member.user_id === currentUser.id && canCurrentUserLeave() && (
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
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
            </div>
          ))}
          </>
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