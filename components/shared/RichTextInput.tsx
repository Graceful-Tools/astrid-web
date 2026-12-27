"use client"

import React, { useState, useRef, useCallback, useEffect, useMemo } from 'react'
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { Send, Hash, CheckCircle2, Circle, Users, Globe, Paperclip, Loader2, X, Image as ImageIcon, FileText, Timer, ListTodo } from 'lucide-react'
import { useChatMentions, type AutocompleteItem, type AutocompleteType } from '@/hooks/use-chat-mentions'
import type { User, TaskList, Task } from '@/types/task'
import type { FileAttachment } from '@/components/shared/FileUploadButton'
import { uploadCommentFile } from '@/lib/comment-file-upload'
import { commentAttachMenu, type CommentAttachSurface } from '@/lib/comment-attach-menu'
import { useTranslations } from '@/lib/i18n/client'
import { fillMessage } from '@/components/shared/RichMessage'
import { useCoarsePointer } from '@/hooks/use-coarse-pointer'
import { useKeyboardDismissDrag } from '@/hooks/shared/useKeyboardDismissDrag'
import { useDictation, type DictationFailure } from '@/hooks/use-dictation'
import { DictationButton } from '@/components/shared/DictationButton'
import { toast } from '@/hooks/use-toast'
import {
  MAX_COMMENT_ATTACHMENTS,
  addAttachment,
  removeAttachment,
  isAttachmentQueueFull,
  fileIdFromUrl,
} from '@/lib/comment-attachments'

/** Stable identity so an omitted `attachedFiles` prop does not re-fire the upload callbacks. */
const EMPTY_ATTACHMENTS: FileAttachment[] = []

// ─── Highlight overlay ────────────────────────────────────────────

