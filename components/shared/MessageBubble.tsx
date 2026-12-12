"use client"

import React from 'react'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { SecureAttachmentViewer } from '@/components/secure-attachment-viewer'
import { renderMarkdownWithLinks } from '@/lib/markdown'
import { ratingLabels } from '@/lib/comment-formats'
import { useTranslations } from '@/lib/i18n/client'
import { useTradeoffGridViewer } from '@/components/shared/TradeoffGridViewer'
import type { IdentifierLinkContext } from '@/lib/task-identifier-links'
import { getInitials } from '@/components/ui/profile-image'
import { FileText, Sparkles } from 'lucide-react'
import { formatDateAtTime, formatMessageTimestamp } from '@/lib/i18n/date-format'

export interface MessageBubbleAuthor {
  id: string
  name?: string | null
  email?: string
  image?: string | null
  isAIAgent?: boolean
}

export interface MessageBubbleAttachment {
  /** Secure file ID (from SecureFile table) */
  fileId?: string
  /** Direct URL (for legacy/chat attachments) */
  url?: string
  name?: string
  type?: string
}

export interface MessageBubbleProps {
  /** Unique message ID */
  id: string
  /** Message content (rendered as markdown) */
  content?: string
  /** Author info */
  author?: MessageBubbleAuthor | null
  /** Whether the current user sent this message */
  isOwnMessage: boolean
  /** Timestamp */
  createdAt: Date | string
  /** Attachments */
  attachments?: MessageBubbleAttachment[]
  /** Whether this is a system/automated message (centered, no bubble) */
  isSystem?: boolean
  /** Whether this is an optimistic/pending message */
  isOptimistic?: boolean
  /** Markdown code class override */
  codeClass?: string
  /** Reader context for autolinking task ids (AWTD-1017); absent links none. */
  identifiers?: IdentifierLinkContext
  /** Replaces the rendered markdown body (e.g. Decision cards, AWTD-1524). */
  richContent?: React.ReactNode
  /** Action buttons (rendered below the bubble) */
  actions?: React.ReactNode
  /** Click handler for the bubble (e.g., to toggle actions) */
  onClick?: () => void
}

/** The avatar's initials, as task rows draw them (ADEV-837 C4, register DS38). */
export function messageInitials(author?: MessageBubbleAuthor | null): string {
  if (!author) return 'S'
  return getInitials(author.name || author.email)
}

function getDisplayName(
  t: (key: string) => string,
  author?: MessageBubbleAuthor | null,
  isOwnMessage?: boolean,
): string {
  if (isOwnMessage) return t('chat.authorYou')
  if (!author) return t('chat.authorSystem')
  return author.name || author.email || t('chat.authorUnknown')
}

/**
 * Extract a secure file ID from a secure-files URL, legacy or v1.
 *
 * The `/v1` segment is optional on purpose and stays that way. Attachment URLs
 * are persisted, so existing rows hold `/api/secure-files/{id}` while anything
 * written after the migration holds `/api/v1/secure-files/{id}` — the stored
 * data outlives the legacy route, so this is not a shim to remove later.
 * (Task 641a7615)
 */
export function extractSecureFileId(url: string): string | null {
  const match = url.match(/\/api\/(?:v1\/)?secure-files\/([a-zA-Z0-9_-]+)/)
  return match ? match[1] : null
}

