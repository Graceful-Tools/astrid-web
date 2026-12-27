"use client"

import { useTranslations } from '@/lib/i18n/client'
import React, { useCallback } from 'react'
import { ChatMessageList } from './ChatMessageList'
import { ChatInput } from './ChatInput'
import { useChatChannel } from '@/hooks/use-chat-channel'
import { useAgentTyping } from '@/hooks/use-agent-typing'
import { useIdentifierLinkContext } from '@/hooks/use-identifier-link-context'
import { useToast } from '@/hooks/use-toast'
import { BRAND } from '@/lib/brand/config'
import { Loader2 } from 'lucide-react'
import type { User, TaskList, Task } from '@/types/task'

interface ChatPanelProps {
  channelId: string | null
  currentUser: { id: string; name?: string | null; email: string; image?: string | null }
  listMembers: User[]
  lists?: TaskList[]
  tasks?: Task[]
  selectedListId?: string
  /** The actual list ID for this chat (used for file upload context) */
  listId?: string | null
  isLoading?: boolean
  className?: string
}

export const ChatPanel = React.memo(function ChatPanel({
  channelId,
  currentUser,
  listMembers,
  lists = [],
  tasks = [],
  selectedListId,
  listId,
  isLoading: externalLoading,
  className = '',
}: ChatPanelProps) {
  const { t } = useTranslations()
  const { toast } = useToast()
  const onReplyNotRequested = useCallback(() => {
    toast({ description: t('chat.replyNotRequested', { agent: BRAND.agentIdentityName }), variant: 'destructive' })
  }, [t, toast])
  const {
    messages,
    isLoading: messagesLoading,
    hasMore,
    error,
    sendMessage,
    loadMore,
  } = useChatChannel({
    channelId,
    currentUserId: currentUser.id,
    enabled: !!channelId,
    listId,
    members: listMembers,
    onReplyNotRequested,
  })

  const agentTyping = useAgentTyping(channelId)
  // Task ids in chat autolink; in a list's chat #N means its project (AWTD-1017).
  const identifiers = useIdentifierLinkContext(listId ? [listId] : [])

  if (externalLoading || (!channelId && !error)) {
    return (
      <div className={`flex flex-col h-full items-center justify-center ${className}`}>
        <Loader2 className="w-5 h-5 animate-spin theme-text-muted" />
      </div>
    )
  }

  if (error) {
    return (
      <div className={`flex flex-col h-full items-center justify-center ${className}`}>
        <p className="text-sm text-danger">{t('chat.loadFailed')}</p>
      </div>
    )
  }

  return (
    <div className={`flex flex-col h-full chat-panel-messages ${className}`}>
      <ChatMessageList
        messages={messages}
        currentUserId={currentUser.id}
        isLoading={messagesLoading}
        hasMore={hasMore}
        onLoadMore={loadMore}
        agentTyping={agentTyping}
        identifiers={identifiers}
      />
      <ChatInput
        onSend={sendMessage}
        mentionableUsers={listMembers}
        currentUserId={currentUser.id}
        lists={lists}
        tasks={tasks}
        selectedListId={selectedListId}
        listId={listId}
        channelId={channelId}
      />
    </div>
  )
})
