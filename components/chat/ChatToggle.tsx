"use client"

import { HEADER_ICON } from "@/components/ui/header-icons"
import React from 'react'
import { MessagesSquare, List } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslations } from '@/lib/i18n/client'

interface ChatToggleProps {
  activePanel: 'tasks' | 'chat'
  onToggle: (panel: 'tasks' | 'chat') => void
  unreadCount?: number
}

export const ChatToggle = React.memo(function ChatToggle({
  activePanel,
  onToggle,
  unreadCount = 0,
}: ChatToggleProps) {
  const { t } = useTranslations()
  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={() => onToggle(activePanel === 'tasks' ? 'chat' : 'tasks')}
      className="p-2 relative"
      title={activePanel === 'tasks' ? t('chat.openChat') : t('chat.showTasks')}
    >
      {activePanel === 'tasks' ? (
        <>
          <MessagesSquare className={HEADER_ICON} />
          {unreadCount > 0 && (
            <span className="absolute -top-0.5 -right-0.5 bg-danger text-danger-foreground text-caption2 rounded-full w-4 h-4 flex items-center justify-center font-medium">
              {unreadCount > 9 ? '9+' : unreadCount}
            </span>
          )}
        </>
      ) : (
        <List className={HEADER_ICON} />
      )}
    </Button>
  )
})
