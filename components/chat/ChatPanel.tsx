"use client"

import { useTranslations } from '@/lib/i18n/client'
import React, { useCallback, useState } from 'react'
import { ChatMessageList } from './ChatMessageList'
import { ChatInput } from './ChatInput'
import { AstridEmptyState } from '@/components/ui/astrid-empty-state'
import { Button } from '@/components/ui/button'
import type { ListChatChannelState } from '@/hooks/use-list-chat-channel'
import { useChatChannel } from '@/hooks/use-chat-channel'
import { useAgentTyping } from '@/hooks/use-agent-typing'
import { useChatComputer } from '@/hooks/use-chat-computer'
import { useListMentionPeople } from '@/hooks/use-mention-people'
import { useIdentifierLinkContext } from '@/hooks/use-identifier-link-context'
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
  /** How asking for the channel went: a failure is said, not spun on (ADEV-1341). */
  channelState?: ListChatChannelState
  onRetryChannel?: () => void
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
  channelState = 'ready',
  onRetryChannel,
  className = '',
}: ChatPanelProps) {
  const { t } = useTranslations()
  const chatList = lists.find(list => list.id === listId)
  const mentionableUsers = useListMentionPeople(listMembers, chatList, currentUser.id)
  // The channel whose last message Astrid could not be asked to answer. Said in the panel, not
  // in a toast: the toaster draws a strip of colour with no readable words.
  const [replyNotRequestedIn, setReplyNotRequestedIn] = useState<string | null>(null)
  const onReplyNotRequested = useCallback(() => setReplyNotRequestedIn(channelId), [channelId])
  const {
    messages,
    isLoading: messagesLoading,
    hasMore,
    error: messagesError,
    retry: retryMessages,
    sendMessage,
    loadMore,
  } = useChatChannel({
    channelId,
    currentUserId: currentUser.id,
    enabled: !!channelId,
    listId,
    list: chatList,
    onReplyNotRequested,
  })

  const onSend = useCallback((...args: Parameters<typeof sendMessage>) => {
    setReplyNotRequestedIn(null)
    return sendMessage(...args)
  }, [sendMessage])

  const agentTyping = useAgentTyping(channelId)
  const computerState = useChatComputer(channelId, messages.at(-1)?.id)
  // Task ids in chat autolink; in a list's chat #N means its project (AWTD-1017).
  const identifiers = useIdentifierLinkContext(listId ? [listId] : [])

  // Without a channel no messages were asked for, so only the channel's own failure counts.
  const failed = channelId ? Boolean(messagesError) : channelState === 'failed'
  if (channelState === 'loading' || (!channelId && !failed)) {
    return (
      <div className={`flex flex-col h-full items-center justify-center ${className}`}>
        <Loader2 className="w-5 h-5 animate-spin theme-text-muted" />
      </div>
    )
  }

  if (failed) {
    return (
      <div className={`flex flex-col h-full items-center justify-center ${className}`}>
        <AstridEmptyState
          messageKey="chat.loadFailed"
          action={
            <Button type="button" size="sm" variant="outline" onClick={channelId ? retryMessages : onRetryChannel}>
              {t('actions.retry')}
            </Button>
          }
        />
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
        computerState={computerState}
        identifiers={identifiers}
      />
      {replyNotRequestedIn !== null && replyNotRequestedIn === channelId && (
        <p role="alert" className="px-4 py-2 text-sm text-danger">
          {t('chat.replyNotRequested', { agent: BRAND.agentIdentityName })}
        </p>
      )}
      <ChatInput
        onSend={onSend}
        mentionableUsers={mentionableUsers}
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
