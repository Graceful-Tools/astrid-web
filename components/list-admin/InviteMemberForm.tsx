"use client"

/**
 * The Membership tab's "Invite New Member" form (ADEV-1582 took it out of list-members-manager.tsx so
 * a list in a project can ask where, passed as children).
 */
import type { ReactNode } from "react"
import { Mail } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useTranslations } from "@/lib/i18n/client"

export type InviteRole = "admin" | "member"

/** The string key for what is wrong with the address, or null when it can be sent. */
export function inviteEmailProblem(email: string): string | null {
  if (!email.trim()) return "lists.membersManager.emailRequired"
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ? null : "lists.membersManager.emailInvalid"
}

interface InviteMemberFormProps {
  email: string
  onEmail: (email: string) => void
  role: InviteRole
  onRole: (role: InviteRole) => void
  busy: boolean
  onSubmit: () => void
  onCancel: () => void
  children?: ReactNode
}

export function InviteMemberForm({ email, onEmail, role, onRole, busy, onSubmit, onCancel, children }: InviteMemberFormProps) {
  const { t } = useTranslations()
  return (
    <div className="mb-4 p-3 theme-bg-tertiary rounded-lg theme-border border">
      <h4 className="font-medium mb-3 theme-text-primary">{t("lists.membersManager.inviteTitle")}</h4>
      <div className="space-y-3">
        <div>
          <Label htmlFor="invite-email" className="text-sm theme-text-muted">{t("settingsPages.profileInfo.emailAddress")}</Label>
          <Input
            id="invite-email"
            type="email"
            value={email}
            onChange={(e) => onEmail(e.target.value)}
            placeholder={t("lists.membersManager.emailPlaceholder")}
            className="theme-input theme-border-input border theme-text-primary"
            autoFocus
          />
        </div>
        <div>
          <Label htmlFor="invite-role" className="text-sm theme-text-muted">{t("lists.membersManager.role")}</Label>
          <Select value={role} onValueChange={(value: InviteRole) => onRole(value)}>
            <SelectTrigger className="theme-input theme-border-input border theme-text-primary">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="z-above-modal">
              <SelectItem value="admin">{t("lists.membersManager.adminOption")}</SelectItem>
              <SelectItem value="member">{t("lists.membersManager.memberOption")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {children}
        <div className="flex space-x-2">
          <Button onClick={onSubmit} disabled={busy} size="sm">
            <Mail className="w-4 h-4 mr-2" />
            {t("lists.membersManager.sendInvitation")}
          </Button>
          <Button variant="outline" onClick={onCancel} size="sm">
            {t("common.cancel")}
          </Button>
        </div>
      </div>
    </div>
  )
}
