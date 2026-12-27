"use client"

import { useState, useEffect, useCallback, useRef } from 'react'
import { shouldAskAstridToReply } from '@/lib/chat-reply-rule'
import type { ChatMessage } from '@/types/chat'
import type { TaskList, User } from '@/types/task'

interface UseChatChannelProps {
  channelId: string | null
  currentUserId?: string
  enabled?: boolean
  /** Where the conversation is, which decides whether Astrid answers it. */
  listId?: string | null
  lists?: TaskList[]
  members?: User[]
}

const NO_LISTS: TaskList[] = []
const NO_MEMBERS: User[] = []

/**
 * Ask the server to answer a saved message as Astrid (ADEV-1290). Web has no
 * on-device model, so it always hands the reply off. The reply arrives over SSE
 * like any other message. The message is already saved, so a failed ask is
 * logged and never undoes it.
 */
async function requestAstridReply(channelId: string, messageId: string, content: string) {
  try {
    const res = await fetch(`/api/v1/chat/channels/${channelId}/astrid-response`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message_id: messageId, content }),
    })
    if (!res.ok) throw new Error(`Failed to ask for a reply: ${res.status}`)
  } catch (err) {
    console.error('[useChatChannel] Reply request error:', err)
  }
}

interface UseChatChannelReturn {
  messages: ChatMessage[]
  isLoading: boolean
  hasMore: boolean
  error: string | null
  sendMessage: (content: string, options?: {
    type?: 'TEXT' | 'MARKDOWN' | 'ATTACHMENT'
    attachmentUrl?: string
    attachmentName?: string
    attachmentType?: string
    attachmentSize?: number
    fileId?: string
    clientRequestId?: string
  }) => Promise<void>
  loadMore: () => Promise<void>
}

