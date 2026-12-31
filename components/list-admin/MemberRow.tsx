"use client"

/**
 * One person on a list, or one invitation still waiting: photo, name, address, role and the row's
 * menu. The one row the Membership tab draws, for a list in a project and for any other (ADEV-1582).
 * What the menu offers is the caller's.
 */
import type { ReactNode } from "react"
import { Crown, Eye, MoreHorizontal, Shield, User as UserIcon } from "lucide-react"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { UserLink } from "@/components/user-link"
import { useTranslations } from "@/lib/i18n/client"
import { getUserDisplay } from "@/lib/user-display"

/** The stored roles that have a label. Any other role is shown as stored. */
const LABELLED_ROLES = ["owner", "admin", "member", "viewer"]

export interface MemberRowPerson {
  /** The account, or undefined for an invitation. */
  userId?: string
  name?: string | null
  /** Absent for somebody whose address the reader may not see. */
  email?: string
  image?: string | null
  isAIAgent?: boolean
  invited?: boolean
}

interface MemberRowProps {
  person: MemberRowPerson
  role: string
  /** A second fact about their role, "Admin on this list". */
  note?: string | null
  /** The menu's items. Without any there is no menu. */
  menu?: ReactNode
  onMenuCloseAutoFocus?: () => void
}

function RoleIcon({ role }: { role: string }) {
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

export function MemberRow({ person, role, note, menu, onMenuCloseAutoFocus }: MemberRowProps) {
  const { t } = useTranslations()
  const shown = getUserDisplay({ name: person.name ?? null, email: person.email })

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 p-2 theme-bg-tertiary rounded theme-border border" data-testid="list-member-row">
      <div className="flex items-center space-x-2 min-w-0 flex-1">
        {/* An account opens its profile; an invitation has none. */}
        {person.userId ? (
          <UserLink
            user={{
              id: person.userId,
              name: person.name || null,
              email: person.email ?? "",
              image: person.image || null,
              createdAt: new Date(0),
            }}
            showAvatar={true}
            avatarSize="sm"
            className="min-w-0"
          >
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                {/* Wraps, never cut: the end of an agent's name can be what tells it apart (ADEV-1414). */}
                <span className="text-sm min-w-0 break-words">{shown}</span>
                {person.isAIAgent && (
                  <Badge variant="outline" className="text-xs px-1 py-0 text-agent border-agent shrink-0">
                    {t("lists.membersManager.aiBadge")}
                  </Badge>
                )}
              </div>
              {person.name && person.email && !person.isAIAgent && (
                <div className="text-xs theme-text-muted truncate">{person.email}</div>
              )}
            </div>
          </UserLink>
        ) : (
          <>
            <Avatar className={`w-6 h-6 shrink-0 ${person.invited ? "opacity-60" : ""}`}>
              <AvatarImage src="/placeholder.svg" />
              <AvatarFallback className="text-xs">{shown.charAt(0)}</AvatarFallback>
            </Avatar>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm theme-text-primary truncate">{shown}</span>
                {person.invited && (
                  <Badge variant="outline" className="text-xs px-1 py-0 text-warning border-warning shrink-0">
                    {t("lists.membersManager.pending")}
                  </Badge>
                )}
              </div>
              {person.name && person.email && <div className="text-xs theme-text-muted truncate">{person.email}</div>}
            </div>
          </>
        )}
      </div>

      <div className="flex items-center space-x-2 shrink-0">
        <div className="text-xs theme-text-muted">
          <div className="flex items-center justify-end space-x-1">
            <RoleIcon role={role} />
            <span className="capitalize">{LABELLED_ROLES.includes(role) ? t(`lists.membersManager.roles.${role}`) : role}</span>
          </div>
          {note && <div className="text-right">{note}</div>}
        </div>

        {menu && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" className="theme-text-muted hover:theme-text-primary p-1" aria-label={`${t("common.more")}: ${shown}`}>
                <MoreHorizontal className="w-5 h-5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="z-above-modal" onCloseAutoFocus={onMenuCloseAutoFocus}>
              {menu}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </div>
  )
}
