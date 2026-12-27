"use client"

import { BRAND } from '@/lib/brand/config'
import { SpeechBubbleTail } from '@/components/ui/speech-bubble-tail'
import React, { memo, useEffect, useState } from 'react'
import { cn } from '@/lib/utils'
import { useTranslations } from '@/lib/i18n/client'

interface AstridEmptyStateProps {
  listType?: 'personal' | 'shared' | 'today' | 'my-tasks' | 'public' | 'assigned' | 'not-in-list' | 'default'
  /** The locale key core's `emptyState` rule answered (lib/empty-state-rule.ts); it replaces the list-type message (ADEV-952). */
  messageKey?: string
  listName?: string
  isViewingFromFeatured?: boolean
  className?: string
  /** Overrides the list-type message, e.g. a board column's own (ADEV-85). */
  message?: string
  /** A second, quieter line under the message (the message panel's "Start the conversation!"). */
  hint?: string
  /** A button under the message, in the bubble (Retry, when the tasks couldn't be loaded). */
  action?: React.ReactNode
  /**
   * A richer picture of the character to show instead, once it has loaded: a board column's
   * empathy frame (ADEV-144). Until then, and if it fails, the brand icon stays.
   */
  characterSrc?: string | null
  /** Laid over the frame's top-right corner once the frame is showing (Doing's gear, Waiting's hourglass). */
  badge?: React.ReactNode
  /** The art's width: the density's empty-art token (register DS36, ADEV-842 L17). */
  artClassName?: string
  /** The bubble's padding: the density's, 16 on touch and 12 with a pointer. */
  bubblePaddingClassName?: string
}

/**
 * AstridEmptyState - Reminders-style empty state with speech bubble
 *
 * Displays Astrid character (favicon-512x512) with contextual encouragement based on list type.
 * Matches the push notification popover style from astrid-reminder-popover.tsx.
 */
export const AstridEmptyState = memo<AstridEmptyStateProps>(({
  listType = 'default',
  messageKey,
  listName,
  isViewingFromFeatured = false,
  className = '',
  message: messageOverride,
  hint,
  action,
  characterSrc,
  badge,
  artClassName = 'empty-state-art',
  bubblePaddingClassName = 'empty-state-bubble',
}) => {
  const { t } = useTranslations()
  const [loadedCharacterSrc, setLoadedCharacterSrc] = useState<string | null>(null)

  // Preload off-screen and swap only once the bytes are here, so the column never flashes an
  // empty box or a broken image while the frame downloads.
  useEffect(() => {
    if (!characterSrc) return
    let cancelled = false
    const image = new Image()
    image.onload = () => { if (!cancelled) setLoadedCharacterSrc(characterSrc) }
    image.src = characterSrc
    return () => { cancelled = true }
  }, [characterSrc])

  const shownCharacterSrc = characterSrc && loadedCharacterSrc === characterSrc ? characterSrc : BRAND.icon

  // Get contextual message based on list type
  const getMessage = (): string => {
    if (messageOverride) return messageOverride
    const key = messageKey
      ?? (isViewingFromFeatured ? 'emptyState.featured'
        : listType === 'default' ? (listName ? 'emptyState.default' : 'emptyState.defaultNoName')
        : `emptyState.${listType.replace(/-(\w)/g, (_, c: string) => c.toUpperCase())}`)
    return t(key, listName ? { listName } : undefined)
  }

  const message = getMessage()

  return (
    // The whole side margin, iOS EmptyStateView's 24: a surface that mounts this adds none of its own,
    // or the bubble loses the room a long word needs on a phone (ADEV-1347).
    <div data-testid="empty-state" className={cn(
      'flex flex-col items-center justify-center py-12 px-6',
      className
    )}>
      {/* Astrid beside the speech bubble, centred on each other, 12 apart (iOS AstridSpeechBubble, ADEV-842 L17) */}
      <div className="empty-state-row max-w-lg w-full animate-in fade-in slide-in-from-bottom-2 duration-panel">
        {/* The art at the density's empty-art token, 160 on touch and 96 with a pointer */}
        <div className={cn('shrink-0', artClassName)}>
          <div className="relative">
            <img
              src={shownCharacterSrc}
              alt={BRAND.appName}
              className="w-full h-auto"
              data-testid="empty-state-character"
            />
            {badge && shownCharacterSrc === characterSrc ? badge : null}
          </div>
        </div>

        {/* Speech Bubble - matching popover style exactly */}
        <div className="flex-1">
          <div className={cn('relative theme-bg-secondary rounded-2xl border-2 theme-border shadow-lg z-0', bubblePaddingClassName)}>
            <SpeechBubbleTail />
            <p className="empty-state-message theme-text-primary">
              {message}
            </p>
            {hint && <p className="mt-1 text-sm theme-text-muted" data-testid="empty-state-hint">{hint}</p>}
            {action && <div className="mt-3">{action}</div>}
          </div>
        </div>
      </div>
    </div>
  )
})

AstridEmptyState.displayName = 'AstridEmptyState'
