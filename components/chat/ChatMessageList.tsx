"use client"

import { useTranslations } from '@/lib/i18n/client'
import React, { useRef, useEffect, useCallback } from 'react'
import { ChatMessageBubble } from './ChatMessageBubble'
import { TypingIndicator } from './TypingIndicator'
import { Loader2 } from 'lucide-react'
import { AstridEmptyState } from '@/components/ui/astrid-empty-state'
import { BRAND } from '@/lib/brand/config'
import type { ChatComputerState } from '@/hooks/use-chat-computer'
import type { ChatMessage } from '@/types/chat'
import type { IdentifierLinkContext } from '@/lib/task-identifier-links'

interface ChatMessageListProps {
  messages: ChatMessage[]
  currentUserId: string
  isLoading: boolean
  hasMore: boolean
  onLoadMore: () => void
  agentTyping?: { isTyping: boolean; agentName: string | null }
  /** The reader's own computer is answering a message of theirs here (ADEV-1284). */
  computerState?: ChatComputerState | null
  /** Reader context for autolinking task ids (AWTD-1017). */
  identifiers?: IdentifierLinkContext
}

export const ChatMessageList = React.memo(function ChatMessageList({
  messages,
  currentUserId,
  isLoading,
  hasMore,
  onLoadMore,
  agentTyping,
  computerState,
  identifiers,
}: ChatMessageListProps) {
  const { t } = useTranslations()
  // The saved state of the reader's own message is the better answer; typing events only pass by.
  const working = computerState ? computerState.state === 'working' : !!agentTyping?.isTyping
  const workingName = (computerState ?? agentTyping)?.agentName ?? null
  const waiting = computerState && computerState.state !== 'working' ? computerState.state : null
  const waitingKey = computerState?.answeredBy === 'service'
    ? (waiting === 'waiting' ? 'chat.messagesService.waiting' : 'chat.messagesService.offline')
    : `chat.computer.${waiting}`
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const isAtBottomRef = useRef(true)
  const lastScrollTopRef = useRef(0)

  // Only the reader leaves the bottom, by scrolling up. A scroll event can also arrive after the
  // conversation has grown, and must not read as that (ADEV-1573).
  const checkIfAtBottom = useCallback(() => {
    const el = scrollContainerRef.current
    if (!el) return
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 50) isAtBottomRef.current = true
    else if (el.scrollTop < lastScrollTopRef.current) isAtBottomRef.current = false
    lastScrollTopRef.current = el.scrollTop
  }, [])

  const stayAtBottom = useCallback(() => {
    const el = scrollContainerRef.current
    if (!el || !isAtBottomRef.current) return
    el.scrollTop = el.scrollHeight
    lastScrollTopRef.current = el.scrollTop
  }, [])

  // A new message, or the status line
  useEffect(stayAtBottom, [messages.length, working, waiting, stayAtBottom])

  // Anything else that moves the last line: a picture that loads late, a composer that grows, a
  // keyboard or a rotation (ADEV-1573)
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(stayAtBottom)
    for (const el of [scrollContainerRef.current, contentRef.current]) if (el) observer.observe(el)
    return () => observer.disconnect()
  }, [stayAtBottom])

  // A conversation opens at its newest message
  useEffect(() => {
    if (messages.length === 0) return
    isAtBottomRef.current = true
    stayAtBottom()
  }, [messages.length > 0]) // eslint-disable-line react-hooks/exhaustive-deps

  // Scroll handler for loading more
  const handleScroll = useCallback(() => {
    checkIfAtBottom()
    const el = scrollContainerRef.current
    if (!el) return

    // Load more when scrolled near top
    if (el.scrollTop < 100 && hasMore && !isLoading) {
      const prevScrollHeight = el.scrollHeight
      onLoadMore()
      // Preserve scroll position after prepending
      requestAnimationFrame(() => {
        if (el) {
          el.scrollTop = el.scrollHeight - prevScrollHeight
        }
      })
    }
  }, [hasMore, isLoading, onLoadMore, checkIfAtBottom])

  // Group consecutive messages by the same author
  const shouldShowAuthor = (index: number): boolean => {
    if (index === 0) return true
    const prev = messages[index - 1]
    const curr = messages[index]
    if (prev.authorId !== curr.authorId) return true
    // Show author if more than 5 minutes gap
    const gap = new Date(curr.createdAt).getTime() - new Date(prev.createdAt).getTime()
    return gap > 5 * 60 * 1000
  }

  return (
    <div
      ref={scrollContainerRef}
      className="flex-1 overflow-y-auto px-3 py-2 scrollbar-hide"
      onScroll={handleScroll}
    >
      {/* Loading indicator for pagination */}
      {isLoading && hasMore && (
        <div className="flex justify-center py-2">
          <Loader2 className="w-4 h-4 animate-spin theme-text-muted" />
        </div>
      )}

      {/* Empty state */}
      {messages.length === 0 && !isLoading && (
        <div className="-mx-3 flex items-center justify-center h-full">
          <AstridEmptyState message={t('chat.empty')} hint={t('chat.emptyHint')} />
        </div>
      )}

      {/* Messages */}
      <div ref={contentRef} className="space-y-4">
        {messages.map((message, index) => (
          <ChatMessageBubble
            key={message.id}
            message={message}
            isOwnMessage={message.authorId === currentUserId}
            showAuthor={shouldShowAuthor(index)}
            identifiers={identifiers}
          />
        ))}
        {working && <TypingIndicator agentName={workingName} />}
        {waiting && (
          <p role="status" data-testid="chat-computer-status" className="px-1 text-xs theme-text-muted">
            {t(waitingKey, { agent: BRAND.agentIdentityName })}
          </p>
        )}
      </div>
    </div>
  )
})
