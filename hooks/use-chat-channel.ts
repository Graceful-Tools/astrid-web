"use client"

import { useState, useEffect, useCallback, useRef } from 'react'
import { useAsyncData } from '@/hooks/useAsyncData'
import type { ChatMessage } from '@/types/chat'
import type { TaskList } from '@/types/task'
import { apiGet, apiPost } from '@/lib/api'
import { BRAND } from '@/lib/brand/config'
import { astridReply } from '@/lib/astrid-reply'

interface UseChatChannelProps {
  channelId: string | null
  currentUserId?: string
  enabled?: boolean
  /** The channel's list; null for a personal channel (My Tasks). */
  listId?: string | null
  /** That list, for who is in the conversation; undefined while it is not loaded. */
  list?: TaskList
  /** The message was sent, but Astrid could not be asked to answer it. */
  onReplyNotRequested?: () => void
}

/**
 * Show or hide Astrid's dots here (ADEV-1284), through the events useAgentTyping
 * reads from the server, so an answer or 45 seconds of silence clears these too.
 */
function showAstridWorking(channelId: string, working: boolean) {
  window.dispatchEvent(new CustomEvent(working ? 'agent_typing_start' : 'agent_typing_stop', {
    detail: { channelId, agentName: BRAND.agentIdentityName, agentId: null },
  }))
}

interface MessagePage {
  messages: ChatMessage[]
  hasMore: boolean
  nextCursor: string | null
}

async function fetchNewest(channelId: string, signal?: AbortSignal): Promise<MessagePage> {
  return (await apiGet(`/api/v1/chat/channels/${channelId}/messages?limit=50`, { signal })).json()
}

interface UseChatChannelReturn {
  messages: ChatMessage[]
  isLoading: boolean
  hasMore: boolean
  error: string | null
  /** Load the messages again after an error. */
  retry: () => void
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
  listId,
  list,
  onReplyNotRequested,
}:UseChatChannelProps): UseChatChannelReturn {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const lastMessage = messages.at(-1)
  const [isLoading, setIsLoading] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const nextCursorRef = useRef<string | null>(null)
  const loadedChannelRef = useRef<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => {
    loadedChannelRef.current = null
    setAttempt(n => n + 1)
  }, [])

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
        const data = await fetchNewest(channelId)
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
  }, [channelId, enabled, attempt])

  const messagesRef = useRef(messages)
  useEffect(() => { messagesRef.current = messages }, [messages])

  // The live connection was away: read the newest messages again, keeping the older ones already
  // loaded and whatever arrived or is being sent meanwhile (ADEV-1428).
  const applyCatchUp = useCallback(({ page, seen }: { page: MessagePage; seen: Set<string> }) => {
    const newest = new Set(page.messages.map(m => m.id))
    const sent = new Set(page.messages.map(m => m.clientRequestId).filter(Boolean))
    // Older messages stay only if they reach the new page; otherwise there is a hole between.
    const olderCount = (list: ChatMessage[]) => Math.max(0, list.findIndex(m => newest.has(m.id)))
    if (olderCount(messagesRef.current) === 0) {
      setHasMore(page.hasMore)
      nextCursorRef.current = page.nextCursor
    }
    setMessages(prev => [
      ...prev.slice(0, olderCount(prev)),
      ...page.messages,
      ...prev.slice(olderCount(prev)).filter(m => !newest.has(m.id) &&
        !(m.clientRequestId && sent.has(m.clientRequestId)) &&
        (!seen.has(m.id) || m.id.startsWith('optimistic_'))),
    ])
  }, [])
  const { refetch: catchUp } = useAsyncData(async signal => {
    const seen = new Set(messagesRef.current.map(m => m.id))
    return { page: await fetchNewest(channelId!, signal), seen }
  }, { queryKey: channelId ?? '', skip: !channelId || !enabled, immediate: false, onSuccess: applyCatchUp })

  useEffect(() => {
    window.addEventListener('chat_messages_missed', catchUp)
    return () => window.removeEventListener('chat_messages_missed', catchUp)
  }, [catchUp])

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
    // Asked before sending, so the dots show at once (ADEV-1284). An undefined list
    // is a channel of unknown kind; core would read it as My Tasks, so it is not asked.
    const reply = listId === undefined ? undefined : astridReply(content, listId, {
      // Without its members a list would read as a list of one.
      list: list?.listMembers ? list : undefined,
      // The last conversation's messages stay until this one's have loaded.
      previous: lastMessage?.channelId === channelId ? lastMessage : undefined,
    })
    const forAstrid = reply?.responder === 'server'
    if (forAstrid) showAstridWorking(channelId, true)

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

      // No model runs in the browser, so web always hands the reply to the
      // server (ADEV-1283). Not awaited: the message is sent either way, and the
      // answer arrives over SSE like any other.
      if (reply === null) {
        // Core could not say whose it is. Say so: silence is what ADEV-1283 fixed.
        onReplyNotRequested?.()
      } else if (reply?.responder === 'server') {
        apiPost(`/api/v1/chat/channels/${channelId}/astrid-response`, {
          message_id: data.message.id, content: reply.prompt,
        }).then(async response => {
          // Nobody took it, or not Astrid: another agent, or the person's own
          // computer, whose saved state is drawn instead.
          const answer = await response.json().catch(() => null)
          if (answer?.dispatched !== 'astrid') showAstridWorking(channelId, false)
        }).catch(err => {
          showAstridWorking(channelId, false)
          console.error('[useChatChannel] Reply request error:', err)
          onReplyNotRequested?.()
        })
      }
    } catch (err) {
      console.error('[useChatChannel] Send error:', err)
      if (forAstrid) showAstridWorking(channelId, false)
      // Remove optimistic message on failure
      setMessages(prev =>
        prev.filter(m => m.clientRequestId !== clientRequestId)
      )
      throw err
    }
  }, [channelId, currentUserId, listId, list, lastMessage, onReplyNotRequested])

  return {
    messages,
    isLoading,
    hasMore,
    error,
    retry,
    sendMessage,
    loadMore,
  }
}