export const MessageBubble = React.memo(function MessageBubble({
  id,
  content,
  author,
  isOwnMessage,
  createdAt,
  attachments,
  isSystem = false,
  isOptimistic = false,
  codeClass,
  identifiers,
  richContent,
  actions,
  onClick,
}: MessageBubbleProps) {
  const { t, locale } = useTranslations()
  const gridViewer = useTradeoffGridViewer()
  const timestamp = createdAt instanceof Date ? createdAt : new Date(createdAt)

  // System message: centered muted text, no bubble
  if (isSystem) {
    return (
      <div className="text-xs theme-text-muted text-center py-1">
        {t('chat.systemEventAt', { when: formatDateAtTime(timestamp, locale, t), content: content ?? '' })}
      </div>
    )
  }

  const isAgent = author?.isAIAgent

  return (
    <div className={`flex flex-col ${isOwnMessage ? 'items-end' : 'items-start'}`}>
      {/* Bubble row: avatar + bubble */}
      <div
        className={`chat-bubble-row ${isOwnMessage ? 'chat-bubble-row-mine' : ''} ${onClick ? 'cursor-pointer' : ''}`}
        onClick={onClick}
      >
        {/* Avatar */}
        <Avatar className="h-8 w-8 shrink-0">
          <AvatarImage src={author?.image || undefined} />
          <AvatarFallback className="chat-avatar-initials">{messageInitials(author)}</AvatarFallback>
        </Avatar>

        {/* Bubble: an agent's in agent-bubble, whoever sent it (ADEV-837 C5, register DS28) */}
        <div
          data-agent={isAgent ? '' : undefined}
          className={`chat-bubble ${isAgent ? 'chat-bubble-agent' : isOwnMessage ? 'chat-bubble-mine' : 'chat-bubble-other'} ${isOptimistic ? 'opacity-60' : ''}`}
        >
          {/* Attachments */}
          {attachments && attachments.length > 0 && (
            <div className="flex gap-2 flex-wrap mb-1">
              {attachments.map((att, i) => {
                const secureId = att.fileId || (att.url ? extractSecureFileId(att.url) : null)
                if (secureId) {
                  return (
                    <SecureAttachmentViewer
                      key={secureId}
                      fileId={secureId}
                      fileName={att.name}
                      showFileName={false}
                    />
                  )
                }
                if (att.url && att.type?.startsWith('image/')) {
                  return (
                    <img
                      key={i}
                      src={att.url}
                      alt={att.name || 'Attachment'}
                      className="max-w-full rounded-lg max-h-48 object-cover"
                    />
                  )
                }
                if (att.url) {
                  return (
                    <a
                      key={i}
                      href={att.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 text-xs underline text-brand"
                    >
                      <FileText className="w-3.5 h-3.5" />
                      {att.name || 'Download attachment'}
                    </a>
                  )
                }
                return null
              })}
            </div>
          )}

          {/* Text content */}
          {richContent}
          {gridViewer.dialog}
          {!richContent && content && !content.startsWith('Attached: ') && (
            <div
              // `prose` restores the block styles Tailwind preflight strips.
              // Without it headings and lists parse correctly and then render
              // at body size with no bullets — the markup is right and the
              // reader sees no difference (task 0a54e46f).
              // Body text at type.comfortable.body in text-primary, as iOS (ADEV-837 C1).
              className="prose prose-sm max-w-none chat-bubble-text"
              onClick={gridViewer.onClick}
              onKeyDown={gridViewer.onKeyDown}
              dangerouslySetInnerHTML={{
                __html: renderMarkdownWithLinks(content, { codeClass: codeClass || 'theme-bg-tertiary px-1 rounded', identifiers, ratingLabels: ratingLabels(t) }),
              }}
            />
          )}
        </div>
      </div>

      {/* Meta: "Author · time" below bubble */}
      <div className={`chat-bubble-meta theme-text-muted ${isOwnMessage ? 'pr-10' : 'pl-10'}`}>
        {isAgent && <Sparkles aria-hidden className="chat-bubble-agent-badge" data-testid="agent-badge" />}
        <span className={isAgent ? 'chat-bubble-agent-name' : 'chat-bubble-author'}>{getDisplayName(t, author, isOwnMessage)}</span>
        <span>·</span>
        <span>{formatMessageTimestamp(timestamp, locale)}</span>
      </div>

      {/* Actions slot */}
      {actions && (
        <div className={`mt-1 ${isOwnMessage ? 'pr-10' : 'pl-10'}`}>
          {actions}
        </div>
      )}
    </div>
  )
})