/** Patterns for @[Name](id), #[Name](id), ![Name](id) */
const REFERENCE_PATTERN = /([@#!])\[([^\]]+)\]\([^)]+\)/g

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function buildHighlightMarkup(text: string): string {
  const parts: string[] = []
  let lastIndex = 0
  REFERENCE_PATTERN.lastIndex = 0

  let match: RegExpExecArray | null
  while ((match = REFERENCE_PATTERN.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(escapeHtml(text.slice(lastIndex, match.index)))
    }
    const trigger = match[1]
    const name = match[2]
    let cls: string
    switch (trigger) {
      case '@':
        cls = 'bg-brand-subtle text-brand rounded px-0.5'
        break
      case '#':
        cls = 'bg-category-green-subtle text-category-green rounded px-0.5'
        break
      case '!':
        cls = 'bg-category-amber-subtle text-category-amber rounded px-0.5'
        break
      default:
        cls = ''
    }
    parts.push(`<span class="${cls}">${trigger}${escapeHtml(name)}</span>`)
    lastIndex = match.index + match[0].length
  }
  if (lastIndex < text.length) {
    parts.push(escapeHtml(text.slice(lastIndex)))
  }
  return parts.join('') + '\n'
}

function hasReferences(text: string): boolean {
  REFERENCE_PATTERN.lastIndex = 0
  return REFERENCE_PATTERN.test(text)
}

// ─── Types ────────────────────────────────────────────────────────

export interface RichTextInputProps {
  /** Current text value (controlled) */
  value: string
  /** Called when text changes */
  onChange: (value: string) => void
  /** Called when user submits (Enter or send button) */
  onSend: () => void

  // Autocomplete data
  mentionableUsers?: User[]
  currentUserId: string
  /** Lists for # autocomplete — omit to disable */
  lists?: TaskList[]
  /** Tasks for ! autocomplete — omit to disable */
  tasks?: Task[]
  /** Selected list ID for task sorting priority */
  selectedListId?: string

  // File attachment
  /** Enable file attachment button. Provide uploadContext for secure upload. */
  enableAttachments?: boolean
  /** Upload context passed to /api/secure-upload/request-upload (e.g. { taskId } or { listId }) */
  uploadContext?: Record<string, string>
  /** Files staged on this message (controlled). Up to MAX_COMMENT_ATTACHMENTS. */
  attachedFiles?: FileAttachment[]
  /** Called with the new queue when files are attached or removed */
  onAttachedFilesChange?: (files: FileAttachment[]) => void
  /** Upload error message */
  uploadError?: string | null
  /** Called when upload error changes */
  onUploadErrorChange?: (error: string | null) => void

  // UI
  placeholder?: string
  disabled?: boolean
  /** Hide the send button (e.g. for inline comment bars that have their own) */
  hideSendButton?: boolean
  /** Task detail only: show a timer button in the send slot while the input is empty */
  onTimerClick?: () => void
  /** Where the bar is; core's `commentAttachMenu` says what sits under the paperclip there (ADEV-757) */
  attachSurface?: CommentAttachSurface
  /** The action behind the menu's `decision` entry (task detail, ADEV-747); without it the entry is not drawn */
  onAskForDecision?: () => void
  /** Custom class for the wrapper */
  className?: string
  /** Accept file types for upload */
  accept?: string
  /** Whether the input is currently submitting */
  isSending?: boolean
  /** Task detail composer: a bordered field at body size and a bare send glyph, as iOS (ADEV-849 C8) */
  card?: boolean
}

// ─── Component ────────────────────────────────────────────────────

export const RichTextInput = React.memo(function RichTextInput({
  value,
  onChange,
  onSend,
  mentionableUsers = [],
  currentUserId,
  lists,
  tasks,
  selectedListId,
  enableAttachments = false,
  uploadContext,
  attachedFiles = EMPTY_ATTACHMENTS,
  onAttachedFilesChange,
  uploadError,
  onUploadErrorChange,
  placeholder,
  disabled = false,
  hideSendButton = false,
  onTimerClick,
  attachSurface = 'taskComment',
  onAskForDecision,
  className = '',
  accept = 'image/*,video/*,.pdf,.doc,.docx,.txt,.zip',
  isSending = false,
  card = false,
}: RichTextInputProps) {
  const { t, locale } = useTranslations()
  // The latest `t` for callbacks: it is a new function every render, and listing it would re-create them.
  const tRef = useRef(t)
  useEffect(() => { tRef.current = t })
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const dismissDrag = useKeyboardDismissDrag()
  const backdropRef = useRef<HTMLDivElement>(null)
  const dropdownRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  // Touch devices get the system attach sheet directly, with no menu of ours in front (ADEV-871).
  const coarsePointer = useCoarsePointer()
  const [uploading, setUploading] = useState(false)

  const {
    autocompleteType,
    autocompleteItems,
    selectedIndex,
    handleTextChange: handleMentionChange,
    insertAutocompleteItem,
    clearMention,
    selectNext,
    selectPrev,
    selectCurrent,
  } = useChatMentions({ mentionableUsers, currentUserId, lists, tasks, selectedListId })

  // A comment can be spoken, as in the apps (ADEV-1352); list messages have no mic.
  const dictation = useDictation({
    enabled: attachSurface === 'taskComment' && !disabled,
    locale,
    value,
    onChange,
    scope: uploadContext?.taskId,
    onFailure: useCallback((failure: DictationFailure) => {
      toast({ title: tRef.current(`richTextInput.voiceFailure.${failure}`), variant: 'destructive' })
    }, []),
  })
  const { end: endDictation } = dictation
  const showMic = dictation.status !== 'unavailable'
  const send = useCallback(() => {
    endDictation()
    onSend()
  }, [endDictation, onSend])

  const showDropdown = autocompleteType !== null && autocompleteItems.length > 0

  // Highlight overlay
  const highlightHtml = useMemo(() => buildHighlightMarkup(value), [value])
  const showOverlay = hasReferences(value)

  // Scroll sync
  const syncScroll = useCallback(() => {
    if (textareaRef.current && backdropRef.current) {
      backdropRef.current.scrollTop = textareaRef.current.scrollTop
      backdropRef.current.scrollLeft = textareaRef.current.scrollLeft
    }
  }, [])

  // Scroll selected autocomplete item into view
  useEffect(() => {
    if (!showDropdown || !dropdownRef.current) return
    const selected = dropdownRef.current.querySelector('[data-selected="true"]')
    if (selected) {
      selected.scrollIntoView({ block: 'nearest' })
    }
  }, [selectedIndex, showDropdown])

  const handleChange = useCallback((e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value
    endDictation()
    onChange(val)
    handleMentionChange(val, e.target.selectionStart)
  }, [onChange, handleMentionChange, endDictation])

  const handleItemSelect = useCallback((item: AutocompleteItem) => {
    const { newText, newCursorPos } = insertAutocompleteItem(item, value)
    endDictation()
    onChange(newText)
    setTimeout(() => {
      if (textareaRef.current) {
        textareaRef.current.focus()
        textareaRef.current.setSelectionRange(newCursorPos, newCursorPos)
      }
    }, 0)
  }, [insertAutocompleteItem, value, onChange, endDictation])

  const handleKeyDown = useCallback((e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (showDropdown) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        selectNext()
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        selectPrev()
        return
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        const item = selectCurrent()
        if (item) {
          e.preventDefault()
          handleItemSelect(item)
          return
        }
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        clearMention()
        return
      }
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      send()
    }
  }, [showDropdown, send, clearMention, selectNext, selectPrev, selectCurrent, handleItemSelect])

  // Auto-resize textarea
  const handleInput = useCallback(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    const h = Math.min(el.scrollHeight, 120)
    el.style.height = h + 'px'
    if (backdropRef.current) {
      backdropRef.current.style.height = h + 'px'
    }
  }, [])

  // Spoken words arrive without an input event, so the field grows for them here.
  const listening = dictation.status === 'listening'
  useEffect(() => { if (listening) handleInput() }, [listening, value, handleInput])

  // File upload — every picked (or pasted) file is uploaded and staged; adding
  // a second file must never discard the first (Task 9f325964).
  const stageFiles = useCallback(async (picked: File[]) => {
    const resetInput = () => {
      if (fileInputRef.current) fileInputRef.current.value = ''
    }

    if (picked.length === 0) return
    if (!uploadContext) {
      onUploadErrorChange?.(tRef.current('richTextInput.attachmentsUnavailable'))
      resetInput()
      return
    }

    setUploading(true)
    onUploadErrorChange?.(null)

    // Uploaded one at a time so the staged order matches the pick order.
    let queue = attachedFiles
    let firstError: string | null = null
    let overCap = 0

    for (const file of picked) {
      if (isAttachmentQueueFull(queue)) {
        overCap += 1
        continue
      }
      // The file belongs to the message being composed, not to the task the
      // upload is authorized against (task ded31696).
      const result = await uploadCommentFile(file, { ...uploadContext, attachTarget: 'message' })
      if (result.success) {
        queue = addAttachment(queue, result.attachment)
      } else if (!firstError) {
        firstError = result.error
      }
    }

    if (queue !== attachedFiles) onAttachedFilesChange?.(queue)

    if (firstError) {
      onUploadErrorChange?.(firstError)
    } else if (overCap > 0) {
      onUploadErrorChange?.(
        tRef.current(overCap === 1 ? 'richTextInput.tooManyOne' : 'richTextInput.tooManyMany', { max: String(MAX_COMMENT_ATTACHMENTS), count: String(overCap) })
      )
    }

    setUploading(false)
    resetInput()
  }, [uploadContext, attachedFiles, onAttachedFilesChange, onUploadErrorChange])

  const handleFileSelect = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => stageFiles(Array.from(event.target.files ?? [])),
    [stageFiles],
  )

  // A pasted image is attached like a picked one, as on Mac (AWTD-1166). Text
  // pastes are left to the browser. Browsers name every clipboard image
  // "image.png", so it is renamed to say what it is.
  const handlePaste = useCallback((event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (!enableAttachments) return
    const images = Array.from(event.clipboardData?.files ?? []).filter(file => file.type.startsWith('image/'))
    if (images.length === 0) return
    event.preventDefault()
    const stamp = new Date().toISOString().slice(0, 19).replace('T', ' ').replace(/:/g, '.')
    void stageFiles(
      images.map((file, i) => {
        const ext = file.type.split('/')[1]?.replace('jpeg', 'jpg') || 'png'
        return new File([file], `Pasted image ${stamp}${images.length > 1 ? ` (${i + 1})` : ''}.${ext}`, { type: file.type })
      }),
    )
  }, [enableAttachments, stageFiles])

  const removeAttachedFile = useCallback((url: string) => {
    const id = fileIdFromUrl(url)
    if (!id) return
    // The chip always goes — the user asked for it, and a staged file has no
    // message pointing at it yet.
    onAttachedFilesChange?.(removeAttachment(attachedFiles, id))
    // Then drop the row and the blob, so a file the user visibly removed is
    // actually gone rather than left orphaned in storage (task ded31696).
    fetch(`/api/v1/secure-files/${id}`, { method: 'DELETE' }).catch(error => {
      console.error('Failed to delete removed attachment:', error)
    })
  }, [attachedFiles, onAttachedFilesChange])

  const canSend = !!(value.trim() || attachedFiles.length > 0) && !isSending && !disabled

  return (
    <div className={`relative ${className}`}>
      {/* Autocomplete dropdown */}
      {showDropdown && (
        <div
          ref={dropdownRef}
          className="absolute bottom-full left-0 right-0 mb-1 theme-bg-primary border theme-border rounded-lg shadow-lg max-h-48 overflow-y-auto z-10"
        >
          <div className="px-3 py-1.5 text-caption2 font-semibold uppercase tracking-wider theme-text-muted border-b theme-border">
            {autocompleteType === 'mention' && t('richTextInput.people')}
            {autocompleteType === 'list' && t('navigation.lists')}
            {autocompleteType === 'task' && t('tasks.tasks')}
          </div>
          {autocompleteItems.map((item, index) => (
            <button
              key={item.id}
              data-selected={index === selectedIndex}
              className={`w-full text-left px-3 py-2 text-sm flex items-center gap-2 transition-colors ${
                index === selectedIndex
                  ? 'bg-theme-selected'
                  : 'hover:bg-theme-hover'
              }`}
              onClick={() => handleItemSelect(item)}
            >
              <AutocompleteItemIcon item={item} />
              <div className="flex-1 min-w-0">
                <span className="font-medium truncate block">{item.label}</span>
                {item.secondaryLabel && (
                  <span className="text-caption2 theme-text-muted truncate block">{item.secondaryLabel}</span>
                )}
              </div>
              <AutocompleteItemBadge item={item} />
            </button>
          ))}
        </div>
      )}

      {/* Upload error */}
      {uploadError && (
        <div className="mx-0 mb-1 p-2 bg-danger-subtle border border-danger/50 rounded-lg">
          <div className="flex items-start gap-2">
            <X className="w-4 h-4 text-danger shrink-0 mt-0.5" />
            <p className="text-sm text-theme-primary flex-1">{uploadError}</p>
            <button onClick={() => onUploadErrorChange?.(null)} className="text-danger hover:text-danger/80 shrink-0">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Staged file previews — one row per file, each removable on its own */}
      {attachedFiles.length > 0 && (
        <div className="mb-1 space-y-1">
          {attachedFiles.map(file => (
            <div key={file.url} className="p-2 theme-bg-secondary rounded theme-border border">
              <div className="flex items-center gap-2">
                {file.type?.startsWith('image/') ? (
                  <ImageIcon className="w-4 h-4 text-brand shrink-0" />
                ) : (
                  <FileText className="w-4 h-4 text-category-green shrink-0" />
                )}
                <span className="text-sm theme-text-primary flex-1 truncate">{file.name}</span>
                <button
                  onClick={() => removeAttachedFile(file.url)}
                  aria-label={fillMessage(t("richTextInput.removeFile"), { name: file.name })}
                  className="text-danger hover:text-danger/80 shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Input area — all elements use h-9 for consistent vertical alignment */}
      <div className="flex items-center gap-2">
        {/* Paperclip button */}
        {enableAttachments && (
          <>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              onChange={handleFileSelect}
              accept={accept}
              className="hidden"
              disabled={disabled || uploading || isAttachmentQueueFull(attachedFiles)}
            />
            {(() => {
              const attachDisabled = disabled || uploading || isAttachmentQueueFull(attachedFiles)
              const buttonClass = "shrink-0 h-9 w-9 flex items-center justify-center rounded-full theme-text-muted hover:theme-text-secondary transition-colors"
              const title = uploading ? t("richTextInput.uploading") : t("richTextInput.attachFile")
              const icon = uploading ? <Loader2 className="w-5 h-5 animate-spin" /> : <Paperclip className="w-5 h-5" />
              // The core says which entries there are and their order; web draws the ones it has an
              // action for (it declares no camera or photo library) and says the words (ADEV-757).
              const entries = (commentAttachMenu(attachSurface) ?? []).filter(
                entry => entry.id === 'file' || (entry.id === 'decision' && onAskForDecision),
              )
              const decisionEntry = entries.find(entry => entry.id === 'decision')
              if (!decisionEntry) {
                return (
                  <button onClick={() => fileInputRef.current?.click()} disabled={attachDisabled} className={buttonClass} title={title}>
                    {icon}
                  </button>
                )
              }
              // ADEV-871: on a touch device the paperclip opens the system's own sheet straight away;
              // our dropdown would stack a second menu in front of it, so the decision gets its own button.
              if (coarsePointer) {
                const decisionLabel = t(decisionEntry.labelKey)
                return (
                  <>
                    <button onClick={() => fileInputRef.current?.click()} disabled={attachDisabled} className={buttonClass} title={title} aria-label={title} data-testid="attach-file">
                      {icon}
                    </button>
                    <button type="button" onClick={onAskForDecision} disabled={disabled} className={buttonClass} title={decisionLabel} aria-label={decisionLabel} data-testid="ask-for-decision">
                      <ListTodo className="w-5 h-5" />
                    </button>
                  </>
                )
              }
              return (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button type="button" disabled={disabled || uploading} className={buttonClass} title={title} aria-label={title} data-testid="attach-menu">
                      {icon}
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" side="top">
                    {entries.map(entry => entry.id === 'decision' ? (
                      <DropdownMenuItem key={entry.id} onSelect={onAskForDecision} data-testid="ask-for-decision">
                        <ListTodo className="w-4 h-4 mr-2" />
                        {t(entry.labelKey)}
                      </DropdownMenuItem>
                    ) : (
                      <DropdownMenuItem key={entry.id} disabled={attachDisabled} onSelect={() => fileInputRef.current?.click()} data-testid="attach-file">
                        <Paperclip className="w-4 h-4 mr-2" />
                        {t(entry.labelKey)}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              )
            })()}
          </>
        )}

        {/* Textarea with highlight overlay */}
        <div className="flex-1 relative">
          {showOverlay && (
            <div
              ref={backdropRef}
              aria-hidden
              className={`absolute inset-0 rounded-xl px-3 py-2 ${showMic ? 'pr-9' : ''} ${card ? 'composer-field border-transparent' : 'text-sm'} leading-5 whitespace-pre-wrap wrap-break-word overflow-hidden pointer-events-none composer-input-max`}
              dangerouslySetInnerHTML={{ __html: highlightHtml }}
            />
          )}
          <textarea
            ref={textareaRef}
            value={value}
            onChange={handleChange}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            onInput={handleInput}
            onScroll={syncScroll}
            placeholder={placeholder ?? t("richTextInput.placeholder")}
            disabled={disabled}
            enterKeyHint="send"
            {...dismissDrag}
            rows={1}
            spellCheck={!showOverlay}
            className={`block w-full resize-none rounded-xl px-3 py-2 ${showMic ? 'pr-9' : ''} leading-5 h-9 outline-hidden focus:ring-1 focus:ring-brand scrollbar-hide composer-input-max caret-current ${
              card ? 'composer-field' : 'text-sm theme-bg-secondary border-0'
            } ${
              showOverlay ? 'text-transparent' : 'theme-text-primary'
            }`}
          />
          <DictationButton dictation={dictation} disabled={disabled} />
        </div>

        {/* Send button — or timer while the input is empty (task detail) */}
        {!hideSendButton && (
          onTimerClick && !value.trim() && attachedFiles.length === 0 ? (
            <button
              onClick={onTimerClick}
              disabled={disabled}
              className="shrink-0 h-9 w-9 flex items-center justify-center rounded-full border theme-border theme-text-secondary hover:theme-text-primary disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              title={t("richTextInput.timer")}
            >
              <Timer className="w-4 h-4" />
            </button>
          ) : card ? (
            <button
              onClick={send}
              disabled={!canSend}
              className="shrink-0 h-9 w-9 flex items-center justify-center rounded-full text-brand hover:text-brand-hover disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              title={t("actions.send")}
              aria-label={t("actions.send")}
            >
              <Send className="w-5 h-5" />
            </button>
          ) : (
            <button
              onClick={send}
              disabled={!canSend}
              className="shrink-0 h-9 w-9 flex items-center justify-center rounded-full bg-brand text-brand-foreground disabled:opacity-40 disabled:cursor-not-allowed hover:bg-brand-hover transition-colors"
              title={t("actions.send")}
              aria-label={t("actions.send")}
            >
              <Send className="w-4 h-4" />
            </button>
          )
        )}
      </div>
    </div>
  )
})

// ─── Autocomplete item rendering ──────────────────────────────────

function AutocompleteItemIcon({ item }: { item: AutocompleteItem }) {
  switch (item.type) {
    case 'mention':
      return item.image ? (
        <img src={item.image} alt="" className="w-5 h-5 rounded-full shrink-0" />
      ) : (
        <div className="w-5 h-5 rounded-full bg-theme-active flex items-center justify-center text-caption2 font-medium shrink-0">
          {item.label[0]?.toUpperCase()}
        </div>
      )
    case 'list':
      return <Hash className="w-4 h-4 theme-text-muted shrink-0" />
    case 'task':
      return item.completed
        ? <CheckCircle2 className="w-4 h-4 text-success shrink-0" />
        : <Circle className="w-4 h-4 theme-text-muted shrink-0" />
  }
}

function AutocompleteItemBadge({ item }: { item: AutocompleteItem }) {
  const { t } = useTranslations()
  if (item.type === 'mention' && item.isAIAgent) {
    return (
      <span className="text-caption2 bg-agent-bubble text-agent px-1 rounded shrink-0">
        {t('richTextInput.aiBadge')}
      </span>
    )
  }
  if (item.type === 'list' && item.isShared) {
    return item.privacy === 'PUBLIC' ? (
      <Globe className="w-3.5 h-3.5 text-category-green shrink-0" />
    ) : (
      <Users className="w-3.5 h-3.5 text-brand shrink-0" />
    )
  }
  if (item.type === 'task' && item.completed) {
    return (
      <span className="text-caption2 theme-text-muted shrink-0">{t('richTextInput.taskDone')}</span>
    )
  }
  return null
}
