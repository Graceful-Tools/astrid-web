"use client"

import { useTranslations } from "@/lib/i18n/client"
import React from "react"
import { useRouter } from "next/navigation"
import { Bell } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { apiGet, apiPut } from "@/lib/api"
import { loadWhenOnline } from "@/lib/load-when-online"
import { allRead, closeOsNotifications } from "@/lib/os-notifications"
import { useSSESubscription } from "@/hooks/use-sse-subscription"
import type { SSEEvent } from "@/lib/sse-manager"
import type { NotificationBellPopoverProps, NotificationItem, NotificationSubject } from "./notification-bell-popover"

/*
 * Radix Popover is not first-load JS (ADEV-911). The bell sits in every TaskManager route,
 * closed, so the popover and its list load with import(): warmed after hydration, or on the
 * first tap if that comes sooner. Until then the same bell button draws, with its unread count,
 * and a tap opens the popover as soon as the module arrives.
 */
const loadNotificationBellPopover = () => import("./notification-bell-popover")

type NotificationResponse = {
  notifications: NotificationItem[]
  unreadCount: number
}

type NotificationBellProps = {
  /** Popover alignment against the bell. "start" opens rightward — use it at the left edge of the screen. */
  align?: "start" | "center" | "end"
  /** Trigger button classes, so the bell can match the controls beside it. */
  className?: string
  /** Bell icon classes. */
  iconClassName?: string
}

export function NotificationBell({ align = "end", className, iconClassName }: NotificationBellProps = {}) {
  const { t } = useTranslations()
  const router = useRouter()
  const [open, setOpen] = React.useState(false)
  const [loading, setLoading] = React.useState(false)
  const [notifications, setNotifications] = React.useState<NotificationItem[]>([])
  const [unreadCount, setUnreadCount] = React.useState(0)
  // A message key (plus the HTTP status, when there is one), translated at render.
  const [error, setError] = React.useState<{ key: string; status?: string } | null>(null)
  const [PopoverView, setPopoverView] = React.useState<React.ComponentType<NotificationBellPopoverProps> | null>(null)

  const loadPopover = React.useCallback(() => {
    void loadWhenOnline(loadNotificationBellPopover).then(m => setPopoverView(() => m.NotificationBellPopover))
  }, [])

  React.useEffect(() => {
    // Warm the popover so the first tap opens at once. Not under tests: a test that renders the
    // whole TaskManager ends before this import resolves, and vitest fails the run with
    // EnvironmentTeardownError (as in DescriptionDialog). A tap still loads it there.
    if (process.env.NODE_ENV === 'test') return
    loadPopover()
  }, [loadPopover])

  const loadNotifications = React.useCallback(async () => {
    setLoading(true)
    try {
      const response = await apiGet("/api/v1/notifications?limit=20")
      if (!response.ok) {
        setError({ key: "notificationBell.loadFailedStatus", status: String(response.status) })
        return
      }

      const data = (await response.json()) as NotificationResponse
      const rows = data.notifications ?? []
      setNotifications(rows)
      setUnreadCount(data.unreadCount ?? 0)
      setError(null)
      // Cleared on another device while this one was away: the browser may still be showing them.
      void closeOsNotifications(allRead(rows))
    } catch {
      setError({ key: "notificationBell.loadFailed" })
    } finally {
      setLoading(false)
    }
  }, [])

  React.useEffect(() => {
    void loadNotifications()
  }, [loadNotifications])

  React.useEffect(() => {
    if (!open) return
    void loadNotifications()
  }, [open, loadNotifications])

  // Something new, or some cleared on any of this person's devices, this one included (ADEV-1695).
  useSSESubscription(
    'notifications_updated',
    React.useCallback((event: SSEEvent) => {
      const { cleared } = (event.data ?? {}) as { cleared?: { all: boolean; taskIds: string[]; channelIds?: string[] } | null }
      if (cleared) void closeOsNotifications(cleared)
      void loadNotifications()
    }, [loadNotifications]),
    { componentName: 'NotificationBell', onChangesMissed: () => void loadNotifications() },
  )

  const clearSubject = React.useCallback(async (subject: NotificationSubject) => {
    try {
      await apiPut("/api/v1/notifications", subject)
      await closeOsNotifications(subject)
      await loadNotifications()
    } catch {
      // The task or chat opens either way; the row stays unread and can be cleared again.
    }
  }, [loadNotifications])

  const markAllRead = React.useCallback(async () => {
    try {
      const response = await apiPut("/api/v1/notifications", { all: true })

      if (!response.ok) {
        setError({ key: "notificationBell.markReadFailedStatus", status: String(response.status) })
        return
      }

      await closeOsNotifications({ all: true })
      await loadNotifications()
    } catch {
      setError({ key: "notificationBell.updateFailed" })
    }
  }, [loadNotifications])

  const bellButton = (
    <Button
      variant="ghost"
      size="sm"
      className={cn("relative p-2", className)}
      title={t('settings.notifications')}
      onClick={PopoverView ? undefined : () => { setOpen(true); loadPopover() }}
    >
      <Bell className={cn("h-5 w-5", iconClassName)} />
      {unreadCount > 0 && (
        <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-caption2 font-medium text-danger-foreground">
          {unreadCount > 9 ? "9+" : unreadCount}
        </span>
      )}
    </Button>
  )

  if (!PopoverView) return bellButton
  return (
    <PopoverView
      open={open}
      onOpenChange={setOpen}
      align={align}
      trigger={bellButton}
      // A live refresh swaps the rows in place; only a first load has nothing to show meanwhile.
      loading={loading && notifications.length === 0}
      error={error}
      notifications={notifications}
      unreadCount={unreadCount}
      onMarkAllRead={() => void markAllRead()}
      onClear={subject => void clearSubject(subject)}
      onNavigate={href => {
        setOpen(false)
        router.push(href)
      }}
    />
  )
}
