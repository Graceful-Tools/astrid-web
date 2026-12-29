"use client"

import React from "react"
import { CheckCheck, Loader2 } from "lucide-react"
import { useTranslations } from "@/lib/i18n/client"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { cn } from "@/lib/utils"
import type { NotificationKind } from "@/lib/notifications"

/*
 * The bell's popover and its list. Not first-load JS: NotificationBell loads this module with
 * import() after hydration, or on the first tap, so Radix Popover stays out of every
 * TaskManager route's first load (ADEV-911).
 */

const NOTIFICATION_KIND_KEYS: Record<NotificationKind, string> = {
  assigned: "notificationBell.kinds.assigned",
  mentioned: "notificationBell.kinds.mentioned",
  replied: "notificationBell.kinds.replied",
  commented: "notificationBell.kinds.commented",
  status_changed: "notificationBell.kinds.statusChanged",
  completed: "tasks.completed",
  agent_quiet: "notificationBell.kinds.agentQuiet",
}

/** The same, naming who did it (ADEV-1433). A kind that is not here keeps its plain words. */
const NOTIFICATION_FROM_KEYS: Partial<Record<NotificationKind, string>> = {
  assigned: "notificationBell.from.assigned",
  mentioned: "notificationBell.from.mentioned",
  replied: "notificationBell.from.replied",
  commented: "notificationBell.from.commented",
}

export type NotificationItem = {
  id: string
  kind: NotificationKind
  readAt: string | null
  createdAt: string
  /** Who caused it, named as the server says to draw it. Null when it cannot say. */
  actor?: { id: string; name: string } | null
  task?: {
    id: string
    identifier: string | null
    title: string
    completed: boolean
  } | null
}

/** Where tapping a notification goes: the task it is about (ADEV-917). `/t/KEY-N` picks the task's list. */
function notificationTaskHref(task: NotificationItem["task"]): string | null {
  if (!task) return null
  return task.identifier ? `/t/${encodeURIComponent(task.identifier)}` : `/?task=${encodeURIComponent(task.id)}`
}

function formatCreatedAt(value: string): string {
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value))
}

export type NotificationBellPopoverProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  align: "start" | "center" | "end"
  /** The bell button, drawn by NotificationBell so it looks the same before this module loads. */
  trigger: React.ReactElement
  loading: boolean
  error: { key: string; status?: string } | null
  notifications: NotificationItem[]
  unreadCount: number
  onMarkAllRead: () => void
  onNavigate: (href: string) => void
}

export function NotificationBellPopover({
  open,
  onOpenChange,
  align,
  trigger,
  loading,
  error,
  notifications,
  unreadCount,
  onMarkAllRead,
  onNavigate,
}: NotificationBellPopoverProps) {
  const { t } = useTranslations()
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      {/* No taller than the room below the bell: on a short screen the list gives way and scrolls. */}
      <PopoverContent
        align={align}
        collisionPadding={8}
        className="flex max-h-(--radix-popover-content-available-height) w-popover-wide flex-col overflow-hidden p-0"
      >
        <div className="flex shrink-0 items-center justify-between border-b py-2 pl-5 pr-3">
          <div className="text-base font-semibold">{t('settings.notifications')}</div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 px-2 text-sm"
            onClick={onMarkAllRead}
            disabled={unreadCount === 0}
          >
            <CheckCheck className="mr-1 h-4 w-4" />
            {t('notificationBell.markAllRead')}
          </Button>
        </div>

        <div className="max-h-144 min-h-0 overflow-y-auto">
          {loading ? (
            <div className="flex items-center justify-center py-8 text-sm text-muted-foreground">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              {t('messages.loading')}
            </div>
          ) : error ? (
            <div className="px-5 py-4 text-sm text-danger">{t(error.key, error.status ? { status: error.status } : undefined)}</div>
          ) : notifications.length === 0 ? (
            <div className="px-5 py-8 text-center text-sm text-muted-foreground">
              {t('notificationBell.allCaughtUp')}
            </div>
          ) : (
            <ul className="divide-y">
              {notifications.map(notification => {
                const href = notificationTaskHref(notification.task)
                const fromKey = NOTIFICATION_FROM_KEYS[notification.kind]
                const row = (
                  <>
                    <div className="break-words font-medium">
                      {fromKey && notification.actor?.name
                        ? t(fromKey, { name: notification.actor.name })
                        : t(NOTIFICATION_KIND_KEYS[notification.kind])}
                    </div>
                    <div className="line-clamp-2 break-words text-muted-foreground">
                      {notification.task
                        ? `${notification.task.identifier ? `${notification.task.identifier} · ` : ""}${notification.task.title}`
                        : t('notificationBell.taskUpdate')}
                    </div>
                    <div className="mt-1 text-xs text-muted-foreground">
                      {formatCreatedAt(notification.createdAt)}
                    </div>
                  </>
                )
                return (
                  <li
                    key={notification.id}
                    className={cn(
                      // A task comment's own text class, so the two stay one size (ADEV-1432).
                      "chat-bubble-text leading-snug",
                      notification.readAt ? "bg-background" : "bg-muted/40"
                    )}
                  >
                    {href ? (
                      // A plain <a> routed by hand, not next/link: the bell is in every page's first
                      // load, and next/link put 14 routes over the bundle ceiling (ADEV-917).
                      <a
                        href={href}
                        onClick={event => {
                          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
                          event.preventDefault()
                          onNavigate(href)
                        }}
                        className="block px-5 py-4 hover:bg-muted"
                      >
                        {row}
                      </a>
                    ) : (
                      <div className="px-5 py-4">{row}</div>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}