export function useChatChannel({
  channelId,
  currentUserId,
  enabled = true,
  listId = null,
  lists = NO_LISTS,
  members = NO_MEMBERS,
}: UseChatChannelProps): UseChatChannelReturn {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [isLoading, setIsLoading] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const nextCursorRef = useRef<string | null>(null)
  const loadedChannelRef = useRef<string | null>(null)

  // Load initial messages when channelId changes
  useEffect(() => {
    if (!channelId || !enabled) {
      setMessages([])
      setHasMore(false)
      loadedChannelRef.current = null
      return
    }

    if (loadedChannelRef.current === channelId) return
    loadedChannelRef.current = channelId

    const loadMessages = async () => {
      setIsLoading(true)
      setError(null)
      try {
        const res = await fetch(`/api/v1/chat/channels/${channelId}/messages?limit=50`)
        if (!res.ok) throw new Error(`Failed to load messages: ${res.status}`)
        const data = await res.json()
        setMessages(data.messages)
        setHasMore(data.hasMore)
        nextCursorRef.current = data.nextCursor
      } catch (err) {
        console.error('[useChatChannel] Load error:', err)
        setError((err as Error).message)
      } finally {
        setIsLoading(false)
      }
    }

    loadMessages()
  }, [channelId, enabled])

  // Listen for SSE chat events via custom events from use-cache-sync
  useEffect(() => {
    if (!channelId || !enabled) return

    const handleNewMessage = (e: Event) => {
      const detail = (e as CustomEvent).detail
      if (detail.channelId !== channelId) return
      const message = detail.message as ChatMessage

      setMessages(prev => {
        // Avoid duplicates
        if (prev.some(m => m.id === message.id)) return prev
        return [...prev, message]
      })
    }

    const handleUpdatedMessage = (e: Event) => {
      const detail = (e as CustomEvent).detail
      if (detail.channelId !== channelId) return
      const message = detail.message as ChatMessage

      setMessages(prev =>
        prev.map(m => m.id === message.id ? message : m)
      )
    }

    const handleDeletedMessage = (e: Event) => {
      const detail = (e as CustomEvent).detail
      if (detail.channelId !== channelId) return

      setMessages(prev =>
        prev.filter(m => m.id !== detail.messageId)
      )
    }

    window.addEventListener('chat_message_created', handleNewMessage)
    window.addEventListener('chat_message_updated', handleUpdatedMessage)
    window.addEventListener('chat_message_deleted', handleDeletedMessage)

    return () => {
      window.removeEventListener('chat_message_created', handleNewMessage)
      window.removeEventListener('chat_message_updated', handleUpdatedMessage)
      window.removeEventListener('chat_message_deleted', handleDeletedMessage)
    }
  }, [channelId, enabled])

  // Load older messages
  const loadMore = useCallback(async () => {
    if (!channelId || !hasMore || !nextCursorRef.current || isLoading) return

    setIsLoading(true)
    try {
      const res = await fetch(
        `/api/v1/chat/channels/${channelId}/messages?limit=50&before=${encodeURIComponent(nextCursorRef.current)}`
      )
      if (!res.ok) throw new Error(`Failed to load more: ${res.status}`)
      const data = await res.json()

      setMessages(prev => [...data.messages, ...prev])
      setHasMore(data.hasMore)
      nextCursorRef.current = data.nextCursor
    } catch (err) {
      console.error('[useChatChannel] LoadMore error:', err)
    } finally {
      setIsLoading(false)
    }
  }, [channelId, hasMore, isLoading])

  // Send a message with optimistic insert
  const sendMessage = useCallback(async (
    content: string,
    options?: {
      type?: 'TEXT' | 'MARKDOWN' | 'ATTACHMENT'
      attachmentUrl?: string
      attachmentName?: string
      attachmentType?: string
      attachmentSize?: number
      fileId?: string
      clientRequestId?: string
    }
  ) => {
    if (!channelId || !currentUserId) return

    const clientRequestId = options?.clientRequestId || `msg_${Date.now()}_${Math.random().toString(36).slice(2)}`

    // Optimistic message
    const optimisticMessage: ChatMessage = {
      id: `optimistic_${clientRequestId}`,
      channelId,
      authorId: currentUserId,
      author: {
        id: currentUserId,
        name: null, // Will be filled by server response
        email: '',
        image: null,
        isAIAgent: false,
        aiAgentType: null,
      },
      content,
      type: options?.type || 'TEXT',
      attachmentUrl: options?.attachmentUrl || null,
      attachmentName: options?.attachmentName || null,
      attachmentType: options?.attachmentType || null,
      attachmentSize: options?.attachmentSize || null,
      replyToId: null,
      clientRequestId,
      createdAt: new Date().toISOString(),
    }

    setMessages(prev => [...prev, optimisticMessage])

    try {
      const res = await fetch(`/api/v1/chat/channels/${channelId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content,
          type: options?.type || 'TEXT',
          attachmentUrl: options?.attachmentUrl,
          attachmentName: options?.attachmentName,
          attachmentType: options?.attachmentType,
          attachmentSize: options?.attachmentSize,
          fileId: options?.fileId,
          clientRequestId,
        }),
      })

      if (!res.ok) throw new Error(`Failed to send: ${res.status}`)
      const data = await res.json()

      // Replace optimistic message with server response
      setMessages(prev =>
        prev.map(m =>
          m.clientRequestId === clientRequestId ? data.message : m
        )
      )

      // Not awaited: the composer is free as soon as the message is saved.
      if (shouldAskAstridToReply(content, currentUserId, { listId, lists, members })) {
        void requestAstridReply(channelId, data.message.id, content)
      }
    } catch (err) {
      console.error('[useChatChannel] Send error:', err)
      // Remove optimistic message on failure
      setMessages(prev =>
        prev.filter(m => m.clientRequestId !== clientRequestId)
      )
      throw err
    }
  }, [channelId, currentUserId, listId, lists, members])

  return {
    messages,
    isLoading,
    hasMore,
    error,
    sendMessage,
    loadMore,
  }
}
