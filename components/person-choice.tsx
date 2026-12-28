"use client"

/**
 * One person or agent in a "who" picker (ADEV-961): avatar, name, and the line
 * under it.
 *
 * The options sheet and task details' search each drew this themselves, with
 * different initials and their own "not connected" wording for an agent that
 * cannot take tasks yet. Two sizes of one row: `sheet` for a thumb, `menu` for
 * the search dropdown. The caller owns the container (a button, a menu item)
 * and what a pick does.
 */
import * as React from "react"
import Link from "next/link"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { getInitials } from "@/lib/initials"
import { isAssignable, type AssignableUser } from "@/lib/assignable-users"
import { agentLabel, agentOwnerLine, agentRefusalText } from "@/lib/custom-agents/agent-copy"
import { useTranslations } from "@/lib/i18n/client"

interface PersonChoiceProps {
  user: AssignableUser
  size: 'sheet' | 'menu'
  /** The line under the name for someone who can be picked. */
  detail?: React.ReactNode
  /** Shown beside the name, e.g. the "member" badge. */
  badge?: React.ReactNode
  /** Extra lines under the detail, e.g. an access warning. */
  children?: React.ReactNode
}

export function PersonChoice({ user, size, detail, badge, children }: PersonChoiceProps) {
  const { t } = useTranslations()
  const assignable = isAssignable(user)
  const sheet = size === 'sheet'
  // Somebody's own agent is named among the people on this list, so two Jons are told apart (ADEV-1381).
  const label = (user.agent && agentLabel(t, user.agent)) || user.name || user.email
  // One the viewer may not give work to says why. Connecting is its owner's business, so no link.
  const refusal = user.agent ? agentRefusalText(t, user.agent) : null
  const notConnected = !assignable && !refusal
  const line = (user.agent && agentOwnerLine(t, user.agent)) || detail

  return (
    <>
      <Avatar className={`${sheet ? 'w-9 h-9' : 'w-6 h-6'} ${assignable ? '' : 'grayscale'}`}>
        <AvatarImage src={user.image || undefined} alt={label} />
        <AvatarFallback className={sheet ? 'text-xs bg-[rgb(var(--theme-accent))] text-[rgb(var(--theme-accent-text))]' : undefined}>
          {getInitials(label)}
        </AvatarFallback>
      </Avatar>
      <div className="flex-1 text-left min-w-0">
        <div className="flex items-center space-x-2">
          <div className={`text-sm truncate ${sheet ? `font-medium ${assignable ? 'text-theme-primary' : 'text-theme-muted'}` : ''}`}>
            {label}
          </div>
          {badge}
        </div>
        {assignable && line ? <div className="text-xs text-theme-muted truncate">{line}</div> : null}
        {refusal ? <div className="text-xs text-theme-muted">{refusal}</div> : null}
        {notConnected && (
          /* Menu size keeps the Connect link on this line, so it wraps rather
             than clip the one action that fixes the row (PR #1400 review). */
          <div className={`text-xs text-theme-muted ${sheet ? 'truncate' : ''}`}>
            {t('settingsPages.aiAgents.hub.notConnected')}
            {sheet ? null : (
              <>
                {' · '}
                <AgentConnectLink />
              </>
            )}
          </div>
        )}
        {children}
      </div>
      {notConnected && sheet ? <AgentConnectLink className="text-xs shrink-0" /> : null}
    </>
  )
}

/** Where an agent with no connection gets one. A tap here never picks the row. */
function AgentConnectLink({ className = '' }: { className?: string }) {
  const { t } = useTranslations()
  return (
    <Link
      href="/settings/agents-connections"
      className={`text-brand hover:underline ${className}`}
      onClick={event => event.stopPropagation()}
    >
      {t('tasks.agentConnectToUse')}
    </Link>
  )
}
